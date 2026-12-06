import {
  addDays,
  type CampaignDetail,
  type CampaignGroup,
  type CampaignReport,
  type CampaignRow,
  daysBetween,
  type Mount,
  SignpostError,
  shortUrl,
} from "../contract";

/**
 * Campaign reports: clicks from D1 `link_daily` grouped by each link's CURRENT UTM values, so history regroups when a
 * link's UTM changes. Column names come from `GROUP_COLUMN` (an enumerated map); only the range days and the group key
 * are bound parameters.
 */

const GROUP_COLUMN: Record<CampaignGroup, "utm_campaign" | "utm_source" | "utm_medium"> = {
  campaign: "utm_campaign",
  source: "utm_source",
  medium: "utm_medium",
};

/** A link with at least one UTM field set. Links with none are in no group. */
const ANY_UTM =
  "(l.utm_source IS NOT NULL OR l.utm_medium IS NOT NULL OR l.utm_campaign IS NOT NULL OR l.utm_term IS NOT NULL OR l.utm_content IS NOT NULL)";

export const CAMPAIGN_TREND_DAYS = 14;

interface Range {
  from: string;
  to: string;
}

function sortRows(rows: CampaignRow[]): CampaignRow[] {
  return rows.sort((a, b) => {
    if (b.clicks !== a.clicks) return b.clicks - a.clicks;
    if (a.key === b.key) return 0;
    if (a.key === null) return 1;
    if (b.key === null) return -1;
    return a.key < b.key ? -1 : 1;
  });
}

/**
 * The report. A group is listed when it has a link that is not deleted or has clicks in the range, so a live campaign
 * with no clicks still shows (with zeros). `trend` is the 14 days ending at `range.to`, even when the range is shorter.
 * `pairs` are the distinct source / medium pairs of all links in the group, deleted ones included.
 */
export async function campaignReport(db: D1Database, group: CampaignGroup, range: Range): Promise<CampaignReport> {
  const col = `l.${GROUP_COLUMN[group]}`;
  const trendFrom = addDays(range.to, -(CAMPAIGN_TREND_DAYS - 1));
  const [clicksRes, linksRes, trendRes, totalRes, withoutRes] = await db.batch([
    db
      .prepare(
        `SELECT ${col} AS key, SUM(d.clicks) AS clicks, SUM(d.bot_clicks) AS bot_clicks, MAX(CASE WHEN d.clicks > 0 THEN d.day END) AS last_day FROM link_daily d JOIN links l ON l.id = d.link_id WHERE d.day >= ? AND d.day <= ? AND ${ANY_UTM} GROUP BY ${col}`,
      )
      .bind(range.from, range.to),
    db.prepare(
      `SELECT ${col} AS key, l.utm_source AS source, l.utm_medium AS medium, COALESCE(SUM(l.deleted_at IS NULL), 0) AS link_count FROM links l WHERE ${ANY_UTM} GROUP BY ${col}, l.utm_source, l.utm_medium`,
    ),
    db
      .prepare(
        `SELECT ${col} AS key, d.day AS day, SUM(d.clicks) AS clicks FROM link_daily d JOIN links l ON l.id = d.link_id WHERE d.day >= ? AND d.day <= ? AND ${ANY_UTM} GROUP BY ${col}, d.day`,
      )
      .bind(trendFrom, range.to),
    db
      .prepare("SELECT COALESCE(SUM(clicks), 0) AS clicks FROM link_daily WHERE day >= ? AND day <= ?")
      .bind(range.from, range.to),
    db.prepare(`SELECT COUNT(*) AS n FROM links l WHERE l.deleted_at IS NULL AND NOT ${ANY_UTM}`),
  ]);

  const rows = new Map<string | null, CampaignRow>();
  const trendDays = daysBetween(trendFrom, range.to);
  const row = (key: string | null): CampaignRow => {
    let r = rows.get(key);
    if (!r) {
      r = {
        key,
        pairs: [],
        link_count: 0,
        clicks: 0,
        bot_clicks: 0,
        trend: trendDays.map(() => 0),
        last_click_day: null,
      };
      rows.set(key, r);
    }
    return r;
  };
  for (const r of (clicksRes?.results ?? []) as {
    key: string | null;
    clicks: number;
    bot_clicks: number;
    last_day: string | null;
  }[]) {
    const target = row(r.key);
    target.clicks = r.clicks;
    target.bot_clicks = r.bot_clicks;
    target.last_click_day = r.last_day;
  }
  for (const r of (linksRes?.results ?? []) as {
    key: string | null;
    source: string | null;
    medium: string | null;
    link_count: number;
  }[]) {
    const target = row(r.key);
    target.link_count += r.link_count;
    target.pairs.push({ source: r.source, medium: r.medium });
  }
  for (const r of (trendRes?.results ?? []) as { key: string | null; day: string; clicks: number }[]) {
    const i = trendDays.indexOf(r.day);
    const target = rows.get(r.key);
    if (target && i >= 0) target.trend[i] = r.clicks;
  }
  const listed = sortRows([...rows.values()].filter((r) => r.link_count > 0 || r.clicks > 0 || r.bot_clicks > 0));
  for (const r of listed) {
    r.pairs.sort((a, b) => `${a.source}|${a.medium}`.localeCompare(`${b.source}|${b.medium}`));
  }
  const groupedClicks = listed.reduce((sum, r) => sum + r.clicks, 0);
  return {
    range: { from: range.from, to: range.to },
    group_by: group,
    summary: {
      groups_with_clicks: listed.filter((r) => r.clicks > 0).length,
      grouped_clicks: groupedClicks,
      total_clicks: (totalRes?.results[0] as { clicks: number } | undefined)?.clicks ?? 0,
      links_without_utm: (withoutRes?.results[0] as { n: number } | undefined)?.n ?? 0,
    },
    rows: listed,
  };
}

