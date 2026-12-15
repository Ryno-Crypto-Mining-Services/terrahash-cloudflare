/**
 * Validate tools/call arguments against the synced btc-insights schema
 * before a 402, payment, or session reservation.
 *
 * Uses @cfworker/json-schema (draft 7, no codegen). Invalid arguments
 * return JSON-RPC -32602. Absent and null arguments are normalized to {}
 * before schema validation so they fail the same way as an empty object.
 * Non-object arguments are rejected here. Empty or unparseable bodies are
 * not this module's concern.
 */

import { Validator, type Schema } from "@cfworker/json-schema";

import {
  BTC_INSIGHTS_TOOLS,
  btcInsightsToolByName,
  type BtcInsightsTool,
} from "./btc-insights-tools";

export type ToolArgumentFailure = {
  fields: string[];
  message: string;
};

const validators = new Map<string, Validator>(
  BTC_INSIGHTS_TOOLS.map((tool) => [
    tool.name,
    new Validator(tool.inputSchema as Schema, "7", false),
  ]),
);

export function toolTakesNoArguments(tool: BtcInsightsTool): boolean {
  const properties = tool.inputSchema.properties;
  if (
    !properties ||
    typeof properties !== "object" ||
    Array.isArray(properties)
  ) {
    return true;
  }
  return Object.keys(properties).length === 0;
}

export function validateBtcInsightsArguments(
  toolName: string,
  argumentsValue: unknown,
): ToolArgumentFailure | null {
  const tool = btcInsightsToolByName(toolName);
  if (!tool) {
    return {
      fields: ["name"],
      message: `Unknown tool ${toolName}`,
    };
  }
  const validator = validators.get(toolName);
  if (!validator) {
    return {
      fields: ["name"],
      message: `Unknown tool ${toolName}`,
    };
  }
  if (argumentsValue === undefined || argumentsValue === null) {
    argumentsValue = {};
  }
  if (typeof argumentsValue !== "object" || Array.isArray(argumentsValue)) {
    return {
      fields: ["arguments"],
      message: "arguments must be an object",
    };
  }
  const instance = argumentsValue;
  const result = validator.validate(instance);
  if (result.valid) {
    return null;
  }
  const fields = fieldsFromErrors(result.errors);
  return {
    fields: fields.length > 0 ? fields : ["arguments"],
    message: "Invalid params",
  };
}

type SchemaError = {
  keyword: string;
  instanceLocation: string;
  error: string;
};

function fieldsFromErrors(errors: readonly SchemaError[]): string[] {
  const fields: string[] = [];
  for (const error of errors) {
    const fromPointer = pointerField(error.instanceLocation);
    if (fromPointer) {
      fields.push(fromPointer);
      continue;
    }
    const quoted = quotedField(error.error);
    if (quoted) {
      fields.push(quoted);
    }
  }
  return [...new Set(fields)];
}

function pointerField(pointer: string): string | null {
  if (!pointer.startsWith("#/") && !pointer.startsWith("/")) {
    return null;
  }
  const raw = pointer.startsWith("#/") ? pointer.slice(2) : pointer.slice(1);
  if (raw.length === 0) {
    return null;
  }
  const segment = raw.split("/")[0] ?? "";
  const decoded = segment.replaceAll("~1", "/").replaceAll("~0", "~");
  return decoded.length > 0 ? decoded : null;
}

function quotedField(message: string): string | null {
  const match = /["']([^"']+)["']/.exec(message);
  const field = match?.[1];
  return field && field.length > 0 ? field : null;
}

export function invalidParamsBody(
  id: unknown,
  failure: ToolArgumentFailure,
): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id: id ?? null,
    error: {
      code: -32602,
      message: failure.message,
      data: {
        fields: failure.fields,
        hint: "Call tools/list on this path for each tool input schema. Invalid arguments are rejected before payment.",
      },
    },
  };
}
