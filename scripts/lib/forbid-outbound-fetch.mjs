/**
 * Flag every `fetch(` call site except the Workers handler definition
 * `async fetch(`. Catches bypasses like `return fetch(request)` that a
 * narrower regex (await-only / string-literal-only) would miss.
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
    const before = source.slice(Math.max(0, index - 32), index);
    if (/\basync\s+$/.test(before)) {
      continue;
    }
    findings.push({
      index,
      snippet: source.slice(index, Math.min(source.length, index + 48)).trim(),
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
