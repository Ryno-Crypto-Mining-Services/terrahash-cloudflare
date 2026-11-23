/**
 * Load and validate the checked-in price table.
 * Invalid table fails closed (empty enabled set).
 */

import paidRoutesJson from "../config/paid-routes.json";
import { validatePaidRoutes, type PaidRouteRow } from "./paid-routes";

const validated = validatePaidRoutes(paidRoutesJson);

export const PAID_ROUTE_ROWS: readonly PaidRouteRow[] = validated.ok
  ? validated.rows
  : [];

export const PAID_ROUTES_VALIDATION_ERRORS: readonly string[] = validated.ok
  ? []
  : validated.errors;
