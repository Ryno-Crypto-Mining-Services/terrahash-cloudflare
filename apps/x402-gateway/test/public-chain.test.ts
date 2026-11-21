import { describe, expect, it } from "vitest";
import { assertNoHiFields } from "../src/option-b-contract";
import {
  DEFAULT_PUBLIC_CHAIN_BLOCKS_URL,
  fetchPublicChainObservation,
} from "../src/public-chain";
import { resolveProductDelivery } from "../src/product-delivery";

const TIP_BLOCKS = [
  {
    id: "00000000000000000000f25e40de6c9600bc34933f420075c27fa643ebab019b",
    height: 976841,
    version: 1,
    timestamp: 1_795_234_589,
    tx_count: 1,
    size: 100,
    weight: 400,
    merkle_root: "abc",
    previousblockhash: "def",
    mediantime: 1_795_234_500,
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

    const result = await fetchPublicChainObservation({ fetchImpl });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.observation.blockHeight).toBe(976841);
    expect(result.observation.difficulty).toBe(134_823_837_323_272.66);
    expect(result.observation.sourceTimestamp.toISOString()).toBe(
      "2026-11-21T04:16:29.000Z",
    );

    const delivery = resolveProductDelivery({
      mode: "observation",
      observation: result.observation,
      observedAt: new Date("2026-11-21T04:16:35.000Z"),
    });
    expect(delivery.ok).toBe(true);
    if (delivery.ok) {
      expect(() => assertNoHiFields(delivery.body)).not.toThrow();
      expect(delivery.body.data).not.toHaveProperty("hashrate_eh_s");
      expect(JSON.stringify(delivery.body)).not.toMatch(/hashrate/i);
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
