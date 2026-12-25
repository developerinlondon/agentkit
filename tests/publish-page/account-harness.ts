import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import worker from '../../pages/worker/src/worker.js';
import type { Env } from '../../pages/worker/src/env';

export const openDatabases: Database[] = [];
export const ACCOUNT_URL = 'https://account.agentkit.sbs';
export const PAGES_URL = 'https://pages.agentkit.sbs';

export function d1() {
  const sqlite = new Database(':memory:');
  // D1 enforces foreign keys on every query; bun:sqlite defaults them off.
  sqlite.run('PRAGMA foreign_keys = ON');
  openDatabases.push(sqlite);
  const migrationsUrl = new URL('../../pages/worker/migrations/', import.meta.url);
  for (const migration of readdirSync(migrationsUrl).filter((name) => name.endsWith('.sql')).sort()) {
    sqlite.run(readFileSync(new URL(migration, migrationsUrl), 'utf8'));
  }
  return {
    sqlite,
    binding: {
      prepare(sql: string) {
        let values: SQLQueryBindings[] = [];
        const statement = {
          bind(...next: SQLQueryBindings[]) {
            values = next;
            return statement;
          },
          async first() {
            return sqlite.query<Record<string, unknown>, SQLQueryBindings[]>(sql).get(...values);
          },
          async all() {
            return { results: sqlite.query<Record<string, unknown>, SQLQueryBindings[]>(sql).all(...values) };
          },
          async run() {
            return statement.runNow();
          },
          runNow() {
            const result = sqlite.query(sql).run(...values);
            return { success: true, meta: { changes: result.changes } };
          },
        };
        return statement;
      },
      // D1 runs a batch as one transaction: any failure rolls every statement back.
      async batch(statements: unknown[]) {
        return sqlite.transaction(() => statements.map((statement) => (statement as { runNow(): { success: boolean; meta: { changes: number } } }).runNow()))();
      },
    },
  };
}

export function bucket() {
  const writes = new Map<string, { body: string }>();
  return {
    writes,
    async get(key: string) {
      return writes.get(key) ?? null;
    },
    async put(key: string, body: ArrayBuffer) {
      writes.set(key, { body: new TextDecoder().decode(body) });
    },
    async head(key: string) {
      return writes.has(key) ? {} : null;
    },
    async delete(key: string) {
      writes.delete(key);
    },
    async list() {
      return { objects: [], truncated: false };
    },
  };
}

type Store = Awaited<ReturnType<typeof accountEnv>>;

/** The page's current content: the object its row points at. */
export function content(setup: Store, slug: string) {
  const row = setup.database.sqlite.query('SELECT content_key FROM pages WHERE slug = ?').get(slug) as
    | { content_key: string | null }
    | null;
  return setup.pages.writes.get(row?.content_key ?? `pages/${slug}/index.html`)?.body;
}

/** Every object held for a slug, whether or not a row points at it. */
export function objects(setup: Store, slug: string) {
  const own = new RegExp(`^pages/${slug}/(index|v/[0-9a-f-]{36})\\.html$`);
  return [...setup.pages.writes.keys()].filter((key) => own.test(key));
}

export async function digest(value: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function pkce(value: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Buffer.from(bytes).toString('base64url');
}

export async function accountEnv() {
  const database = d1();
  const pages = bucket();
  const now = Math.floor(Date.now() / 1000);
  database.sqlite.run(
    'INSERT INTO users (id, email, display_name, created_at) VALUES (?, ?, ?, ?)',
    ['user-a', 'owner@example.com', 'Owner', now],
  );
  database.sqlite.run(
    'INSERT INTO users (id, email, display_name, created_at) VALUES (?, ?, ?, ?)',
    ['user-b', 'other@example.com', 'Other', now],
  );
  database.sqlite.run(
    `INSERT INTO device_tokens (token_hash, user_id, name, scopes, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [await digest('device-a'), 'user-a', 'MacBook', 'pages:write pages:delete pages:share', now + 3600, now],
  );
  database.sqlite.run(
    `INSERT INTO device_tokens (token_hash, user_id, name, scopes, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [await digest('device-a-legacy'), 'user-a', 'Old MacBook', 'pages:write pages:delete', now + 3600, now],
  );
  database.sqlite.run(
    `INSERT INTO device_tokens (token_hash, user_id, name, scopes, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [await digest('device-b'), 'user-b', 'Other Mac', 'pages:write pages:delete', now + 3600, now],
  );
  database.sqlite.run(
    'INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)',
    [await digest('session-a'), 'user-a', now + 3600, now],
  );
  database.sqlite.run(
    'INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)',
    [await digest('session-b'), 'user-b', now + 3600, now],
  );
  database.sqlite.run(
    `INSERT INTO identities (provider, subject, user_id, email, email_verified, linked_at)
     SELECT 'assay', id, id, email, 1, created_at FROM users`,
  );
  // Open-ended on purpose: tests also set vars the Worker never reads.
  const env: Env & Record<string, unknown> = {
      DB: database.binding,
      PAGES: pages,
      SITE_TOKEN: 'site-secret',
      PUBLISH_TOKEN: 'legacy-shared-secret',
      ACCOUNT_MODE: 'required',
      ACCOUNT_URL,
      PAGES_URL,
      ACCOUNT_OIDC_ISSUER: 'https://id.neutroncore.ai',
      OIDC_ISSUER: 'https://auth.agentid.rs/auth',
      OIDC_CLIENT_ID: 'agentkit-pages',
      SESSION_SECRET: 'session-secret',
      SHARE_LINK_KEY: 'test-share-key',
  };
  return { database, pages, env };
}

export function signedIn(url: string, session = 'session-a') {
  return new Request(url, { headers: { cookie: `agentkit_session=${session}` } });
}

export function accountPost(url: string, body: unknown, session = 'session-a') {
  return new Request(url, {
    method: 'POST',
    headers: {
      cookie: `agentkit_session=${session}`,
      'content-type': 'application/json',
      origin: ACCOUNT_URL,
    },
    body: JSON.stringify(body),
  });
}

export function publish(token: string, body = '<h1>private</h1>', slug = 'private-page', title?: string) {
  return new Request(`${ACCOUNT_URL}/api/pages/${slug}`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${token}`,
      ...(title ? { 'x-page-title': encodeURIComponent(title) } : {}),
    },
    body,
  });
}

export async function pageAccessUrl(
  setup: Awaited<ReturnType<typeof accountEnv>>,
  slug = 'private-page',
  session = 'session-a',
) {
  const response = await worker.fetch(
    signedIn(`${ACCOUNT_URL}/access?return_to=${encodeURIComponent(`${PAGES_URL}/${slug}`)}`, session),
    setup.env,
  );
  return { response, location: response.headers.get('location') };
}
