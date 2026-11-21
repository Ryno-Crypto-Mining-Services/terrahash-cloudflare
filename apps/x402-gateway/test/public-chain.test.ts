import { describe, expect, it } from "vitest";
import { assertNoHiFields } from "../src/option-b-contract";
import {
  DEFAULT_PUBLIC_CHAIN_BLOCKS_URL,
  fetchPublicChainObservation,
  MAX_TIP_AGE_SECONDS,
  MAX_TIP_FUTURE_SKEW_SECONDS,
} from "../src/public-chain";
import { resolveProductDelivery } from "../src/product-delivery";

/** Tip nTime ~10 minutes before observation — ordinary Bitcoin tip age. */
const TIP_NTIME_UNIX = 1_795_234_000;
const OBSERVED_AT = new Date("2026-11-21T04:16:40.000Z");
const TIP_24H_UNIX = Math.floor(OBSERVED_AT.getTime() / 1000) - 24 * 3600;

function tipBlocks(timestampUnix: number) {
  return [
    {
      id: "00000000000000000000f25e40de6c9600bc34933f420075c27fa643ebab019b",
      height: 976841,
      version: 1,
      timestamp: timestampUnix,
      tx_count: 1,
      size: 100,
      weight: 400,
      merkle_root: "abc",
      previousblockhash: "def",
      mediantime: timestampUnix - 89,
      nonce: 1,
      bits: 386012787,
      difficulty: 134_823_837_323_272.66,
    },
  ];
}

const TIP_BLOCKS = tipBlocks(TIP_NTIME_UNIX);

