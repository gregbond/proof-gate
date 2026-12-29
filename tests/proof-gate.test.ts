import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { lookUpGithub } from "../src/github.js";
import { discoverProofFiles, parsePrBodyFile } from "../src/parse.js";
import { checkProofBlock } from "../src/verify.js";
import type { ProofBlock } from "../src/types.js";

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "proof-gate-test-"));
}

function write(dir: string, name: string, content: string | Buffer): string {
  const filePath = path.join(dir, name);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
  return filePath;
}

describe("proof-gate", () => {
  it("rejects done without proof_state", async () => {
    const result = await checkProofBlock({ id: "LIE-1", status: "done", proof: { class: "local", evidence: { value: "x" } } });
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.message).toContain("status=done requires a proof_state");
  });

  it("rejects runtime_proven justified by local proof", async () => {
    const result = await checkProofBlock({ id: "LIE-2", status: "done", proof_state: "runtime_proven", proof: { class: "local", evidence: { value: "x" } } });
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.message).toContain("expected one of runtime, db, visual");
  });

  it("passes local file evidence at existence depth", async () => {
    const dir = tempDir();
    const file = write(dir, "proof.txt", "ok");
    const result = await checkProofBlock({ id: "LOCAL", status: "done", proof_state: "local_only", proof: { class: "local", evidence: { value: file } } }, { filePath: path.join(dir, "task.yml") });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.depth).toBe("existence");
  });

  it("passes deploy release marker SHA comparison at inspected depth", async () => {
    const dir = tempDir();
    write(dir, "release.json", JSON.stringify({ sha: "abc123" }));
    const block: ProofBlock = { id: "DEPLOY", status: "done", proof_state: "deployed", expected_sha: "abc123", proof: { class: "deploy", evidence: { value: "release.json", expected_sha: "abc123" } } };
    const result = await checkProofBlock(block, { filePath: path.join(dir, "task.yml") });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.depth).toBe("inspected");
  });

  it("takes an expected value that YAML read as another type", async () => {
    const dir = tempDir();
    write(dir, "release.json", '{"sha":"1234567"}');
    write(dir, "db.json", '{"count":3}');
    const at = { filePath: path.join(dir, "task.yml") };
    const sha = { value: "release.json", expected_sha: 1234567 as unknown as string };
    const count = { value: "db.json", expected_count: "3" as unknown as number };
    expect((await checkProofBlock({ status: "done", proof_state: "deployed", proof: { class: "deploy", evidence: sha } }, at)).ok).toBe(true);
    expect((await checkProofBlock({ status: "done", proof_state: "runtime_proven", proof: { class: "db", evidence: count } }, at)).ok).toBe(true);
    const word = { ...count, expected_count: "three" as unknown as number };
    expect((await checkProofBlock({ status: "done", proof_state: "runtime_proven", proof: { class: "db", evidence: word } }, at)).ok).toBe(false);
  });

  it("fails deploy release marker SHA mismatch", async () => {
    const dir = tempDir();
    write(dir, "release.json", JSON.stringify({ sha: "wrong" }));
    const block: ProofBlock = { id: "DEPLOY-BAD", status: "done", proof_state: "deployed", expected_sha: "abc123", proof: { class: "deploy", evidence: { value: "release.json", expected_sha: "abc123" } } };
    const result = await checkProofBlock(block, { filePath: path.join(dir, "task.yml") });
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.message).toContain("sha mismatch");
  });

  it("passes runtime receipt at inspected depth", async () => {
    const dir = tempDir();
    write(dir, "receipt.json", JSON.stringify({ status: 200 }));
    const block: ProofBlock = { id: "RUNTIME", status: "done", proof_state: "runtime_proven", proof: { class: "runtime", evidence: { value: "receipt.json", expected_status: 200 } } };
    const result = await checkProofBlock(block, { filePath: path.join(dir, "task.yml") });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.depth).toBe("inspected");
  });

  it("blocks runtime URL evidence without --network", async () => {
    const block: ProofBlock = { id: "RUNTIME-URL", status: "done", proof_state: "runtime_proven", proof: { class: "runtime", evidence: { value: "https://example.com/health" } } };
    const result = await checkProofBlock(block, { network: false });
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.message).toContain("requires --network");
  });

  it("passes visual screenshot with image magic bytes", async () => {
    const dir = tempDir();
    write(dir, "screen.gif", "GIF89a fake");
    const block: ProofBlock = { id: "VISUAL", status: "done", proof_state: "runtime_proven", proof: { class: "visual", evidence: { value: "screen.gif" } } };
    const result = await checkProofBlock(block, { filePath: path.join(dir, "task.yml") });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.depth).toBe("inspected");
  });

  it("requires a reason for closed_no_go", async () => {
    const block: ProofBlock = { id: "NO-GO-BAD", status: "done", proof_state: "closed_no_go", proof: { class: "no-go", evidence: { value: "x" } } };
    const result = await checkProofBlock(block);
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.message).toContain("requires a reason");
  });

  it("passes closed_no_go with reason and evidence file", async () => {
    const dir = tempDir();
    write(dir, "no-go.md", "stop");
    const block: ProofBlock = { id: "NO-GO", status: "done", proof_state: "closed_no_go", reason: "correctly stopped", proof: { class: "no-go", evidence: { value: "no-go.md" } } };
    const result = await checkProofBlock(block, { filePath: path.join(dir, "task.yml") });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.depth).toBe("inspected");
  });

  it("extracts a fenced Proof block from a PR body", () => {
    const dir = tempDir();
    const file = write(dir, "pr.md", "Proof:\n```yaml\nid: PR\nstatus: done\nproof_state: local_only\nproof:\n  class: local\n  evidence:\n    - value: proof.txt\n```\n");
    const [block] = parsePrBodyFile(file);
    expect(block?.id).toBe("PR");
    expect(block?.proof_state).toBe("local_only");
  });

  it("discovers proof files in sorted order", () => {
    const dir = tempDir();
    write(dir, "b.yml", "id: B");
    write(dir, "a.yaml", "id: A");
    write(dir, "ignore.txt", "x");
    expect(discoverProofFiles(dir).map((file) => path.basename(file))).toEqual(["a.yaml", "b.yml"]);
  });

  it("passes db count receipt at inspected depth", async () => {
    const dir = tempDir();
    write(dir, "db.json", JSON.stringify({ count: 3 }));
    const block: ProofBlock = { id: "DB", status: "done", proof_state: "runtime_proven", expected_count: 3, proof: { class: "db", evidence: { value: "db.json", expected_count: 3 } } };
    const result = await checkProofBlock(block, { filePath: path.join(dir, "task.yml") });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.depth).toBe("inspected");
  });
});

