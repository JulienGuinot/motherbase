# Changelog

Every release of the platform is a `vX.Y.Z` tag on this repository. The tag must
match the root `package.json` version and have a section here: the release job
publishes that section as the release notes and refuses to run without it
(`scripts/release-notes.cjs`). Add changes under **Unreleased** as they land,
then rename that heading to the version when you cut it.

The npm packages (`@motherbase/client`, `@motherbase/cli`, ...) carry their own
versions and are published separately; see [docs/publishing-the-sdk.md](docs/publishing-the-sdk.md).

## [Unreleased]

- Studio: a value that a spreadsheet would run as a formula (`=...`, `@...`) is
  written with a leading `'` in CSV downloads. Numbers are unchanged. The REST
  API's `text/csv` answers and `motherbase inspect report` are not concerned.

## [1.7.0] - 2026-12-31

- Backups: restoring a project backup over a populated database works. It used
  to stop at `schema "auth" already exists`. It now replaces the database in one
  transaction, after a trial load in a disposable database and a safety copy,
  and a failed restore changes nothing.
- Backups: offsite copies can go to Amazon S3 or any S3-compatible service. The
  production Compose file forwards the `BACKUP_*` variables, which it did not.
  Studio shows the destination, whether it is on another server, the last
  successful backup and why the last run failed.
- Backups: `offsite` no longer depends on `STORAGE_DRIVER=s3`, and a bucket that
  cannot be used is refused when offsite is turned on. An install that had
  `offsite` on without a usable bucket now reports failed runs.
- Backups: retention only deletes the dumps the schedule wrote and, counted
  apart, the safety copies restores leave. It used to delete uploads, and any
  other object in the bucket.
- Backups: offsite copies now go in a folder named after the project's domain
  (`BACKUP_PREFIX`). Copies made by earlier releases stay at the root of the
  bucket, where Studio no longer lists or prunes them.
- Backups: uploads, restores and archive extraction no longer load the file in
  memory, nor go through the RAM-backed `/tmp`.
- Edge functions: `EDGE_MAX_WORKERS` is now a hard cap, sized to the container's
  memory by default (6 for 768 MB, was 16 and could be exceeded). Calls past it
  wait up to 5 seconds, then get a `503` with `Retry-After`. Studio shows the
  load and how many calls were refused.
- An idle project sends about 97% fewer queue queries to Postgres. New work is
  still picked up at once; the retry of a failed one can start later than before.
- Studio: the Realtime inspector no longer polls behind the page's other tabs.
- Studio loads the code editors for logs, database functions and Edge Functions
  when you open them, reducing the initial download.
- Security: Studio signs in with an `HttpOnly` cookie and no longer keeps the
  session token in `localStorage`, where any injected script could read it.
  Studio erases old tokens on first load. In production, sign in again over
  HTTPS after upgrading. The new `__Host-` cookie is scoped to the console
  host. CLI and MCP still use bearer tokens.
- Security: the API announces access token revocations to other processes over
  PostgreSQL and invalidates cached tokens on reconnect. A notification that
  still fails after three retries can be missed by another process.
- Security: REST, storage policies and realtime no longer connect to PostgreSQL
  as the superuser, but as `motherbase_api`. A `RESET ROLE` injected into one of
  their queries now reaches no session, key or setting. The role is created on
  upgrade. A function that tests `session_user = 'postgres'` sees the new name.
- Security: `better-auth` 1.7.32 and `axios` 1.23, which fix high-severity
  advisories. CI now fails on a high advisory instead of only a critical one, and
  audits the documentation site too.
- CLI: passwords and secrets can be piped in with `--password-stdin` and
  `--secret-stdin`, or typed at a masked prompt, instead of sitting in the shell
  history. The existing flags still work.
- `install.sh` and `deploy/update.sh` check the bundle's signed build attestation
  when the GitHub CLI is signed in. `MOTHERBASE_REQUIRE_ATTESTATION=1` insists.
- SQL editor: shows the first 1,000 rows of a result instead of loading all of
  it, which could take the API down, and exports every row as CSV. The API and
  `motherbase db sql` answer an error for a result over about 16 MB.
- Storage: a project's disk quota now covers its database, files and local
  backups together, as Studio said. It used to apply to each bucket separately.
  **A project already past its quota has its uploads refused after the upgrade**:
  raise the quota in Studio first.
- Realtime: allowed origins changed in Studio now apply to the socket too. It
  only read `CORS_ORIGINS`, at startup.
- Security: signing out of Studio ends the session on the server, and changing
  your password signs out your other sessions.
- Studio: the organization pages have a "Sign out" button; only a project's had
  one. Active console sessions show the browser and address they were opened from.
- Security: a page a project serves through the console's domain, from an edge
  function or a stored file, is now sandboxed and can set no cookie there. Its
  scripts could act with the operator's session. The project's own domain is
  unchanged.
- Console: a download interrupted on the project's side now fails in the browser
  instead of looking complete, and one the browser leaves stops on the project.

