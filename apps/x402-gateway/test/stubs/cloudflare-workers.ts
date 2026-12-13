/**
 * Node/unit-test stand-in for `cloudflare:workers`.
 * Miniflare worker tests use the real runtime module (no alias there).
 */
export class DurableObject {
  protected ctx: unknown;
  protected env: unknown;

  constructor(ctx: unknown, env: unknown = {}) {
    this.ctx = ctx;
    this.env = env;
  }
}
