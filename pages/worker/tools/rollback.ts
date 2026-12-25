// Run before deploying a Worker from before content keys: it reads only
// pages/<slug>/index.html. Usage is in pages/worker/README.md.
const DATABASE_ID = "4b11c774-698c-4bd8-b31f-77552b5bbab6";
const BUCKET = "agentkit-pages";

export type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;
export type Report = { pending: string[]; copied: string[]; failed: string[]; remaining: number };
type Row = { slug: string; content_key: string };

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

const objectPath = (key: string) => `/r2/buckets/${BUCKET}/objects/${encodeURIComponent(key)}`;

const keyed = async (api: Fetcher) =>
  (await query(api, "SELECT slug, content_key FROM pages WHERE content_key IS NOT NULL ORDER BY slug"))
    .results as Row[];

/** Copy first, then drop the pointer only if it still names what was copied. */
async function moveBack(api: Fetcher, { slug, content_key }: Row): Promise<string | null> {
  const object = await api(objectPath(content_key));
  if (!object.ok) return `its object could not be read (HTTP ${object.status})`;
  const stored = await api(objectPath(`pages/${slug}/index.html`), {
    method: "PUT",
    headers: { "content-type": "text/html; charset=utf-8" },
    body: await object.arrayBuffer(),
  });
  if (!stored.ok) return `the copy could not be stored (HTTP ${stored.status})`;
  const updated = await query(
    api,
    "UPDATE pages SET content_key = NULL WHERE slug = ? AND content_key = ?",
    [slug, content_key],
  );
  return updated.changes === 1 ? null : "it was published during the copy; run again";
}

export async function prepareRollback(
  api: Fetcher,
  { confirm, log = console.error }: { confirm: boolean; log?: (line: string) => void },
): Promise<Report> {
  const rows = await keyed(api);
  const report: Report = { pending: rows.map((row) => row.slug), copied: [], failed: [], remaining: rows.length };
  if (!confirm) return report;
  for (const row of rows) {
    const problem = await moveBack(api, row);
    log(problem ? `${row.slug}: ${problem}` : `copied ${row.slug}`);
    (problem ? report.failed : report.copied).push(row.slug);
  }
  report.remaining = (await keyed(api)).length;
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

if (import.meta.main) {
  const confirm = process.argv.includes("--confirm");
  const report = await prepareRollback(cloudflareApi, { confirm });
  if (!confirm) {
    for (const slug of report.pending) console.log(slug);
    console.error(`${report.pending.length} page(s) to copy; add --confirm to do it`);
  } else {
    console.error(`${report.copied.length} copied, ${report.failed.length} failed, ${report.remaining} still keyed`);
    if (report.remaining > 0) process.exit(1);
  }
}
