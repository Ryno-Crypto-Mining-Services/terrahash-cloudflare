import { readdir, readFile } from "node:fs/promises";
import { parseDocument } from "yaml";

const instructionsDirectory = new URL(
  "../.github/instructions/",
  import.meta.url,
);
const promptsDirectory = new URL("../.github/prompts/", import.meta.url);
const agentUrl = new URL(
  "../.github/agents/cloudflare-platform.agent.md",
  import.meta.url,
);
const instructionFiles = (await readdir(instructionsDirectory)).filter((file) =>
  file.endsWith(".instructions.md"),
);
const promptFiles = (await readdir(promptsDirectory)).filter((file) =>
  file.endsWith(".prompt.md"),
);

if (instructionFiles.length < 3 || promptFiles.length < 3) {
  throw new Error(
    "Expected path-specific instructions and reusable prompt files are missing.",
  );
}

for (const file of instructionFiles) {
  const contents = await readFile(new URL(file, instructionsDirectory), "utf8");
  const frontmatter = contents.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (!frontmatter) throw new Error(`Missing instruction frontmatter: ${file}`);
  const document = parseDocument(frontmatter[1]);
  const metadata = document.toJS({ schema: "core" });
  if (
    document.errors.length ||
    typeof metadata?.applyTo !== "string" ||
    !metadata.applyTo
  ) {
    throw new Error(`Invalid applyTo metadata: ${file}`);
  }
}

for (const file of promptFiles) {
  const contents = await readFile(new URL(file, promptsDirectory), "utf8");
  if (!contents.startsWith("# ") || contents.startsWith("---")) {
    throw new Error(
      `Prompt file must be plain Markdown without frontmatter: ${file}`,
    );
  }
}

const agentContents = await readFile(agentUrl, "utf8");
const agentFrontmatter = agentContents.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
if (!agentFrontmatter) throw new Error("Missing custom agent frontmatter.");
const agentDocument = parseDocument(agentFrontmatter[1]);
const agentMetadata = agentDocument.toJS({ schema: "core" });
const supportedTools = new Set(["read", "search", "edit", "execute"]);
if (
  agentDocument.errors.length ||
  !agentMetadata?.description ||
  !Array.isArray(agentMetadata.tools) ||
  agentMetadata.tools.some((tool) => !supportedTools.has(tool))
) {
  throw new Error("Custom agent metadata or tool aliases are invalid.");
}
for (const requiredText of ["AGENTS.md", "default-deny", "explicit approval"]) {
  if (!agentContents.includes(requiredText)) {
    throw new Error(
      `Custom agent is missing required guidance: ${requiredText}`,
    );
  }
}

for (const file of ["AGENTS.md", ".github/copilot-instructions.md"]) {
  await readFile(new URL(`../${file}`, import.meta.url), "utf8");
}

console.log(
  `Validated ${instructionFiles.length} path instruction(s), ${promptFiles.length} prompt(s), and the custom agent.`,
);
