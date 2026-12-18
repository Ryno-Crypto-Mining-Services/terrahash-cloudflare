import { fileURLToPath } from "node:url";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import {
  handleTa345BindingHopsRequest,
  handleTa345RegistryGatewayRequest,
} from "./test/ta345-binding-hops.js";

const cloudflareWorkersStub = fileURLToPath(
  new URL("./test/stubs/cloudflare-workers.ts", import.meta.url),
);

const dummyPayTo = "0x00000000000000000000000000000000000000aA";
// Throwaway 64-byte Ed25519 key material (base64) for local JWT signing only.
// Not a real CDP credential; facilitator /supported is mocked in the test.
const dummyCdpSecret =
  "z3s4WbEXpCRXRDuPhKCAiFUM0WuH7yo8e2f6dLg7glbWWIeJQfMAjjeCYRear2OXeaP7QPivg2De/9g6tm1axw==";

export default defineConfig({
  test: {
    projects: [
      {
        resolve: {
          alias: {
            "cloudflare:workers": cloudflareWorkersStub,
          },
        },
        test: {
          name: "unit",
          include: [
            "test/env.test.ts",
            "test/discovery.test.ts",
            "test/paid-host.test.ts",
            "test/option-b-contract.test.ts",
            "test/product-delivery.test.ts",
            "test/public-chain.test.ts",
            "test/settle-evidence.test.ts",
            "test/payment-response.test.ts",
            "test/entitlement-report.test.ts",
            "test/cdp-facilitator-error.test.ts",
            "test/cdp-facilitator-payload.test.ts",
            "test/cdp-session-gate.test.ts",
            "test/session-mvp.test.ts",
            "test/prearm-appsec-residuals.test.ts",
            "test/appsec-pr51-leads.test.ts",
            "test/appsec-pr53-leads.test.ts",
            "test/appsec-pr54-leads.test.ts",
            "test/appsec-pr55-leads.test.ts",
            "test/appsec-pr73-leads.test.ts",
            "test/appsec-pr81-leads.test.ts",
            "test/sse-json.test.ts",
            "test/mcp-session-prime.test.ts",
            "test/appsec-pr82-leads.test.ts",
            "test/appsec-pr82-postmerge-leads.test.ts",
            "test/deploy-meta.test.ts",
            "test/appsec-pr85-leads.test.ts",
            "test/idp-assertion.test.ts",
            "test/durable-session-store.test.ts",
            "test/obo-subject-scope.test.ts",
            "test/appsec-x402-version-skew.test.ts",
            "test/transport-isolation.test.ts",
            "test/mcp-streamable-http.test.ts",
            "test/paid-mcp-tool-catalog.test.ts",
            "test/decision6-hi-never-sellable.test.ts",
            "test/production-paid-mcp-wrangler.test.ts",
            "test/sealkeeper-publish.test.ts",
          ],
          environment: "node",
        },
      },
      {
        plugins: [
          cloudflareTest({
            wrangler: {
              configPath: "./wrangler.json",
            },
            miniflare: {
              bindings: {
                // Deterministic local stand-in for CF version_metadata.
                CF_VERSION_METADATA: {
                  id: "vitest-default-worker-version",
                },
              },
            },
          }),
        ],
        test: {
          name: "default",
          include: ["test/worker.test.ts"],
        },
      },
      {
        plugins: [
          cloudflareTest({
            wrangler: {
              configPath: "./wrangler.json",
            },
            miniflare: {
              bindings: {
                X402_SETTLE_MODE: "cdp",
                MONETIZATION_GATEWAY_MODE: "stub",
                SERVICE_NAME: "x402-gateway",
                CF_VERSION_METADATA: {
                  id: "vitest-cdp-unconfigured-worker-version",
                },
              },
            },
          }),
        ],
        test: {
          name: "cdp-unconfigured",
          include: ["test/cdp-unconfigured.test.ts"],
        },
      },
      {
        plugins: [
          cloudflareTest({
            wrangler: {
              configPath: "./wrangler.json",
            },
            miniflare: {
              bindings: {
                X402_SETTLE_MODE: "cdp",
                MONETIZATION_GATEWAY_MODE: "stub",
                SERVICE_NAME: "x402-gateway",
                X402_NETWORK: "eip155:84532",
                X402_PRICE: "$0.01",
                X402_PRODUCT_PRICE: "$0.01",
                X402_MAINNET_OPT_IN: "false",
                X402_PRODUCT_ENABLED: "false",
                X402_PRODUCT_DELIVERY_READY: "false",
                CDP_API_KEY: "organizations/test/apiKeys/test-key-id",
                CDP_API_SECRET: dummyCdpSecret,
                PAY_TO_ADDRESS: dummyPayTo,
              },
            },
          }),
        ],
        test: {
          name: "cdp-armed",
          include: ["test/cdp-armed.test.ts"],
        },
      },
      {
        plugins: [
          cloudflareTest({
            wrangler: {
              configPath: "./wrangler.json",
            },
            miniflare: {
              bindings: {
                X402_SETTLE_MODE: "cdp",
                MONETIZATION_GATEWAY_MODE: "stub",
                SERVICE_NAME: "x402-gateway",
                // Gate B1: dual product flags + MAINNET_OPT_IN → unpaid 402.
                X402_NETWORK: "eip155:8453",
                X402_PRICE: "$0.01",
                X402_PRODUCT_PRICE: "$0.01",
                X402_MAINNET_OPT_IN: "true",
                X402_PRODUCT_ENABLED: "true",
                X402_PRODUCT_DELIVERY_READY: "true",
                CDP_API_KEY: "organizations/test/apiKeys/test-key-id",
                CDP_API_SECRET: dummyCdpSecret,
                PAY_TO_ADDRESS: dummyPayTo,
                CF_VERSION_METADATA: {
                  id: "vitest-cdp-mainnet-product-armed-worker-version",
                },
              },
            },
          }),
        ],
        test: {
          name: "cdp-mainnet-product-armed",
          include: ["test/cdp-mainnet-product-armed.test.ts"],
        },
      },
      {
        plugins: [
          cloudflareTest({
            wrangler: {
              configPath: "./wrangler.json",
            },
            miniflare: {
              bindings: {
                X402_SETTLE_MODE: "cdp",
                MONETIZATION_GATEWAY_MODE: "stub",
                SERVICE_NAME: "x402-gateway",
                // Q4 unlock: mainnet + MAINNET_OPT_IN + MCP C3/C4 flags.
                // Paid MCP listing $0.005 (5000 atomic); ping Exact-distinct $0.001.
                // Product settle stays off here — same Exact as session.
                X402_NETWORK: "eip155:8453",
                X402_PRICE: "$0.001",
                X402_PRODUCT_PRICE: "$0.01",
                X402_MAINNET_OPT_IN: "true",
                X402_PRODUCT_ENABLED: "false",
                X402_PRODUCT_DELIVERY_READY: "false",
                X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "true",
                X402_PAID_MCP_SESSION_SETTLE_ENABLED: "true",
                X402_MCP_EVENT_STREAM_CHALLENGE_200: "false",
                REGISTRY_GATEWAY_BASE_URL: "http://127.0.0.1:9/",
                KEYCLOAK_TOKEN_URL:
                  "http://keycloak.localhost:9/realms/mcp-gateway/protocol/openid-connect/token",
                X402_SESSION_SIGNING_KEY: "test-session-signing-key-not-secret",
                X402_PAYMENT_CONTEXT_SIGNING_KEY:
                  "test-payment-context-key-not-secret",
                X402_IDP_CLIENT_SECRET_MCP: "dummy-local-test-secret",
                CDP_API_KEY: "organizations/test/apiKeys/test-key-id",
                CDP_API_SECRET: dummyCdpSecret,
                PAY_TO_ADDRESS: dummyPayTo,
                CF_VERSION_METADATA: {
                  id: "vitest-cdp-mainnet-paid-mcp-armed-worker-version",
                },
              },
            },
          }),
        ],
        test: {
          name: "cdp-mainnet-paid-mcp-armed",
          include: ["test/cdp-mainnet-paid-mcp-armed.test.ts"],
        },
      },
      {
        plugins: [
          cloudflareTest({
            wrangler: {
              configPath: "./wrangler.json",
            },
            miniflare: {
              bindings: {
                X402_SETTLE_MODE: "cdp",
                MONETIZATION_GATEWAY_MODE: "stub",
                SERVICE_NAME: "x402-gateway",
                X402_NETWORK: "eip155:8453",
                X402_PRICE: "$0.001",
                X402_PRODUCT_PRICE: "$0.01",
                X402_MAINNET_OPT_IN: "true",
                X402_PRODUCT_ENABLED: "false",
                X402_PRODUCT_DELIVERY_READY: "false",
                X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "true",
                X402_PAID_MCP_SESSION_SETTLE_ENABLED: "true",
                X402_MCP_EVENT_STREAM_CHALLENGE_200: "true",
                REGISTRY_GATEWAY_BASE_URL: "http://127.0.0.1:9/",
                KEYCLOAK_TOKEN_URL:
                  "http://keycloak.localhost:9/realms/mcp-gateway/protocol/openid-connect/token",
                X402_SESSION_SIGNING_KEY: "test-session-signing-key-not-secret",
                X402_PAYMENT_CONTEXT_SIGNING_KEY:
                  "test-payment-context-key-not-secret",
                X402_IDP_CLIENT_SECRET_MCP: "dummy-local-test-secret",
                CDP_API_KEY: "organizations/test/apiKeys/test-key-id",
                CDP_API_SECRET: dummyCdpSecret,
                PAY_TO_ADDRESS: dummyPayTo,
                CF_VERSION_METADATA: {
                  id: "vitest-mcp-event-stream-challenge-200-worker-version",
                },
              },
            },
          }),
        ],
        test: {
          name: "mcp-event-stream-challenge-200",
          include: ["test/mcp-event-stream-challenge-200.test.ts"],
        },
      },
      {
        plugins: [
          cloudflareTest({
            wrangler: {
              configPath: "./wrangler.json",
            },
            miniflare: {
              bindings: {
                X402_SETTLE_MODE: "cdp",
                MONETIZATION_GATEWAY_MODE: "stub",
                SERVICE_NAME: "x402-gateway",
                X402_NETWORK: "eip155:84532",
                X402_PRICE: "$0.01",
                X402_PRODUCT_PRICE: "$0.01",
                X402_MAINNET_OPT_IN: "false",
                X402_PRODUCT_ENABLED: "false",
                X402_PRODUCT_DELIVERY_READY: "false",
                X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "true",
                // Session-path arm (no live settle): loopback allowlisted bases.
                REGISTRY_GATEWAY_BASE_URL: "http://127.0.0.1:9/",
                KEYCLOAK_TOKEN_URL:
                  "http://127.0.0.1:9/realms/mcp-gateway/protocol/openid-connect/token",
                X402_SESSION_SIGNING_KEY: "test-session-signing-key-not-secret",
                X402_PAYMENT_CONTEXT_SIGNING_KEY:
                  "test-payment-context-key-not-secret",
                // Local/test secret hatch — Worker tests mock the token URL.
                X402_IDP_CLIENT_SECRET_MCP: "dummy-local-test-secret",
              },
            },
          }),
        ],
        test: {
          name: "paid-mcp-btc-insights",
          include: ["test/paid-mcp-btc-insights.test.ts"],
        },
      },
      {
        plugins: [
          cloudflareTest({
            wrangler: {
              configPath: "./wrangler.json",
            },
            miniflare: {
              bindings: {
                X402_SETTLE_MODE: "cdp",
                MONETIZATION_GATEWAY_MODE: "stub",
                SERVICE_NAME: "x402-gateway",
                X402_NETWORK: "eip155:84532",
                // Ping must stay Exact-distinct from paid MCP $0.005 (Security Reviewer).
                X402_PRICE: "$0.001",
                X402_PRODUCT_PRICE: "$0.01",
                X402_MAINNET_OPT_IN: "false",
                X402_PRODUCT_ENABLED: "false",
                X402_PRODUCT_DELIVERY_READY: "false",
                X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "true",
                X402_PAID_MCP_SESSION_SETTLE_ENABLED: "true",
                X402_ENTITLEMENT_REPORT_ENABLED: "true",
                X402_ENTITLEMENT_INTAKE_URL:
                  "https://origin.api.rynocrypto.com/v1/entitlement/cdp-settle",
                X402_ENTITLEMENT_SHARED_SECRET: "test-hmac-secret-not-live",
                // TA-345 L2: real host split (loopback aliases are not isolation).
                REGISTRY_GATEWAY_BASE_URL: "http://127.0.0.1:9/",
                KEYCLOAK_TOKEN_URL:
                  "http://keycloak.localhost:9/realms/mcp-gateway/protocol/openid-connect/token",
                X402_SESSION_SIGNING_KEY: "test-session-signing-key-not-secret",
                X402_PAYMENT_CONTEXT_SIGNING_KEY:
                  "test-payment-context-key-not-secret",
                X402_IDP_CLIENT_SECRET_MCP: "dummy-local-test-secret",
                CDP_API_KEY: "organizations/test/apiKeys/test-key-id",
                CDP_API_SECRET: dummyCdpSecret,
                PAY_TO_ADDRESS: dummyPayTo,
              },
            },
          }),
        ],
        test: {
          name: "paid-mcp-session-settle",
          include: ["test/paid-mcp-session-settle.test.ts"],
        },
      },
      {
        plugins: [
          cloudflareTest({
            wrangler: {
              configPath: "./wrangler.json",
            },
            miniflare: {
              bindings: {
                X402_SETTLE_MODE: "cdp",
                MONETIZATION_GATEWAY_MODE: "stub",
                SERVICE_NAME: "x402-gateway",
                X402_NETWORK: "eip155:84532",
                X402_PRICE: "$0.001",
                X402_PRODUCT_PRICE: "$0.01",
                X402_MAINNET_OPT_IN: "false",
                X402_PRODUCT_ENABLED: "false",
                X402_PRODUCT_DELIVERY_READY: "false",
                X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "true",
                X402_PAID_MCP_SESSION_SETTLE_ENABLED: "true",
                REGISTRY_GATEWAY_BASE_URL: "http://127.0.0.1:9/",
                KEYCLOAK_TOKEN_URL:
                  "http://keycloak.localhost:9/realms/mcp-gateway/protocol/openid-connect/token",
                X402_SESSION_SIGNING_KEY: "test-session-signing-key-not-secret",
                X402_PAYMENT_CONTEXT_SIGNING_KEY:
                  "test-payment-context-key-not-secret",
                X402_IDP_CLIENT_SECRET_MCP: "dummy-local-test-secret",
                CDP_API_KEY: "organizations/test/apiKeys/test-key-id",
                CDP_API_SECRET: dummyCdpSecret,
                PAY_TO_ADDRESS: dummyPayTo,
                CF_VERSION_METADATA: {
                  id: "vitest-cdp-facilitator-error-worker-version",
                },
              },
            },
          }),
        ],
        test: {
          name: "cdp-facilitator-error-worker",
          include: ["test/cdp-facilitator-error-worker.test.ts"],
        },
      },
      {
        plugins: [
          cloudflareTest({
            wrangler: {
              configPath: "./wrangler.json",
            },
            miniflare: {
              bindings: {
                X402_SETTLE_MODE: "cdp",
                MONETIZATION_GATEWAY_MODE: "stub",
                SERVICE_NAME: "x402-gateway",
                X402_NETWORK: "eip155:84532",
                // Ping must stay Exact-distinct from paid MCP $0.005 (Security Reviewer).
                X402_PRICE: "$0.001",
                X402_PRODUCT_PRICE: "$0.01",
                X402_MAINNET_OPT_IN: "false",
                X402_PRODUCT_ENABLED: "false",
                X402_PRODUCT_DELIVERY_READY: "false",
                X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "true",
                X402_PAID_MCP_SESSION_SETTLE_ENABLED: "true",
                // Report armed without intake → misconfigured → grant fail-closed.
                X402_ENTITLEMENT_REPORT_ENABLED: "true",
                // TA-345 L2: real host split (loopback aliases are not isolation).
                REGISTRY_GATEWAY_BASE_URL: "http://127.0.0.1:9/",
                KEYCLOAK_TOKEN_URL:
                  "http://keycloak.localhost:9/realms/mcp-gateway/protocol/openid-connect/token",
                X402_SESSION_SIGNING_KEY: "test-session-signing-key-not-secret",
                X402_PAYMENT_CONTEXT_SIGNING_KEY:
                  "test-payment-context-key-not-secret",
                X402_IDP_CLIENT_SECRET_MCP: "dummy-local-test-secret",
                CDP_API_KEY: "organizations/test/apiKeys/test-key-id",
                CDP_API_SECRET: dummyCdpSecret,
                PAY_TO_ADDRESS: dummyPayTo,
              },
            },
          }),
        ],
        test: {
          name: "paid-mcp-session-settle-misconfig",
          include: ["test/paid-mcp-session-settle-misconfig.test.ts"],
        },
      },
      {
        plugins: [
          cloudflareTest({
            wrangler: {
              configPath: "./wrangler.json",
            },
            miniflare: {
              bindings: {
                X402_SETTLE_MODE: "cdp",
                MONETIZATION_GATEWAY_MODE: "stub",
                SERVICE_NAME: "x402-gateway",
                X402_NETWORK: "eip155:84532",
                X402_PRICE: "$0.001",
                X402_PRODUCT_PRICE: "$0.01",
                X402_MAINNET_OPT_IN: "false",
                X402_PRODUCT_ENABLED: "false",
                X402_PRODUCT_DELIVERY_READY: "false",
                X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "true",
                X402_PAID_MCP_SESSION_SETTLE_ENABLED: "true",
                // Same host for IdP + registry → TA-345 fail-closed.
                REGISTRY_GATEWAY_BASE_URL: "http://127.0.0.1:9/",
                KEYCLOAK_TOKEN_URL:
                  "http://127.0.0.1:9/realms/mcp-gateway/protocol/openid-connect/token",
                X402_SESSION_SIGNING_KEY: "test-session-signing-key-not-secret",
                X402_PAYMENT_CONTEXT_SIGNING_KEY:
                  "test-payment-context-key-not-secret",
                X402_IDP_CLIENT_SECRET_MCP: "dummy-local-test-secret",
                CDP_API_KEY: "organizations/test/apiKeys/test-key-id",
                CDP_API_SECRET: dummyCdpSecret,
                PAY_TO_ADDRESS: dummyPayTo,
              },
            },
          }),
        ],
        test: {
          name: "paid-mcp-session-settle-same-host",
          include: ["test/paid-mcp-session-settle-same-host.test.ts"],
        },
      },
      {
        plugins: [
          cloudflareTest({
            wrangler: {
              configPath: "./wrangler.json",
            },
            miniflare: {
              bindings: {
                X402_SETTLE_MODE: "cdp",
                MONETIZATION_GATEWAY_MODE: "stub",
                SERVICE_NAME: "x402-gateway",
                X402_NETWORK: "eip155:84532",
                X402_PRICE: "$0.001",
                X402_PRODUCT_PRICE: "$0.01",
                X402_MAINNET_OPT_IN: "false",
                X402_PRODUCT_ENABLED: "false",
                X402_PRODUCT_DELIVERY_READY: "false",
                X402_PAID_MCP_BTC_INSIGHTS_ENABLED: "true",
                X402_PAID_MCP_SESSION_SETTLE_ENABLED: "true",
                // Same public host — isolation comes only from REGISTRY_GATEWAY.
                REGISTRY_GATEWAY_BASE_URL: "http://127.0.0.1:9/",
                KEYCLOAK_TOKEN_URL:
                  "http://127.0.0.1:9/realms/mcp-gateway/protocol/openid-connect/token",
                X402_SESSION_SIGNING_KEY: "test-session-signing-key-not-secret",
                X402_PAYMENT_CONTEXT_SIGNING_KEY:
                  "test-payment-context-key-not-secret",
                X402_IDP_CLIENT_SECRET_MCP: "dummy-local-test-secret",
                CDP_API_KEY: "organizations/test/apiKeys/test-key-id",
                CDP_API_SECRET: dummyCdpSecret,
                PAY_TO_ADDRESS: dummyPayTo,
                X402_ENTITLEMENT_REPORT_ENABLED: "true",
                X402_ENTITLEMENT_INTAKE_URL:
                  "https://origin.api.rynocrypto.com/v1/entitlement/cdp-settle",
                X402_ENTITLEMENT_SHARED_SECRET: "test-hmac-secret-not-live",
              },
              // Same-account Worker Fetcher stand-in (not an external hostname).
              // TA345_BINDING_HOPS exposes Node-side hop log after waitUntil.
              serviceBindings: {
                REGISTRY_GATEWAY: handleTa345RegistryGatewayRequest,
                TA345_BINDING_HOPS: handleTa345BindingHopsRequest,
              },
            },
          }),
        ],
        test: {
          name: "paid-mcp-session-settle-binding",
          include: ["test/paid-mcp-session-settle-binding.test.ts"],
        },
      },
    ],
  },
});
