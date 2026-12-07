# README and landing-page media

`pnpm media` regenerates, in `docs/assets/`:

| File            | What it shows                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------------- |
| `links.png`     | The links list with the 30-day chart (the "New short link" form is hidden in the shot).               |
| `link.png`      | One link: UTM values, tiles, daily chart and breakdowns by country, referrer, device, browser and OS. |
| `campaigns.png` | The campaigns report with the `spring-sale` campaign expanded.                                        |
| `settings.png`  | Defaults, UTM presets, mounts, API and MCP details, statistics status.                                |
| `demo.gif`      | An AI agent creates a link over MCP, a visitor follows it, the admin shows the clicks (about 17 s).   |

The images are 1280 px wide at 2x (2560 px), English UI. The GIF is 960 px wide.

## Run it

```sh
pnpm install
pnpm exec playwright-core install chromium   # once per machine
pnpm media                                   # about 1 minute
```

The output is deterministic: a fixed clock (2026-12-06 12:00 UTC), a seeded random generator for the click curves, and
embedded fonts (Overpass, JetBrains Mono) so the pictures do not depend on the fonts of the machine.

## Real and fixture

Real, produced by the code in `src/`:

- Every admin page is the HTML the Worker returns for the request (`SELF.fetch` inside workerd, against a local D1 with
  the repo's migrations, behind the real Access check with a locally generated key). The stylesheet is the Worker's
  `/ui.css`.
- The MCP call in the GIF's first scene is a real JSON-RPC `tools/call` for `create_link` sent to `/mcp`. The input
  arguments are the ones the "agent" passes (written in `seed.ts`); the result is exactly what the Worker's handler
  answered. The terminal shows 7 of the 22 fields and says how many it left out; the values shown are the real ones. The
  link's `final_url` from the same result is the address the visitor lands on in scene 2.
- Link rows, campaign and statistics numbers come from the services reading D1 (`link_daily`).

Fixture (invented, in `seed.ts`):

- The links, campaigns, presets and people: example hosts only (`example.com/go/`, `shop.example/`, `admin.example.com`).
- The daily click counts are written straight into `link_daily` (what the hourly rollup would have produced), with
  curves shaped from a seeded generator: launch burst, newsletter spikes, weekend effects, bots.
- Analytics Engine (country, referrer, device, browser, OS and the mount traffic) does not exist outside Cloudflare, so
  `render.media.ts` answers the SQL API calls with fixed shares applied to the seeded totals. The Worker's own query
  builders and parsers still run.
- The frames of the GIF (terminal, browser, caption bars) are illustrations drawn for this repo. The browser shows a
  made-up shop page. The admin scene is the real page with the metadata panels and breakdown cards removed, and its chart
  bars and click counter animated.
- Screenshots apply two presentation-only tweaks: the page column is widened to 1240 px (the app caps it at 1120 px, which
  makes the wide tables scroll), and the "New short link" form is hidden on `links.png`.

## Files

- `build.mjs`: entry point; checks the size budgets (400 KB per PNG, 5 MB for the GIF).
- `render.media.ts`, `seed.ts`, `vitest.config.ts`: the workerd half. It is a separate vitest config, so `pnpm test`
  does not run it.
- `capture.mjs`: runs the workerd half and collects what it prints.
- `shots.mjs`, `gif.mjs`, `stage.mjs`, `lib.mjs`: Chromium screenshots, the GIF scenes and encoder, page helpers.

Change the story or the numbers in `seed.ts` (data) or `stage.mjs` (scene timing and layout), then run `pnpm media`.
