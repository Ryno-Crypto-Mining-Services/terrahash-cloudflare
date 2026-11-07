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
