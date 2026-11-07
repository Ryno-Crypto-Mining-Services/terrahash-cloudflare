import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";

const sourceSha = process.argv[2];
if (!/^[0-9a-f]{40}$/i.test(sourceSha ?? "")) {
  throw new Error(
    "Usage: npm run skills:update:stage -- <full-40-character-cloudflare-skills-commit>",
  );
}

const root = resolve(new URL("..", import.meta.url).pathname);
const lock = JSON.parse(
  await readFile(resolve(root, "third-party/skills.lock.json"), "utf8"),
);
const stageRoot = resolve(root, ".skills-review", sourceSha);
const treeUrl = `https://api.github.com/repos/cloudflare/skills/git/trees/${sourceSha}?recursive=1`;
const treeResponse = await fetch(treeUrl, {
  headers: { Accept: "application/vnd.github+json" },
  signal: AbortSignal.timeout(30_000),
});
if (!treeResponse.ok)
  throw new Error(
    `Pinned upstream tree unavailable: HTTP ${treeResponse.status}`,
  );
const tree = await treeResponse.json();
const prefixes = lock.skills.map((skill) => `${skill.source_path}/`);
const selected = tree.tree.filter(
  (item) =>
    item.type === "blob" &&
    (prefixes.some((prefix) => item.path.startsWith(prefix)) ||
      item.path === "LICENSE"),
);
if (
  !selected.some((item) => item.path === "LICENSE") ||
  lock.skills.some(
    (skill) =>
      !selected.some((item) => item.path === `${skill.source_path}/SKILL.md`),
  )
) {
  throw new Error(
    "The pinned source tree is missing a required skill or license.",
  );
}

for (const item of selected) {
  if (item.mode === "120000") {
    throw new Error(
      `Symlinks are not accepted in vendored skills: ${item.path}`,
    );
  }
  const destination = resolve(stageRoot, item.path);
  if (!destination.startsWith(`${stageRoot}${sep}`)) {
    throw new Error(`Unsafe upstream path: ${item.path}`);
  }
  const response = await fetch(
    `https://raw.githubusercontent.com/cloudflare/skills/${sourceSha}/${item.path}`,
    { signal: AbortSignal.timeout(30_000) },
  );
  if (!response.ok)
    throw new Error(`Could not retrieve ${item.path}: HTTP ${response.status}`);
  const contents = Buffer.from(await response.arrayBuffer());
  if (contents.length > 1_000_000)
    throw new Error(`Review file is unexpectedly large: ${item.path}`);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, contents, { flag: "wx" });
}

console.log(
  `Staged ${selected.length} pinned upstream file(s) in ${stageRoot}.`,
);
console.log(
  "Downloads are inert and are not installed or activated. Review scripts/assets before adoption.",
);

for (const item of selected) {
  const owningSkill = lock.skills.find((skill) =>
    item.path.startsWith(`${skill.source_path}/`),
  );
  const installedPath = owningSkill
    ? resolve(
        root,
        owningSkill.installed_path,
        item.path.slice(owningSkill.source_path.length + 1),
      )
    : resolve(root, lock.license_notice_path);
  const candidatePath = resolve(stageRoot, item.path);
  const originalPath = await stat(installedPath).then(
    () => installedPath,
    () => "/dev/null",
  );
  const diff = spawnSync(
    "git",
    ["diff", "--no-index", "--no-ext-diff", "--", originalPath, candidatePath],
    {
      encoding: "utf8",
    },
  );
  if (diff.stdout) process.stdout.write(diff.stdout);
  if (diff.error) throw diff.error;
  if (diff.status !== 0 && diff.status !== 1) {
    throw new Error(diff.stderr || `Could not diff ${item.path}`);
  }
}
