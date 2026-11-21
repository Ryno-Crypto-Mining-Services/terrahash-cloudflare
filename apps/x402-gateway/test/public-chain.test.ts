import { describe, expect, it } from "vitest";
import { assertNoHiFields } from "../src/option-b-contract";
import {
  DEFAULT_PUBLIC_CHAIN_BLOCKS_URL,
  fetchPublicChainObservation,
} from "../src/public-chain";
import { resolveProductDelivery } from "../src/product-delivery";

/** Tip nTime ~10 minutes before observation — ordinary Bitcoin tip age. */
const TIP_NTIME_UNIX = 1_795_234_000;
const OBSERVED_AT = new Date("2026-11-21T04:16:40.000Z");

const TIP_BLOCKS = [
  {
    id: "00000000000000000000f25e40de6c9600bc34933f420075c27fa643ebab019b",
    height: 976841,
    version: 1,
    timestamp: TIP_NTIME_UNIX,
    tx_count: 1,
    size: 100,
    weight: 400,
    merkle_root: "abc",
    previousblockhash: "def",
    mediantime: TIP_NTIME_UNIX - 89,
    nonce: 1,
    bits: 386012787,
    difficulty: 134_823_837_323_272.66,
  },
];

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
    // Freshness stamp is observation wall clock, not block nTime.
    expect(result.observation.sourceTimestamp.toISOString()).toBe(
      OBSERVED_AT.toISOString(),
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
    }
  });

  it("Bugbot HIGH: ordinary tip nTime older than 300s stays fresh", async () => {
    const tipAgeSeconds = OBSERVED_AT.getTime() / 1000 - TIP_NTIME_UNIX;
    expect(tipAgeSeconds).toBeGreaterThan(300);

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

    // Using tip nTime as sourceTimestamp would fail freshness; observation
    // clock must keep ordinary tips deliverable after verify.
    const delivery = resolveProductDelivery({
      mode: "observation",
      observation: result.observation,
      observedAt: OBSERVED_AT,
    });
    expect(delivery.ok).toBe(true);
    expect(delivery.status).toBe(200);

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
