import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { parseDocument } from "yaml";

const root = resolve(new URL("..", import.meta.url).pathname);
const lock = JSON.parse(
  await readFile(resolve(root, "third-party/skills.lock.json"), "utf8"),
);
const sourceCommitFile = "third-party/cloudflare-skills.commit";
if (lock.source_commit_file !== sourceCommitFile) {
  throw new Error("The upstream source commit must remain pinned.");
}
const sourceCommit = (
  await readFile(resolve(root, sourceCommitFile), "utf8")
).trim();
if (!/^[0-9a-f]{40}$/i.test(sourceCommit)) {
  throw new Error("The upstream source commit must be a full Git SHA.");
}

// The upstream git object identifiers live in their own per-skill files. A git
// object id is a 40-character hex string, and the legacy Cloudflare API token
// detector flags any 40-character token that follows the word "cloudflare"
// within 40 characters. The skill name and source path both contain that
// word, so the identifiers are kept in files whose content never does.
const upstreamIdentifierFields = [
  "source_commit",
  "source_tree_sha",
  "source_skill_blob_sha",
  "supporting_source_blob_sha",
  "supporting_source_blob_shas",
];
for (const skill of lock.skills) {
  for (const field of upstreamIdentifierFields) {
    if (field in skill) {
      throw new Error(
        `Upstream identifiers must not be inline in the manifest: ${skill.name}.${field}`,
      );
    }
  }
  if (!skill.upstream_provenance_file) {
    throw new Error(`Missing upstream provenance file: ${skill.name}`);
  }
  const provenancePath = resolve(root, skill.upstream_provenance_file);
  const provenance = JSON.parse(await readFile(provenancePath, "utf8"));
  if (!/^[0-9a-f]{40}$/i.test(provenance.source_commit ?? "")) {
    throw new Error(
      `The upstream source commit must be a full Git SHA: ${skill.name}`,
    );
  }
  if (!/^[0-9a-f]{40}$/i.test(provenance.source_tree_sha ?? "")) {
    throw new Error(
      `The upstream tree SHA must be a full Git SHA: ${skill.name}`,
    );
  }
  if (!/^[0-9a-f]{40}$/i.test(provenance.source_skill_blob_sha ?? "")) {
    throw new Error(
      `The upstream skill blob SHA must be a full Git SHA: ${skill.name}`,
    );
  }
  const supporting = provenance.supporting_source_blob_shas ?? [];
  if (!Array.isArray(supporting) || supporting.length === 0) {
    throw new Error(`Missing upstream supporting blob SHAs: ${skill.name}`);
  }
  for (const blobSha of supporting) {
    if (!/^[0-9a-f]{40}$/i.test(blobSha)) {
      throw new Error(
        `The upstream supporting blob SHA must be a full Git SHA: ${skill.name}`,
      );
    }
  }
}
const files = new Map();

async function collect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) await collect(path);
    else if (entry.isFile()) files.set(path.slice(root.length + 1), path);
    else throw new Error(`Unsupported skill resource: ${path}`);
  }
}

const skillRoot = resolve(root, ".agents/skills");
await collect(skillRoot);
const skillFiles = [...files.keys()].filter((path) =>
  path.endsWith("/SKILL.md"),
);
const names = new Set();
if (skillFiles.length !== lock.skills.length) {
  throw new Error("Installed skills do not match the reviewed lock manifest.");
}

for (const skillPath of skillFiles) {
  const contents = await readFile(resolve(root, skillPath), "utf8");
  const frontmatter = contents.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (!frontmatter) throw new Error(`Missing YAML frontmatter: ${skillPath}`);
  const document = parseDocument(frontmatter[1]);
  const metadata = document.toJS({ schema: "core" });
  const name = metadata?.name;
  const description = metadata?.description;
  const manifestEntry = lock.skills.find((skill) => skill.name === name);
  if (
    document.errors.length ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name ?? "") ||
    typeof description !== "string" ||
    !description.trim() ||
    names.has(name)
  ) {
    throw new Error(`Invalid or duplicate skill metadata: ${skillPath}`);
  }
  names.add(name);
  if (
    !manifestEntry ||
    skillPath !== `${manifestEntry.installed_path}/SKILL.md`
  ) {
    throw new Error(`Skill is not present in the provenance manifest: ${name}`);
  }
}

for (const [path, fullPath] of files) {
  const contents = await readFile(fullPath, "utf8");
  if (!path.endsWith(".md")) continue;
  for (const [, target] of contents.matchAll(/\]\(([^)]+)\)/g)) {
    if (/^(?:https?:|mailto:|#)/i.test(target)) continue;
    const relative = target.split("#", 1)[0];
    const targetPath = resolve(fullPath, "..", relative);
    if (
      !relative ||
      !(await stat(targetPath).then(
        () => true,
        () => false,
      ))
    ) {
      throw new Error(`Broken local link in ${path}: ${target}`);
    }
  }
}

// The repository secret scan runs the legacy Cloudflare API token detector.
// That detector matches any 40-character token that follows the word
// "cloudflare" within 40 characters, provided the token contains a digit. A
// git object id has exactly that shape, so a vendored file, the manifest, or
// an upstream provenance record must never place one next to that word. The
// detector is not disabled; content is kept clear of its matching shape.
const credentialFalsePositive =
  /cloudflare[\s\S]{0,40}?\b([A-Za-z0-9_-]{40})\b/gi;
const scannedForCredentials = [
  ...files.keys(),
  "third-party/cloudflare-skills.commit",
  "third-party/skills.lock.json",
  "third-party/skills-evaluation.md",
  "third-party/notices/cloudflare-skills-APACHE-2.0.txt",
  ...lock.skills.map((skill) => skill.upstream_provenance_file).filter(Boolean),
];
for (const path of scannedForCredentials) {
  const contents = await readFile(resolve(root, path), "utf8");
  for (const match of contents.matchAll(credentialFalsePositive)) {
    if (!/[0-9]/.test(match[1])) continue;
    throw new Error(
      `Content would trip the secret scanner's credential detector: ${path}`,
    );
  }
}

for (const [path, expected] of Object.entries(lock.file_sha256)) {
  const fullPath = resolve(root, path);
  const actual = createHash("sha256")
    .update(await readFile(fullPath))
    .digest("hex");
  if (actual !== expected) throw new Error(`Skill hash mismatch: ${path}`);
}

for (const path of files.keys()) {
  if (!(path in lock.file_sha256))
    throw new Error(`Unrecorded skill resource: ${path}`);
}

console.log(
  `Validated ${skillFiles.length} vendored skill(s) and their integrity hashes.`,
);