describe("public-chain Option B observation (TA-221)", () => {
  it("parses tip height + difficulty without HI fields", async () => {
    const fetchImpl = async () =>
      new Response(JSON.stringify(TIP_BLOCKS), {
        status: 200,
        headers: { "content-type": "application/json" },
      });

    const result = await fetchPublicChainObservation({
      fetchImpl,
      observedAt: OBSERVED_AT,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.observation.blockHeight).toBe(976841);
    expect(result.observation.difficulty).toBe(134_823_837_323_272.66);
    // Freshness stamp is observation wall clock; tip nTime reported separately.
    expect(result.observation.sourceTimestamp.toISOString()).toBe(
      OBSERVED_AT.toISOString(),
    );
    expect(result.observation.tipTimestamp?.toISOString()).toBe(
      new Date(TIP_NTIME_UNIX * 1000).toISOString(),
    );

    const delivery = resolveProductDelivery({
      mode: "observation",
      observation: result.observation,
      observedAt: OBSERVED_AT,
    });
    expect(delivery.ok).toBe(true);
    if (delivery.ok) {
      expect(() => assertNoHiFields(delivery.body)).not.toThrow();
      expect(delivery.body.data).not.toHaveProperty("hashrate_eh_s");
      expect(JSON.stringify(delivery.body)).not.toMatch(/hashrate/i);
      expect(delivery.body.provenance.observed_at).toBe(
        OBSERVED_AT.toISOString(),
      );
      expect(delivery.body.provenance.tip_timestamp).toBe(
        new Date(TIP_NTIME_UNIX * 1000).toISOString(),
      );
      expect(delivery.body.provenance.source_timestamp).toBe(
        OBSERVED_AT.toISOString(),
      );
    }
  });

  it("Bugbot HIGH: ordinary tip nTime older than 300s stays fresh", async () => {
    const tipAgeSeconds = OBSERVED_AT.getTime() / 1000 - TIP_NTIME_UNIX;
    expect(tipAgeSeconds).toBeGreaterThan(300);
    expect(tipAgeSeconds).toBeLessThanOrEqual(MAX_TIP_AGE_SECONDS);

    const result = await fetchPublicChainObservation({
      fetchImpl: async () =>
        new Response(JSON.stringify(TIP_BLOCKS), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      observedAt: OBSERVED_AT,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }

    const delivery = resolveProductDelivery({
      mode: "observation",
      observation: result.observation,
      observedAt: OBSERVED_AT,
    });
    expect(delivery.ok).toBe(true);
    expect(delivery.status).toBe(200);

    // Using tip nTime alone as Option B sourceTimestamp still fails 300s freshness.
    const nTimeAsSource = resolveProductDelivery({
      mode: "observation",
      observation: {
        blockHeight: TIP_BLOCKS[0].height,
        difficulty: TIP_BLOCKS[0].difficulty,
        sourceTimestamp: new Date(TIP_NTIME_UNIX * 1000),
      },
      observedAt: OBSERVED_AT,
    });
    expect(nTimeAsSource.ok).toBe(false);
    expect(nTimeAsSource.status).toBeGreaterThanOrEqual(400);
  });

  it("tip-age lead: tip 24h before OBSERVED_AT fails closed (was ok at bd4de4c)", async () => {
    const tipAgeSeconds = OBSERVED_AT.getTime() / 1000 - TIP_24H_UNIX;
    expect(tipAgeSeconds).toBeGreaterThan(MAX_TIP_AGE_SECONDS);

    const result = await fetchPublicChainObservation({
      fetchImpl: async () =>
        new Response(JSON.stringify(tipBlocks(TIP_24H_UNIX)), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      observedAt: OBSERVED_AT,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/tip nTime age/i);
    }
  });

  it("fails closed when tip nTime exceeds ~2h max age", async () => {
    const tipUnix =
      Math.floor(OBSERVED_AT.getTime() / 1000) - (MAX_TIP_AGE_SECONDS + 1);
    const result = await fetchPublicChainObservation({
      fetchImpl: async () =>
        new Response(JSON.stringify(tipBlocks(tipUnix)), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      observedAt: OBSERVED_AT,
    });
    expect(result.ok).toBe(false);
  });

  it("Bugbot MED: tip nTime minutes ahead of observation still delivers", async () => {
    // Bitcoin nTime may sit minutes ahead of local time; 60s Option B skew
    // must not reject ordinary future tips (consensus allows up to ~2h).
    expect(MAX_TIP_FUTURE_SKEW_SECONDS).toBeGreaterThan(60);
    const tipUnix = Math.floor(OBSERVED_AT.getTime() / 1000) + 5 * 60;
    const result = await fetchPublicChainObservation({
      fetchImpl: async () =>
        new Response(JSON.stringify(tipBlocks(tipUnix)), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      observedAt: OBSERVED_AT,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const delivery = resolveProductDelivery({
      mode: "observation",
      observation: result.observation,
      observedAt: OBSERVED_AT,
    });
    expect(delivery.ok).toBe(true);
    expect(delivery.status).toBe(200);
  });

  it("fails closed when tip nTime is more than ~2h ahead of observation", async () => {
    const tipUnix =
      Math.floor(OBSERVED_AT.getTime() / 1000) +
      (MAX_TIP_FUTURE_SKEW_SECONDS + 1);
    const result = await fetchPublicChainObservation({
      fetchImpl: async () =>
        new Response(JSON.stringify(tipBlocks(tipUnix)), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      observedAt: OBSERVED_AT,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/ahead of observation/i);
    }
  });

  it("fails closed on non-allowlisted URL", async () => {
    const result = await fetchPublicChainObservation({
      blocksUrl: "https://evil.example/api/blocks",
      fetchImpl: async () => new Response("[]", { status: 200 }),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/allowlist/i);
    }
  });

  it("fails closed when tip payload is empty", async () => {
    const result = await fetchPublicChainObservation({
      fetchImpl: async () =>
        new Response("[]", {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    expect(result.ok).toBe(false);
  });

  it("fails closed on HTTP error", async () => {
    const result = await fetchPublicChainObservation({
      fetchImpl: async () => new Response("nope", { status: 503 }),
    });
    expect(result.ok).toBe(false);
  });

  it("defaults to the Blockstream Esplora blocks URL", () => {
    expect(DEFAULT_PUBLIC_CHAIN_BLOCKS_URL).toBe(
      "https://blockstream.info/api/blocks",
    );
  });
});
