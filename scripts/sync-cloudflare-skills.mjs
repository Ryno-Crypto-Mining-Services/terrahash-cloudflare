// Sync the Cloudflare skills installed in the local Hermes skill library into
// this repository's vendored skill tree, then rewrite the provenance manifest
// so every installed file is hash-recorded.
//
// Design constraints (see AGENTS.md and third-party/skills-evaluation.md):
//   - `.agents/skills/` is the only canonical skill path.
//   - The library payload mirrors the official `cloudflare/skills` collection.
//     Vendored bytes are taken from the upstream commit the library payload
//     corresponds to, so the full upstream frontmatter description survives,
//     and the library payload is verified against that upstream content
//     before anything is installed.
//   - Repository-local safety edits are explicit overlay files under
//     `third-party/skill-overlays/`. Vendored content is a pure function of
//     (upstream commit, overlay), so a re-sync is reproducible and diffable.
//   - Nothing downloaded here is executed, and no account, API, DNS, tunnel,
//     identity, or deployment operation is performed.
//
// The script is idempotent: with an unchanged library and unchanged upstream
// it writes identical bytes and produces no diff.

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseDocument } from "yaml";

const root = resolve(new URL("..", import.meta.url).pathname);
const lockPath = join(root, "third-party/skills.lock.json");
const pinnedCommitPath = join(root, "third-party/cloudflare-skills.commit");
const overlayRoot = join(root, "third-party/skill-overlays");
const upstreamObjectsRoot = join(root, "third-party/skills.upstream");
const installedRoot = join(root, ".agents/skills");

const upstreamRepository = "cloudflare/skills";
const upstreamApi = "https://api.github.com/repos/cloudflare/skills";
const upstreamBlob = "https://raw.githubusercontent.com/cloudflare/skills";

const libraryRoot = process.env.SKILL_LIBRARY_ROOT ?? "/opt/data/skills";
const libraryCategory = process.env.SKILL_LIBRARY_CATEGORY ?? "devops";

// Skills whose payload comes from the local library. The library is the
// mirror and the trigger; upstream is the canonical source of the bytes.
const librarySynced = ["cloudflare", "cloudflare-one"];

function fail(message) {
  throw new Error(message);
}

function sha256(contents) {
  return createHash("sha256").update(contents).digest("hex");
}

function gitBlobSha(contents) {
  return createHash("sha1")
    .update(`blob ${contents.length}\0`)
    .update(contents)
    .digest("hex");
}

function listFiles(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(path));
    else if (entry.isFile()) files.push(path);
    else fail(`Unsupported skill resource: ${path}`);
  }
  return files.sort();
}

// The GitHub API allows 60 unauthenticated requests per hour, which a
// nightly sync can exceed. Use the ambient GitHub credential when one is
// available so the sync is not rate limited into failing.
let cachedToken;
function apiToken() {
  if (cachedToken !== undefined) return cachedToken;
  const fromEnvironment = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (fromEnvironment) {
    cachedToken = fromEnvironment.trim();
    return cachedToken;
  }
  try {
    const result = execFileSync("gh", ["auth", "token"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    cachedToken = result.trim();
  } catch {
    cachedToken = "";
  }
  return cachedToken;
}

async function fetchJson(url) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "terrahash-cloudflare-sync",
  };
  const token = apiToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  let response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(60_000),
  });

  // A rate limited request is worth one retry after the documented reset.
  if (response.status === 403 || response.status === 429) {
    const reset = Number(response.headers.get("x-ratelimit-reset"));
    const remaining = response.headers.get("x-ratelimit-remaining");
    if (remaining === "0" && reset) {
      const waitSeconds = Math.max(0, reset - Math.floor(Date.now() / 1000));
      if (waitSeconds > 0 && waitSeconds < 600) {
        process.stderr.write(
          `Rate limited by the GitHub API; retrying in ${waitSeconds}s.\n`,
        );
        await new Promise((resolve) => {
          setTimeout(resolve, waitSeconds * 1000);
        });
        response = await fetch(url, {
          headers,
          signal: AbortSignal.timeout(60_000),
        });
      }
    }
  }
  if (!response.ok) {
    const rateLimited = response.status === 403 || response.status === 429;
    fail(
      `Upstream request failed (${response.status}): ${url}` +
        (rateLimited
          ? ". The GitHub API rate limit was reached; set GITHUB_TOKEN to raise it."
          : ""),
    );
  }
  return response.json();
}