interface DetailRow {
  id: number;
  host: string;
  path: string;
  utm_source: string | null;
  utm_medium: string | null;
  utm_content: string | null;
  status: "active" | "disabled";
  deleted_at: string | null;
  created_at: string;
  clicks: number;
}

/** One group. Deleted links appear only when they have clicks in the range. 404 when nothing is in the group. */
export async function campaignDetail(
  db: D1Database,
  mounts: readonly Mount[],
  group: CampaignGroup,
  key: string | null,
  range: Range,
): Promise<CampaignDetail> {
  const col = `l.${GROUP_COLUMN[group]}`;
  const where = key === null ? `${col} IS NULL` : `${col} = ?`;
  const binds: (string | number)[] = [range.from, range.to];
  if (key !== null) binds.push(key);
  const result = await db
    .prepare(
      `SELECT l.id, l.host, l.path, l.utm_source, l.utm_medium, l.utm_content, l.status, l.deleted_at, l.created_at, COALESCE(SUM(d.clicks), 0) AS clicks FROM links l LEFT JOIN link_daily d ON d.link_id = l.id AND d.day >= ? AND d.day <= ? WHERE ${where} AND ${ANY_UTM} GROUP BY l.id ORDER BY clicks DESC, l.id ASC`,
    )
    .bind(...binds)
    .all<DetailRow>();
  const links = result.results.filter((r) => r.deleted_at === null || r.clicks > 0);
  if (links.length === 0) throw new SignpostError("not_found", "No links in this group");

  const pairs = new Map<string, { source: string | null; medium: string | null; clicks: number }>();
  const contents = new Map<string | null, number>();
  for (const l of links) {
    const pairKey = JSON.stringify([l.utm_source, l.utm_medium]);
    const pair = pairs.get(pairKey) ?? { source: l.utm_source, medium: l.utm_medium, clicks: 0 };
    pair.clicks += l.clicks;
    pairs.set(pairKey, pair);
    contents.set(l.utm_content, (contents.get(l.utm_content) ?? 0) + l.clicks);
  }
  const byClicks = <T extends { clicks: number }>(a: T, b: T) => b.clicks - a.clicks;
  return {
    range: { from: range.from, to: range.to },
    group_by: group,
    key,
    link_count: links.filter((l) => l.deleted_at === null).length,
    first_created_at: links.reduce<string | null>(
      (min, l) => (min === null || l.created_at < min ? l.created_at : min),
      null,
    ),
    by_source_medium: [...pairs.values()].sort(byClicks),
    by_content: [...contents].map(([content, clicks]) => ({ content, clicks })).sort(byClicks),
    links: links.map((l) => {
      const mount = mounts.find((m) => m.host === l.host) ?? { host: l.host, prefix: "/" };
      return {
        id: l.id,
        short_url: shortUrl(mount, l.path),
        utm_content: l.utm_content,
        clicks: l.clicks,
        status: l.status,
        deleted: l.deleted_at !== null,
      };
    }),
  };
}

/** `source / medium` pairs for the CSV: `threads / social; line / social`. A missing half is empty. */
export function formatPairs(pairs: readonly { source: string | null; medium: string | null }[]): string {
  return pairs.map((p) => `${p.source ?? ""} / ${p.medium ?? ""}`).join("; ");
}
