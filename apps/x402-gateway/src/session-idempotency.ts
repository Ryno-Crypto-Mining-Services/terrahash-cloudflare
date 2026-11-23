/**
 * Shared Layer B session idempotency key (AppSec L6 / ADR).
 *
 * Format: payer|idem|kind|slug|price
 */

import type { PaidRouteKind } from "./paid-routes";

export function buildSessionIdempotencyKey(
  idempotencyKey: string,
  payer: string,
  kind: PaidRouteKind,
  slug: string,
  price: string,
): string {
  return `${payer.trim().toLowerCase()}|${idempotencyKey.trim()}|${kind}|${slug}|${price.trim()}`;
}
