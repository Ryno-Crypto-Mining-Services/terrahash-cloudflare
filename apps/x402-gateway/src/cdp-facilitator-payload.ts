/**
 * CDP Path B copies sent to `/verify` and `/settle`.
 *
 * The 402 challenge keeps the full catalog `resource.description` and the
 * bazaar enum. CDP's `x402V2PaymentPayload` schema rejects
 * `resource.description` longer than 500 characters with HTTP 400
 * `invalid_request` ("must match one of [x402V2PaymentPayload,
 * x402V1PaymentPayload]") before it checks the signature. The count is
 * JavaScript string length (UTF-16 code units), not UTF-8 bytes.
 * Buyers echo the 402 resource onto `paymentPayload.resource`, so the
 * facilitator copy is capped here and the challenge is left unchanged.
 */

import type { PaymentPayload } from "@x402/core/types";

/** CDP `x402V2PaymentPayload.resource.description` maxLength. */
export const FACILITATOR_RESOURCE_DESCRIPTION_MAX_CHARS = 500;

type ResourceWithDescription = {
  description?: unknown;
};

/**
 * Return the payload the facilitator should receive.
 * A description within the cap is returned unchanged. A longer one is
 * copied with `resource.description` sliced to the cap. Extensions, the
 * resource URL, and the signed authorization are left in place.
 */
export function paymentPayloadForCdpFacilitator(
  paymentPayload: PaymentPayload,
): PaymentPayload {
  const resource = paymentPayload.resource;
  if (!resource || typeof resource !== "object") {
    return paymentPayload;
  }
  const description = (resource as ResourceWithDescription).description;
  if (
    typeof description !== "string" ||
    description.length <= FACILITATOR_RESOURCE_DESCRIPTION_MAX_CHARS
  ) {
    return paymentPayload;
  }
  return {
    ...paymentPayload,
    resource: {
      ...resource,
      description: description.slice(
        0,
        FACILITATOR_RESOURCE_DESCRIPTION_MAX_CHARS,
      ),
    },
  };
}
