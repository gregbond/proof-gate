import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { discoverProofFiles, parsePrBodyFile } from "../src/parse.js";
import { checkProofBlock } from "../src/verify.js";
import type { ProofBlock } from "../src/types.js";

function drex(support: number, contradiction: number) {
  return vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(JSON.stringify({ answers: { supported: { noul: support }, contradicted: { noul: contradiction } } })));
}

function claimed(claim: string | undefined, value: string): ProofBlock {
  return { id: "CLAIM", status: "done", claim, proof_state: "local_only", proof: { class: "local", evidence: { value } } };
}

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
    const block = parsePrBodyFile(file);
    expect(block.id).toBe("PR");
    expect(block.proof_state).toBe("local_only");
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

describe("depth", () => {
  it("reports the least checked evidence, not the most", async () => {
    const dir = tempDir();
    write(dir, "out.txt", "3 failed");
    const block: ProofBlock = { id: "MIXED", status: "done", proof_state: "local_only", proof: { class: "local", evidence: [{ value: "out.txt" }, { type: "command", value: "true" }] } };
    const result = await checkProofBlock(block, { filePath: path.join(dir, "task.yml"), allowExec: true });
    expect(result.ok && result.depth).toBe("existence");
  });
});

describe("judge", () => {
  const setup = (content: string | Buffer = "14 passed, 3 failed") => {
    const dir = tempDir();
    write(dir, "out.txt", content);
    return { dir, filePath: path.join(dir, "task.yml") };
  };

  it("does nothing unless asked", async () => {
    const { filePath } = setup();
    const result = await checkProofBlock(claimed("All tests pass", "out.txt"), { filePath });
    expect(result.ok).toBe(true);
    expect(result.ok && result.judge).toBeUndefined();
  });

  it("flags contradicted claims first in the message, without failing them", async () => {
    const { dir, filePath } = setup();
    const fetchFn = drex(0.04, 0.97);
    const result = await checkProofBlock(claimed("All tests pass", "out.txt"), { filePath, judge: { apiKey: "k", rootDir: dir, fetchFn } });
    expect(result.ok).toBe(true);
    expect(result.ok && result.judge?.status).toBe("contradicted");
    expect(result.ok && result.depth).toBe("existence");
    expect(result.message).toMatch(/^evidence contradicts the claim, judge=contradicted support=0\.04 contradiction=0\.97; /);
    const body = JSON.parse(String(fetchFn.mock.calls[0]?.[1]?.body));
    expect(body.state).toEqual({ claim: "All tests pass", evidence: ["14 passed, 3 failed"] });
  });

  it("flags weak support without failing, and never raises the depth", async () => {
    const { dir, filePath } = setup();
    const weak = await checkProofBlock(claimed("Users can sign in", "out.txt"), { filePath, judge: { apiKey: "k", rootDir: dir, fetchFn: drex(0.2, 0.1) } });
    expect(weak.ok && weak.judge?.status).toBe("weak");
    const strong = await checkProofBlock(claimed("Tests ran", "out.txt"), { filePath, judge: { apiKey: "k", rootDir: dir, fetchFn: drex(0.99, 0.01) } });
    expect(strong.ok && strong.judge?.status).toBe("supported");
    expect(strong.ok && strong.depth).toBe("existence");
  });

  it("skips a block with no claim", async () => {
    const { dir, filePath } = setup();
    const fetchFn = drex(1, 0);
    const result = await checkProofBlock(claimed(undefined, "out.txt"), { filePath, judge: { apiKey: "k", rootDir: dir, fetchFn } });
    expect(result.message).toContain("judge=skipped (no claim)");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("never sends evidence from outside the root, .git, or binary files", async () => {
    const outside = setup("secret");
    const { dir, filePath } = setup(Buffer.from([1, 0, 2]));
    write(dir, ".git/config", "token");
    fs.symlinkSync(path.join(outside.dir, "out.txt"), path.join(dir, "link.txt"));
    const fetchFn = drex(1, 0);
    for (const value of [path.join(outside.dir, "out.txt"), "link.txt", ".git/config", "out.txt"]) {
      const result = await checkProofBlock(claimed("x", value), { filePath, judge: { apiKey: "k", rootDir: dir, fetchFn } });
      expect(result.message).toContain("judge=skipped");
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("skips evidence it can't read as a file", async () => {
    const { dir, filePath } = setup();
    const block: ProofBlock = { ...claimed("x", ""), proof: { class: "local", evidence: [{ value: "out.txt" }, { type: "command", value: "true" }] } };
    const fetchFn = drex(1, 0);
    const result = await checkProofBlock(block, { filePath, allowExec: true, judge: { apiKey: "k", rootDir: dir, fetchFn } });
    expect(result.message).toContain("only file evidence can be judged");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("says unavailable when there is no key", async () => {
    const { dir, filePath } = setup();
    const result = await checkProofBlock(claimed("x", "out.txt"), { filePath, judge: { apiKey: "", rootDir: dir, fetchFn: drex(1, 0) } });
    expect(result.ok).toBe(true);
    expect(result.message).toContain("judge=unavailable (NACE_API_KEY is not set)");
  });

  it("retries overload, honors retry-after-ms, and does not retry a bad key", async () => {
    const { dir, filePath } = setup();
    const sleep = vi.fn(async () => {});
    const busyThenOk = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("{}", { status: 529, headers: { "retry-after-ms": "2000" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ answers: { supported: { noul: 0.9 }, contradicted: { noul: 0.1 } } })));
    const ok = await checkProofBlock(claimed("x", "out.txt"), { filePath, judge: { apiKey: "k", rootDir: dir, fetchFn: busyThenOk, sleep } });
    expect(ok.ok && ok.judge?.status).toBe("supported");
    expect(sleep).toHaveBeenCalledWith(2000);
    const denied = vi.fn<typeof fetch>(async () => new Response("{}", { status: 401 }));
    const bad = await checkProofBlock(claimed("x", "out.txt"), { filePath, judge: { apiKey: "k", rootDir: dir, fetchFn: denied, sleep } });
    expect(bad.message).toContain("judge=unavailable (HTTP 401)");
    expect(denied).toHaveBeenCalledTimes(1);
  });

  it("treats an unexpected response as unavailable, not as a pass", async () => {
    const { dir, filePath } = setup();
    const result = await checkProofBlock(claimed("x", "out.txt"), { filePath, judge: { apiKey: "k", rootDir: dir, fetchFn: async () => new Response("{}") } });
    expect(result.message).toContain("judge=unavailable (unexpected response)");
  });
});
