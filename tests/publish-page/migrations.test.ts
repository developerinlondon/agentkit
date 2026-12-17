import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';

const migrationsUrl = new URL('../../pages/worker/migrations/', import.meta.url);

test('forward migrations repair an already-recorded squashed accounts migration', () => {
  const sqlite = new Database(':memory:');
  try {
    sqlite.run(readFileSync(new URL('0001_accounts.sql', migrationsUrl), 'utf8'));
    sqlite.run('DROP INDEX page_access_tokens_expiry; DROP TABLE page_access_tokens;');

    for (const migration of readdirSync(migrationsUrl).filter((name) => name > '0001_accounts.sql').sort()) {
      sqlite.run(readFileSync(new URL(migration, migrationsUrl), 'utf8'));
    }

    const table = sqlite.query(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'page_access_tokens'",
    ).get();
    const indexes = sqlite.query("PRAGMA index_list('page_access_tokens')").all() as { name: string }[];

    expect(table).not.toBeNull();
    expect(indexes.map(({ name }) => name)).toContain('page_access_tokens_expiry');

    sqlite.run(
      "INSERT INTO users (id, email, display_name, created_at) VALUES ('user-a', 'owner@example.com', 'Owner', 1)",
    );
    sqlite.run("INSERT INTO pages (slug, owner_id, created_at, updated_at) VALUES ('page-a', 'user-a', 1, 1)");
    const upsert = sqlite.prepare(`
      INSERT INTO page_access_tokens (token_hash, page_slug, user_id, expires_at, created_at)
      VALUES (?, 'page-a', 'user-a', ?, 1)
      ON CONFLICT(page_slug, user_id) DO UPDATE SET
        token_hash = excluded.token_hash,
        expires_at = excluded.expires_at,
        created_at = excluded.created_at
    `);
    upsert.run('token-a', 2);
    upsert.run('token-b', 3);

    expect(sqlite.query(
      "SELECT token_hash, expires_at FROM page_access_tokens WHERE page_slug = 'page-a' AND user_id = 'user-a'",
    ).all()).toEqual([{ token_hash: 'token-b', expires_at: 3 }]);
  } finally {
    sqlite.close();
  }
});

test('forward migrations backfill scoped expiring device credentials and rate limits', () => {
  const sqlite = new Database(':memory:');
  try {
    sqlite.run(readFileSync(new URL('0001_accounts.sql', migrationsUrl), 'utf8'));
    sqlite.run(
      "INSERT INTO users (id, email, display_name, created_at) VALUES ('user-a', 'owner@example.com', 'Owner', 1)",
    );
    sqlite.run(
      "INSERT INTO device_tokens (token_hash, user_id, name, created_at) VALUES ('legacy-token', 'user-a', 'Old Mac', 1)",
    );

    for (const migration of readdirSync(migrationsUrl).filter((name) => name > '0001_accounts.sql').sort()) {
      sqlite.run(readFileSync(new URL(migration, migrationsUrl), 'utf8'));
    }

    expect(sqlite.query(
      "SELECT scopes, expires_at > unixepoch() AS active FROM device_tokens WHERE token_hash = 'legacy-token'",
    ).get()).toEqual({ scopes: 'pages:write pages:delete', active: 1 });
    expect(sqlite.query(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'device_write_limits'",
    ).get()).toEqual({ name: 'device_write_limits' });
  } finally {
    sqlite.close();
  }
});

test('agent publishing migration keeps every existing page human-owned and agents unable to share', () => {
  const sqlite = new Database(':memory:');
  try {
    sqlite.run('PRAGMA foreign_keys = ON');
    sqlite.run(readFileSync(new URL('0001_accounts.sql', migrationsUrl), 'utf8'));
    const before = readdirSync(migrationsUrl).filter((name) => name > '0001_accounts.sql' && name < '0009').sort();
    for (const migration of before) sqlite.run(readFileSync(new URL(migration, migrationsUrl), 'utf8'));
    sqlite.run(
      "INSERT INTO users (id, email, display_name, created_at) VALUES ('user-a', 'owner@example.com', 'Owner', 1)",
    );
    sqlite.run("INSERT INTO pages (slug, owner_id, created_at, updated_at) VALUES ('page-a', 'user-a', 1, 1)");
    sqlite.run(
      "INSERT INTO page_access_tokens (token_hash, page_slug, user_id, expires_at, created_at) VALUES ('t', 'page-a', 'user-a', 9, 1)",
    );

    sqlite.run(readFileSync(new URL('0009_agent_publishing.sql', migrationsUrl), 'utf8'));

    expect(sqlite.query("SELECT slug, owner_id, publisher_did FROM pages").all())
      .toEqual([{ slug: 'page-a', owner_id: 'user-a', publisher_did: null }]);
    expect(sqlite.query("SELECT agent_page_quota, agents_may_share FROM users WHERE id = 'user-a'").get())
      .toEqual({ agent_page_quota: 200, agents_may_share: 0 });
    expect(sqlite.query("SELECT COUNT(*) AS n FROM page_access_tokens").get()).toEqual({ n: 1 });
    expect(sqlite.query('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally {
    sqlite.close();
  }
});

test('the public examples belong to the operator account and stay public', () => {
  const sqlite = new Database(':memory:');
  try {
    sqlite.run('PRAGMA foreign_keys = ON');
    sqlite.run(readFileSync(new URL('0001_accounts.sql', migrationsUrl), 'utf8'));
    const before = readdirSync(migrationsUrl).filter((name) => name > '0001_accounts.sql' && name < '0008').sort();
    for (const migration of before) sqlite.run(readFileSync(new URL(migration, migrationsUrl), 'utf8'));
    sqlite.run(
      "INSERT INTO users (id, email, display_name, created_at) VALUES ('usr_JhkMruUHcuvCLga1GdaPfw', 'op@example.com', 'Op', 1)",
    );
    sqlite.run(
      "INSERT INTO pages (slug, owner_id, visibility, created_at, updated_at) VALUES ('skill-test', 'usr_JhkMruUHcuvCLga1GdaPfw', 'private', 1, 1)",
    );
    const example = readFileSync(new URL('0008_example_pages_owner.sql', migrationsUrl), 'utf8');
    sqlite.run(example);
    sqlite.run(example);

    expect(sqlite.query('SELECT slug, owner_id, visibility FROM pages ORDER BY slug').all()).toEqual([
      { slug: 'design/agentkit-pages', owner_id: 'usr_JhkMruUHcuvCLga1GdaPfw', visibility: 'public' },
      { slug: 'skill-test', owner_id: 'usr_JhkMruUHcuvCLga1GdaPfw', visibility: 'private' },
      { slug: 'skill-test/deck', owner_id: 'usr_JhkMruUHcuvCLga1GdaPfw', visibility: 'public' },
    ]);
  } finally {
    sqlite.close();
  }
});

test('the examples migration writes nothing where the operator account does not exist', () => {
  const sqlite = new Database(':memory:');
  try {
    for (const migration of readdirSync(migrationsUrl).filter((name) => name.endsWith('.sql')).sort()) {
      sqlite.run(readFileSync(new URL(migration, migrationsUrl), 'utf8'));
    }
    expect(sqlite.query('SELECT COUNT(*) AS n FROM pages').get()).toEqual({ n: 0 });
  } finally {
    sqlite.close();
  }
});