const LOCAL_PASS = "status: done\nproof_state: local_only\nproof: {class: local, evidence: [{value: proof.txt}]}\n";

function cli(...args: string[]): { code: number | null; out: string } {
  const run = spawnSync(process.execPath, ["dist/cli.js", ...args], { encoding: "utf8" });
  return { code: run.status, out: run.stdout + run.stderr };
}

// These run the built CLI, so run `npm run build` first.
describe("proof-gate command line", () => {
  it("fails when there is nothing to check", () => {
    const dir = tempDir();
    write(dir, "nested/a.yml", `id: A\n${LOCAL_PASS}`);
    const result = cli("check", dir);
    expect(result.code).toBe(1);
    expect(result.out).toContain("subfolders aren't searched");
  });

  it("refuses an option it doesn't know", () => {
    const result = cli("check", "examples/toy-service/tasks", "--netwrok");
    expect(result.code).toBe(2);
    expect(result.out).toContain("unknown option --netwrok");
  });

  it("keeps going after a file it can't read", () => {
    const dir = tempDir();
    write(dir, "proof.txt", "ok");
    write(dir, "a.yml", "just a sentence");
    write(dir, "b.yml", `id: 42\n${LOCAL_PASS}`);
    const result = cli("check", dir);
    expect(result.code).toBe(1);
    expect(result.out).toContain("did not parse to an object");
    expect(result.out).toContain("PASS 42 [local/existence]");
  });

  it("checks every Proof block in a PR body", () => {
    const dir = tempDir();
    write(dir, "proof.txt", "ok");
    const fence = (yaml: string) => `Proof:\n\`\`\`yaml\n${yaml}\n\`\`\`\n\n`;
    const file = write(dir, "pr.md", fence(`id: ONE\n${LOCAL_PASS}`) + fence("id: TWO\nstatus: done"));
    const result = cli("check-pr", file);
    expect(result.code).toBe(1);
    expect(result.out).toContain("PASS ONE");
    expect(result.out).toContain("FAIL TWO");
  });

  it("fails a Proof block it can't read, and leaves out HTML comments", () => {
    const dir = tempDir();
    write(dir, "proof.txt", "ok");
    const good = `Proof:\n\`\`\`yaml\nid: ONE\n${LOCAL_PASS}\n\`\`\`\n`;
    expect(cli("check-pr", write(dir, "indented.md", `${good}\nProof:\n  \`\`\`yaml\n  id: TWO\n  status: done\n  \`\`\`\n`)).out).toContain("FAIL TWO");
    expect(cli("check-pr", write(dir, "unclosed.md", `${good}\nProof:\n\`\`\`yaml\nid: TWO\nstatus: done\n`)).out).toContain("can't be read");
    expect(cli("check-pr", write(dir, "comment.md", `<!--\n${good}-->\n`)).out).toContain("does not contain");
    expect(cli("check-pr", write(dir, "quoted.md", `\`\`\`\`markdown\n${good}\`\`\`\`\n`)).out).toContain("does not contain");
    expect(cli("check-pr", write(dir, "hint.md", `<!--\nProof:\n\`\`\`yaml\nid: HINT\n\`\`\`\n-->\n${good}`)).code).toBe(0);
  });

  it.each([
    ["in a longer fence", "Proof:\n````yaml\nBAD\n````\n"],
    ["in a tilde fence", "Proof:\n~~~yaml\nBAD\n~~~\n"],
    ["after a comment mark shown as code", "Write `<!--` to start a comment.\n\nProof:\n```yaml\nBAD\n```\n"],
    ["after a hint on the same line", "**Proof:** <!-- required -->\n\n```yaml\nBAD\n```\n"],
    ["with Windows line ends", "Proof:\r\n```yaml\r\nBAD\r\n```\r\n"],
  ])("doesn't miss a second Proof block %s", (_where, second) => {
    const dir = tempDir();
    write(dir, "proof.txt", "ok");
    const result = cli("check-pr", write(dir, "pr.md", `Proof:\n\`\`\`yaml\nid: ONE\n${LOCAL_PASS}\n\`\`\`\n\n${second.replace("BAD", "{id: TWO, status: done}")}`));
    expect(result.out).toContain("PASS ONE");
    expect(result.out).toContain("FAIL TWO");
  });

  it.each([
    ["deployed", "deploy", '{"sha": {"v": "one"}}', "expected_sha: {v: two}"],
    ["runtime_proven", "runtime", '{"status": 1e999}', "expected_status: .inf"],
    ["runtime_proven", "db", '{"count": 1e999}', "expected_count: .inf"],
  ])("fails a %s claim whose %s values can't be compared", (state, className, receipt, expected) => {
    const dir = tempDir();
    write(dir, "r.json", receipt);
    const task = `id: ODD\nstatus: done\nproof_state: ${state}\n${expected}\nproof: {class: ${className}, evidence: {value: r.json}}\n`;
    expect(cli("check", write(dir, "t.yml", task)).out).toContain("FAIL ODD");
  });

  it("keeps a PR body's evidence inside the checkout, and never quotes a file", () => {
    const dir = tempDir();
    write(dir, "secret.txt", "SECRET-VALUE");
    write(dir, "repo/notes.txt", "SECRET-VALUE");
    const body = (value: string) => `Proof:\n\`\`\`yaml\nid: DB\nstatus: done\nproof_state: runtime_proven\nproof: {class: db, evidence: [{value: ${value}}]}\n\`\`\`\n`;
    for (const value of ["../secret.txt", path.join(dir, "secret.txt"), "notes.txt"]) {
      const result = cli("check-pr", write(dir, "repo/pr.md", body(value)));
      expect(result.code).toBe(1);
      expect(result.out).toContain(value === "notes.txt" ? "isn't valid JSON" : "inside the checkout");
      expect(result.out).not.toContain("SECRET");
    }
  });

  it("skips a task that says it isn't finished, but not a typo or a pull request", () => {
    const dir = tempDir();
    const todo = write(dir, "a.yml", "id: A\nstatus: In Progress\n");
    expect(cli("check", todo)).toEqual({ code: 0, out: "SKIP A: status is In Progress\n" });
    expect(cli("check", write(dir, "b.yml", "id: B\nstatus: dnoe\n")).code).toBe(1);
    expect(cli("check", write(dir, "c.yml", "id: C\nstatus: todo\nproof_state: merged\n")).code).toBe(1);
    expect(cli("check-pr", write(dir, "pr.md", "Proof:\n```yaml\nid: D\nstatus: todo\n```\n")).code).toBe(1);
  });

  it("checks every file it's given, and prints one line for each", () => {
    const dir = tempDir();
    write(dir, "proof.txt", "ok");
    const good = write(dir, "a.yml", `id: "A\\nPASS B"\n${LOCAL_PASS}`);
    const bad = write(dir, "b.yml", "id: C\nstatus: done\nproof_state: closed_no_go\nreason: 5\n");
    const result = cli("check", good, bad);
    expect(result.code).toBe(1);
    expect(result.out.trim().split("\n")).toHaveLength(2);
    expect(result.out).toContain("FAIL C");
  });

  it("names the claim whose command failed", () => {
    const dir = tempDir();
    const file = write(dir, "a.yml", "id: CMD\nstatus: done\nproof_state: local_only\nproof: {class: local, evidence: [{type: command, value: exit 3}]}\n");
    const result = cli("check", file, "--allow-exec");
    expect(result.code).toBe(1);
    expect(result.out).toContain("FAIL CMD: Command failed");
  });

  it("prints its version", () => {
    const { version } = JSON.parse(fs.readFileSync("package.json", "utf8")) as { version: string };
    expect(cli("--version")).toEqual({ code: 0, out: `${version}\n` });
  });
});

