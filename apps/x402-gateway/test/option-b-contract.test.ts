import { describe, expect, it } from "vitest";
import {
  assertNoHiFields,
  buildOptionBEnvelope,
  collectForbiddenHiFields,
  DEFAULT_FRESHNESS_LIMIT_SECONDS,
  HI_FORBIDDEN_FIELD_NAMES,
  OPTION_B_ALLOWED_DATA_KEYS,
  validateOptionBEnvelope,
} from "../src/option-b-contract";
import {
  PAID_NETWORK_OVERVIEW_FIXTURE,
  PUBLIC_EXAMPLE_NETWORK_OVERVIEW_FIXTURE,
} from "../src/option-b-fixtures";
import { PAID_PRODUCT_OUTPUT_EXAMPLE } from "../src/discovery";

/** Vendored JSON copies (BTC Insights product fixtures) — keep in sync. */
import paidJson from "../fixtures/product/paid_network_overview.json";
import publicJson from "../fixtures/product/public_example_network_overview.json";

describe("Option B contract (D1 / D3 / D7)", () => {
  it("builds envelope with units, source timestamps, and freshness limit (D1)", () => {
    const sourceTs = new Date("2026-11-18T12:00:00.000Z");
    const observed = new Date("2026-11-18T12:00:05.000Z");
    const result = buildOptionBEnvelope(
      {
        blockHeight: 927412,
        difficulty: 102_000_000_000_000,
        sourceTimestamp: sourceTs,
      },
      { observedAt: observed },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.envelope.resource).toBe("btc.network_overview");
    expect(result.envelope.data.network).toBe("bitcoin");
    expect(result.envelope.data.block_height).toEqual({
      value: 927412,
      unit: "blocks",
    });
    expect(result.envelope.data.difficulty.unit).toBe("dimensionless");
    expect(result.envelope.provenance.source).toBe("public-chain");
    expect(result.envelope.provenance.capability).toBe("get_network_overview");
    expect(result.envelope.provenance.source_timestamp).toBe(
      sourceTs.toISOString(),
    );
    expect(result.envelope.provenance.observed_at).toBe(observed.toISOString());
    expect(result.envelope.provenance.freshness_limit_seconds).toBe(
      DEFAULT_FRESHNESS_LIMIT_SECONDS,
    );
    expect(new Set(Object.keys(result.envelope.data))).toEqual(
      OPTION_B_ALLOWED_DATA_KEYS,
    );
    assertNoHiFields(result.envelope);
  });

  it("fails closed when observation is stale", () => {
    const sourceTs = new Date("2026-11-18T12:00:00.000Z");
    const observed = new Date(
      sourceTs.getTime() + (DEFAULT_FRESHNESS_LIMIT_SECONDS + 1) * 1000,
    );
    const result = buildOptionBEnvelope(
      {
        blockHeight: 1,
        difficulty: 1,
        sourceTimestamp: sourceTs,
      },
      { observedAt: observed },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("network_overview_stale");
    }
  });

  it("rejects future source timestamps beyond skew (TA-226 Lead 1)", () => {
    const now = new Date("2026-11-20T12:00:00.000Z");
    const result = buildOptionBEnvelope(
      {
        blockHeight: 1,
        difficulty: 1,
        sourceTimestamp: new Date("2099-01-01T00:00:00.000Z"),
      },
      { observedAt: now },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("network_overview_timestamp_skew");
    }
  });

  it("rejects non-allowlisted provenance source (TA-226 Lead 2)", () => {
    const now = new Date("2026-11-20T12:00:00.000Z");
    const result = buildOptionBEnvelope(
      {
        blockHeight: 1,
        difficulty: 1,
        sourceTimestamp: now,
        source: "hashrate-index",
      },
      { observedAt: now },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("network_overview_source_invalid");
    }
  });

  it("paid and public fixtures exclude HI fields (D3 / D7)", () => {
    for (const [name, payload] of [
      ["paid_network_overview.json", paidJson],
      ["public_example_network_overview.json", publicJson],
    ] as const) {
      assertNoHiFields(payload, name);
      expect(collectForbiddenHiFields(payload).size).toBe(0);
      const validated = validateOptionBEnvelope(payload);
      expect(validated.ok).toBe(true);
      if (validated.ok) {
        expect(
          [...Object.keys(validated.envelope.data)].every((k) =>
            OPTION_B_ALLOWED_DATA_KEYS.has(k),
          ),
        ).toBe(true);
      }
      const dumped = JSON.stringify(payload);
      for (const forbidden of HI_FORBIDDEN_FIELD_NAMES) {
        expect(dumped).not.toContain(`"${forbidden}"`);
      }
    }
  });

  it("TS fixtures and discovery public example stay rights-cleared", () => {
    for (const payload of [
      PAID_NETWORK_OVERVIEW_FIXTURE,
      PUBLIC_EXAMPLE_NETWORK_OVERVIEW_FIXTURE,
      PAID_PRODUCT_OUTPUT_EXAMPLE,
    ]) {
      assertNoHiFields(payload);
      const validated = validateOptionBEnvelope(payload);
      expect(validated.ok).toBe(true);
      expect(payload.data).not.toHaveProperty("hashrate_eh_s");
      expect(payload.provenance.source).toBe("public-chain");
    }
  });

  it("rejects envelopes that smuggle HI fields", () => {
    const smuggled = {
      ...PAID_NETWORK_OVERVIEW_FIXTURE,
      data: {
        ...PAID_NETWORK_OVERVIEW_FIXTURE.data,
        hashrate_eh_s: { value: 1, unit: "EH/s" },
      },
    };
    const result = validateOptionBEnvelope(smuggled);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("network_overview_hi_fields_blocked");
    }
  });

  it("Lead 2: provenance.source must be exactly public-chain (TA-228)", () => {
    for (const source of [
      undefined,
      null,
      123,
      "",
      "hashrate-index",
    ] as const) {
      const payload = structuredClone(PAID_NETWORK_OVERVIEW_FIXTURE) as Record<
        string,
        unknown
      >;
      const provenance = {
        ...(payload.provenance as Record<string, unknown>),
      };
      if (source === undefined) {
        delete provenance.source;
      } else {
        provenance.source = source as unknown as string;
      }
      payload.provenance = provenance;
      const result = validateOptionBEnvelope(payload);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("network_overview_source_invalid");
      }
    }
  });

  it("Lead 2: unparseable source_timestamp fails closed (TA-228)", () => {
    const payload = structuredClone(PAID_NETWORK_OVERVIEW_FIXTURE);
    payload.provenance = {
      ...payload.provenance,
      source_timestamp: "not-a-date",
    };
    const result = validateOptionBEnvelope(payload);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("network_overview_unavailable");
    }
  });
});
