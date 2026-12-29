const TIMEOUT_MS = 30_000;
const SHA_FIELDS = ["sha", "commit", "release_sha"];

export type Page = { url: string; type: string; body: string };

export function isUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

/** GET a page the way a browser first receives it, before any script runs. */
export async function getPage(url: string, fetchFn: typeof fetch, accept = "*/*"): Promise<Page> {
  let response: Response;
  let body: string;
  try {
    const headers = { accept, "user-agent": "proof-gate", "cache-control": "no-cache" };
    response = await fetchFn(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    body = await response.text();
  } catch (error) {
    throw new Error(`couldn't read ${url}, so nothing was checked (${error instanceof Error ? error.message : String(error)})`);
  }
  if (response.status !== 200) throw new Error(`${url} answered HTTP ${response.status}`);
  // A page that moved often lands on a home page that has the right words for another reason.
  const place = (address: string) => new URL(address).host + new URL(address).pathname.replace(/\/$/, "") + new URL(address).search;
  if (response.url && place(response.url) !== place(url)) {
const { origin, pathname, search } = new URL(response.url);
    // The query can hold something private, and this output can be a public log.
    throw new Error(`${url} redirects to ${origin}${pathname}${search && " with a different query"}, so check that address instead`);
  }
  return { url, type: (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase(), body };
}

/** The commit in a release marker, at a dotted field such as git.commit.id or under a usual name. */
export function markerSha(marker: unknown, field?: string): string {
  const at = (path: string) => path.split(".").reduce<unknown>((value, key) => (value && typeof value === "object" && Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined), marker);
  const value = field ? at(field) : SHA_FIELDS.map(at).find(Boolean);
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

/** Ask a site which commit it says it's running: a JSON field, or a text file that starts with the commit. */
export async function liveSha(url: string, field?: string, fetchFn: typeof fetch = fetch): Promise<string> {
  const { body } = await getPage(url, fetchFn);
  let marker: unknown;
  try {
    marker = JSON.parse(body);
  } catch {
    marker = undefined;
  }
  if (marker && typeof marker === "object") return markerSha(marker, field);
  // Read as text even when it parses: a commit of only digits would lose some of them as a number.
  return field ? "" : (/^"?([0-9a-f]{7,40})(?="|\s|$)/i.exec(body.trim())?.[1] ?? "");
}

/** Whether a commit is the expected one, which may be shortened. A shortened live version can't confirm a full one. */
export function isCommit(actual: string, expected: string): boolean {
  if (actual === expected) return true;
  return /^[0-9a-f]{7,40}$/i.test(expected) && /^[0-9a-f]{40}$/i.test(actual) && actual.toLowerCase().startsWith(expected.toLowerCase());
}
