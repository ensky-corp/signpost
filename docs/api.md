# Signpost API reference

The contracts every part of Signpost is built against: schema, types, REST, MCP, RPC, errors and the Analytics Engine layout. Behaviour is specified in [design.md](design.md); this document pins the details the design leaves open. The code is in `src/contract/` (types, zod schemas, pure validators, interfaces) and `migrations/`.

Each decision made while pinning is listed in [Decisions](#decisions) as "Decision: …, because …".

## Conventions

- **Field names** are `snake_case` in REST, MCP and RPC.
- **Link ids** are integers (D1 `INTEGER PRIMARY KEY AUTOINCREMENT`). A link is identified publicly by `(host, path)`.
- **Timestamps** are ISO-8601 UTC strings with milliseconds, `2026-12-06T08:30:00.000Z`, in D1, REST, MCP and RPC. Input accepts any offset and is normalised before storing.
- **Days** (`from`, `to`, `link_daily.day`) are `YYYY-MM-DD` in `REPORT_TZ`. Ranges are inclusive.
- **Identities** are stored in `created_by` / `updated_by` as `"<kind>:<id>"`: `user:alice@example.com` (Access `email`), `service:abc123.access` (Access `common_name`), `rpc:social` (RPC `createdBy`).
- **Null vs omitted**: in updates, an omitted field keeps its value and `null` clears the nullable ones (`expires_at`, `utm_*`).
- **Unknown request fields are rejected** (400), so a typo such as `utm_campain` fails loudly.

## Source layout and who owns what

| Path                                                                   | Contents                                                                                  | Unit                             |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------- |
| `migrations/0001_init.sql`, `src/env.ts`, `src/contract/**`, `docs/`   | Contracts                                                                                 | U1 (this)                        |
| `src/redirect/index.ts`                                                | `handleRedirect`: path check, cache, replica read, Analytics Engine write                 | U2                               |
| `src/services/{links,presets,settings,index}.ts`, `src/rpc.ts`         | `LinkService`, `PresetService`, `SettingsService`, `createServices`, `SignpostRpc` bodies | U3a                              |
| `src/rest/**`, `src/admin/index.ts` (REST branch), Access verification | Hono app, auth middleware, handlers for links, presets, settings                          | U3b                              |
| `src/services/{stats,rollup}.ts`, `src/analytics/**` (new)             | `StatsService`, `RollupService`, Analytics Engine SQL client, CSV                         | U4 (stats and rollup routes too) |
| `src/mcp/**`                                                           | Tool handlers (`McpHandlers`) and the MCP endpoint                                        | U5                               |
| `src/ui/**`                                                            | Admin UI                                                                                  | U6                               |

Already wired in U1 so units do not edit the same file: `src/index.ts` (Worker entry) → `src/router.ts` (admin host → `src/admin`, mount prefix → `src/redirect`, else 404; cron → rollup) and the RPC `fetch`. Every service factory has the signature `ServiceFactory<T>` and gets a lazy `services()` accessor, because services call each other.

## Data model

All tables are in [`migrations/0001_init.sql`](../migrations/0001_init.sql). D1 enforces foreign keys.

| Table         | Key                      | Notes                                                                                                                                                                                                                                                                                                            |
| ------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `links`       | `id`                     | `UNIQUE (host, path)` (soft-deleted rows included, so a deleted link keeps its path), `UNIQUE (external_ref)` (nullable), `status` in `active`/`disabled`, `redirect_code` in 301/302/307/308, `tags` is a JSON array, `version` starts at 1. Indexes: `created_at DESC, id DESC`, `utm_campaign`, `created_by`. |
| `link_daily`  | `(link_id, day, source)` | `source` in `ae`/`import`; `clicks` (people) and `bot_clicks` (crawlers and previews); reads sum the sources. `WITHOUT ROWID`; index on `day`.                                                                                                                                                                   |
| `utm_presets` | `id`                     | `name` is `UNIQUE` and `COLLATE NOCASE`; five nullable UTM columns; audit columns.                                                                                                                                                                                                                               |
| `settings`    | `key`                    | JSON text values, one row per flattened key; a missing row means the default.                                                                                                                                                                                                                                    |
| `rollup_runs` | `id`                     | One row per run: trigger, status, window days, rows written, error. Pruned after 90 days.                                                                                                                                                                                                                        |

### D1 limits the design respects

- **100 bound parameters per statement.** `link_daily` upserts use multi-row `INSERT … ON CONFLICT DO UPDATE` with the source as the literal `'ae'`: 4 parameters per row, **20 rows per statement** (80 parameters), **50 statements per `db.batch`** (1,000 rows per transaction). The constants are `LINK_DAILY_ROWS_PER_STATEMENT` and `LINK_DAILY_STATEMENTS_PER_BATCH`. Events for unknown link ids must be skipped, because one foreign key failure would abort the whole batch.
- **Id lists** (batch click counts) are bound as one JSON array: `WHERE link_id IN (SELECT value FROM json_each(?))`. A migration test proves it works. Batch maximum 500 ids; list page maximum 100.
- **Tag filter**: `EXISTS (SELECT 1 FROM json_each(links.tags) WHERE value = ?)`.

## Semantics pinned for implementers

### Create (`LinkService.create`)

1. Resolve settings, host (explicit, else `settings.defaults.host`, else the only mount, else 400), UTM (`mergeUtm` then `normalizeUtm`), target (`validateTargetUrl`), tags (`normalizeTags`).
2. Defaults: `status` active, `redirect_code` from settings (302), `expires_at` none, `tags` empty, `version` 1.
3. **Path**: if given, `validateLinkPath`; taken → 409 `path_taken` (also when the holder is soft deleted). If omitted, `generatePath(settings.defaults.path_length)`: length 4–16 (default 7), alphabet `ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789` (57 characters, no `I O l 0 1`), uniform via rejection sampling; on a `(host, path)` unique violation retry, up to 5 attempts, then 500 `internal`.
4. **`external_ref` idempotency.** Look up the reference before inserting. Existing and not deleted and `isSameCreate` → return it, `created: false`. Existing and deleted → 409 `link_deleted`. Existing with different content → 409 `external_ref_conflict`. `isSameCreate` compares host, canonical `target_url` and the five resolved UTM values, and `path` only when the caller gave one. Tags, status, expiry and redirect code are ignored on replay.
5. **Concurrent creates**: INSERT; on a unique-constraint error (D1 message `UNIQUE constraint failed: links.external_ref` or `links.host, links.path`), re-read by `external_ref` and apply rule 4; if no link has the reference the conflict was the path → `path_taken`. Never 500.

### Update and delete

- One conditional statement: `UPDATE links SET …, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ? AND version = ? AND deleted_at IS NULL`. Zero changes → re-read: unknown → 404; deleted → 409 `link_deleted`; else 409 `version_conflict` with `details.current_version`.
- `host`, `path` and `external_ref` cannot change.
- Delete is soft: `deleted_at` set, `version` bumped, row and path kept. Deleting a deleted link returns it unchanged. There is no undelete.

### UTM

- Fields: `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`; each at most 100 characters.
- **Merge (`mergeUtm`)**, per field: explicit value from the caller (`null` clears) → else the preset's value if it has one → else the current value (none on create). A preset's empty fields never clear anything.
- **Validate (`normalizeUtm`)** after the merge, with the settings' rules, and only when any field is set: trim, empty → unset, lower-case (default on), allowed characters (default `a-z 0-9 . _ + -`; choose from the tokens `a-z A-Z 0-9 . _ + - ~`), and required fields (default `source`, `medium`, `campaign`; settings can relax to `source_medium` or `none`). Presets skip the required rule.
- An unknown `utm_preset` name → 400 on field `utm_preset`. The preset name is not stored on the link.
- **Redirect URL** (`buildFinalUrl`): target plus the set fields, in field order; existing parameters with the same name are removed; other parameters and the fragment are untouched.

### Settings

Shared by everyone, in D1: `defaults.host`, `defaults.path_length`, `defaults.redirect_code`, `stats.count_bots`, `utm.lowercase`, `utm.allowed_chars`, `utm.required`. Changed in the admin UI only (`SettingsService.update`); REST and MCP read them through `GET /settings` / `get_settings`. `stats.count_bots` is a display preference: stats results always carry `clicks` and `bot_clicks` separately.

### Statistics

- Totals, time series, link list numbers and campaign reports come from `link_daily` (people and bots separately). They are as fresh as the last hourly rollup, so up to about an hour behind; today's partial day is included once rolled up.
- Breakdowns come from Analytics Engine and cover at most the last 90 days; `clamped: true` tells the UI to label it. Counts use `SUM(_sample_interval)` because Analytics Engine can sample.
- `period` is `7d`, `30d`, `90d` or `all` (the last N days ending today in `REPORT_TZ`, today included); alternatively `from` / `to`. Never both. Default 30 days (7 for the links list). `all` starts at the first day with data. Time series are dense (zeros included).
- **Campaign report**: grouped by each link's _current_ UTM. `link_count` counts links that are not deleted; clicks include every link so rows add up to the totals. Links with no UTM at all are only counted in `summary.links_without_utm`.
- **UTM move preview**: all-time clicks of the link, and for each of campaign, source and medium whose value changes, `from` → `to`.

### Rollup

- Window: the last `days` REPORT_TZ days including today, from local midnight of the first day up to now (`rollupWindow`). Cron uses 2 days at minute 5 of every hour; manual runs take 1–90.
- **Idempotent**: rows for the window are upserted with recomputed totals (set, not add). Rows outside the window and `import` rows are never touched. Concurrent runs write the same values.
- Analytics Engine timestamps are UTC. Cutting REPORT_TZ days is U4's job; time zones have offsets in multiples of 15 minutes, so query in 15-minute (or hourly) buckets and map them to days in code, unless the SQL API's time-zone support has been verified.
- Every run is a `rollup_runs` row. A failed run is recorded with `status: "error"`; manual callers see it in the returned run.

## REST (`/api/v1`)

Route definitions: `src/contract/rest.ts` (`createRoute`, absolute paths, `ROUTES`). The OpenAPI document is generated from them. All routes sit behind Cloudflare Access; browser writes need a matching `Origin`. Register `/links/export.csv` before `/links/{id}`.

| Method and path                   | Purpose                                                                                                                                                                                               | Success                                                   |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `GET /links`                      | List with filters (`q`, `host`, `status`, `tag`, `utm=none\|any`, `utm_source`, `utm_medium`, `utm_campaign`, `external_ref`, `created_by`, `period`/`from`/`to`, `sort`, `order`, `limit`, `cursor`) | 200 `Page<LinkListItem>`                                  |
| `POST /links`                     | Create                                                                                                                                                                                                | 201, or 200 for an idempotent replay; `{ link, created }` |
| `GET /links/{id}`                 | One link, deleted included                                                                                                                                                                            | 200 `Link`                                                |
| `PATCH /links/{id}`               | Update (needs `version`)                                                                                                                                                                              | 200 `Link`                                                |
| `DELETE /links/{id}?version=`     | Soft delete                                                                                                                                                                                           | 200 `Link`                                                |
| `GET /links/export.csv`           | Same filters as the list, all pages                                                                                                                                                                   | 200 `text/csv`                                            |
| `GET /facets`                     | Hosts, tags, campaigns, sources, mediums in use                                                                                                                                                       | 200                                                       |
| `GET /presets`, `POST /presets`   | List, create                                                                                                                                                                                          | 200 `{ items }`, 201                                      |
| `GET/PATCH/DELETE /presets/{id}`  | Read, update, delete                                                                                                                                                                                  | 200, 200, 204                                             |
| `GET /stats/overview`             | 7-day tiles, link counts, 30-day chart                                                                                                                                                                | 200                                                       |
| `GET /stats/totals`               | Clicks (`link_id` optional, range)                                                                                                                                                                    | 200                                                       |
| `GET /stats/timeseries`           | Daily clicks                                                                                                                                                                                          | 200                                                       |
| `POST /stats/click-counts`        | Batch counts for up to 500 ids (read-only)                                                                                                                                                            | 200                                                       |
| `GET /stats/breakdown`            | `dimension` = `country`, `referrer`, `device`, `browser`, `os`, `bot`; `link_id`, `bots`, `limit`, range                                                                                              | 200                                                       |
| `GET /stats/campaigns`            | Report; `group_by` = `campaign`, `source`, `medium`                                                                                                                                                   | 200                                                       |
| `GET /stats/campaigns/detail`     | One group in detail (`key`)                                                                                                                                                                           | 200                                                       |
| `GET /stats/campaigns/export.csv` | The report as CSV                                                                                                                                                                                     | 200 `text/csv`                                            |
| `POST /stats/utm-move-preview`    | Clicks that would move if the UTM changed (read-only)                                                                                                                                                 | 200                                                       |
| `POST /rollup`                    | Run now; body `{ days }` 1–90                                                                                                                                                                         | 200 `RollupRun`                                           |
| `GET /rollup/runs`                | Recent runs                                                                                                                                                                                           | 200 `{ items }`                                           |
| `GET /settings`                   | Settings, mounts, identities, analytics and rollup status                                                                                                                                             | 200                                                       |

List details: `status` is `active`, `disabled`, `deleted` or `all` (default `all`); `sort` is `created_at` (default, descending), `updated_at`, `path` or `clicks`; `limit` 1–100 (default 50); `cursor` is opaque. Each item carries `stats`: `clicks`, `bot_clicks` for the range and a 14-day `trend`.

CSV: header row, `\r\n` line ends, quoting when needed, and **formula-injection guard**: a text cell starting with `=`, `+`, `-`, `@`, tab or carriage return gets a leading `'`. Columns are `LINKS_CSV_COLUMNS` and `CAMPAIGNS_CSV_COLUMNS`.

## MCP (`/mcp`)

Tool list with descriptions, input and output schemas: `src/contract/mcp.ts` (`MCP_TOOLS`, `McpHandlers`). Errors come back as tool errors whose text is the JSON error body.

| Tool                                                                  | Service call                                             |
| --------------------------------------------------------------------- | -------------------------------------------------------- |
| `list_links`, `get_link`, `create_link`, `update_link`, `delete_link` | `links.list`, `get`, `create`, `update`, `delete`        |
| `list_presets`, `create_preset`, `update_preset`, `delete_preset`     | `presets.*`                                              |
| `get_click_counts`, `get_totals`, `get_timeseries`, `get_breakdown`   | `stats.clickCounts`, `totals`, `timeseries`, `breakdown` |
| `get_campaign_report`, `get_campaign_detail`, `preview_utm_move`      | `stats.campaigns`, `campaignDetail`, `utmMovePreview`    |
| `list_facets`, `get_settings`                                         | `links.facets`, `settings.overview`                      |

Not over MCP: settings changes and manual rollup.

## RPC

Interface: `SignpostRpcApi` in `src/contract/rpc.ts`; class `SignpostRpc` in `src/rpc.ts`. Service binding: `{ binding: "LINKS", service: "<worker>", entrypoint: "SignpostRpc" }`.

| Method                                                                        | Notes                                                                                                                                 |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `createLink(input: LinkInput, createdBy: string): Promise<{ link, created }>` | Same input as REST; omit `path` for a generated one. `createdBy` is stored as `rpc:<createdBy>`. Idempotent with `external_ref`.      |
| `getLink(id): Promise<Link>`                                                  | Deleted links included.                                                                                                               |
| `getClickCounts(ids, range?): Promise<ClickCounts>`                           | Up to 500 ids. Without a range: all time. `{ range, items: [{ id, clicks, bot_clicks }], missing }`.                                  |
| `fetch(request): Promise<Response>`                                           | Redirect entry: `return env.LINKS.fetch(request)` with the original request. Records clicks and misses like the Worker's own `fetch`. |

Errors are thrown with `code`, `issues` and `details` as own properties. They survive RPC with enhanced error serialization, which is on by default from compatibility date 2026-04-21 ([docs](https://developers.cloudflare.com/workers/runtime-apis/rpc/error-handling/)). Check `error.code`, not `instanceof`. U3a must prove this with an RPC test in workerd (the U1 experiment with `exports` in the test pool did not give a usable result).

## Errors

One type, `SignpostError`, with a stable `code`. Body: `{ "error": { "code", "message", "issues"?, "details"? } }`.

| Code                    | HTTP | Meaning                                                                      |
| ----------------------- | ---- | ---------------------------------------------------------------------------- |
| `invalid_input`         | 400  | Validation failed; `issues` lists every field problem.                       |
| `unauthenticated`       | 401  | Missing or invalid Access JWT.                                               |
| `forbidden`             | 403  | Valid JWT without `email` or `common_name`; bad `Origin` on a browser write. |
| `not_found`             | 404  | No such link or preset.                                                      |
| `method_not_allowed`    | 405  |                                                                              |
| `version_conflict`      | 409  | Stale `version`; `details.current_version`.                                  |
| `path_taken`            | 409  | `(host, path)` exists; `details.link_id`, `details.deleted`.                 |
| `external_ref_conflict` | 409  | Reference exists with different content.                                     |
| `link_deleted`          | 409  | Update of a deleted link, or replay of a deleted original.                   |
| `name_taken`            | 409  | A preset with that name exists.                                              |
| `internal`              | 500  | Unexpected; no internals in the message.                                     |
| `analytics_unavailable` | 502  | Analytics Engine SQL API unreachable or token rejected.                      |

## Analytics Engine layout

One data point per request that reaches a mount. Builder: `buildDataPoint` in `src/contract/analytics.ts` (pure, tested). Limits relied on ([docs](https://developers.cloudflare.com/analytics/analytics-engine/limits/)): 20 blobs, 20 doubles, 1 index (96 bytes) per data point; 16 KB of blobs per data point; 250 data points per invocation (we write one); 3 months retention. Layout version 1; slots are append-only.

| Slot      | click                                                                                                                      | miss                                                    |
| --------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `index1`  | link id as text                                                                                                            | host                                                    |
| `blob1`   | `click`                                                                                                                    | `miss`                                                  |
| `blob2`   | host                                                                                                                       | host                                                    |
| `blob3`   | empty                                                                                                                      | requested path (≤200 chars)                             |
| `blob4`   | country (ISO code, else `XX`)                                                                                              | same                                                    |
| `blob5`   | referrer host, lower-case, empty if direct                                                                                 | same                                                    |
| `blob6`   | device: `mobile` `desktop` `tablet` `other`                                                                                | same                                                    |
| `blob7`   | browser: `chrome` `safari` `firefox` `edge` `samsung` `opera` `instagram` `threads` `line` `facebook` `tiktok` `x` `other` | same                                                    |
| `blob8`   | os: `ios` `android` `macos` `windows` `linux` `chromeos` `other`                                                           | same                                                    |
| `blob9`   | empty                                                                                                                      | reason: `invalid_path` `not_found` `expired` `disabled` |
| `double1` | link id                                                                                                                    | link id for `expired`/`disabled`, else 0                |
| `double2` | bot: 1 crawler/preview, else 0                                                                                             | same                                                    |
| `double3` | layout version (1)                                                                                                         | same                                                    |

Misses are not clicks. Bots are click events with `double2 = 1`; they are counted in `bot_clicks`, not `clicks`. Never stored: IP address, user agent, query string. SQL column names are in `AE_COLUMNS`; the only dynamic column names a query may use are in `AE_DIMENSION_COLUMN`. The SQL API has no parameter binding: every interpolated value goes through `assertSqlIdentifier`, `assertSqlInteger` or `sqlTimestamp`, or is picked from a fixed list.

## Redirect path contract

- `resolveMount(url, mounts)` → `{ mount, path, valid }` or `null` (not Signpost's request). Invalid paths (`valid: false`) go to the fallback without any database read; the miss is recorded with reason `invalid_path`.
- **Cache API**: key `https://cache.signpost.invalid/lookup/v1/<host>/<encodeURIComponent(path)>` (`lookupCacheKey`); value a JSON `LookupRecord` with `Cache-Control: public, max-age=60` (found) or `15` (not found). A record holds `link_id`, the final URL (target plus UTM), `redirect_code`, `status` and `expires_at`. `disabled` links are cached as found so the miss reason can be `disabled`. A hit is checked against `expires_at` and `status` before use.
- Replica read: `env.DB.withSession("first-unconstrained")`, `WHERE host = ? AND path = ? AND deleted_at IS NULL`.
- Response: the record's code, `Location`, `Cache-Control: no-store`, `Referrer-Policy: no-referrer`. `GET` counts, `HEAD` redirects without counting, other methods 405.

## Configuration

`wrangler.jsonc` documents every value. Bindings: `DB` (D1, `migrations_dir: "migrations"`), `EVENTS` (Analytics Engine). Variables: `ADMIN_HOST`, `MOUNTS` (array, or JSON text when set from the dashboard), `REPORT_TZ`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `AE_DATASET` (must equal the `EVENTS` dataset), `CF_ACCOUNT_ID`. Secret: `AE_SQL_TOKEN` (API token with Account Analytics read). Cron: `5 * * * *`. Compatibility date must be 2026-04-21 or later.

## Decisions

- **Decision: link ids are integers (`AUTOINCREMENT`), because** the id is in every Analytics Engine data point and every `link_daily` row, so a compact monotonic key keeps rollup batches small and never repeats; the public identity is `(host, path)` anyway.
- **Decision: timestamps are ISO-8601 UTC strings (`toISOString()` form) everywhere, because** one representation end to end avoids conversion bugs, reads well in the D1 console and backups, and compares correctly as strings (`expires_at <= now`).
- **Decision: `link_daily` has `clicks` and `bot_clicks` columns, because** the admin pages show people and crawlers/previews as separate series and "bots are not clicks"; one row per `(link, day, source)` still holds.
- **Decision: identities are stored as `<kind>:<id>`, because** `created_by` must tell a person, a service token and an RPC caller apart (the settings page lists them).
- **Decision: `host`, `path` and `external_ref` cannot be edited after creation, because** the cache is keyed by `(host, path)` (an edit would leave the old path cached for a minute) and `external_ref` is the caller's idempotency key. Delete and create instead.
- **Decision: a preset copies only its non-empty values, on update too, because** design.md says fields not given keep their current values; a preset's empty field means "not specified", and `null` in the request is the explicit way to clear.
- **Decision: an unknown `utm_preset` is 400 `invalid_input` on `utm_preset`, because** it is a bad input, not a missing resource of the request URL.
- **Decision: `external_ref` replay compares `path` only when the caller gave one, because** a generated path differs on every attempt and the RPC consumer creates links without a path.
- **Decision: updating a deleted link is 409 `link_deleted`; deleting a deleted link succeeds unchanged; there is no undelete, because** design.md defines soft delete as "keeps the path reserved" and says nothing about restoring.
- **Decision: settings are not writable over REST or MCP, because** they change behaviour for everyone (UTM rules, defaults) and design.md puts configuration in the admin UI; agents can read them.
- **Decision: `status` filter of the list defaults to `all`, because** hiding rows by default would hide the deleted link behind a 409 from an agent that looks up an `external_ref`; the admin UI sends `active` explicitly.
- **Decision: UTM rules live in settings as tokens (`a-z`, `A-Z`, `0-9`, `.` `_` `+` `-` `~`), required default `source, medium, campaign`, lower-casing on, because** design.md asks for a fixed character class rather than a user-supplied pattern, and the settings mockup edits exactly these three rules. Pure validators take the rules as input, so the zod schemas stay static for OpenAPI.
- **Decision: target URLs are stored in canonical `URL.href` form; credentials and URLs over 2,048 characters are rejected, because** a canonical form makes the `external_ref` comparison reliable and credentials in a redirect target leak.
- **Decision: a mount's fallback must not point into any mount, because** a root mount with a fallback on its own host would loop forever.
- **Decision: generated paths use a 57-character alphabet without look-alikes, length from settings (4–16, default 7), 5 attempts, because** people retype short links, and 57^7 is about 2 × 10^12.
- **Decision: stats ranges use `period` or `from`/`to`, never both, with `period` meaning the last N days including today in `REPORT_TZ`, because** agents think in "last 7 days" and the UI needs exact days; the result always echoes the resolved days.
- **Decision: the rollup window is the last N days including today, from local midnight, and runs upsert (set, not add), because** it makes reruns identical and lets the run just after midnight finalise yesterday.
- **Decision: Analytics Engine `index1` is the link id for clicks and the host for misses, because** sampling is per index: per-link indexes stop one busy link from crowding out quiet ones, and misses must not create unbounded index values from random paths.
- **Decision: the cache key uses a synthetic `.invalid` host and versioned prefix, because** it can never collide with real cached content, and a format change is invalidated by bumping `v1`.
- **Decision: presets are matched case-insensitively (ASCII), deleted for real, and have no `version`, because** names are the handle agents use (`blog-threads`), links never reference presets, and a preset is small and rarely edited concurrently.
- **Decision: two error codes were added to the list in the task: `name_taken` (409) and `analytics_unavailable` (502), because** a duplicate preset name is not one of the link conflicts, and an Analytics Engine outage must be shown as such, not as a 500.
- **Decision: REST route paths in `createRoute` are absolute (`/api/v1/...`), because** `app.openapi(route, handler)` then needs no base-path handling and the OpenAPI document is right as generated.
- **Decision: click counts and the UTM preview are `POST` routes, because** they take a list or a body; both are read-only and say so.
- **Decision: the campaign report counts clicks of deleted links but not the deleted links themselves, because** rows must add up to the totals, while a deleted link should not inflate "12 links".
- **Decision: `MOUNTS` is accepted as an array or JSON text, because** wrangler passes a JSON array as an object but dashboard overrides are strings.
- **Decision: `src/index.ts`, the router and stub modules were added in U1, because** six units would otherwise edit the same entry file; each stub says which unit owns it.
- **Decision: the cron runs at minute 5, because** events written just before midnight need a moment to appear in Analytics Engine.
- **Decision: `design.md` is unchanged, because** every decision above fills a gap the design leaves open without contradicting it.
