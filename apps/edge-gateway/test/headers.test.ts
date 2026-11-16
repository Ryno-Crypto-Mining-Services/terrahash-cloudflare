import { describe, expect, it } from "vitest";
import {
  isUntrustedIdentityHeader,
  stripUntrustedIdentityHeaders,
} from "../src/headers";

describe("stripUntrustedIdentityHeaders", () => {
  it("drops forged Autopilot and common identity headers", () => {
    const source = new Headers({
      "Content-Type": "application/json",
      "PAYMENT-CONTEXT": "eyJhbGciOiJFZERTQSJ9.payload.sig",
      "X-Autopilot-Origin-Auth": "forged-secret",
      "X-Autopilot-Tenant-Id": "attacker",
      "X-Autopilot-Principal-Id": "attacker",
      Authorization: "Bearer stolen",
      Cookie: "session=1",
      "X-Forwarded-User": "evil",
      "CF-Access-Client-Id": "forged-id",
      "CF-Access-Client-Secret": "forged-secret",
      "X-Request-ID": "caller-controlled",
    });

    const stripped = stripUntrustedIdentityHeaders(source);

    expect(stripped.get("Content-Type")).toBe("application/json");
    expect(stripped.get("PAYMENT-CONTEXT")).toBe(
      "eyJhbGciOiJFZERTQSJ9.payload.sig",
    );
    expect(stripped.get("X-Request-ID")).toBe("caller-controlled");
    expect(stripped.get("X-Autopilot-Origin-Auth")).toBeNull();
    expect(stripped.get("X-Autopilot-Tenant-Id")).toBeNull();
    expect(stripped.get("Authorization")).toBeNull();
    expect(stripped.get("Cookie")).toBeNull();
    expect(stripped.get("X-Forwarded-User")).toBeNull();
    expect(stripped.get("CF-Access-Client-Id")).toBeNull();
    expect(stripped.get("CF-Access-Client-Secret")).toBeNull();
  });

  it("classifies autopilot and spoof headers as untrusted", () => {
    expect(isUntrustedIdentityHeader("X-Autopilot-Tenant-Id")).toBe(true);
    expect(isUntrustedIdentityHeader("Authorization")).toBe(true);
    expect(isUntrustedIdentityHeader("CF-Access-Client-Id")).toBe(true);
    expect(isUntrustedIdentityHeader("CF-Access-Client-Secret")).toBe(true);
    expect(isUntrustedIdentityHeader("Content-Type")).toBe(false);
    expect(isUntrustedIdentityHeader("PAYMENT-CONTEXT")).toBe(false);
  });
});
