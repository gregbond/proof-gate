import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expectedClassesForState, minDepth, normalizeProofClass, normalizeProofState } from "./config.js";
import { lookUpGithub, lookUpIncluded, parseGithubLink } from "./github.js";
import { isCommit, isUrl, liveSha, markerSha } from "./live.js";
import type { CheckContext, EvidencePointer, ProofBlock, ProofCheckResult, VerifierResult } from "./types.js";
import type { ProofClass } from "./config.js";

function idFor(block: ProofBlock): string {
  return String(block.id ?? "").trim() || "unknown";
}

function reasonFor(block: ProofBlock): string {
  return String(block.reason || block.proof?.reason || "").trim();
}

function evidenceList(block: ProofBlock): EvidencePointer[] {
  const evidence = block.proof?.evidence;
  if (!evidence) return [];
  return (Array.isArray(evidence) ? evidence : [evidence]).filter(Boolean);
}

function evidenceValue(evidence: EvidencePointer): string {
  return evidence.value || evidence.path || evidence.url || evidence.command || evidence.query || "";
}

function isInside(root: string, filePath: string): boolean {
  const relative = path.relative(root, filePath);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative) && !relative.toLowerCase().split(path.sep).includes(".git");
}

/** The evidence file's path, or undefined when there's no such file. */
function evidenceFile(raw: string, { baseDir, rootDir }: CheckContext): string | undefined {
  const filePath = path.resolve(baseDir, raw);
  const refuse = () => new Error(`evidence has to be inside the checkout: ${raw}`);
  if (rootDir && !isInside(path.resolve(rootDir), filePath)) throw refuse();
  if (!fs.existsSync(filePath)) return undefined;
  if (rootDir && !isInside(fs.realpathSync(rootDir), fs.realpathSync(filePath))) throw refuse();
  return fs.statSync(filePath).isFile() ? filePath : undefined;
}

function pass(className: ProofClass, depth: "existence" | "shape" | "inspected" | "reran", message: string): VerifierResult {
  return { ok: true, className, depth, message };
}

function fail(className: ProofClass, message: string): VerifierResult {
  return { ok: false, className, message };
}

function readJsonFile(filePath: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    // The parser's own message quotes the file, and this output can be a public log.
    throw new Error(`${path.basename(filePath)} isn't valid JSON`);
  }
}

function firstObject(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return undefined;
}

function numeric(value: unknown): number | undefined {
  if (typeof value !== "number" && (typeof value !== "string" || value.trim() === "")) return undefined;
  return Number.isFinite(Number(value)) ? Number(value) : undefined;
}