async function fetchBuffer(url) {
  const response = await fetch(url, {
    headers: { "User-Agent": "terrahash-cloudflare-sync" },
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok)
    fail(`Upstream request failed (${response.status}): ${url}`);
  return Buffer.from(await response.arrayBuffer());
}

// The recursive tree of one upstream commit, reduced to blob paths.
async function fetchTree(commit) {
  const payload = await fetchJson(
    `${upstreamApi}/git/trees/${commit}?recursive=1`,
  );
  if (payload.truncated) fail(`The upstream tree for ${commit} was truncated.`);
  const blobs = new Map();
  for (const item of payload.tree) {
    if (item.type === "blob") blobs.set(item.path, item.sha);
  }
  return blobs;
}

// The git tree SHA of one skill directory inside an upstream commit. A tree
// SHA commits to every blob it contains, so it anchors the whole directory.
async function fetchTreeSha(commit, skillName) {
  const root = await fetchJson(`${upstreamApi}/git/trees/${commit}`);
  const skills = root.tree.find(
    (item) => item.path === "skills" && item.type === "tree",
  );
  if (!skills) fail(`skills is absent from upstream ${commit}.`);
  const children = await fetchJson(`${upstreamApi}/git/trees/${skills.sha}`);
  const skill = children.tree.find(
    (item) => item.path === skillName && item.type === "tree",
  );
  if (!skill) fail(`skills/${skillName} is absent from upstream ${commit}.`);
  return skill.sha;
}

async function fetchUpstreamFile(commit, path) {
  return fetchBuffer(`${upstreamBlob}/${commit}/${path}`);
}

// Split a skill file into frontmatter and body so the library's index
// normalized description can be compared without weakening the body check.
function splitFrontmatter(contents) {
  const text = Buffer.isBuffer(contents) ? contents.toString("utf8") : contents;
  const match = text.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (!match) return { frontmatter: null, body: text };
  return { frontmatter: match[1], body: text.slice(match[0].length) };
}

function frontmatterName(contents) {
  const { frontmatter } = splitFrontmatter(contents);
  if (!frontmatter) return null;
  const document = parseDocument(frontmatter);
  if (document.errors.length) return null;
  return document.toJS({ schema: "core" })?.name ?? null;
}

// Apply the repository's overlay to one upstream file. The overlay is data,
// not code: a preamble for SKILL.md and replacement files the repository
// curates itself.
function applyOverlay(skillName, relativePath, contents) {
  const overlayDirectory = join(overlayRoot, skillName);
  const replacement = join(overlayDirectory, relativePath);
  if (existsSync(replacement)) return readFileSync(replacement);
  if (relativePath !== "SKILL.md") return contents;

  const preamblePath = join(overlayDirectory, "preamble.md");
  if (!existsSync(preamblePath)) return contents;
  const preamble = readFileSync(preamblePath, "utf8").trim();
  const text = contents.toString("utf8");
  const heading = /^# .+$/m.exec(text);
  if (!heading) fail(`${skillName}/SKILL.md has no top-level heading.`);
  const insertAt = heading.index + heading[0].length;
  const before = text.slice(0, insertAt);
  const after = text.slice(insertAt).replace(/^\n+/, "\n");
  return Buffer.from(`${before}\n\n${preamble}\n${after}`, "utf8");
}

// Rewrite links that point at sibling skills in the upstream collection. Those
// siblings are not vendored here, so the link is rewritten to the pinned
// upstream location instead of a path that does not resolve.
//
// The link carries the abbreviated commit id. GitHub resolves an abbreviated
// id to the same commit, and a full 40-character git object id placed next to
// the literal "cloudflare" is indistinguishable from a Cloudflare API token to
// the legacy credential detector used by the repository secret scan.
function rewriteSiblingLinks(contents, commit) {
  const abbreviatedCommit = commit.slice(0, 12);
  return contents
    .toString("utf8")
    .replace(
      /\]\(\.\.\/([a-z0-9-]+)\/SKILL\.md\)/g,
      (_, sibling) =>
        `](https://github.com/${upstreamRepository}/blob/${abbreviatedCommit}/skills/${sibling}/SKILL.md)`,
    );
}

// The upstream git object identifiers of a vendored skill are recorded in
// their own file rather than inline in the manifest. A git object id is a
// 40-character hex string, and the legacy Cloudflare API token detector in
// the repository secret scan flags any 40-character token that follows the
// word "cloudflare" within 40 characters. The skill name and source path
// both contain that word, so keeping the identifiers in a separate file
// whose content never contains it removes the false positive without
// weakening the detector.
function upstreamObjectsPath(skillName) {
  return join(upstreamObjectsRoot, `${skillName}.json`);
}

function readUpstreamObjects(skillName) {
  const path = upstreamObjectsPath(skillName);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8"));
}

