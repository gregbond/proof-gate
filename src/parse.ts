import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import type { ProofBlock } from "./types.js";

const PROOF_EXTENSIONS = new Set([".json", ".yaml", ".yml"]);

export function loadStructuredText(raw: string, source: string): ProofBlock {
  const ext = path.extname(source).toLowerCase();
  const parsed = ext === ".json" ? JSON.parse(raw) : yaml.load(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${source} did not parse to an object`);
  }
  return parsed as ProofBlock;
}

export function readProofFile(filePath: string): ProofBlock {
  return loadStructuredText(fs.readFileSync(filePath, "utf8"), filePath);
}

export function discoverProofFiles(target: string): string[] {
  const stat = fs.statSync(target);
  if (stat.isFile()) return [target];
  if (!stat.isDirectory()) throw new Error(`${target} is neither a file nor a directory`);
  const files = fs
    .readdirSync(target)
    .filter((entry) => PROOF_EXTENSIONS.has(path.extname(entry).toLowerCase()))
    .map((entry) => path.join(target, entry))
    .sort();
  // Checking nothing must not look like a pass.
  if (files.length === 0) throw new Error(`no .yml, .yaml or .json files in ${target} (subfolders aren't searched)`);
  return files;
}

/** Every visible fenced Proof: block in the body, in order. One inside an HTML comment or another code block doesn't count. */
export function parsePrBodyFile(filePath: string): ProofBlock[] {
  const blocks: string[] = [];
  const unreadable = new Error(`${filePath} has a Proof: block that can't be read. Close its fence and use yaml or json`);
  let previous = "";
  let inComment = false;
  let fence: { mark: string; isProof: boolean; lines: string[] } | undefined;
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    if (inComment) {
      inComment = !line.includes("-->");
      continue;
    }
    if (fence) {
      // A fence ends at a line holding only the same mark, at least as long.
      const text = line.trim();
      if (!text.startsWith(fence.mark) || text.replaceAll(fence.mark[0]!, "")) {
        fence.lines.push(line);
        continue;
      }
      if (fence.isProof) blocks.push(fence.lines.join("\n"));
      fence = undefined;
      continue;
    }
    const visible = line.replace(/<!--.*?-->/g, "");
    inComment = /^ {0,3}<!--/.test(visible);
    const opened = /^\s*(`{3,}(?=[^`]*$)|~{3,})(.*)$/.exec(visible);
    if (opened) {
      const isProof = /Proof[*_]*:[*_]*$/i.test(previous);
      if (isProof && !/^(yaml|yml|json)?$/i.test(opened[2]!.trim())) throw unreadable;
      fence = { mark: opened[1]!, isProof, lines: [] };
      previous = "";
    } else if (!inComment && visible.trim()) previous = visible.trim();
  }
  if (fence?.isProof) throw unreadable;
  if (blocks.length === 0) throw new Error(`${filePath} does not contain a fenced Proof: block`);
  return blocks.map((block) => loadStructuredText(block, filePath.endsWith(".json") ? filePath : `${filePath}.yaml`));
}
