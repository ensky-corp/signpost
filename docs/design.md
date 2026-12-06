# Signpost design

Signpost is a URL shortener that runs entirely on Cloudflare Workers. One deployment serves short links on any number of hosts and path prefixes (for example `example.com/go/` on one site and `shop.example/` on another) and has one admin host behind Cloudflare Access.

This document is the product design. It is the source of truth for behaviour; the README explains how to run it.

## Goals

1. Create, read, update and delete short links.
2. Click statistics and campaign reports.
3. REST API (with OpenAPI) and an MCP server, so scripts and AI agents can manage links.
4. Authentication only through Cloudflare Access (people, service tokens, OAuth for MCP clients). Signpost has no user table and no passwords.
5. Built from Workers platform services only.
6. Mount on any host and any path prefix, including the root (`/`).
7. UTM management: per-link UTM fields and reusable presets.

## Who uses it

- **A person in the admin UI** (browser, Access login): creates links, reads reports, edits presets.
- **Scripts and agents** (REST or MCP with an Access service token, or MCP with Access Managed OAuth): create links while publishing content, read click counts.
- **Other Workers in the same account** (RPC through a service binding): create links and read click counts without going over HTTP.
- **Visitors** following a short link: must get a fast redirect; never see the admin.

Admin traffic is small (tens to hundreds of requests a day). Redirect traffic is public and can be large or hostile.

## Services

D1 (with read replication), Analytics Engine, Cache API, Cron Triggers, Cloudflare Access. No KV, Durable Objects, Queues or R2.

## Data model

### Mounts (configuration, not data)

Declared in `wrangler.jsonc` vars as a list of `{ host, prefix, fallback }`:

- `prefix` starts and ends with `/`; `/` (the whole host) is allowed.
- **One mount per host.** A link is therefore identified by `(host, path)`.
- No mount may be on the admin host.
- Every mount must have a matching Workers route (or custom domain). A test checks the config for this.
- `fallback` is where unknown, malformed, expired or disabled paths redirect.

### Paths

- The path is what follows the prefix. Segments are separated by `/`, may be multiple, and are case-sensitive.
- Each segment matches `[A-Za-z0-9._~-]+`; empty segments, `.` and `..` are rejected.
- Whole path (without prefix): 1–200 characters.
- A request whose path fails these rules redirects to the fallback without touching the database.
- A link's target must be `http` or `https` and must not point at any mount (no redirect loops).

### Tables (D1)

- `links`: `id`, `host`, `path` (unique together), `target_url` (without UTM), `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`, `status` (`active` / `disabled`), `expires_at`, `redirect_code` (default 302), `external_ref` (unique, nullable), `tags`, `version`, `created_by`, `updated_by`, `created_at`, `updated_at`, `deleted_at`.
- `link_daily`: primary key `(link_id, day, source)`; `source` is `ae` (rolled up from Analytics Engine) or `import` (migrated history). Reads sum the sources.
- `utm_presets`: `name` unique, the five UTM fields.
- `settings`: key/value.
- `rollup_runs`: one row per rollup window run, for observability and reruns.

## Redirect path

Public traffic never reads the primary database.

1. Zone-level automatic DDoS protection (Cloudflare default).
2. Path validation (above). Invalid → fallback.
3. Cache API lookup of the **lookup result** (never the 302 response itself, which is `no-store`). Found: 60 s TTL. Not found: 15 s TTL. A cached hit still checks `expires_at`.
4. Nearest D1 read replica (`withSession("first-unconstrained")`).
5. Not found → fallback.

Every request runs the Worker; every click and every miss is written to Analytics Engine (`kind: click | miss`). Misses are not clicks.

Response: the link's redirect code (default 302), `Cache-Control: no-store`, `Referrer-Policy: no-referrer`. `GET` counts; `HEAD` redirects without counting; other methods get 405. UTM fields are appended to the target, replacing parameters with the same name.

