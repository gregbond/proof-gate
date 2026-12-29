import { afterEach, describe, expect, it, vi } from "vitest";
import { lookUpIncluded } from "../src/github.js";
import { isCommit, liveSha } from "../src/live.js";
import type { EvidencePointer, ProofBlock } from "../src/types.js";
import { checkProofBlock } from "../src/verify.js";

const SITE = "https://shop.example";
const A = "a".repeat(40);
const B = "b".repeat(40);

type Answer = { body?: string; type?: string; status?: number; landsOn?: string };

/** A pretend internet: every address not listed answers 404. */
function web(pages: Record<string, Answer>): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    const page = pages[url];
    const response = new Response(page?.body ?? "", { status: page ? (page.status ?? 200) : 404, headers: { "content-type": page?.type ?? "text/html; charset=utf-8" } });
    Object.defineProperty(response, "url", { value: page?.landsOn ?? url });
    return response;
  }) as typeof fetch;
}

const onPage = (body: string, evidence: EvidencePointer, answer: Answer = {}) =>
  checkWording({ type: "wording", value: `${SITE}/pricing`, ...evidence }, web({ [`${SITE}/pricing`]: { body, ...answer } }));

afterEach(() => vi.unstubAllGlobals());

describe("the commit a site says it's running", () => {
  const read = (body: string, type: string, field?: string) => liveSha(`${SITE}/version`, field, web({ [`${SITE}/version`]: { body, type } }));

  it.each([
    ["JSON", `{"commit":"${A}"}`, "application/json", undefined],
    ["a nested field", `{"git":{"commit":{"id":"${A}"}}}`, "application/json", "git.commit.id"],
    ["a JSON string", `"${A}"`, "application/json", undefined],
    ["a text file with a date", `${A} 2026-05-28T03:41:30Z\n`, "text/plain", undefined],
  ])("reads it from %s", async (_what, body, type, field) => {
    expect(await read(body, type, field)).toBe(A);
  });

  it("keeps every digit of a commit that looks like a number", async () => {
    const digits = "1234567890".repeat(4);
    expect(await read(digits, "text/plain")).toBe(digits);
  });

  it("finds nothing in a home page served for every address", async () => {
    expect(await read("<title>Shop</title><p>Welcome</p>", "text/html")).toBe("");
    expect(await read('{"commit":"abc"}', "application/json", "constructor.name")).toBe("");
    expect(await read(`"${A}"`, "application/json", "commit")).toBe("");
  });

  it("needs the real page, not a redirect, an error or part of an answer", async () => {
    const pages = web({ [`${SITE}/a`]: { body: A, landsOn: `${SITE}/login?next=SECRET` }, [`${SITE}/b`]: { body: A, status: 500 }, [`${SITE}/c`]: { body: A, status: 206 }, [`${SITE}/d?v=1`]: { body: A, landsOn: `${SITE}/d?v=2` } });
    await expect(liveSha(`${SITE}/a`, undefined, pages)).rejects.toThrow(`redirects to ${SITE}/login with a different query`);
    await expect(liveSha(`${SITE}/b`, undefined, pages)).rejects.toThrow("answered HTTP 500");
    await expect(liveSha(`${SITE}/c`, undefined, pages)).rejects.toThrow("answered HTTP 206");
    await expect(liveSha(`${SITE}/d?v=1`, undefined, pages)).rejects.toThrow("redirects to");
    const down = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    await expect(liveSha(SITE, undefined, down)).rejects.toThrow("nothing was checked");
  });

  it("takes a shortened commit for a full one, never the other way round", () => {
    expect(isCommit(A, "aaaaaaa")).toBe(true);
    expect(isCommit(A, "AAAAAAA")).toBe(true);
    expect(isCommit(A, "aaaaaa")).toBe(false);
    expect(isCommit(A, "aaaaaab")).toBe(false);
    expect(isCommit("aaaaaaa", "aaaaaaa")).toBe(true);
    // The site only says 7 characters, which can't confirm the other 33.
    expect(isCommit("aaaaaaa", `aaaaaaa${"0".repeat(33)}`)).toBe(false);
  });
});

