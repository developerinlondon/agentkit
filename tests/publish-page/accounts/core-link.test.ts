import { Database } from 'bun:sqlite';
import { afterEach, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';

const OPERATOR = 'usr_JhkMruUHcuvCLga1GdaPfw';
const ORG = 'org_2fclzm6zrc4yw2opwvwq';
const migrationsUrl = new URL('../../../pages/worker/migrations/', import.meta.url);
const files = readdirSync(migrationsUrl).filter((name) => name.endsWith('.sql')).sort();
const LINK = files.find((name) => name.startsWith('0011_'))!;
const open: Database[] = [];

afterEach(() => {
  for (const database of open.splice(0)) database.close();
});

const run = (sqlite: Database, file: string) => sqlite.run(readFileSync(new URL(file, migrationsUrl), 'utf8'));

// The state a live database is in when 0011 arrives: every earlier migration
// applied, then whatever rows exist.
function migrated(seed: string) {
  const sqlite = new Database(':memory:');
  open.push(sqlite);
  for (const file of files.filter((name) => name < LINK)) run(sqlite, file);
  sqlite.run(seed);
  run(sqlite, LINK);
  return sqlite;
}

const user = (id: string) =>
  `INSERT INTO users (id, email, display_name, created_at) VALUES ('${id}', '${id}@example.com', 'n', 1);`;
const link = (subject: string, userId: string) =>
  `INSERT INTO identities (provider, subject, user_id, linked_at) VALUES ('neutroncore-org', '${subject}', '${userId}', 1);`;
const state = (sqlite: Database) => ({
  links: sqlite.query("SELECT subject, user_id FROM identities WHERE provider = 'neutroncore-org'").all(),
  audit: sqlite.query("SELECT subject, user_id FROM identity_audit WHERE how = 'operator_org_link'").all(),
  sharing: sqlite.query('SELECT id, agents_may_share FROM users ORDER BY id').all(),
});

test("binds the operator's organisation to the operator's existing account", () => {
  const sqlite = migrated(user(OPERATOR) + user('usr_someone'));
  expect(state(sqlite)).toMatchObject({
    links: [{ subject: ORG, user_id: OPERATOR }],
    audit: [{ subject: ORG, user_id: OPERATOR }],
  });
});

test('leaves the sharing choice as the owner last set it', () => {
  const sqlite = migrated(user(OPERATOR));
  expect(state(sqlite).sharing).toEqual([{ id: OPERATOR, agents_may_share: 0 }]);
});

test('running it again changes nothing', () => {
  const sqlite = migrated(user(OPERATOR));
  const before = state(sqlite);
  run(sqlite, LINK);
  expect(state(sqlite)).toEqual(before);
});

test('does nothing when the operator account does not exist', () => {
  const sqlite = migrated(user('usr_someone'));
  expect(state(sqlite)).toMatchObject({ links: [], audit: [] });
});

test('leaves an existing link of the organisation or of the account alone', () => {
  const elsewhere = migrated(user(OPERATOR) + user('usr_someone') + link(ORG, 'usr_someone'));
  expect(state(elsewhere)).toMatchObject({ links: [{ subject: ORG, user_id: 'usr_someone' }], audit: [] });
  const taken = migrated(user(OPERATOR) + link('org_other', OPERATOR));
  expect(state(taken)).toMatchObject({ links: [{ subject: 'org_other', user_id: OPERATOR }], audit: [] });
});
