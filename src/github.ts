import type { ProofState } from "./config.js";

const API = "https://api.github.com";
const TIMEOUT_MS = 30_000;
const GITHUB_LINK = /^https:\/\/github\.com\/([\w-]+)\/((?!\.\.?\/)[\w.-]+)\/(?:actions\/runs\/(\d+)|pull\/(\d+)|commit\/([0-9a-f]{7,40}))(?=[/?#]|$)/i;

export type GithubLink = { repo: string; run?: string; pull?: string; sha?: string };
type PullRequest = { merged: boolean; state: string; base: { ref: string; repo: { default_branch: string } } };
export type Lookup = { ok: boolean; message: string };

export function parseGithubLink(url: string): GithubLink | undefined {
  // Read the address a browser would open: pull/5/../2 is PR 2.
  const match = URL.canParse(url) ? GITHUB_LINK.exec(new URL(url).href) : null;
  if (!match) return undefined;
  const [, owner, name, run, pull, sha] = match;
  return { repo: `repos/${owner}/${name}`, run, pull, sha };
}

async function get(path: string, fetchFn: typeof fetch): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = { accept: "application/vnd.github+json", "user-agent": "proof-gate" };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const response = await fetchFn(`${API}/${path}`, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (response.status === 404 || response.status === 422) {
    throw new Error("GitHub has no such page, or it's private and GITHUB_TOKEN can't see it");
  }
  if (response.status === 403 || response.status === 429) {
    throw new Error("GitHub refused the lookup. Check GITHUB_TOKEN's read access and rate limit");
  }
  if (!response.ok) throw new Error(`GitHub answered HTTP ${response.status}, so nothing was checked`);
  return (await response.json()) as Record<string, unknown>;
}

/** Ask GitHub whether a PR, commit or Actions run shows what the claim says. */
export async function lookUpGithub(url: string, state: ProofState, fetchFn: typeof fetch = fetch): Promise<Lookup> {
  const link = parseGithubLink(url);
  if (!link) return { ok: false, message: `not a link to a GitHub PR, commit or Actions run: ${url}` };
  const { repo, run, pull, sha } = link;
  try {
    if (run) {
      const { status, conclusion } = await get(`${repo}/actions/runs/${run}`, fetchFn);
      return { ok: conclusion === "success", message: `Actions run ${run} ${conclusion ?? status}: ${url}` };
    }
    if (pull) {
      const { merged, state: prState, base } = (await get(`${repo}/pulls/${pull}`, fetchFn)) as unknown as PullRequest;
      if (merged !== true) return { ok: state !== "merged" && prState === "open", message: `PR ${pull} is ${prState} and not merged: ${url}` };
      // A PR merged into another branch hasn't reached the default one yet.
      const landed = state !== "merged" || base.ref === base.repo.default_branch;
      return { ok: landed, message: `PR ${pull} is merged into ${base.ref}${landed ? "" : `, not ${base.repo.default_branch}`}: ${url}` };
    }
    if (state !== "merged") {
      await get(`${repo}/commits/${sha}`, fetchFn);
      return { ok: true, message: `commit exists: ${url}` };
    }
    const { default_branch: branch } = await get(repo, fetchFn);
    const { status } = await get(`${repo}/compare/${encodeURIComponent(String(branch))}...${sha}`, fetchFn);
    const onBranch = status === "behind" || status === "identical";
    return { ok: onBranch, message: `commit is ${onBranch ? "" : "not "}on ${branch}: ${url}` };
  } catch (error) {
    return { ok: false, message: `${error instanceof Error ? error.message : String(error)}: ${url}` };
  }
}

/** Ask GitHub whether the running commit has a merged change in its history. It still does after later deploys. */
export async function lookUpIncluded(url: unknown, running: string, fetchFn: typeof fetch = fetch): Promise<Lookup> {
  const link = typeof url === "string" ? parseGithubLink(url) : undefined;
  if (!link || link.run) return { ok: false, message: `change has to be one link to a GitHub PR or commit: ${url}` };
  if (!/^[0-9a-f]{7,40}$/i.test(running)) return { ok: false, message: `the running version isn't a commit, so it can't be compared with ${url}` };
  let landed = link.sha;
  try {
    if (link.pull) {
      const pull = await get(`${link.repo}/pulls/${link.pull}`, fetchFn);
      if (pull.merged !== true || typeof pull.merge_commit_sha !== "string") return { ok: false, message: `PR ${link.pull} is ${pull.state} and not merged: ${url}` };
      landed = pull.merge_commit_sha;
    }
    const { status } = await get(`${link.repo}/compare/${landed}...${running}`, fetchFn);
    const included = status === "ahead" || status === "identical";
    return { ok: included, message: `running ${running.slice(0, 7)}, ${included ? "with" : "without"} this in its history: ${url}` };
  } catch (error) {
    return { ok: false, message: `${error instanceof Error ? error.message : String(error)}: ${url}, compared with running ${running.slice(0, 7)}` };
  }
}