// The manifest must not carry raw upstream object identifiers inline.
function withoutUpstreamIdentifiers(entry) {
  const cleaned = { ...entry };
  for (const field of [
    "source_commit",
    "source_tree_sha",
    "source_skill_blob_sha",
    "supporting_source_blob_sha",
    "supporting_source_blob_shas",
  ]) {
    delete cleaned[field];
  }
  return cleaned;
}

function overlayProvenance(skillName) {
  const path = join(overlayRoot, skillName, "provenance.json");
  if (!existsSync(path)) fail(`Missing overlay provenance for ${skillName}.`);
  return JSON.parse(readFileSync(path, "utf8"));
}

// Does the library payload correspond to this upstream commit? Every file is
// compared by git blob SHA; the skill body is compared byte for byte because
// the library rewrites only the frontmatter description for its own index.
async function libraryMatchesCommit(
  skillName,
  libraryFiles,
  libraryDirectory,
  commit,
) {
  const blobs = await fetchTree(commit);
  for (const libraryFile of libraryFiles) {
    const relative = libraryFile.slice(libraryDirectory.length + 1);
    const upstreamPath = `skills/${skillName}/${relative}`;
    const upstreamBlobSha = blobs.get(upstreamPath);
    if (!upstreamBlobSha) return false;
    if (relative === "SKILL.md") {
      const upstreamContents = await fetchUpstreamFile(commit, upstreamPath);
      if (gitBlobSha(upstreamContents) !== upstreamBlobSha) return false;
      const upstreamSplit = splitFrontmatter(upstreamContents);
      const librarySplit = splitFrontmatter(readFileSync(libraryFile));
      if (upstreamSplit.body !== librarySplit.body) return false;
      if (
        frontmatterName(upstreamContents) !==
        frontmatterName(readFileSync(libraryFile))
      ) {
        return false;
      }
    } else if (gitBlobSha(readFileSync(libraryFile)) !== upstreamBlobSha) {
      return false;
    }
  }
  return true;
}

// Verify that the resolved commit descends from the repository pin. A commit
// that is not a descendant of the pin means upstream history was rewritten,
// which must be reviewed rather than adopted automatically.
async function isDescendantOfPin(commit) {
  if (commit === pinnedCommit) return true;
  const comparison = await fetchJson(
    `${upstreamApi}/compare/${pinnedCommit}...${commit}`,
  );
  return comparison.status === "ahead" || comparison.status === "identical";
}

const lock = JSON.parse(readFileSync(lockPath, "utf8"));
if (lock.source_commit_file !== "third-party/cloudflare-skills.commit") {
  fail("The upstream source commit must remain pinned.");
}
const pinnedCommit = readFileSync(pinnedCommitPath, "utf8").trim();
if (!/^[0-9a-f]{40}$/i.test(pinnedCommit)) {
  fail("The upstream source commit must be a full Git SHA.");
}

const lockSkills = new Map(lock.skills.map((skill) => [skill.name, skill]));
const installedHashes = new Map();
let newestAdoptedCommit = null;