**Rollback.** Keep a copy of the pre-upgrade configuration and a verified
database backup. Rolling back the images leaves database migrations and the
`motherbase_api` role in place. Keep that role while any upgraded API uses it.
Before resuming scheduled backups, check the bucket and prefix. Older versions
look at the bucket root and may prune unrelated files. Keep copies in the new
prefix separate. A cookie name change requires signing in again.

## [1.6.0] - 2026-12-30

- Edge functions: `motherbase functions deploy` sends a function with its
  sibling files and `functions/_shared/`, and the project bundles them.
- Edge functions: the handler's second argument carries the verified caller
  (`(req, { caller })`), its user and its Postgres role.
- Edge functions: the check made on deploy runs under the function's own memory
  limit, so one that needs more than 128 MB to load can be saved.
- REST: `date` and `timestamp` values are returned as Postgres writes them
  (`"2026-11-02"`, `"2026-11-02T10:00:00"`), no longer converted to a UTC
  instant that could fall on another day. Code that expected the `Z` form has
  to be adapted; `timestamptz` is unchanged.
- REST: `jsonb` and pgvector `vector` columns accept a JSON array.
- Generated types describe the columns of a `RETURNS TABLE` function.
- Studio: the Table editor shows rows only. A table's columns are in Database ›
  Tables, its indexes in Database › Indexes and its policies in
  Authentication › Policies.
- Studio: Connect shows the database, S3, types and DNS one tab at a time, and
  slow SQL queries are one sortable list with a severity.

## [1.5.0] - 2026-12-23

Update the Console and the projects together: on a project that runs an older
API, the SQL editor answers 404 to operators below `admin`.

- Security: a write from an origin the CORS settings do not allow no longer
  acts with the user's session cookie, and the Console refuses cross-origin
  writes and form bodies.
- Security: the SQL editor of an operator without `secrets.manage` connects as
  a role that is no superuser and cannot read `auth`, `platform` or `vault`.
  Schema changes, migrations, RLS policies, pg cron and the index advisor now
  take `secrets.manage`, so `developer` and `member` lose them.
- Security: image transforms run two at a time behind a bounded queue, with a
  render cache and a cap on AVIF size.
- Security: large admin bodies are parsed after the admin check, the Traefik
  deny rules ignore case, Traefik's Docker proxy is read only, and an edge
  function cannot open a raw connection to a private address.
- Security: `next` and other dependencies updated past their advisories.
- REST: statements stop after 3 s for `anon` and 8 s for `authenticated`, and
  `DELETE` works on a table without an `id` column.
- Request logs are inserted with one fixed statement, which no longer floods
  `pg_stat_statements`.
- The default global rate limit is 5000 requests per window. A project that
  saved its own value keeps it.

## [1.4.0] - 2026-12-18

- Studio: Project Settings has a page per section, grouped (Project, Access,
  Security, Messaging, Data, Server), with a search over every setting,
  including those that live in a product. General holds the project's own
  settings: services, resource quota, deployment and the danger zone.
- Studio: every setting is edited in one place. SMTP and Twilio are under
  Project Settings › Email and SMS; data, log and realtime retention share one
  page; backup schedule, export and clone are in Database › Backups; token and
  session policy is in Authentication › Sessions; console appearance and
  profile are in Your account. Old `/settings#key` links redirect.
- Studio: CORS shows the console override with the deployment's
  `CORS_ORIGINS` read-only beside it.
- Studio: settings forms share one save bar (Ctrl/Cmd+S), and leaving a page
  with unsaved changes asks first.

## [1.3.0] - 2026-12-17

- Setup asks whether a VPS runs one project or many (`--single-project`). For
  one, Studio, edge functions and realtime are opt-in, and the project is sized
  to the server instead of the small tier. Existing installs are unchanged.
- The Console can run without Studio (`CONSOLE_STUDIO_ENABLED=false`), driven by
  the CLI alone.
- Realtime can be turned off per project, like edge functions.
- A project created without a domain in production gets `<name>.<base domain>`
  instead of an error.
- CLI: `projects runtime`, `projects limits --disk`, `projects create
  --edge-functions/--realtime`, and `login` replaces a temporary password.
- Studio redesign: higher contrast in both themes, orange as the one action
  colour, crisp panel borders, a vector logo, and rebuilt charts. Usage ranks
  containers by CPU and memory, and the project overview charts log lines by
  source.
- Security: `cross-spawn`, `websocket-driver`, `engine.io` and `ws` updated past
  their published advisories.

## [1.2.1] - 2026-11-29

- Studio: the console reports its real version (the server package said
  1.0.0), and Settings shows the signed-in operator instead of the proxy's
  service identity.
- Studio: the project overview's Advisor card counts the same findings as the
  Advisor page, and the "Compute" card is now "Host CPU", since it counts the
  host's cores rather than the project's CPU cap.
- Studio: shortcut hints read Ctrl off Apple platforms; an all-zero chart no
  longer gets a 0 to 400% axis; labels are sentence case throughout.
- Studio: search boxes have accessible labels and a clear button, pager
  buttons have names, and the Logs sources become a pill bar on small screens.

