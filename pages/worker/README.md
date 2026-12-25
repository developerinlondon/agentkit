# AgentKit Pages Worker

The Worker serves three isolated origins from one deployment. People sign in through Neutron Core.
Page ownership and sharing stay in D1. User-authored HTML is confined to the Pages
origin and never shares an origin or session cookie with the account dashboard.

```mermaid
flowchart LR
  browser[Browser] -- OIDC code + PKCE --> core[id.neutroncore.ai]
  browser -- host-only session --> account[account.agentkit.sbs]
  account -- page-scoped 10 minute capability --> pages[pages.agentkit.sbs]
  browser -- capability or share link --> pages
  cli[Publish skill] -- device token --> account
  core -- signed service call, POST /mcp --> account
  site[Site deploy] -- site token --> apex[agentkit.sbs]
  account --> worker[Pages Worker]
  pages --> worker
  apex --> worker
  worker --> d1[D1 metadata and ACLs]
  worker --> r2[R2 rendered HTML]
```

## Bindings and configuration

| Name                  | Kind     | Purpose                                     |
| --------------------- | -------- | ------------------------------------------- |
| `PAGES`               | R2       | Site and rendered page bodies               |
| `DB`                  | D1       | Users, sessions, devices, pages, and grants |
| `SITE_TOKEN`          | Secret   | Marketing and documentation deployment only |
| `SHARE_LINK_KEY`      | Secret   | HMAC key share tokens are derived from      |
| `ACCOUNT_MODE`        | Variable | `required` fails closed without D1          |
| `ACCOUNT_URL`         | Variable | Trusted dashboard and account API origin    |
| `PAGES_URL`           | Variable | Untrusted rendered-page origin              |
| `ACCOUNT_OIDC_ISSUER` | Variable | Neutron Core issuer for human sign-in       |
| `OIDC_ISSUER`         | Variable | AgentID issuer for agent publishing only    |
| `OIDC_CLIENT_ID`      | Variable | Neutron Core public PKCE client ID          |
| `CORE_SERVICE_DID`    | Variable | Audience of Neutron Core calls to `/mcp`    |
| `MAX_PAGES_PER_USER`  | Variable | New-page quota; 1000 here, 100 when unset   |

`PUBLISH_TOKEN` may remain bound during migration, but account mode ignores it for page writes.
`SITE_TOKEN` remains independent and cannot address the page keyspace.

Private reads redirect through `ACCOUNT_URL/access`, which validates the signed-in owner or invite
and returns a random capability scoped to one page for ten minutes. The account cookie is host-only;
it is never sent to `PAGES_URL`. Removing an invite deletes that user's active capabilities.

## Accounts and identities

`users.id` is the key every table references and is never rewritten. `identities` maps each sign-in
(provider, subject) to an account; migration `0007` links every pre-AgentID account to its Assay
subject. People must sign in with a verified email. The account issuer and subject identify a reader.
A first sign-in can link to an existing verified account by email if no other subject from that
issuer has claimed it. Otherwise a new reader gets a separate account. A linked account follows
changes to the verified address unless another account already holds it. Reading private pages
still requires page access. Registering an account grants no agent publishing rights.
Accounts that cannot be matched are merged by an operator, never by the sign-in itself.

Every page lives on one origin, so the Worker serves published HTML with a CSP `sandbox` and
each document gets an opaque origin of its own. A page's script therefore has no `localStorage`,
`sessionStorage`, cookies, IndexedDB or service worker (they throw `SecurityError`), and cannot
reach another page, window or frame on the host. Inline scripts, downloads and new tabs work.

The owner reads a page inside a sandboxed frame, where a link cannot navigate: the page it names
would refuse to be framed. The Worker adds a small script to the framed copy only, which sends
links that leave the page to a new tab (`rel="noopener"`). In-page `#` links stay, and pages need
no republishing. Navigation a script starts itself (`location.href = ...`) is not covered, nor is
a page that calls `Event.prototype.stopImmediatePropagation` directly, or
`Event.prototype.stopPropagation` from a window capture listener: its own links stay blank.

Each publish stores a new object and then points the row at it (`content_key`), so a slow write
never replaces newer content. A publish that finds its page deleted or handed on discards what it
stored and answers 409 (`conflict` for Core).

A deleted page's slug stays with the account that had it (`released_slugs`): that account can
publish it again, no other can. An account holds at most 1000 such slugs; past that, a deleted
slug is free for anyone.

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

