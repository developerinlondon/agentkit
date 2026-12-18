// Lists account-page content in R2 that has no `pages` row (left behind when
// an account row is deleted and its pages cascade), and deletes it with
// --delete. Run by an operator with the Pages deploy token:
//   CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… bun pages/worker/tools/orphans.ts [--delete]
const DATABASE_ID = "4b11c774-698c-4bd8-b31f-77552b5bbab6";
const BUCKET = "agentkit-pages";
const PAGE_KEY = /^pages\/(.+)\/index\.html$/;

export function orphanKeys(keys: string[], slugs: Set<string>): string[] {
  return keys.filter((key) => {
    const match = PAGE_KEY.exec(key);
    return match !== null && !slugs.has(match[1]);
  });
}

async function cloudflare(path: string, init: RequestInit = {}): Promise<any> {
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}${path}`,
    { ...init, headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, "content-type": "application/json" } },
  );
  const body = await response.json() as { success: boolean; errors: unknown };
  if (!response.ok || !body.success) throw new Error(`${path}: HTTP ${response.status} ${JSON.stringify(body.errors)}`);
  return body;
}

async function pageKeys(): Promise<string[]> {
  const keys: string[] = [];
  let cursor = "";
  do {
    const body = await cloudflare(`/r2/buckets/${BUCKET}/objects?prefix=pages/&per_page=1000${cursor ? `&cursor=${cursor}` : ""}`);
    keys.push(...body.result.map((object: { key: string }) => object.key));
    cursor = body.result_info?.is_truncated ? body.result_info.cursor : "";
  } while (cursor);
  return keys;
}

async function pageSlugs(): Promise<Set<string>> {
  const body = await cloudflare(`/d1/database/${DATABASE_ID}/query`, {
    method: "POST",
    body: JSON.stringify({ sql: "SELECT slug FROM pages" }),
  });
  return new Set(body.result[0].results.map((row: { slug: string }) => row.slug));
}

if (import.meta.main) {
  const orphans = orphanKeys(await pageKeys(), await pageSlugs());
  for (const key of orphans) console.log(key);
  console.error(`${orphans.length} orphaned page object(s)`);
  if (process.argv.includes("--delete")) {
    for (const key of orphans) {
      await cloudflare(`/r2/buckets/${BUCKET}/objects/${encodeURIComponent(key)}`, { method: "DELETE" });
      console.error(`deleted ${key}`);
    }
  }
}
