# Signpost

A self-hosted URL shortener that runs entirely on Cloudflare Workers: short links on any host and path, UTM management, click statistics, a REST API and an MCP server, all behind Cloudflare Access.

## What it does

- Create, edit and delete short links, on any number of hosts and path prefixes (including the root).
- Per-link UTM fields and reusable UTM presets; campaign reports.
- Click statistics (country, referrer, device, browser, OS, bots) without storing IP addresses or full user agents.
- Admin UI (English and Traditional Chinese), REST API with OpenAPI, MCP server, and RPC for other Workers.
- Authentication only through Cloudflare Access: people, service tokens, and OAuth for MCP clients.
- Uses D1 (with read replication), Analytics Engine, Cache API and Cron Triggers.

## How it works

One Worker serves both the public redirects and the admin. When a visitor follows a short link, the Worker validates the path, looks the link up in the Cache API, and only on a cache miss reads the nearest D1 read replica — the public path never touches the primary database. Every request writes one data point to Analytics Engine, and an hourly cron trigger rolls the raw events up into daily counts in D1. The admin UI, REST API and MCP endpoint live on one admin host, protected by Cloudflare Access. Details: [docs/design.md](docs/design.md).

- Path validation → Cache API lookup (60 s for hits, 15 s for misses) → nearest D1 read replica → Analytics Engine event.
- Admin host (UI, `/api/v1`, `/mcp`) behind Cloudflare Access.
- Hourly rollup of Analytics Engine events into D1.

## Requirements and costs