function shaText(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

function runCommand(command: string, cwd: string): void {
  // Commands can come from a PR body, so they don't get the token used for lookups.
  const { GITHUB_TOKEN: _token, ...env } = process.env;
  execSync(command, { stdio: "pipe", cwd, env });
}

/** An expected number that isn't one has to fail, not turn into "nothing expected". */
function expectedNumber(value: unknown): number | undefined {
  const number = numeric(value);
  if (value !== undefined && number === undefined) throw new Error(`expected value isn't a number: ${value}`);
  return number;
}

function verifyLocal(evidence: EvidencePointer, block: ProofBlock, ctx: CheckContext): VerifierResult {
  const value = evidenceValue(evidence);
  if (!value) return fail("local", "local evidence needs a file path or command");
  if (evidence.type === "command" || evidence.command) {
    if (!ctx.allowExec) return fail("local", "local command evidence requires --allow-exec");
    runCommand(value, ctx.baseDir);
    return pass("local", "reran", `command exited 0: ${value}`);
  }
  const filePath = evidenceFile(value, ctx);
  if (!filePath) return fail("local", `file does not exist: ${value}`);
  return pass("local", "existence", `file exists: ${value}`);
}

async function verifyCi(evidence: EvidencePointer, block: ProofBlock, ctx: CheckContext): Promise<VerifierResult> {
  const value = evidenceValue(evidence);
  if (!parseGithubLink(value)) return fail("ci", "ci evidence must be a link to a GitHub PR, commit or Actions run");
  const state = normalizeProofState(block.proof_state) ?? "none";
  if (ctx.github || ctx.network) {
    const lookup = await lookUpGithub(value, state);
    return lookup.ok ? pass("ci", "inspected", lookup.message) : fail("ci", lookup.message);
  }
  if (state === "merged") return fail("ci", "merged requires --github, so GitHub can be asked whether it merged");
  return pass("ci", "shape", `looks like a GitHub link, not looked up without --github: ${value}`);
}

async function verifyDeploy(evidence: EvidencePointer, block: ProofBlock, ctx: CheckContext): Promise<VerifierResult> {
  const value = evidenceValue(evidence);
  if (!value) return fail("deploy", "deploy evidence needs a release.json path or the address of the site's version");
  const expectedSha = shaText(evidence.expected_sha || block.expected_sha);
  const { change, field } = evidence;
  if (!expectedSha && !change) return fail("deploy", "deploy evidence needs expected_sha or change");
  let actualSha: string;
  if (isUrl(value)) {
    if (!ctx.network) return fail("deploy", "asking a live site for its version requires --network");
    // A mistyped key would quietly check less than was asked.
    const unknown = Object.keys(evidence).filter((key) => !["type", "value", "url", "field", "change", "expected_sha"].includes(key));
    if (unknown.length > 0) return fail("deploy", `version evidence doesn't use ${unknown.join(", ")}`);
    actualSha = await liveSha(value, field);
  } else {
    // A file in the repo can say anything. Only the site knows what it's running.
    if (evidence.type === "version" || change) return fail("deploy", `version and change need the live site's address, not a file: ${value}`);
    const filePath = evidenceFile(value, ctx);
    if (!filePath) return fail("deploy", `release marker does not exist: ${value}`);
    actualSha = markerSha(readJsonFile(filePath), field);
  }
  if (!actualSha) return fail("deploy", `release marker has no ${field ?? "sha-like field"}: ${value}`);
  if (expectedSha && !isCommit(actualSha, expectedSha)) {
    // A live answer can be anything, and this output can be a public log.
    return fail("deploy", `release marker sha mismatch: expected ${expectedSha}, got ${/^[\w.+-]{1,64}$/.test(actualSha) ? actualSha : "something that isn't a version"}`);
  }
  if (!change) return pass("deploy", "inspected", `release marker sha matches ${expectedSha}`);
  const lookup = await lookUpIncluded(change, actualSha);
  return lookup.ok ? pass("deploy", "inspected", lookup.message) : fail("deploy", lookup.message);
}

async function verifyRuntime(evidence: EvidencePointer, block: ProofBlock, ctx: CheckContext): Promise<VerifierResult> {
  const value = evidenceValue(evidence);
  if (!value) return fail("runtime", "runtime evidence needs a URL or receipt file");
  const expectedStatus = expectedNumber(evidence.expected_status ?? block.expected_status) ?? 200;
  if (/^https?:\/\//i.test(value)) {
    if (!ctx.network) return fail("runtime", "runtime URL evidence requires --network or a saved receipt");
    const response = await fetch(value, { signal: AbortSignal.timeout(30_000) });
    if (response.status !== expectedStatus) return fail("runtime", `runtime GET expected ${expectedStatus}, got ${response.status}`);
    return pass("runtime", "reran", `GET ${value} returned ${response.status}`);
  }
  const filePath = evidenceFile(value, ctx);
  if (!filePath) return fail("runtime", `runtime receipt does not exist: ${value}`);
  const receipt = firstObject(readJsonFile(filePath));
  const status = numeric(receipt?.status_code ?? receipt?.status ?? receipt?.http_status);
  if (status === undefined) return fail("runtime", `runtime receipt has no status field: ${value}`);
  if (status !== expectedStatus) return fail("runtime", `runtime receipt expected ${expectedStatus}, got ${status}`);
  return pass("runtime", "inspected", `runtime receipt status ${status}`);
}

function verifyDb(evidence: EvidencePointer, block: ProofBlock, ctx: CheckContext): VerifierResult {
  const value = evidenceValue(evidence);
  if (!value) return fail("db", "db evidence needs a receipt file or command");
  if (evidence.type === "command" || evidence.command || evidence.query) {
    if (!ctx.allowExec) return fail("db", "db command/query evidence requires --allow-exec");
    runCommand(value, ctx.baseDir);
    return pass("db", "reran", "db command/query exited 0");
  }
  const filePath = evidenceFile(value, ctx);
  if (!filePath) return fail("db", `db receipt does not exist: ${value}`);
  const receipt = firstObject(readJsonFile(filePath));
  const actualCount = numeric(receipt?.count ?? receipt?.row_count ?? receipt?.rows);
  if (actualCount === undefined || !Number.isSafeInteger(actualCount) || actualCount < 0) {
    return fail("db", `db receipt has no usable count: ${value}`);
  }
  const expectedCount = expectedNumber(evidence.expected_count ?? block.expected_count);
  if (expectedCount !== undefined && actualCount !== expectedCount) {
    return fail("db", `db receipt expected count ${expectedCount}, got ${actualCount}`);
  }
  return pass("db", "inspected", expectedCount === undefined ? `db count ${actualCount}, nothing to compare it with` : `db count ${actualCount}`);
}

function verifyVisual(evidence: EvidencePointer, block: ProofBlock, ctx: CheckContext): VerifierResult {
  const value = evidenceValue(evidence);
  if (!value) return fail("visual", "visual evidence needs a screenshot path");
  const filePath = evidenceFile(value, ctx);
  if (!filePath) return fail("visual", `screenshot does not exist: ${value}`);
  const bytes = fs.readFileSync(filePath);
  const isPng = bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isGif = bytes.length >= 6 && bytes.subarray(0, 3).toString("ascii") === "GIF";
  if (!isPng && !isJpeg && !isGif) return fail("visual", `screenshot is not PNG/JPEG/GIF by magic bytes: ${value}`);
  return pass("visual", "inspected", `image magic bytes verified: ${value}`);
}

function verifyNoGo(evidence: EvidencePointer, block: ProofBlock, ctx: CheckContext): VerifierResult {
  if (!reasonFor(block)) return fail("no-go", "closed_no_go requires a reason");
  const value = evidenceValue(evidence);
  if (!value) return fail("no-go", "no-go evidence needs a pointer");
  if (/^https?:\/\//i.test(value)) return pass("no-go", "shape", `no-go URL shape accepted: ${value}`);
  const filePath = evidenceFile(value, ctx);
  if (!filePath) return fail("no-go", `no-go evidence file does not exist: ${value}`);
  if (fs.statSync(filePath).size === 0) return fail("no-go", `no-go evidence file is empty: ${value}`);
  return pass("no-go", "inspected", `no-go evidence file inspected: ${value}`);
}

async function verifyEvidence(className: ProofClass, evidence: EvidencePointer, block: ProofBlock, ctx: CheckContext): Promise<VerifierResult> {
  if ((evidence.type === "version" || evidence.change) && className !== "deploy") return fail(className, "version and change need proof.class: deploy");
  switch (className) {
    case "local":
      return verifyLocal(evidence, block, ctx);
    case "ci":
      return verifyCi(evidence, block, ctx);
    case "deploy":
      return verifyDeploy(evidence, block, ctx);
    case "runtime":
      return verifyRuntime(evidence, block, ctx);
    case "db":
      return verifyDb(evidence, block, ctx);
    case "visual":
      return verifyVisual(evidence, block, ctx);
    case "no-go":
      return verifyNoGo(evidence, block, ctx);
  }
}

export async function checkProofBlock(block: ProofBlock, options: { filePath?: string; rootDir?: string; github?: boolean; network?: boolean; allowExec?: boolean } = {}): Promise<ProofCheckResult> {
  const id = idFor(block);
  const status = String(block.status ?? "").trim().toLowerCase();
  const rawState = block.proof_state;
  const proofState = normalizeProofState(rawState);
  if (status === "done" && !proofState) {
    return { ok: false, id, message: `status=done requires a proof_state from local_only, pr_open, merged, deployed, runtime_proven, closed_no_go; got ${rawState ? String(rawState) : "missing"}` };
  }
  if (status === "done" && proofState === "none") {
    return { ok: false, id, message: "status=done requires proof_state to be non-none" };
  }
  if (!proofState || proofState === "none") {
    return { ok: false, id, message: "proof_state is required" };
  }
  const className = normalizeProofClass(block.proof?.class);
  if (!className) return { ok: false, id, message: `proof.class is required and must be one of: local, ci, deploy, runtime, db, visual, no-go` };
  const expected = expectedClassesForState(proofState);
  if (!expected.includes(className)) {
    return { ok: false, id, message: `proof_state=${proofState} cannot be justified by class=${className}; expected one of ${expected.join(", ")}` };
  }
  if (proofState === "closed_no_go" && !reasonFor(block)) {
    return { ok: false, id, message: "proof_state=closed_no_go requires a reason" };
  }
  const evidence = evidenceList(block);
  // One level up it would go unread, and an expected_sha there could pass without it.
  if ("change" in block || "change" in (block.proof ?? {})) return { ok: false, id, message: "change goes inside proof.evidence" };
  if (evidence.length === 0) return { ok: false, id, message: "proof.evidence requires at least one pointer" };
  if (proofState === "merged" && evidence.every((pointer) => parseGithubLink(evidenceValue(pointer))?.run)) {
    return { ok: false, id, message: "an Actions run can't show a merge, add a link to the PR or commit" };
  }
  const ctx: CheckContext = {
    baseDir: options.filePath ? path.dirname(options.filePath) : process.cwd(),
    rootDir: options.rootDir,
    github: Boolean(options.github),
    network: Boolean(options.network),
    allowExec: Boolean(options.allowExec),
  };
  const results: VerifierResult[] = [];
  for (const pointer of evidence) {
    try {
      results.push(await verifyEvidence(className, pointer, block, ctx));
    } catch (error) {
      // A failed command, unreadable receipt or dead URL fails this claim, not the whole run.
      return { ok: false, id, message: error instanceof Error ? error.message : String(error) };
    }
  }
  const failed = results.filter((result) => !result.ok);
  if (failed.length > 0) return { ok: false, id, message: failed.map((result) => result.message).join("; ") };
  const passes = results.filter((result): result is Extract<VerifierResult, { ok: true }> => result.ok);
  const depth = minDepth(passes.map((result) => result.depth));
  return { ok: true, id, proofState, className, depth, message: passes.map((result) => result.message).join("; ") };
}
