// Account-page content in R2 with no `pages` row, left behind when an account
// row is deleted and its pages cascade. Usage is in pages/worker/README.md.
import { SLUG_RE } from "../src/slug.js";

const DATABASE_ID = "4b11c774-698c-4bd8-b31f-77552b5bbab6";
const BUCKET = "agentkit-pages";
// `<slug>/index.html` from before content keys, `<slug>/v/<uuid>.html` since.
const PAGE_KEY = /^pages\/(.+?)\/(?:index|v\/[0-9a-f-]{36})\.html$/;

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

export async function listObjects(cloudflare: Cloudflare, prefix: string): Promise<Listed[]> {
  const objects: Listed[] = [];
  let cursor = "";
  do {
    const page = await cloudflare(
      `/r2/buckets/${BUCKET}/objects?prefix=${prefix}&per_page=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
    );
    objects.push(...page.result);
    cursor = page.result_info?.is_truncated ? page.result_info.cursor : "";
  } while (cursor);
  return objects;
}

const objectKeys = async (cloudflare: Cloudflare, prefix: string) =>
  (await listObjects(cloudflare, prefix)).map((object) => object.key);

export async function listOrphans(cloudflare: Cloudflare): Promise<string[]> {
  const keys = await objectKeys(cloudflare, "pages/");
  const rows = await query(cloudflare, "SELECT slug FROM pages") as { slug: string }[];
  if (rows.length === 0) throw new Error("D1 returned no pages at all; refusing to call every page an orphan");
  return orphanKeys(keys, new Set(rows.map((row) => row.slug)));
}

type Listed = { key: string; last_modified?: string };
type Pointer = { slug: string; content_key: string | null };

// A publish stores its object before pointing the row at it, so a young one is
// not yet a leftover. An unknown age counts as young.
const SETTLED_MS = 60 * 60 * 1000;

const current = (row: Pointer) => row.content_key ?? `pages/${row.slug}/index.html`;

/** Objects under a live page that its row no longer points at. */
export async function listStale(cloudflare: Cloudflare): Promise<string[]> {
  const objects = await listObjects(cloudflare, "pages/");
  const rows = await query(cloudflare, "SELECT slug, content_key FROM pages") as Pointer[];
  const bySlug = new Map(rows.map((row) => [row.slug, row]));
  const written = new Map(objects.map((object) => [object.key, Date.parse(object.last_modified ?? "")]));
  return objects.filter(({ key, last_modified }) => {
    const row = bySlug.get(PAGE_KEY.exec(key)?.[1] ?? "");
    if (row === undefined || key === current(row)) return false;
    // Written after the current object: an older Worker's update after a
    // rollback, which `rollback.ts --carry-forward` has yet to take up.
    if (key === `pages/${row.slug}/index.html` && !(written.get(key)! <= written.get(current(row))!)) return false;
    return Date.now() - Date.parse(last_modified ?? "") > SETTLED_MS;
  }).map((object) => object.key);
}

export async function deleteStale(cloudflare: Cloudflare, log = console.error): Promise<string[]> {
  const deleted: string[] = [];
  for (const key of await listStale(cloudflare)) {
    const [row] = await query(cloudflare, "SELECT slug, content_key FROM pages WHERE slug = ?", [
      PAGE_KEY.exec(key)![1]!,
    ]) as Pointer[];
    if (!row || current(row) === key) continue;
    await cloudflare(`/r2/buckets/${BUCKET}/objects/${encodeURIComponent(key)}`, { method: "DELETE" });
    log(`deleted ${key}`);
    deleted.push(key);
  }
  return deleted;
}

// Every slug is rechecked against D1 before anything is deleted; one that now
// has a row, or a check that fails, stops the whole run with nothing deleted.
export async function deleteOrphans(cloudflare: Cloudflare, slugs: string[], log = console.error): Promise<string[]> {
  if (slugs.length === 0) throw new Error("name the slugs to delete");
  const invalid = slugs.filter((slug) => !SLUG_RE.test(slug));
  if (invalid.length) throw new Error(`not page slugs: ${invalid.join(", ")}; nothing deleted`);
  for (const slug of slugs) {
    const rows = await query(cloudflare, "SELECT 1 FROM pages WHERE slug = ?", [slug]);
    if (rows.length !== 0) throw new Error(`${slug} has an owner record; nothing deleted`);
  }
  const deleted: string[] = [];
  for (const slug of slugs) {
    // The prefix also lists nested slugs, so each key is matched back to its own.
    const keys = await objectKeys(cloudflare, `pages/${slug}/`);
    for (const key of keys.filter((found) => PAGE_KEY.exec(found)?.[1] === slug)) {
      await cloudflare(`/r2/buckets/${BUCKET}/objects/${encodeURIComponent(key)}`, { method: "DELETE" });
      log(`deleted ${key}`);
      deleted.push(key);
    }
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
  } else if (args[0] === "--stale") {
    const stale = await listStale(cloudflareApi);
    for (const key of stale) console.log(key);
    console.error(`${stale.length} stale object(s) under live pages`);
  } else if (args[0] === "--delete-stale") {
    if (!args.includes("--confirm")) {
      console.error("run --stale to see what would go; add --confirm to delete it");
      process.exit(2);
    }
    await deleteStale(cloudflareApi);
  } else {
    const orphans = await listOrphans(cloudflareApi);
    for (const key of orphans) console.log(PAGE_KEY.exec(key)![1]);
    console.error(`${orphans.length} orphaned page(s)`);
  }
}