There is no rate limiting rule by default. A flood costs Worker requests (Workers Paid: US$0.30 per million after 10 million a month, https://developers.cloudflare.com/workers/platform/pricing/). Self-hosters who want one can add a WAF rate limiting rule on their zone.

## Consistency

Only the public redirect reads replicas. The admin UI, REST, MCP, RPC and the rollup read and write the primary database directly, without bookmarks. Admin traffic is small, so the extra latency is acceptable, and every writer sees every other writer's latest change. This also suits stateless MCP, which cannot carry a bookmark between calls.

A change reaches visitors within about a minute (replica lag plus cache TTL). This is typical, not guaranteed by Cloudflare. The admin UI shows "takes effect in about 1 minute" next to links updated less than a minute ago.

## Statistics

- Per click: country, referrer host, device type, browser (including in-app browsers such as Threads, Instagram and LINE), OS, bot flag. No IP address, no full user agent.
- An hourly cron rolls Analytics Engine data up into `link_daily`. The window is the last 2 days back from midnight in `REPORT_TZ`; reruns produce the same result; D1 writes are batched. A manual rerun can pass `days` (1–90) to recover after the Analytics Engine read token was broken for more than 2 days.
- Click totals and time series come from D1 (kept forever). Breakdowns (country, referrer, device…) query Analytics Engine directly (90-day retention; older ranges are labelled "last 90 days").
- All inputs to Analytics Engine SQL are strictly validated before the query string is built, because the SQL API has no parameter binding.
- CSV export guards against formula injection.

## One service layer, four entry points

- **REST**: Hono with zod-openapi; the OpenAPI document is generated.
- **MCP**: stateless `createMcpHandler` (Streamable HTTP) with an allowed-hostnames list.
- **Admin UI**: server-rendered HTML, English and Traditional Chinese.
- **RPC**: a `WorkerEntrypoint` for other Workers in the same account.

All four call the same service functions; validation lives in the service layer.

## Authentication

One Access application covers the admin host (UI, `/api/v1`, `/mcp`), with Managed OAuth turned on so MCP clients can log in. The Worker verifies the `Cf-Access-Jwt-Assertion` JWT itself (issuer, audience, expiry). The caller is the `email` claim (a person) or the `common_name` claim (a service token); with neither, the request is refused. Writes sent by a browser (they carry `Origin` or `Sec-Fetch-Site`) must come from the admin origin; Access forwards its cookie on every request, service tokens included, so the cookie cannot identify a browser. RPC callers pass `createdBy` explicitly.

## Semantics

- **Soft delete**: deleted links keep their path reserved.
- **Optimistic locking**: updates carry `version` and run as one conditional `UPDATE`; a stale version returns 409.
- **Idempotent create with `external_ref`**: repeating a create with the same `external_ref` returns the existing link when `host`, `path`, `target_url` and the UTM fields match. Different content, or a deleted original, returns 409. Two concurrent creates are resolved by the unique index: the loser re-reads and returns the winner (or 409), never 500.

## UTM

- Five fields, appended at redirect time.
- Presets are copied when applied, not linked: changing a preset later does not change existing links.
- Create and update in REST, MCP and RPC accept `utm_preset` (a preset name): the preset's values are copied first, then fields given explicitly by the caller override them. On update, fields not given keep their current values.
- Validation only applies when any UTM field is set: required fields, automatic lower-casing, a fixed character class; invalid values return 400.
- Campaign reports group clicks by each link's **current** UTM values. When editing a link's UTM, the admin UI shows how many clicks will move between campaigns.

## Possible evolution

| Change                                                                              | Likelihood | How it plugs in                                                               | Cost if we guessed wrong |
| ----------------------------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------- | ------------------------ |
| A new client platform for an existing user (for example another social network)     | High       | Add a UTM preset; no deploy                                                   | None                     |
| A second prefix on the same host                                                    | Low        | Add `links.prefix` and a migration; unique key becomes `(host, prefix, path)` | One migration            |
| KV for the redirect lookup, replica probing, optional purge on update               | Low        | Behind the lookup function in the redirect path                               | Contained in one module  |
| Unique visitors, QR codes, routing by device or country, UTM snapshot at click time | Low        | New columns or Analytics Engine fields; new report queries                    | Additive                 |
| Multiple users with different permissions                                           | Low        | Access groups mapped to roles in the service layer                            | Service-layer checks     |
| Public read-only demo                                                               | Low        | Separate deployment with a read-only service token                            | None                     |
