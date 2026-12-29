#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { discoverProofFiles, parsePrBodyFile, readProofFile } from "./parse.js";
import type { ProofBlock } from "./types.js";
import { checkProofBlock } from "./verify.js";

interface CliOptions {
  github: boolean;
  network: boolean;
  allowExec: boolean;
}

function usage(): string {
  return `proof-gate

Usage:
  proof-gate check <file-or-directory>... [options]
  proof-gate check-pr <pr-body-file> [options]
  proof-gate --version

Options:
  --github      ask GitHub about PR, commit and Actions links
  --network     the same, and call the live addresses given as evidence
  --allow-exec  run commands given as evidence

Examples:
  proof-gate check examples/toy-service/tasks
  proof-gate check-pr examples/toy-service/pr-body.md
`;
}

class UsageError extends Error {}

function version(): string {
  const manifest = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  return manifest.version;
}

function parseFlags(args: string[]): { positional: string[]; options: CliOptions } {
  const positional: string[] = [];
  const options: CliOptions = { github: false, network: false, allowExec: false };
  for (const arg of args) {
    if (arg === "--github") options.github = true;
    else if (arg === "--network") options.network = true;
    else if (arg === "--allow-exec") options.allowExec = true;
    else if (arg.startsWith("-")) throw new UsageError(`unknown option ${arg}`);
    else positional.push(arg);
  }
  return { positional, options };
}

/** Ids and links can come from a PR body. A line break in one could fake a PASS line. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ");
}

const UNFINISHED = new Set(["todo", "open", "pending", "in_progress"]);

/** A task that says it isn't finished and claims nothing. Any other status still needs proof, so a typo can't skip the check. */
function isUnfinished({ status, proof_state, proof }: ProofBlock): boolean {
  const state = String(status ?? "").trim().toLowerCase().replace(/[- ]/g, "_");
  return UNFINISHED.has(state) && (!proof_state || proof_state === "none") && !proof;
}

async function report(block: ProofBlock, filePath: string, options: CliOptions & { rootDir?: string }): Promise<boolean> {
  const result = await checkProofBlock(block, { filePath, ...options });
  if (result.ok) console.log(oneLine(`PASS ${result.id} [${result.className}/${result.depth}]: ${result.message}`));
  else console.error(oneLine(`FAIL ${result.id}: ${result.message}`));
  return result.ok;
}

async function runCheck(targets: string[], options: CliOptions): Promise<number> {
  let failed = 0;
  for (const file of targets.flatMap(discoverProofFiles)) {
    let block: ProofBlock;
    try {
      block = readProofFile(file);
    } catch (error) {
      failed += 1;
      console.error(oneLine(`FAIL ${file}: ${error instanceof Error ? error.message : String(error)}`));
      continue;
    }
    if (isUnfinished(block)) console.log(oneLine(`SKIP ${block.id ?? file}: status is ${block.status}`));
    else if (!(await report(block, file, options))) failed += 1;
  }
  return failed === 0 ? 0 : 1;
}

async function runCheckPr(file: string, options: CliOptions): Promise<number> {
  const filePath = path.resolve(file);
  const inCheckout = filePath.startsWith(process.cwd() + path.sep);
  const rootDir = inCheckout ? process.cwd() : path.dirname(filePath);
  let failed = 0;
  for (const block of parsePrBodyFile(filePath)) {
    if (!(await report(block, filePath, { ...options, rootDir }))) failed += 1;
  }
  return failed === 0 ? 0 : 1;
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  const command = argv[0];
  try {
    if (!command || argv.includes("--help") || argv.includes("-h")) {
      console.log(usage());
      return 0;
    }
    if (command === "--version" || command === "-v") {
      console.log(version());
      return 0;
    }
    const { positional, options } = parseFlags(argv.slice(1));
    if (command === "check") {
      if (positional.length === 0) throw new UsageError("check requires a file or directory");
      return await runCheck(positional, options);
    }
    if (command === "check-pr") {
      if (positional.length !== 1) throw new UsageError("check-pr requires one PR body file");
      return await runCheckPr(positional[0]!, options);
    }
    console.error(usage());
    return 2;
  } catch (error) {
    console.error(`proof-gate: ${error instanceof Error ? error.message : String(error)}`);
    return error instanceof UsageError ? 2 : 1;
  }
}

main().then((code) => {
  process.exitCode = code;
});
