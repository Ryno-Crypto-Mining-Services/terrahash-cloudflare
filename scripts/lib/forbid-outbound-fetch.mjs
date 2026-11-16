/**
 * Flag outbound `fetch(` call sites in Worker source.
 *
 * Allowed:
 * - Workers handler definition `async fetch(`
 * - Exact Hono entrypoint dispatch `app.fetch(`
 *
 * Everything else is forbidden, including `env.BINDING.fetch`, aliased
 * `g.fetch`, bare/global `fetch`, and best-effort `globalThis["fetch"]`.
 *
 * @param {string} source
 * @returns {{ index: number; snippet: string }[]}
 */
export function findOutboundFetchCalls(source) {
  const findings = [];
  const pattern = /\bfetch\s*\(/g;
  let match;
  while ((match = pattern.exec(source)) !== null) {
    const index = match.index;
    const before = source.slice(Math.max(0, index - 48), index);
    // Workers handler definition: `async fetch(`
    if (/\basync\s+$/.test(before)) {
      continue;
    }
    // Exact allowlist: Hono app dispatch only (`app.fetch(`)
    if (/(?:^|[^\w$])app\.\s*$/.test(before)) {
      continue;
    }
    findings.push({
      index,
      snippet: source.slice(index, Math.min(source.length, index + 48)).trim(),
    });
  }

  // Bracket / computed access bypasses `\bfetch\s*\(` (e.g. globalThis["fetch"]())
  const bracket = /\[["']fetch["']\]\s*\(/g;
  while ((match = bracket.exec(source)) !== null) {
    findings.push({
      index: match.index,
      snippet: source
        .slice(match.index, Math.min(source.length, match.index + 48))
        .trim(),
    });
  }

  return findings;
}

/**
 * @param {string} source
 * @param {string} [label]
 */
export function assertNoOutboundFetch(source, label = "source") {
  const findings = findOutboundFetchCalls(source);
  if (findings.length === 0) {
    return;
  }
  const detail = findings
    .map((f) => `  @${f.index}: ${JSON.stringify(f.snippet)}`)
    .join("\n");
  throw new Error(
    `${label} must not call fetch (no origin proxy / facilitator).\n${detail}`,
  );
}