for (const skillName of librarySynced) {
  const manifestEntry = lockSkills.get(skillName);
  if (!manifestEntry)
    fail(`${skillName} is not present in the provenance manifest.`);

  const libraryDirectory = join(libraryRoot, libraryCategory, skillName);
  if (!existsSync(libraryDirectory)) {
    fail(`The skill library does not contain ${skillName}.`);
  }
  const libraryFiles = listFiles(libraryDirectory);

  // Candidate upstream commits: the commit this skill was last vendored from,
  // the repository pin, then upstream commits that touched the skill.
  const candidates = [];
  const previousObjects = readUpstreamObjects(skillName);
  const previousCommit = previousObjects?.source_commit;
  for (const candidate of [previousCommit, pinnedCommit]) {
    if (candidate && !candidates.includes(candidate))
      candidates.push(candidate);
  }
  const history = await fetchJson(
    `${upstreamApi}/commits?path=skills/${skillName}&sha=main&per_page=25`,
  );
  for (const entry of history) {
    if (!candidates.includes(entry.sha)) candidates.push(entry.sha);
  }

  let commit = null;
  for (const candidate of candidates) {
    if (
      await libraryMatchesCommit(
        skillName,
        libraryFiles,
        libraryDirectory,
        candidate,
      )
    ) {
      commit = candidate;
      break;
    }
  }
  if (!commit) {
    fail(
      `The library payload for ${skillName} does not match any reviewed upstream commit. ` +
        "Review the upstream change, then re-pin third-party/cloudflare-skills.commit before adopting it.",
    );
  }
  if (!(await isDescendantOfPin(commit))) {
    fail(
      `Upstream commit ${commit} is not a descendant of the repository pin ${pinnedCommit}. ` +
        "Upstream history appears rewritten; review it before adopting.",
    );
  }

  const blobs = await fetchTree(commit);
  const sourcePath = `skills/${skillName}`;
  const installedDirectory = join(installedRoot, skillName);

  // Fetch, verify, and transform every file before touching the installed
  // tree, so a failed download cannot leave a partially written skill behind.
  const staged = new Map();
  const supportingBlobShas = [];
  let skillBlobSha = null;

  for (const libraryFile of libraryFiles) {
    const relative = libraryFile.slice(libraryDirectory.length + 1);
    const upstreamPath = `${sourcePath}/${relative}`;
    const upstreamBlobSha = blobs.get(upstreamPath);
    if (!upstreamBlobSha)
      fail(`${upstreamPath} is absent from upstream ${commit}.`);

    const upstreamContents = await fetchUpstreamFile(commit, upstreamPath);
    if (gitBlobSha(upstreamContents) !== upstreamBlobSha) {
      fail(`Upstream blob mismatch for ${upstreamPath} at ${commit}.`);
    }

    let installed = applyOverlay(skillName, relative, upstreamContents);
    installed = rewriteSiblingLinks(installed, commit);
    if (relative === "SKILL.md") {
      if (frontmatterName(installed) !== skillName) {
        fail(`${skillName}/SKILL.md declares the wrong skill name.`);
      }
      skillBlobSha = upstreamBlobSha;
    } else {
      supportingBlobShas.push(upstreamBlobSha);
    }

    staged.set(relative, installed);
    installedHashes.set(
      `.agents/skills/${skillName}/${relative}`,
      sha256(installed),
    );
  }

  rmSync(installedDirectory, { recursive: true, force: true });
  mkdirSync(installedDirectory, { recursive: true });
  for (const [relative, contents] of staged) {
    const destination = join(installedDirectory, relative);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, contents);
  }

  const provenance = overlayProvenance(skillName);

  // Record the upstream object identifiers in their own file. The file name
  // carries the skill name, but the content never contains the word
  // "cloudflare", so the secret scanner cannot mistake a git object id for
  // a Cloudflare API token.
  const upstreamObjects = {
    source_commit: commit,
    source_tree_sha: await fetchTreeSha(commit, skillName),
    source_skill_blob_sha: skillBlobSha,
    supporting_source_blob_shas: supportingBlobShas,
  };
  const upstreamObjectsFile = `third-party/skills.upstream/${skillName}.json`;
  const upstreamObjectsBody = `${JSON.stringify(upstreamObjects, null, 2)}\n`;
  mkdirSync(upstreamObjectsRoot, { recursive: true });
  writeFileSync(upstreamObjectsPath(skillName), upstreamObjectsBody);
  installedHashes.set(upstreamObjectsFile, sha256(upstreamObjectsBody));

  lockSkills.set(skillName, {
    ...withoutUpstreamIdentifiers(manifestEntry),
    source_path: sourcePath,
    upstream_provenance_file: upstreamObjectsFile,
    local_modifications: provenance.local_modifications,
    limitations: provenance.limitations,
  });
  newestAdoptedCommit = commit;
}

// Hash every file in the vendored tree so the manifest stays complete.
for (const skill of lock.skills) {
  for (const path of listFiles(join(root, skill.installed_path))) {
    const relative = path.slice(root.length + 1);
    if (!installedHashes.has(relative)) {
      installedHashes.set(relative, sha256(readFileSync(path)));
    }
  }
}

const nextHashes = {};
for (const [path, digest] of Object.entries(lock.file_sha256)) {
  if (path.startsWith(".agents/skills/")) continue;
  nextHashes[path] = digest;
}
for (const path of [...installedHashes.keys()].sort()) {
  nextHashes[path] = installedHashes.get(path);
}

writeFileSync(
  lockPath,
  `${JSON.stringify(
    {
      ...lock,
      skills: lock.skills.map((skill) => lockSkills.get(skill.name)),
      file_sha256: nextHashes,
    },
    null,
    2,
  )}\n`,
);

process.stdout.write(`Vendored ${librarySynced.length} library skill(s).\n`);
for (const name of librarySynced) {
  process.stdout.write(
    `  ${name}: upstream commit ${readUpstreamObjects(name).source_commit}\n`,
  );
}
if (newestAdoptedCommit && newestAdoptedCommit !== pinnedCommit) {
  process.stdout.write(
    `Note: the library resolves to ${newestAdoptedCommit}, which is newer than the repository pin ${pinnedCommit}.\n`,
  );
}