- A Cloudflare account on the Workers Paid plan (US$5/month; [pricing](https://developers.cloudflare.com/workers/platform/pricing/)). A small deployment normally fits in the plan's included usage — this is an estimate, not a guarantee; redirect traffic is billed per request after the included allowance.
- D1 storage and reads ([pricing](https://developers.cloudflare.com/d1/platform/pricing/)). The redirect path reads a replica, not the primary.
- Analytics Engine for raw click events ([pricing](https://developers.cloudflare.com/analytics/analytics-engine/pricing/)).
- Cloudflare Access for the admin host. The Zero Trust free plan covers up to 50 users ([plans](https://www.cloudflare.com/plans/zero-trust-services/)).
- A Cloudflare zone for each host you mount a prefix or domain on.
- Node 22+ and pnpm to build and deploy.

## Self-hosting

1. Clone this repository and run `pnpm install`.
2. Create a D1 database and copy its id into `wrangler.jsonc`:

   ```sh
   wrangler d1 create signpost
   ```
3. Turn on read replication for the database (the redirect path reads the nearest replica): [read replication docs](https://developers.cloudflare.com/d1/best-practices/read-replication/).
4. Edit `wrangler.jsonc` and set the variables: `ADMIN_HOST`, `MOUNTS`, `REPORT_TZ`, `CF_ACCOUNT_ID` and `AE_DATASET` (`AE_DATASET` must equal the `EVENTS` dataset name).
5. Add routes for every host: a custom domain for the admin host, then either a route per mount such as `example.com/go/*`, or a custom domain for a mount with prefix `/`. Every mount must have a matching route or custom domain.
6. In Cloudflare Access, create a self-hosted application for the admin host. Copy its Application Audience (AUD) tag into `ACCESS_AUD` and the team domain, without the scheme, into `ACCESS_TEAM_DOMAIN` (for example `example.cloudflareaccess.com`).
7. Optionally turn on Access Managed OAuth on the same application, so MCP clients can log in with OAuth.
8. Create an account API token with only the "Account Analytics: Read" permission and set it as a secret:

   ```sh
   wrangler secret put AE_SQL_TOKEN
   ```
9. Apply the schema to the remote database:

   ```sh
   wrangler d1 migrations apply signpost --remote
   ```
10. Deploy:

    ```sh
    wrangler deploy
    ```
11. Open the admin host, sign in through Access, and create a link to confirm the deployment works.

Alternative setup, used in production: make this repository a dependency of a thin wrapper Worker that only carries its own `wrangler.jsonc`, with an entry file of `export { default, SignpostRpc } from "signpost"`. Pin a tag, and point the D1 binding's `migrations_dir` at `node_modules/signpost/migrations`.

## Mount examples

A mount is one `{ host, prefix, fallback }` entry in `MOUNTS`. **One mount per host**, and no mount may be on the admin host.

- A `/go/` prefix on an existing site:

  ```json
  { "host": "example.com", "prefix": "/go/", "fallback": "https://example.com/" }
  ```

  with the Workers route `example.com/go/*`.
- A whole dedicated host (prefix `/`):

  ```json
  { "host": "go.example.com", "prefix": "/", "fallback": "https://example.com/" }
  ```

  with a custom domain for `go.example.com`.

## Using it

**Admin UI.** Four pages on the admin host: links, link detail, campaigns, settings. Available in English and Traditional Chinese.

**REST.** All endpoints are under `/api/v1` on the admin host; the generated OpenAPI document is at `/api/v1/openapi.json`. Scripts authenticate with a Cloudflare Access service token, sent as two headers (`CF-Access-Client-Id`, `CF-Access-Client-Secret`):

```sh
curl -X POST https://admin.example.com/api/v1/links \
  -H "CF-Access-Client-Id: <client-id>.access" \
  -H "CF-Access-Client-Secret: <secret>" \
  -H "Content-Type: application/json" \
  -d '{"host": "example.com", "path": "launch", "target_url": "https://example.com/summer-sale"}'
```

**MCP.** The MCP server is at `https://<admin-host>/mcp` (stateless, Streamable HTTP). Clients authenticate through Access Managed OAuth, or with an Access service token:

```sh
claude mcp add --transport http signpost https://admin.example.com/mcp
```

Tools: `list_links`, `get_link`, `create_link`, `update_link`, `delete_link`, `list_presets`, `create_preset`, `update_preset`, `delete_preset`, `get_click_counts`, `get_totals`, `get_timeseries`, `get_breakdown`, `get_campaign_report`, `get_campaign_detail`, `preview_utm_move`, `list_facets`, `get_settings`.

**RPC.** Other Workers in the same account call Signpost through a service binding with `entrypoint: "SignpostRpc"`:

```jsonc
{ "binding": "LINKS", "service": "signpost", "entrypoint": "SignpostRpc" }
```

Methods: `createLink(input, createdBy)`, `getLink(id)`, `getClickCounts(ids, range?)`. RPC callers have no Access identity, so they pass `createdBy` themselves; it is stored as `rpc:<createdBy>`.

**Idempotent create.** In REST, MCP and RPC, sending the same `external_ref` again returns the existing link when `host`, `path`, `target_url` and the UTM fields match — useful for retries and scheduled jobs that must not create duplicates.

## Analytics notes

- Each click records the country, referrer host, device type, browser, OS and a bot flag. Misses (unknown, invalid, expired or disabled paths) are recorded too, but are never counted as clicks.
- Never stored: IP address, full user agent, query string.
- Totals and daily time series come from D1 and are kept forever. Breakdowns (country, referrer, device…) come from Analytics Engine, whose retention is 90 days; older ranges are labelled "last 90 days".
- An hourly cron rolls raw events into D1, so totals and time series lag up to about an hour.
- A change to a link reaches visitors within about a minute (replica lag plus cache TTL).

## Configuration reference

| Name                    | Required | Meaning                                                                                                                                      |
| ----------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `DB` (binding)          | yes      | D1 database. Writes go to the primary; the redirect path opens a read-replica session. `migrations_dir` is `migrations`.                     |
| `EVENTS` (binding)      | yes      | Analytics Engine dataset receiving one data point per request.                                                                               |
| `ADMIN_HOST`            | yes      | The one host serving the admin UI, `/api/v1` and `/mcp`. No mount may use it.                                                                |
| `MOUNTS`                | yes      | Array of `{ host, prefix, fallback }`. Also accepted as JSON text (dashboard overrides).                                                     |
| `REPORT_TZ`             | yes      | IANA time zone used to cut days for reports and the rollup window, for example `UTC` or `Asia/Taipei`.                                       |
| `ACCESS_TEAM_DOMAIN`    | yes      | Cloudflare Access team domain, no scheme (for example `example.cloudflareaccess.com`).                                                       |
| `ACCESS_AUD`            | yes      | Application Audience (AUD) tag of the Access application protecting the admin host.                                                          |
| `AE_DATASET`            | yes      | Dataset name used in Analytics Engine SQL queries; must equal the `EVENTS` binding's dataset.                                                |
| `CF_ACCOUNT_ID`         | yes      | Cloudflare account id, part of the Analytics Engine SQL API URL.                                                                             |
| `AE_SQL_TOKEN` (secret) | yes      | API token with the "Account Analytics: Read" permission, used for Analytics Engine SQL queries. Set with `wrangler secret put AE_SQL_TOKEN`. |

Also required: the cron trigger `5 * * * *` (hourly rollup) and a `compatibility_date` of 2026-04-21 or later, so RPC errors keep their `code` property.

## Upgrading

Pull the new version (or bump the pinned tag in a wrapper deployment), then:

```sh
wrangler d1 migrations apply signpost --remote
wrangler deploy
```

Migrations are forward-only: apply them in order and never edit an applied migration.

## License

Signpost is fair source, released under the [Functional Source License, Version 1.1, ALv2 Future License](LICENSE.md) (FSL-1.1-ALv2).

- You may use, modify and self-host it for free, including inside your company, for non-commercial education and research, and to provide professional services to people who use it.
- You may not offer it, or a product built from it, as a competing commercial product or service.
- Each version becomes Apache-2.0 two years after it is released.

It is a personal project by one person, provided as is.

### License FAQ

**Can I use it at my company?**
Yes. Internal use is a permitted purpose under FSL-1.1-ALv2, including self-hosting it for your own links and campaigns.

**Can I sell it, or offer it as a hosted service?**
No. Offering Signpost, or a product built from it, as a commercial product or service that substitutes for it is a Competing Use and is not licensed.

**When does it become Apache-2.0?**
Each release becomes Apache-2.0 two years after that release. Your copy keeps working under the new license from that date on.

## Support

Issues are welcome but may not get a reply. Pull requests are not accepted. Report security problems privately as described in [SECURITY.md](SECURITY.md).
