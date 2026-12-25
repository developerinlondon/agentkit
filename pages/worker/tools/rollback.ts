// Moves page content to where a Worker from before content keys reads it, and
// back again. Usage and the order of steps are in pages/worker/README.md.
import { type Cloudflare, listObjects } from "./orphans.ts";

const DATABASE_ID = "4b11c774-698c-4bd8-b31f-77552b5bbab6";
const BUCKET = "agentkit-pages";

export type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;
export type Report = { pending: string[]; copied: string[]; failed: string[]; remaining: number };
type Row = { slug: string; content_key: string };
type Options = { confirm: boolean; log?: (line: string) => void };

async function query(api: Fetcher, sql: string, params: string[] = []) {
  const response = await api(`/d1/database/${DATABASE_ID}/query`, {
    method: "POST",
    body: JSON.stringify({ sql, params }),
  });
  const body = await response.json() as { success?: boolean; result?: { results?: unknown[]; meta?: { changes: number } }[] };
  const result = body.result?.[0];
  if (!response.ok || !body.success || !Array.isArray(result?.results)) throw new Error(`D1 query failed: ${sql}`);
  return { results: result.results, changes: result.meta?.changes ?? 0 };
}

const json = (api: Fetcher): Cloudflare => async (path, init) => {
  const response = await api(path, init);
  const body = await response.json() as { success?: boolean };
  if (!response.ok || !body.success) throw new Error(`${path}: HTTP ${response.status}`);
  return body;
};

const objectPath = (key: string) => `/r2/buckets/${BUCKET}/objects/${encodeURIComponent(key)}`;
const oldKey = (slug: string) => `pages/${slug}/index.html`;

const keyed = async (api: Fetcher) =>
  (await query(api, "SELECT slug, content_key FROM pages WHERE content_key IS NOT NULL ORDER BY slug"))
    .results as Row[];

const PAUSED = "publishing_paused";

export async function setPaused(api: Fetcher, paused: boolean) {
  await query(
    api,
    paused ? "INSERT OR REPLACE INTO settings (name, value) VALUES (?, '1')" : "DELETE FROM settings WHERE name = ?",
    [PAUSED],
  );
}

const isPaused = async (api: Fetcher) =>
  (await query(api, "SELECT value FROM settings WHERE name = ?", [PAUSED])).results.length > 0;

async function requirePause(api: Fetcher) {
  if (!(await isPaused(api))) throw new Error("publishing is not paused; run with --pause first");
}

/** True when the old key was written after the keyed object, or either age is unknown. */
async function oldKeyIsNewer(api: Fetcher, { slug, content_key }: Row) {
  const objects = await listObjects(json(api), `pages/${slug}/`);
  const stamp = (key: string) => objects.find((object) => object.key === key);
  const old = stamp(oldKey(slug));
  if (!old) return false;
  return !(Date.parse(old.last_modified ?? "") <= Date.parse(stamp(content_key)?.last_modified ?? ""));
}

async function sameBytes(api: Fetcher, slug: string, bytes: ArrayBuffer) {
  const old = await api(objectPath(oldKey(slug)));
  return old.ok && Buffer.from(await old.arrayBuffer()).equals(Buffer.from(bytes));
}

/** Copy first, then drop the pointer only if it still names what was copied. */
async function moveBack(api: Fetcher, row: Row): Promise<string | null> {
  const { slug, content_key } = row;
  const object = await api(objectPath(content_key));
  if (!object.ok) return `its object could not be read (HTTP ${object.status})`;
  const bytes = await object.arrayBuffer();
  // An equal copy is what a run that stopped early leaves.
  if (await oldKeyIsNewer(api, row) && !(await sameBytes(api, slug, bytes))) {
    return "the old key holds newer content. If an older Worker has been live since, run --carry-forward; "
      + `otherwise it is a leftover copy: delete ${oldKey(slug)} and run again`;
  }
  const stored = await api(objectPath(oldKey(slug)), {
    method: "PUT",
    headers: { "content-type": "text/html; charset=utf-8" },
    body: bytes,
  });
  if (!stored.ok) return `the copy could not be stored (HTTP ${stored.status})`;
  const updated = await query(
    api,
    "UPDATE pages SET content_key = NULL WHERE slug = ? AND content_key = ?",
    [slug, content_key],
  );
  return updated.changes === 1 ? null : overtaken(api, slug);
}

// A copy nothing reads would outlive its page and hold the name.
async function overtaken(api: Fetcher, slug: string) {
  const [row] = (await query(api, "SELECT content_key FROM pages WHERE slug = ?", [slug])).results as Row[];
  if (row && row.content_key === null) return null;
  await json(api)(objectPath(oldKey(slug)), { method: "DELETE" });
  return row ? "it was published during the copy; run again" : null;
}

export async function prepareRollback(api: Fetcher, { confirm, log = console.error }: Options): Promise<Report> {
  if (confirm) await requirePause(api);
  if (!confirm) log(`publishing is ${await isPaused(api) ? "paused" : "open"}`);
  const rows = await keyed(api);
  const report: Report = { pending: rows.map((row) => row.slug), copied: [], failed: [], remaining: rows.length };
  if (!confirm) return report;
  for (const row of rows) {
    const problem = await moveBack(api, row);
    log(problem ? `${row.slug}: ${problem}` : `done ${row.slug}`);
    (problem ? report.failed : report.copied).push(row.slug);
  }
  report.remaining = (await keyed(api)).length;
  return report;
}

/**
 * After rolling forward: a page still holding a key, whose old key an older
 * Worker wrote since, is pointed back at what that Worker stored.
 */
export async function carryForward(api: Fetcher, { confirm, log = console.error }: Options) {
  if (confirm) await requirePause(api);
  const report = { newer: [] as string[], carried: [] as string[] };
  for (const row of await keyed(api)) {
    if (!(await oldKeyIsNewer(api, row))) continue;
    report.newer.push(row.slug);
    if (!confirm) continue;
    const updated = await query(
      api,
      "UPDATE pages SET content_key = NULL WHERE slug = ? AND content_key = ?",
      [row.slug, row.content_key],
    );
    if (updated.changes !== 1) continue;
    log(`carried ${row.slug}`);
    report.carried.push(row.slug);
  }
  return report;
}

const cloudflareApi: Fetcher = (path, init = {}) =>
  fetch(`https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`,
      "content-type": "application/json",
      ...init.headers,
    },
  });

async function main(args: string[]) {
  const confirm = args.includes("--confirm");
  if (args[0] === "--pause" || args[0] === "--resume") {
    await setPaused(cloudflareApi, args[0] === "--pause");
    console.error(args[0] === "--pause" ? "publishing paused" : "publishing open");
  } else if (args[0] === "--carry-forward") {
    const report = await carryForward(cloudflareApi, { confirm });
    for (const slug of report.newer) console.log(slug);
    console.error(`${report.newer.length} page(s) with newer old-key content, ${report.carried.length} carried`);
    if (confirm && report.carried.length < report.newer.length) process.exit(1);
  } else {
    const report = await prepareRollback(cloudflareApi, { confirm });
    if (!confirm) {
      for (const slug of report.pending) console.log(slug);
      console.error(`${report.pending.length} page(s) to copy; add --confirm to do it`);
      return;
    }
    console.error(`${report.copied.length} done, ${report.failed.length} failed, ${report.remaining} still keyed`);
    if (report.failed.length > 0 || report.remaining > 0) process.exit(1);
  }
}

if (import.meta.main) await main(process.argv.slice(2));