describe("a merged change in what's running", () => {
  const API = "https://api.github.com/repos/o/r";
  const json = (value: unknown): Answer => ({ body: JSON.stringify(value), type: "application/json" });
  const PULL = "https://github.com/o/r/pull/1";
  const merged = json({ merged: true, state: "closed", merge_commit_sha: A });

  it.each([
    ["identical", true],
    ["ahead", true],
    ["behind", false],
    ["diverged", false],
  ])("when the running commit is %s", async (status, ok) => {
    const result = await lookUpIncluded(PULL, B, web({ [`${API}/pulls/1`]: merged, [`${API}/compare/${A}...${B}`]: json({ status }) }));
    expect(result).toEqual({ ok, message: `running bbbbbbb, ${ok ? "with" : "without"} this in its history: ${PULL}` });
  });

  it("fails a PR that hasn't merged, even though GitHub gives it a test merge commit", async () => {
    const pages = web({ [`${API}/pulls/1`]: json({ merged: false, state: "open", merge_commit_sha: A }), [`${API}/compare/${A}...${B}`]: json({ status: "ahead" }) });
    expect(await lookUpIncluded(PULL, B, pages)).toEqual({ ok: false, message: `PR 1 is open and not merged: ${PULL}` });
  });

  it("takes a commit link, and refuses a run or a version that isn't a commit", async () => {
    const pages = web({ [`${API}/compare/${A}...${B}`]: json({ status: "ahead" }) });
    expect(await lookUpIncluded(`https://github.com/o/r/commit/${A}`, B, pages)).toMatchObject({ ok: true });
    expect(await lookUpIncluded("https://github.com/o/r/actions/runs/1", B, pages)).toMatchObject({ ok: false });
    expect((await lookUpIncluded([PULL, "https://github.com/o/r/pull/2"], B, pages)).message).toContain("has to be one link");
    expect((await lookUpIncluded(PULL, "main/../../x", pages)).message).toContain("isn't a commit");
  });

  it("fails when GitHub doesn't know the running commit", async () => {
    expect((await lookUpIncluded(PULL, B, web({ [`${API}/pulls/1`]: merged }))).message).toContain("no such page");
  });

  const deployed = (evidence: EvidencePointer): ProofBlock => ({ id: "D", status: "done", proof_state: "deployed", proof: { class: "deploy", evidence } });

  it("goes from the live site to GitHub in one claim", async () => {
    const pages = { [`${SITE}/version.json`]: json({ sha: B }), [`${API}/pulls/1`]: merged, [`${API}/compare/${A}...${B}`]: json({ status: "ahead" }) };
    vi.stubGlobal("fetch", web(pages));
    const block = deployed({ value: `${SITE}/version.json`, change: PULL });
    expect(await checkProofBlock(block, { github: true })).toMatchObject({ ok: false, message: expect.stringContaining("requires --network") });
    expect(await checkProofBlock(block, { network: true })).toMatchObject({ ok: true, depth: "inspected" });
    // Both have to hold when both are given.
    expect(await checkProofBlock(deployed({ value: `${SITE}/version.json`, change: PULL, expected_sha: A }), { network: true })).toMatchObject({ ok: false, message: expect.stringContaining("mismatch") });
  });

  it("won't let a check sit unread in the wrong place", async () => {
    vi.stubGlobal("fetch", web({ [SITE]: json({ sha: B }) }));
    const runtime = (evidence: EvidencePointer): ProofBlock => ({ id: "R", status: "done", proof_state: "runtime_proven", proof: { class: "runtime", evidence } });
    expect(await checkProofBlock(runtime({ type: "version", value: SITE, expected_sha: A }), { network: true })).toMatchObject({ ok: false, message: expect.stringContaining("class: deploy") });
    const above = { ...deployed({ value: SITE, expected_sha: B }), change: PULL } as ProofBlock;
    expect(await checkProofBlock(above, { network: true })).toMatchObject({ ok: false, message: expect.stringContaining("inside proof.evidence") });
  });

  it("reports everything that's wrong", async () => {
    vi.stubGlobal("fetch", web({ [`${SITE}/a`]: json({ sha: B }), [`${SITE}/b`]: json({}) }));
    const block: ProofBlock = { id: "D", status: "done", proof_state: "deployed", expected_sha: A, proof: { class: "deploy", evidence: [{ value: `${SITE}/a` }, { value: `${SITE}/b` }] } };
    expect(await checkProofBlock(block, { network: true })).toMatchObject({ ok: false, message: expect.stringMatching(/mismatch.*; .*no sha-like field/) });
  });

  it("won't take a file's word for what's running", async () => {
    vi.stubGlobal("fetch", web({}));
    for (const evidence of [{ value: "package.json", change: PULL }, { type: "version", value: "package.json", expected_sha: A }]) {
      expect(await checkProofBlock(deployed(evidence), { network: true })).toMatchObject({ ok: false, message: expect.stringContaining("live site's address") });
    }
  });

  it("compares a live version without GitHub, and never prints an odd answer", async () => {
    vi.stubGlobal("fetch", web({ [`${SITE}/v`]: json({ sha: B }), [`${SITE}/odd`]: json({ sha: "secret value\nPASS X" }) }));
    expect(await checkProofBlock(deployed({ value: `${SITE}/v`, expected_sha: "bbbbbbb" }), { network: true })).toMatchObject({ ok: true });
    const odd = await checkProofBlock(deployed({ value: `${SITE}/odd`, expected_sha: B }), { network: true });
    expect(odd.message).toContain("something that isn't a version");
    expect(odd.message).not.toContain("secret");
    expect(await checkProofBlock(deployed({ value: `${SITE}/v` }), { network: true })).toMatchObject({ ok: false, message: expect.stringContaining("needs expected_sha or change") });
    const typo = { value: `${SITE}/v`, expected_sha: B, chnage: PULL } as EvidencePointer;
    expect(await checkProofBlock(deployed(typo), { network: true })).toMatchObject({ ok: false, message: expect.stringContaining("doesn't use chnage") });
  });
});
