# AgentKit Pages Worker

The Worker serves three isolated origins from one deployment. AgentID is the identity provider;
AgentKit-specific ownership and sharing remain in D1. User-authored HTML is confined to the Pages
origin and never shares an origin or session cookie with the account dashboard.

```mermaid
flowchart LR
  browser[Browser] -- OIDC code + PKCE --> agentid[auth.agentid.rs]
  browser -- host-only session --> account[account.agentkit.sbs]
  account -- page-scoped 10 minute capability --> pages[pages.agentkit.sbs]
  browser -- capability or share link --> pages
  cli[Publish skill] -- device token --> account
  site[Site deploy] -- site token --> apex[agentkit.sbs]
  account --> worker[Pages Worker]
  pages --> worker
  apex --> worker
  worker --> d1[D1 metadata and ACLs]
  worker --> r2[R2 rendered HTML]
```

## Bindings and configuration

| Name                 | Kind     | Purpose                                     |
| -------------------- | -------- | ------------------------------------------- |
| `PAGES`              | R2       | Site and rendered page bodies               |
| `DB`                 | D1       | Users, sessions, devices, pages, and grants |
| `SITE_TOKEN`         | Secret   | Marketing and documentation deployment only |
| `SHARE_LINK_KEY`     | Secret   | HMAC key share tokens are derived from      |
| `ACCOUNT_MODE`       | Variable | `required` fails closed without D1          |
| `ACCOUNT_URL`        | Variable | Trusted dashboard and account API origin    |
| `PAGES_URL`          | Variable | Untrusted rendered-page origin              |
| `OIDC_ISSUER`        | Variable | AgentID issuer                              |
| `OIDC_CLIENT_ID`     | Variable | AgentID public PKCE client ID               |
| `MAX_PAGES_PER_USER` | Variable | New-page quota; 1000 here, 100 when unset   |

`PUBLISH_TOKEN` may remain bound during migration, but account mode ignores it for page writes.
`SITE_TOKEN` remains independent and cannot address the page keyspace.

Private reads redirect through `ACCOUNT_URL/access`, which validates the signed-in owner or invite
and returns a random capability scoped to one page for ten minutes. The account cookie is host-only;
it is never sent to `PAGES_URL`. Removing an invite deletes that user's active capabilities.

## Accounts and identities

`users.id` is the key every table references and is never rewritten. `identities` maps each sign-in
(provider, subject) to an account; migration `0007` links every pre-AgentID account to its Assay
subject. An AgentID sign-in must carry an issuer-verified email and resolves in this order: an
identity already linked to its subject; the account holding that email, if no AgentID subject has
claimed it; a new account keyed by the subject. A linked sign-in never rewrites the stored email.
Accounts that cannot be matched are merged by an operator, never by the sign-in itself.

A page with no `pages` row is denied, for reading and for publishing: content stored without a
row has no known owner, so no account may claim it. Every page published before accounts existed
has a row in its owner's account; the three examples linked from the public Pages index are rows
with `visibility = 'public'`.

An example deleted and published again comes back as an ordinary private page. Content left in
R2 without a row (an account row deleted by an operator cascades its pages) cannot be claimed by
anyone. `bun pages/worker/tools/orphans.ts` lists it (read-only), and
`bun pages/worker/tools/orphans.ts --delete <slug>... --confirm` deletes only the slugs named from
that list, after rechecking each against D1; a slug that has a row, or a failed check, stops the
run with nothing deleted. Both use the Pages deploy token in `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID`.

Every deploy ends with `tools/check-live.ts`: the three examples must answer 200 anonymously and a
made-up slug 404, or the run fails.

The sign-in state is bound to the starting browser by a `__Host-agentkit_oauth` cookie, and the
callback checks RFC 9207 `iss` when the issuer sends it.

An agent publishes with a short-lived AgentID token addressed to `PAGES_SERVICE_DID`, and lands
in the account of the human the token names in `act_for`. Agents enrolled in your own tenant (the
tenant founded with your account) publish to your account; others are refused. Pages cannot tell a
personal tenant from a shared one, so a co-owner's agents in your tenant are refused too. The engine
puts `act_for` in a token only when the signing key was added by the owner who enrolled the agent,
and that owner is still active. An agent whose current key someone else added, or one enrolled
before engine 0.7.12, carries no `act_for` and is refused until its owner re-enrols it with a fresh
key. The engine also mints a Pages token only for an agent holding `consumer` on the Pages service.

An owner who has never signed in to Pages gets an account from their agent's first verified token:
id = the owner's AgentID subject, email `<subject>@agentid.invalid`, and an unverified identity, so
verified-email matching never lands anyone else on it. Agents may not share from it until the owner
allows sharing on the dashboard. The owner's first browser sign-in folds it into the account that
already holds their verified email (pages and audit rows move, the placeholder account is deleted),
or else gives it their real email.

## Deployment

A push to main that changes `pages/worker` deploys it, as do release tags and manual publishes.
The publish workflow records a D1 Time Travel bookmark, then applies D1 migrations, then deploys
the Worker. Because the old Worker briefly runs against the new schema, migrations must be
additive (expand, then contract in a later release): no `DROP`, no table rebuild. Never rebuild
`users`: every child table cascades from it, and a page row lost that way reads as public.
Roll back with `wrangler d1 time-travel restore agentkit-pages --bookmark=<id from the job log>`.

The job deploys only when its commit is main's current head; any other ref, including a manual
publish of a hotfix branch, skips the deploy with a notice. There is no branch break-glass deploy:
land the fix on main, or run wrangler by hand as a recorded incident.

The publish workflow uses a D1-scoped token
for migrations and the existing Worker deployment token for the script itself. Never deploy a
Worker that references a schema migration before the migration has succeeded.

```sh
node node_modules/wrangler/bin/wrangler.js d1 migrations apply agentkit-pages --remote
node node_modules/wrangler/bin/wrangler.js deploy
```

Migration `0006` and the `SHARE_LINK_KEY` secret are hard prerequisites of the current Worker:
every private-page read selects the share columns, and `required` account mode fails closed with
`503 share key unconfigured` until the secret is set. Share tokens are
`HMAC-SHA256(SHARE_LINK_KEY, share:<slug>:<generation>)`, so the key is load-bearing for every
circulating share link — rotating it invalidates all of them at once; treat rotation as a planned
migration, never routine hygiene.

New pages are private. An R2 page without a D1 metadata row is treated as a legacy public page so
the account rollout does not break existing URLs. Claiming legacy ownership is intentionally not
automatic: there is no trustworthy owner identity in the old shared token.
