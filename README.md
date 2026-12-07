<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.png">
  <img src="docs/assets/banner-light.png" alt="Signpost: short links on your own Cloudflare account, for people and AI agents." width="720">
</picture>

**[Website](https://signpost.enskyapp.com)** &middot; **[Deploy with your agent](#deploy-with-your-ai-agent)** &middot; **[Design](docs/design.md)** &middot; **[Releases](https://github.com/ensky-corp/signpost/releases)**

[![License: FSL-1.1-ALv2](https://img.shields.io/badge/license-FSL--1.1--ALv2-blue)](LICENSE.md)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white)](https://developers.cloudflare.com/workers/)
[![CI](https://github.com/ensky-corp/signpost/actions/workflows/ci.yml/badge.svg)](https://github.com/ensky-corp/signpost/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/ensky-corp/signpost)](https://github.com/ensky-corp/signpost/releases)

**English** · [繁體中文](README.zh-TW.md)

<img src="docs/assets/demo.gif" alt="An AI agent creates a short link over MCP; a visitor clicks it; the click shows up in the admin." width="720">

<sub>An AI agent creates a short link over MCP. A visitor clicks it. The click shows up in the admin.</sub>

</div>

Signpost is a self-hosted URL shortener that runs entirely on Cloudflare Workers. Put short links on any domain you already have on Cloudflare, with click statistics and UTM fields, and manage them from a browser, a script or an AI agent. There are no servers to run: redirects, stats and the admin UI are all Workers.

> [!TIP]
> **Who is it for**
>
> - People who already run sites on Cloudflare and want branded short links with click stats, without another SaaS subscription.
> - Teams whose AI agents publish content and need to create tracked links themselves.

<table>
  <tr>
    <td width="33%" valign="top"><strong>Any domain, any path</strong><br>Mount short links at <code>/go/</code> on a site you already run, or on a whole dedicated host. Any number of hosts, one mount per host.</td>
    <td width="33%" valign="top"><strong>Stats that respect privacy</strong><br>Country, referrer host, device, browser (including in-app browsers such as Threads, Instagram and LINE), OS and a bot flag per click. No IP addresses, no full user agents.</td>
    <td width="33%" valign="top"><strong>UTM and campaigns</strong><br>Per-link UTM fields and reusable presets. Campaign reports, with a preview of how many clicks move when you edit a link's UTM.</td>
  </tr>
  <tr>
    <td width="33%" valign="top"><strong>Built for agents (MCP)</strong><br>A stateless MCP server at <code>/mcp</code> on the admin host, so AI agents create links and read click counts themselves.</td>
    <td width="33%" valign="top"><strong>REST and RPC</strong><br>REST under <code>/api/v1</code> with a generated OpenAPI document. Other Workers in the same account call it through a service binding.</td>
    <td width="33%" valign="top"><strong>Login by Cloudflare Access</strong><br>No passwords and no user table. People, service tokens and OAuth for MCP clients, all authenticated through Cloudflare Access.</td>
  </tr>
</table>

<table>
  <tr>
    <td width="50%"><img src="docs/assets/links.png" alt="Links page of the admin UI" width="100%"><br><sub>Links</sub></td>
    <td width="50%"><img src="docs/assets/link.png" alt="Link detail page of the admin UI" width="100%"><br><sub>Link detail</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/assets/campaigns.png" alt="Campaigns page of the admin UI" width="100%"><br><sub>Campaigns</sub></td>
    <td width="50%"><img src="docs/assets/settings.png" alt="Settings page of the admin UI" width="100%"><br><sub>Settings</sub></td>
  </tr>
</table>

## Deploy with your AI agent

Give this prompt to an AI agent that can run commands (Claude Code, Codex, Cursor, ...):

```text
Deploy Signpost (https://github.com/ensky-corp/signpost) to my Cloudflare account.

Follow docs/deploy-with-an-agent.md in that repo step by step. Before changing anything, ask me for:
- the admin hostname (for example links.example.com) and the email addresses allowed to sign in,
- each short-link mount: host, path prefix (for example /go/) and fallback URL,
- my report time zone.

Use wrangler (log in if needed). Never print or save my secrets in files. Stop and ask me whenever a step needs a permission you don't have, costs money beyond the Workers Paid plan, or touches DNS or routes on a hostname that already serves traffic. When you finish, open the admin UI, create a test link, show me that it redirects, then delete it.
```

Hit a snag? [Open an issue](https://github.com/ensky-corp/signpost/issues) with the step where it stopped. Prefer doing it by hand? Follow the [manual steps](#self-hosting-manual-steps) below.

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

## Self-hosting (manual steps)

The same steps with per-step verification and stop-and-ask points are in [docs/deploy-with-an-agent.md](docs/deploy-with-an-agent.md), written for an AI agent but readable as a checklist.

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

**REST.** All endpoints are under `/api/v1` on the admin host; the generated OpenAPI document is at `/api/v1/openapi.json`. The full contract (fields, errors, identities) is in [docs/api.md](docs/api.md). Scripts authenticate with a Cloudflare Access service token, sent as two headers (`CF-Access-Client-Id`, `CF-Access-Client-Secret`):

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

Signpost is fair source under [FSL-1.1-ALv2](LICENSE.md): you can use it, self-host it (also at work), read and modify the source. You just can't sell it as a competing product or service. Each release becomes Apache-2.0 two years after it is published (v0.1.0 on 2028-12-06).

### License FAQ

**Can I use it at my company?**
Yes. Internal use is a permitted purpose under FSL-1.1-ALv2, including self-hosting it for your own links and campaigns.

**Can I sell it, or offer it as a hosted service?**
No. Offering Signpost, or a product built from it, as a commercial product or service that substitutes for it is a Competing Use and is not licensed.

**When does it become Apache-2.0?**
Each release becomes Apache-2.0 two years after that release. Your copy keeps working under the new license from that date on.

## Support

Issues are welcome. Pull requests are not accepted. Security problems: see [SECURITY.md](SECURITY.md).

Built by [Ensky](https://ensky.tw).