describe("db receipts", () => {
  it("fails a receipt with no count", async () => {
    const dir = tempDir();
    write(dir, "db.json", "{}");
    write(dir, "negative.json", '{"count":-1.5}');
    const block: ProofBlock = { id: "DB-EMPTY", status: "done", proof_state: "runtime_proven", proof: { class: "db", evidence: { value: "db.json" } } };
    const result = await checkProofBlock(block, { filePath: path.join(dir, "task.yml") });
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.message).toContain("no usable count");
    const negative = await checkProofBlock({ ...block, proof: { class: "db", evidence: { value: "negative.json" } } }, { filePath: path.join(dir, "task.yml") });
    expect(negative.ok).toBe(false);
  });
});

describe("GitHub lookups", () => {
  const github = (pages: Record<string, unknown>) =>
    (async (url: string | URL | Request) => {
      const page = pages[String(url).replace("https://api.github.com/repos/o/r", "")];
      return page ? Response.json(page) : new Response("", { status: 404 });
    }) as typeof fetch;
  const at = (page: string) => `https://github.com/o/r/${page}`;

  it("knows an open PR from a merged one", async () => {
    const base = { ref: "main", repo: { default_branch: "main" } };
    const pages = github({ "/pulls/1": { state: "open", merged: false, base }, "/pulls/2": { state: "closed", merged: true, base }, "/pulls/3": { state: "closed", merged: false, base }, "/pulls/4": { state: "closed", merged: true, base: { ...base, ref: "release" } } });
    expect((await lookUpGithub(at("pull/1"), "merged", pages)).ok).toBe(false);
    expect((await lookUpGithub(at("pull/1"), "pr_open", pages)).ok).toBe(true);
    expect((await lookUpGithub(at("pull/2"), "merged", pages)).ok).toBe(true);
    expect((await lookUpGithub(at("pull/3"), "pr_open", pages)).ok).toBe(false);
    expect((await lookUpGithub(at("pull/4"), "merged", pages)).message).toContain("merged into release, not main");
    expect((await lookUpGithub(at("pull/2junk"), "merged", pages)).ok).toBe(false);
    // A browser opens this as PR 1.
    expect((await lookUpGithub(at("pull/2/../1"), "merged", pages)).ok).toBe(false);
  });

  it("fails a PR that doesn't exist", async () => {
    const result = await lookUpGithub(at("pull/9"), "merged", github({}));
    expect(result.ok).toBe(false);
    expect(result.message).toContain("no such page");
  });

  it("needs a merged commit to be on the default branch", async () => {
    const pages = github({ "": { default_branch: "main" }, "/compare/main...abcdef1": { status: "behind" }, "/compare/main...abcdef2": { status: "diverged" } });
    expect((await lookUpGithub(at("commit/abcdef1"), "merged", pages)).ok).toBe(true);
    expect((await lookUpGithub(at("commit/abcdef2"), "merged", pages)).ok).toBe(false);
  });

  it("needs an Actions run to have succeeded", async () => {
    const pages = github({ "/actions/runs/1": { status: "completed", conclusion: "success" }, "/actions/runs/2": { status: "completed", conclusion: "failure" }, "/actions/runs/3": { status: "in_progress", conclusion: null } });
    expect((await lookUpGithub(at("actions/runs/1"), "pr_open", pages)).ok).toBe(true);
    expect((await lookUpGithub(at("actions/runs/2"), "pr_open", pages)).ok).toBe(false);
    expect((await lookUpGithub(at("actions/runs/3"), "pr_open", pages)).ok).toBe(false);
  });

  it("won't call a claim merged on a run alone, or without asking GitHub", async () => {
    const merged = (...links: string[]): ProofBlock => ({ id: "M", status: "done", proof_state: "merged", proof: { class: "ci", evidence: links.map((link) => ({ value: at(link) })) } });
    const run = await checkProofBlock(merged("actions/runs/1"), { github: true });
    expect(run.ok ? "" : run.message).toContain("can't show a merge");
    const offline = await checkProofBlock(merged("pull/1", "actions/runs/1"));
    expect(offline.ok ? "" : offline.message).toContain("merged requires --github");
  });
});

describe("honesty depth", () => {
  it("reports the least checked evidence", async () => {
    const dir = tempDir();
    write(dir, "proof.txt", "ok");
    const block: ProofBlock = { id: "MIXED", status: "done", proof_state: "local_only", proof: { class: "local", evidence: [{ type: "command", value: "true" }, { value: "proof.txt" }] } };
    const result = await checkProofBlock(block, { filePath: path.join(dir, "task.yml"), allowExec: true });
    expect(result.ok && result.depth).toBe("existence");
  });
});
