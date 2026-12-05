/**
 * Node-side hop log for Miniflare REGISTRY_GATEWAY serviceBindings handlers.
 * Shared between vitest.config (handler closes over this) and tests that read
 * hops via the TA345_BINDING_HOPS Fetcher after waitOnExecutionContext.
 */

const hops: string[] = [];

export function clearTa345BindingHops(): void {
  hops.length = 0;
}

export function recordTa345BindingHop(hop: string): void {
  hops.push(hop);
}

export function snapshotTa345BindingHops(): string[] {
  return [...hops];
}

export async function handleTa345BindingHopsRequest(
  request: Request,
): Promise<Response> {
  if (request.method.toUpperCase() === "DELETE") {
    clearTa345BindingHops();
    return new Response(null, { status: 204 });
  }
  return Response.json(snapshotTa345BindingHops());
}

export async function handleTa345RegistryGatewayRequest(
  request: Request,
): Promise<Response> {
  const mcpMethod = request.headers.get("Mcp-Method") ?? "";
  if (request.method.toUpperCase() === "DELETE") {
    recordTa345BindingHop("registry-delete");
    return new Response(null, { status: 200 });
  }
  if (mcpMethod === "initialize") {
    recordTa345BindingHop("registry-initialize");
    return Response.json(
      {
        jsonrpc: "2.0",
        id: "x402-mcp-init",
        result: { ok: true },
      },
      {
        status: 200,
        headers: { "mcp-session-id": "test-mcp-session" },
      },
    );
  }
  if (mcpMethod === "notifications/initialized") {
    recordTa345BindingHop("registry-initialized");
    return new Response(null, { status: 202 });
  }
  recordTa345BindingHop("registry-tools-call");
  return Response.json(
    { jsonrpc: "2.0", id: 1, result: { ok: true } },
    { status: 200 },
  );
}