## [1.2.0] - 2026-11-28

- Security: the Data API roles (`anon`, `authenticated`, `service_role`,
  `PUBLIC`) lose every privilege on the `auth` and `platform` tables, and on
  the `storage` and `realtime` tables except `storage.files`,
  `storage.buckets`, `storage.objects` and `realtime.messages`. Row level
  security is on for every table in those four schemas. Before this, a
  SECURITY INVOKER function called through the Data API could read
  `auth.account`, `auth.session`, `auth.twoFactor` and `auth.jwks`. The
  migration applies on upgrade.
- A SQL batch (`motherbase db sql`, the Studio SQL editor) runs as one
  transaction: a failing statement rolls the whole batch back, and a
  `ROLLBACK` in it is honoured. Statements that cannot run in a transaction
  (`VACUUM`, `CREATE INDEX CONCURRENTLY`, ...) must be sent alone.
- Webhooks, project and bucket, are signed with the Standard Webhooks headers
  (`webhook-id`, `webhook-timestamp`, `webhook-signature`) and retried after
  5s, 30s, 2m and 8m on a network error, 408, 425, 429 or 5xx. Each webhook
  has a `whsec_` secret, shown and rotated in Studio or with
  `motherbase webhooks rotate-secret`.
- Push: a secret API key can send, `userIds` sends to up to 1000 users in one
  call, and the SDK gains `client.notifications` (`registerDevice`,
  `unregisterDevice`, `send`).
- Auth: a magic link, OTP, verification or reset email, or an SMS code, asked
  of a project with no provider for that channel now answers 503
  `email_provider_not_configured` / `sms_provider_not_configured` instead of a
  200 that sent nothing.

## [1.1.1] - 2026-11-18

- A project with its edge runtime turned off no longer counts the edge
  container's CPU and memory in its quota: the quota form hides the edge row,
  and metered usage, the usage pages and resource alerts leave it out. The
  stored edge limits are kept for when the runtime is turned back on.
- Studio on phones: on Authentication, Database, Integrations and
  Observability pages, content now scrolls under the navigation pill as on
  every other page, instead of stopping above a fixed empty band.

## [1.1.0] - 2026-11-15

- Local mode: each project's API is also published on `127.0.0.1:<port>`
  (`54420` up, derived from its database port) and Connect reports that URL.
  `<name>.localhost` resolves only in browsers, so an app's SSR, route handlers
  and scripts got `ENOTFOUND` and saw the backend as down. Existing local
  projects get the port on their next start.
- Per-project runtime options, under **Backend control → Runtime**: turn the
  edge runtime container off for a project that runs no functions, and
  auto-pause a project after a delay without requests. Both are off by default
  for existing projects; a paused project stays stopped until someone starts it.
- Fewer database round trips per REST request: the RLS check rides on the
  statement that sets the request context, a resolved project key is remembered
  for 30 seconds (revoking one through the API forgets it at once), and a
  session the server reads for itself no longer gets a signed `set-auth-jwt`.
- The data plane (REST, storage, realtime broadcast) accepts the access token
  from `/api/auth/token` as a bearer and takes the caller from its claims, with
  no database query. Every token now carries `email`, `user_role`,
  `is_anonymous`, `user_status` and `iat_ms`. A token is refused before it
  expires when its session ends, its user changes, a backup is restored or the
  API restarts, in the API process that made the change; a change made in SQL
  or by another instance waits for the token's expiry.
- `@motherbase/client` sends that token on REST and storage requests, minted in
  the background and held in memory; the stored session and `access_token` are
  unchanged. `createClient(url, key, { accessTokens: false })` turns it off, and
  `createServerClient` from `@motherbase/ssr` always does.

## [1.0.0] - 2026-11-12

First public release.

- One VPS, one wildcard DNS record, any number of isolated projects, each with
  its own Postgres, storage, API, auth and Project Studio, run from the Platform
  Console.
- One-line install, `curl -fsSL https://www.motherbase.site/install.sh | bash`:
  downloads this release's bundle, refuses it unless its SHA-256 matches, and
  runs `setup.sh`. Every release bundle also carries a signed build provenance
  attestation.
- Releases are tags. Installs and `./deploy/update.sh` take the latest release,
  never the head of `master`.
- The documentation site lives in `website/`, next to the code it describes.
- Edge functions use the host's outbound proxy settings when it has them, so
  `npm:` and `jsr:` imports work on hosts that can only reach out through one.
- The server validates requests with zod 4, and the security overrides in
  `package.json` now reach the lockfile.
- `auth.users` follows Better Auth's user model, one column per fact. `name` is
  derived from `firstName`/`lastName` by a trigger, and `updateUser({ name })`
  sent alone over them answers 400. The avatar is Better Auth's `image` (the
  `imageUrl` column is merged into it). The legacy `googleId`/`appleId` columns
  become `account` rows. `client.auth.updateUser({ firstName, lastName })` is
  typed, and `UserProfileForm` edits first and last name.
- Indexes on `apikey.key`, `apikey.configId` and `passkey.credentialID`, which
  Better Auth looks them up by.