`orphans.ts --stale` lists objects a live page no longer points at (a discard that failed, or a
publish that died between storing and pointing), and `--delete-stale --confirm` removes them after
rechecking each row. Objects younger than an hour are left alone.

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

## Neutron Core service endpoint

Agents connected to Neutron Core publish and share pages through `POST /mcp` on the account host,
a stateless MCP endpoint with the tools `publish_page`, `list_pages`, `read_page`, `share_page`
and `delete_page`. Core signs each request with its own key (`ACCOUNT_OIDC_ISSUER`): the token is
addressed to `CORE_SERVICE_DID`, lives at most 60 seconds, names the calling agent and its
organisation, carries the SHA-256 of the body and is accepted once. A request that fails any of
that gets a bare 401, with the reason in the Worker log. An expected refusal is an ordinary tool
result with `ok: false`, an `error` code and a `message`, because Core drops the text of error
results.

An organisation maps to an account through `identities` (`neutroncore-org`, organisation id). An
operator may link an organisation to an existing account, as `0011` does for one. Otherwise the
first publish creates an account that no person can sign in to, with agent sharing allowed.

The link to hand out is `share_url`: the plain `url` of a page with a chosen slug asks for
sign-in even when it is shared. On an update `share: false` turns the link off before the new
content is stored, and leaving `share` out keeps the current setting.

An agent reads every page its organisation's agents published, and changes, shares or deletes
only its own. Nothing else in a linked account is visible through the endpoint. The agent page
quota, the per-agent and per-account write limits and `page_audit` (`via = 'neutroncore'`) apply.

Core reads at most 64 KiB of a reply, so both reading tools page their answers. `read_page` takes
`offset` and returns `total`, `next_offset` (null at the end) and `version`, a hash of the whole
page; offsets count Unicode characters. `list_pages` takes `offset` and returns `next_offset`,
which can come before `limit` is reached. A page published this way is at most 1 MB.

## Deployment

A push to main that changes `pages/worker` deploys it, as do release tags and manual publishes.
The publish workflow records a D1 Time Travel bookmark, then applies D1 migrations, then deploys
the Worker. Because the old Worker briefly runs against the new schema, migrations must be
additive (expand, then contract in a later release): no `DROP`, no table rebuild. Never rebuild
`users`: every child table cascades from it, and a page row lost that way reads as public.
Fix forward. **Rolling back is not safe on its own.** A Worker from before content keys (any
commit before 26d7a085, which added them) reads only `pages/<slug>/index.html`, so every page
published since answers 404 under it. 26d7a085 and later need none of this. A database restore
(`wrangler d1 time-travel restore agentkit-pages --bookmark=<id from the job log>`) has the same
effect by itself: it points rows at objects that later publishes have deleted. A restore also
rewinds the pause and can remove its table, which fails every publish and delete: after a restore,
apply migrations again, then check the pause (the tool's dry run prints it).

To roll back to a Worker from before content keys, in this order, with
`bun pages/worker/tools/rollback.ts`. The pause works only while the live Worker knows it: one from
before `0016_settings.sql`, 26d7a085 included, ignores it. Reverting on main also removes these
tools, so keep a checkout of this version. Each page costs about four Cloudflare API calls and the
limit is 1,200 per five minutes, so past roughly 300 pages a run stops with an error: run it again
after five minutes.

1. `--pause`. Publish, update and delete now answer 503; reading carries on. It is a database row,
   so it needs no deploy. Wait a minute for publishes already under way.
2. No flag names the pages; `--confirm` copies each one's content to the old key and drops its
   pointer. It exits non-zero while any page is left: run it again. A page whose object is missing
   fails every time: publish it again (`--resume`, publish, `--pause`) or delete it.
3. Deploy the older Worker. It does not know about the pause, so publishing is open again once it
   is live. **Never run `rollback.ts --confirm` after this point.**

To roll forward again:

1. Deploy the newer Worker. The pause row is still there, so publishing is closed again.
2. Wait a minute again, for writes the older Worker had under way. `--carry-forward` lists pages that still hold a pointer while the older Worker has written the
   old key since (none, if step 2 above exited 0); `--carry-forward --confirm` takes those writes up.
3. `--resume`.
4. Run `orphans.ts` and `orphans.ts --stale`: a page deleted while its content sat at the old key
   leaves its earlier object in storage (never served).

**Do not run `orphans.ts --delete-stale` after a rollback until `--carry-forward` lists nothing.**
The newest content of a page lost to a database restore is still in storage under
`pages/<slug>/v/` and can be copied back by hand.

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
