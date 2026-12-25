import { Database } from 'bun:sqlite';
import { afterEach, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';

const OPERATOR = 'usr_JhkMruUHcuvCLga1GdaPfw';
const TENANT = 'usr_IdsWGBmwD6ONyn4964POeQ';
const migrationsUrl = new URL('../../../pages/worker/migrations/', import.meta.url);
const files = readdirSync(migrationsUrl).filter((name) => name.endsWith('.sql')).sort();
const LINK = files.find((name) => name.startsWith('0010_'))!;
const open: Database[] = [];

afterEach(() => {
  for (const database of open.splice(0)) database.close();
});

function migrated(seed: string) {
  const sqlite = new Database(':memory:');
  open.push(sqlite);
  for (const file of files.filter((name) => name < '0007')) sqlite.run(readFileSync(new URL(file, migrationsUrl), 'utf8'));
  sqlite.run(seed);
  for (const file of files.filter((name) => name >= '0007')) sqlite.run(readFileSync(new URL(file, migrationsUrl), 'utf8'));
  return sqlite;
}

const operatorAndOther = `
  INSERT INTO users (id, email, display_name, created_at) VALUES ('${OPERATOR}', 'op@example.com', 'Op', 1);
  INSERT INTO users (id, email, display_name, created_at) VALUES ('usr_someone', 'someone@example.com', 'Someone', 1);
  INSERT INTO pages (slug, owner_id, created_at, updated_at) VALUES ('kept', '${OPERATOR}', 1, 1);
`;

const state = (sqlite: Database) => ({
  identities: sqlite.query("SELECT subject, user_id FROM identities WHERE provider = 'agentid' ORDER BY subject").all(),
  audit: sqlite.query("SELECT subject, user_id, how FROM identity_audit WHERE how = 'operator_link'").all(),
  sharing: sqlite.query('SELECT id, agents_may_share FROM users ORDER BY id').all(),
  pages: sqlite.query("SELECT slug, owner_id FROM pages WHERE slug = 'kept'").all(),
});

test("binds the operator's agent tenant to the operator's existing account, and lets its agents share", () => {
  const sqlite = migrated(operatorAndOther);
  expect(state(sqlite)).toEqual({
    identities: [{ subject: TENANT, user_id: OPERATOR }],
    audit: [{ subject: TENANT, user_id: OPERATOR, how: 'operator_link' }],
    sharing: [{ id: OPERATOR, agents_may_share: 1 }, { id: 'usr_someone', agents_may_share: 0 }],
    pages: [{ slug: 'kept', owner_id: OPERATOR }],
  });
});

test('running it again changes nothing', () => {
  const sqlite = migrated(operatorAndOther);
  const before = state(sqlite);
  sqlite.run(readFileSync(new URL(LINK, migrationsUrl), 'utf8'));
  expect(state(sqlite)).toEqual(before);
});

test('leaves an AgentID link made by a sign-in alone, wherever it points', () => {
  const sqlite = migrated(`${operatorAndOther}
    CREATE TABLE IF NOT EXISTS identities (provider TEXT NOT NULL, subject TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, email TEXT,
      email_verified INTEGER NOT NULL DEFAULT 0, linked_at INTEGER NOT NULL, PRIMARY KEY (provider, subject));
    INSERT INTO identities (provider, subject, user_id, email, email_verified, linked_at)
      VALUES ('agentid', '${TENANT}', 'usr_someone', 'someone@example.com', 1, 1);
  `);
  const after = state(sqlite);
  expect(after.identities).toEqual([{ subject: TENANT, user_id: 'usr_someone' }]);
  expect(after.audit).toEqual([]);
  expect(after.sharing).toEqual([{ id: OPERATOR, agents_may_share: 0 }, { id: 'usr_someone', agents_may_share: 0 }]);
});

test('does nothing when the operator account does not exist', () => {
  const sqlite = migrated(`INSERT INTO users (id, email, display_name, created_at) VALUES ('usr_someone', 'someone@example.com', 'S', 1);`);
  expect(state(sqlite).identities).toEqual([]);
  expect(state(sqlite).audit).toEqual([]);
});

const CORE = 'https://id.neutroncore.ai';
const SECOND = 'usr_DlNxmT8vuWKexr2eeAOLsw';

function coreSignIn(extra = '', first = operatorAndOther) {
  const sqlite = migrated(`${first}
    INSERT INTO users (id, email, display_name, created_at) VALUES ('${SECOND}', 'second@example.com', 'Op', 2);
    INSERT INTO sessions (token_hash, user_id, expires_at, created_at)
      VALUES ('second', '${SECOND}', 9, 2), ('other', 'usr_someone', 9, 2);
  `);
  sqlite.run(`INSERT INTO identities (provider, subject, user_id, email, email_verified, linked_at)
    VALUES ('${CORE}', '${SECOND}', '${SECOND}', 'second@example.com', 1, 2); ${extra}`);
  const run = () => sqlite.run(readFileSync(new URL(files.find((name) => name.startsWith('0012_'))!, migrationsUrl), 'utf8'));
  run();
  return { sqlite, run };
}

const coreState = (sqlite: Database) => ({
  owner: sqlite.query(`SELECT user_id FROM identities WHERE provider = '${CORE}' AND subject = '${SECOND}'`).get(),
  audit: sqlite.query(`SELECT user_id, how FROM identity_audit WHERE provider = '${CORE}'`).all(),
  sessions: sqlite.query('SELECT token_hash, user_id FROM sessions ORDER BY token_hash').all(),
});

const unmoved = {
  owner: { user_id: SECOND },
  audit: [],
  sessions: [{ token_hash: 'other', user_id: 'usr_someone' }, { token_hash: 'second', user_id: SECOND }],
};

test("moves the operator's Neutron Core sign-in and session to the account that owns their pages", () => {
  const { sqlite, run } = coreSignIn();
  const moved = {
    owner: { user_id: OPERATOR },
    audit: [{ user_id: OPERATOR, how: 'operator_link' }],
    sessions: [{ token_hash: 'other', user_id: 'usr_someone' }, { token_hash: 'second', user_id: OPERATOR }],
  };
  expect(coreState(sqlite)).toEqual(moved);
  run();
  expect(coreState(sqlite)).toEqual(moved);
});

test.each([
  ['the second account owns a page', `INSERT INTO pages (slug, owner_id, created_at, updated_at) VALUES ('theirs', '${SECOND}', 1, 1);`],
  ['the existing account already has a Neutron Core sign-in', `INSERT INTO identities (provider, subject, user_id, linked_at) VALUES ('${CORE}', 'usr_first', '${OPERATOR}', 1);`],
])('leaves the sign-in where it is when %s', (_reason, extra) => {
  expect(coreState(coreSignIn(extra).sqlite)).toEqual(unmoved);
});

test('leaves the sign-in where it is when the existing account is absent', () => {
  const someone = `INSERT INTO users (id, email, display_name, created_at) VALUES ('usr_someone', 'someone@example.com', 'S', 1);`;
  expect(coreState(coreSignIn('', someone).sqlite)).toEqual(unmoved);
});
