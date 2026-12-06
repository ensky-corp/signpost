# Signpost

A self-hosted URL shortener that runs entirely on Cloudflare Workers: short links on any host and path, UTM management, click statistics, a REST API and an MCP server, all behind Cloudflare Access.

> **Status: under construction.** Nothing here is ready to deploy yet. The behaviour is specified in [docs/design.md](docs/design.md); the API, schema and layout contracts are in [docs/api.md](docs/api.md).

## What it does

- Create, edit and delete short links, on any number of hosts and path prefixes (including the root).
- Per-link UTM fields and reusable UTM presets; campaign reports.
- Click statistics (country, referrer, device, browser, OS, bots) without storing IP addresses or full user agents.
- Admin UI (English and Traditional Chinese), REST API with OpenAPI, MCP server, and RPC for other Workers.
- Authentication only through Cloudflare Access: people, service tokens, and OAuth for MCP clients.
- Uses D1 (with read replication), Analytics Engine, Cache API and Cron Triggers.

## License

Signpost is fair source, released under the [Functional Source License, Version 1.1, ALv2 Future License](LICENSE.md) (FSL-1.1-ALv2).

- You may use, modify and self-host it for free, including inside your company, for non-commercial education and research, and to provide professional services to people who use it.
- You may not offer it, or a product built from it, as a competing commercial product or service.
- Each version becomes Apache-2.0 two years after it is released.

It is a personal project by one person, provided as is.

## Support

Issues are welcome but may not get a reply. Pull requests are not accepted. Report security problems privately as described in [SECURITY.md](SECURITY.md).
