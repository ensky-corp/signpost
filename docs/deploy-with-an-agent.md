# Deploying Signpost with an AI agent

This guide is a checklist for an AI agent (Claude Code, Codex, Cursor, ...) deploying Signpost to a human's Cloudflare account. Follow the steps in order. Each step says what to run, how to verify it worked, and when to stop and ask the human.

Reference material: [design.md](design.md) (behaviour), the [README](../README.md) (overview), [wrangler.jsonc](../wrangler.jsonc) (the config you will edit).

## Rules for the agent

- Never print a secret, a token or a key into a file, a log, a commit message or the chat. Secrets live in `wrangler secret put`, entered by the human if needed.
- Stop and ask the human whenever a step needs a permission you do not have, costs money beyond the Workers Paid plan, or touches DNS or routes on a hostname that already serves traffic.
- Do not skip a verification. If one fails, report the exact command and output before trying anything else.
- Use example.com style placeholders in any notes; real hostnames stay in `wrangler.jsonc`, which is not committed (this repository's config is a template, see its header comment).

## Step 0 — Check prerequisites

Run:

```sh
node --version    # needs 22 or newer
pnpm --version
wrangler --version
wrangler whoami
```

Verify:

- `wrangler whoami` prints an account name and account id. Note the account id — it goes into `CF_ACCOUNT_ID` later.
- If wrangler is not logged in, run `wrangler login` and have the human complete the browser flow.

Stop and ask the human:

- To confirm the account is on the **Workers Paid plan** (US$5/month). `wrangler whoami` does not show the plan, so this needs the human or a dashboard look.
- To confirm that the admin host and every mount host are **zones in this Cloudflare account** (dashboard → Websites, or the human just knows). Wrangler has no command to list zones; `wrangler deploy` in a later step fails if a route points at a host that is not a zone here, but checking now avoids surprises.
- Which email addresses may sign in to the admin UI, and the report time zone (IANA name, for example `Asia/Taipei`).

## Step 1 — Clone and install

Run:

```sh
git clone https://github.com/ensky-corp/signpost
cd signpost
pnpm install
pnpm typecheck
```

Verify: `pnpm typecheck` finishes without errors.

## Step 2 — Create the D1 database

Run:

```sh
wrangler d1 create signpost
```

Then edit `wrangler.jsonc`: put the printed `database_id` into the `DB` binding's `database_id`. Keep `migrations_dir` as `migrations` and `database_name` as `signpost`.

Enable **read replication** for the database so the redirect path reads the nearest replica: [read replication docs](https://developers.cloudflare.com/d1/best-practices/read-replication/). Wrangler cannot toggle this; it is set for the database in the dashboard (or over the Cloudflare REST API). If your credentials cannot do it, give the human the exact dashboard steps and wait for them to confirm.

Verify:

```sh
wrangler d1 info signpost
```

prints the database with the id you put in `wrangler.jsonc`.

## Step 3 — Fill in the configuration

Edit `wrangler.jsonc`. Every key below already exists in the file; replace the placeholder values.

| Key             | Value                                                                                                                                 |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `ADMIN_HOST`    | The admin hostname, for example `links.example.com`. No mount may use this host.                                                      |
| `MOUNTS`        | One `{ host, prefix, fallback }` per short-link host. `prefix` starts and ends with `/`; `/` mounts a whole host. One mount per host. |
| `REPORT_TZ`     | The human's report time zone.                                                                                                         |
| `CF_ACCOUNT_ID` | The account id from step 0.                                                                                                           |
| `AE_DATASET`    | The Analytics Engine dataset name. Keep it equal to the `EVENTS` binding's `dataset` (`signpost_events` by default).                  |

Then add the routes. The admin host gets a custom domain; each mount gets either a route pattern (prefix mounts) or a custom domain (whole-host mounts):

```jsonc
"routes": [
  { "pattern": "links.example.com", "custom_domain": true },
  { "pattern": "example.com/go/*" },
  { "pattern": "go.example.com", "custom_domain": true }
]
```

Include only the entries that match the human's mounts. Every mount must have a matching route or custom domain, and routes must not overlap the admin host.

Verify:

```sh
wrangler deploy --dry-run
```

builds the Worker and validates the config without publishing anything.

Stop and ask the human before adding any route whose hostname already serves traffic, or that an existing Worker already claims (for example taking over `example.com/*` from another Worker). A custom domain takes over the hostname's DNS at deploy time.

## Step 4 — Cloudflare Access for the admin host

The admin host must be protected by a self-hosted Access application. Wrangler's login token cannot manage Access applications, so unless you have been given credentials that can, prepare exact dashboard steps for the human and wait:

1. Zero Trust dashboard → Access → Applications → **Add an application** → type **Self-hosted**.
2. Domain: the admin host, for example `links.example.com`.
3. Add a policy: Allow, Include, Emails: the addresses the human named in step 0.
4. After saving, open the application's detail page and copy the **Application Audience (AUD) tag**.
5. Note the **team domain** from the Zero Trust overview page (for example `example.cloudflareaccess.com`, without a scheme).
6. Optional, needed only for MCP clients that log in with OAuth: on the same application, turn on **Managed OAuth**.

When you have the AUD and team domain, put them into `wrangler.jsonc`:

- `ACCESS_AUD` = the AUD tag.
- `ACCESS_TEAM_DOMAIN` = the team domain, no scheme.

Verify: the values are copied exactly (AUD is a long opaque string; the team domain has no `https://` prefix).

## Step 5 — Analytics Engine SQL token

The Worker queries the Analytics Engine SQL API with an account API token that has only the **Account Analytics: Read** permission. You must not see this token.

Give the human these steps and wait:

1. Cloudflare dashboard → My Profile (top right) → **API Tokens** → Create Token.
2. Create a custom token with a single permission: Account → Account Analytics → **Read**. Account Resources: this account.
3. Copy the token and run this themselves, pasting the token when prompted:

   ```sh
   wrangler secret put AE_SQL_TOKEN
   ```

Verify (safe, shows names only):

```sh
wrangler secret list
```

lists `AE_SQL_TOKEN`.

## Step 6 — Apply migrations and deploy

Run:

```sh
wrangler d1 migrations apply signpost --remote
wrangler deploy
```

Verify:

- The migrations command lists the applied migrations and no pending ones.
- `wrangler deploy` prints the Worker name, the custom domains and the routes from step 3.

This is the step that creates the custom domains and routes. If the human has not confirmed the hostnames, go back to step 3.

## Step 7 — Verify the deployment

- Without logging in, `curl -sS -o /dev/null -w "%{http_code}\n" https://links.example.com/api/v1/links` prints `401` (a non-browser request has no Access session). The same URL in a browser redirects to the Access login page (`cloudflareaccess.com`).
- Log in with one of the allowed emails, open the admin UI, and create a test link (for example path `test/agent` pointing at `https://example.com/`).
- Check the redirect:

  ```sh
  curl -sI https://example.com/go/test/agent
  ```

  shows the link's redirect code (default 302) with a `Location` header to `https://example.com/`. A change reaches visitors within about a minute (replica lag plus cache TTL), so retry once if the first request misses.
- Delete the test link in the admin UI.
- Optional, if Managed OAuth is on and the human uses Claude Code, add the MCP server and call `list_links`:

  ```sh
  claude mcp add --transport http signpost https://links.example.com/mcp
  ```

Stop and ask the human if the admin UI does not load, the redirect does not appear, or Access does not accept an allowed email.

## Step 8 — Upgrading later

Run:

```sh
git pull
wrangler d1 migrations apply signpost --remote
wrangler deploy
```

Migrations are forward-only: apply them in order and never edit an applied migration. Wrapper deployments (the repository pinned as a dependency of a thin Worker) upgrade by bumping the pinned git tag instead of `git pull`.
