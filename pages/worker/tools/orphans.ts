// Account-page content in R2 with no `pages` row, left behind when an account
// row is deleted and its pages cascade. Usage is in pages/worker/README.md.
const DATABASE_ID = "4b11c774-698c-4bd8-b31f-77552b5bbab6";
const BUCKET = "agentkit-pages";
const PAGE_KEY = /^pages\/(.+)\/index\.html$/;
// The worker's slug pattern: a named slug can only ever address pages/<slug>/index.html.
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}(\/[a-z0-9][a-z0-9-]{0,63}){0,3}$/;

export type Cloudflare = (path: string, init?: RequestInit) => Promise<any>;

export function orphanKeys(keys: string[], slugs: Set<string>): string[] {
  return keys.filter((key) => {
    const match = PAGE_KEY.exec(key);
    return match !== null && !slugs.has(match[1]);
  });
}

async function query(cloudflare: Cloudflare, sql: string, params: string[] = []): Promise<unknown[]> {
  const body = await cloudflare(`/d1/database/${DATABASE_ID}/query`, {
    method: "POST",
    body: JSON.stringify({ sql, params }),
  });
  const results = body?.result?.[0]?.results;
  if (!Array.isArray(results)) throw new Error("D1 answered without a result set");
  return results;
}

export async function listOrphans(cloudflare: Cloudflare): Promise<string[]> {
  const keys: string[] = [];
  let cursor = "";
  do {
    const page = await cloudflare(
      `/r2/buckets/${BUCKET}/objects?prefix=pages/&per_page=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
    );
    keys.push(...page.result.map((object: { key: string }) => object.key));
    cursor = page.result_info?.is_truncated ? page.result_info.cursor : "";
  } while (cursor);
  const rows = await query(cloudflare, "SELECT slug FROM pages") as { slug: string }[];
  if (rows.length === 0) throw new Error("D1 returned no pages at all; refusing to call every page an orphan");
  return orphanKeys(keys, new Set(rows.map((row) => row.slug)));
}

// Every slug is rechecked against D1 before anything is deleted; one that now
// has a row, or a check that fails, stops the whole run with nothing deleted.
export async function deleteOrphans(cloudflare: Cloudflare, slugs: string[], log = console.error): Promise<string[]> {
  if (slugs.length === 0) throw new Error("name the slugs to delete");
  const invalid = slugs.filter((slug) => !SLUG.test(slug));
  if (invalid.length) throw new Error(`not page slugs: ${invalid.join(", ")}; nothing deleted`);
  for (const slug of slugs) {
    const rows = await query(cloudflare, "SELECT 1 FROM pages WHERE slug = ?", [slug]);
    if (rows.length !== 0) throw new Error(`${slug} has an owner record; nothing deleted`);
  }
  const deleted: string[] = [];
  for (const slug of slugs) {
    const key = `pages/${slug}/index.html`;
    await cloudflare(`/r2/buckets/${BUCKET}/objects/${encodeURIComponent(key)}`, { method: "DELETE" });
    log(`deleted ${key}`);
    deleted.push(key);
  }
  return deleted;
}

const cloudflareApi: Cloudflare = async (path, init = {}) => {
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}${path}`,
    { ...init, headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, "content-type": "application/json" } },
  );
  const body = await response.json() as { success: boolean; errors: unknown };
  if (!response.ok || !body.success) throw new Error(`${path}: HTTP ${response.status} ${JSON.stringify(body.errors)}`);
  return body;
};

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args[0] === "--delete") {
    const slugs = args.slice(1).filter((arg: string) => arg !== "--confirm");
    if (!args.includes("--confirm")) {
      console.error(`would delete ${slugs.length} slug(s) after rechecking each; add --confirm to do it`);
      process.exit(2);
    }
    await deleteOrphans(cloudflareApi, slugs);
  } else {
    const orphans = await listOrphans(cloudflareApi);
    for (const key of orphans) console.log(PAGE_KEY.exec(key)![1]);
    console.error(`${orphans.length} orphaned page(s)`);
  }
}
