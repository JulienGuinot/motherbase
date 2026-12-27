# Changelog

Every release of the platform is a `vX.Y.Z` tag on this repository. The tag must
match the root `package.json` version and have a section here: the release job
publishes that section as the release notes and refuses to run without it
(`scripts/release-notes.cjs`). Add changes under **Unreleased** as they land,
then rename that heading to the version when you cut it.

The npm packages (`@motherbase/client`, `@motherbase/cli`, ...) carry their own
versions and are published separately; see [docs/publishing-the-sdk.md](docs/publishing-the-sdk.md).

## [Unreleased]

After updating the server, update each project from its **Settings > General >
Version**: they no longer move on their own.

- Changed: updating the server leaves every project on its release. `setup.sh`
  used to restart the API of each running project on the new one.
- Updating a project backs up its database, switches the API, edge runtime and
  PostgreSQL together, and goes back by itself if the API does not answer.
  `motherbase projects rollback` undoes one that succeeded.
- A Motherbase migration that fails no longer keeps every release, the previous
  one included, from starting.
- The Console says when a new release is out without being configured. It reads
  Motherbase's GitHub releases; `UPDATE_CHECK_URL=off` turns that off.
- Fixed: a project's own `API_IMAGE` was ignored: the server's always won.
- Fixed: restoring a backup over the project it came from. It stopped at
  `schema "auth" already exists` and changed nothing. A restore now empties the
  database and loads the dump in one transaction, works with dumps already
  taken, and saves the current database first. The staging clone had the same
  defect.
- Backups leave the server. Set one S3 destination in **Org settings > Backups**
  and every project copies its nightly dump and its changed files there. Nightly
  dumps are now on by default in Console projects.
- The Console archives every project's encryption key and its own accounts to
  the same place once a day, encrypted with a recovery passphrase.
- The newest dump is restored into a scratch database every week to prove that
  it can be.
- Off-site copies are refused when the only S3 storage is the project's own
  MinIO: they reported success and stayed on the same disk.
- Edge functions stream their response, and carry bytes both ways: an image used
  to come out corrupted. A request body can be of any type, up to
  `MAX_UPLOAD_MB`.
- The `websocket` and `image-transform` function templates are gone: neither
  could run here. Storage resizes images on its own. A `streaming` one is new.
- A project stopped by auto-pause starts again on the next request, which waits
  for it. It used to answer `404` until someone pressed **Start**.
- Webhooks and `postgres_changes` hear every write to a `public` table. They used
  to hear only the REST API: an `rpc()` function, a trigger, a cron job, the SQL
  editor and a direct connection were silent. A webhook on `*` receives more
  than before.
- MinIO is optional. A project created with **Run MinIO for file storage** off
  (`projects create --minio off`) keeps its files on the API's volume: one
  container and 256 MB less, and no download of its image.
- The `local` storage driver signs download and upload URLs, enforces a quota
  (`STORAGE_QUOTA_GB`), and answers `https` URLs in production.
- Fixed: the S3 endpoint shown in Storage and signed image URLs were `http` on a
  project served over `https`.
- Invite Console users by email: they choose their own password from a link. The
  sign-in page has a **Forgot your password?**. Without a mail server, the link
  is shown to the owner to pass on.
- The Console sends alerts by email as well as by webhook, set in **Org settings >
  Notifications**: a project that stopped answering, a failed backup or job, a
  server disk filling up, a project at its limits, and when each is over.
- Changed: the JSON body of a plain alert webhook is now `kind`, `project`,
  `title`, `detail`, `resolved`, `at`.
- Changed: CPU and memory alert thresholds are one server setting. The Projects
  page used to keep its own in the browser.
- A single failed backup now raises a job alert, instead of three in a row.
- Fixed: the organization's AI key never reached the projects. It was written to
  `.env.prod`, and the Compose file did not pass it to the API.
- Fixed: changing an organization's AI key or a custom domain started projects
  that were stopped.
- Removed: the Billing page of Studio and `CONSOLE_BILLING_ENABLED`. It was off
  by default and billed nothing.
- Fixed: on a Console install, a push to the connected GitHub repository
  deployed nothing: the webhook was registered on the Console's address. Choose
  the repository again (**Database > Migrations > Change**) to register it anew.
- Changed: a pull request opens a **branch** of the project its repository is
  mapped to, with that project's schema and the pull request's own migrations.
  It used to open an empty project, and the shipped Compose file passed none of
  the settings that turned it on. `PREVIEW_REPOS=owner/repo=project` replaces
  `PREVIEW_ENABLED` and `PREVIEW_REPO_ALLOWLIST`. Pull requests from forks are
  refused: the branch runs their SQL.
- Fixed: merging or rebasing a branch gave its migrations new versions, so the
  next `db push` or Git deploy of the same files ran them a second time.
- Removed: vanity subdomains, a second name under the platform domain. Change
  the project's domain, or add a custom one. One that is active keeps working.
- Removed: the `file_fdw` wrapper, which read files of the database container
  that nothing could put there. A server made with it can still be dropped.
- Studio: enumerated types, roles, column privileges and publications are under
  **Database > Advanced**.
- The integration catalogue is down to Stripe, Slack, Resend, GitHub, OpenAI and
  Anthropic. The fifteen others are recipes to paste, in the docs under **Edge
  function recipes**. Functions already installed from them keep running, with
  their secrets, and are managed under Edge Functions.
- Console: the role `member` is gone. It granted exactly what `developer` does;
  accounts that have it are shown and treated as `developer`, and the users API
  no longer accepts it. Organization membership roles are unchanged.
- CLI: one name per command. `backups list|create|restore|config` replaces
  `db backup`, `db backups` and `db restore`, `functions download` replaces
  `functions pull`, and `migration` replaces `migrations`. The old names still
  run, say the new one on stderr, and are out of the help and the reference.
- SDK: `client.db` is frozen. It stays supported; new query features go to
  `from()` only. `realtime.watchTable()`, already deprecated, goes in the next
  major version.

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
