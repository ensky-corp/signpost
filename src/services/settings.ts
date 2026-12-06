import {
  type AnalyticsStatus,
  identityToString,
  type MountSummary,
  type MountTraffic,
  parseInput,
  type RollupRun,
  type ServiceFactory,
  type SettingsOverview,
  SettingsPatchSchema,
  type SettingsService,
  settingsFromRows,
  settingsPatchToRows,
} from "../contract";

/** Owner: U3a. Settings are one row per flattened key in D1; a missing row means the default. */
export const createSettingsService: ServiceFactory<SettingsService> = (deps, services) => {
  const db = deps.env.DB;

  const get = async () => {
    const { results } = await db.prepare("SELECT key, value FROM settings").all<{ key: string; value: string }>();
    return settingsFromRows(results);
  };

  const overview = async (): Promise<SettingsOverview> => {
    const settings = await get();
    const now = deps.now().toISOString();
    const { results: counts } = await db
      .prepare("SELECT host, COUNT(*) AS n FROM links WHERE deleted_at IS NULL GROUP BY host")
      .all<{ host: string; n: number }>();
    const linkCountByHost = new Map(counts.map((row) => [row.host, row.n]));
    // Analytics Engine values degrade to null/false when they cannot be read; the stats service is
    // expected never to throw for the status, so a throw here means the probe itself is unavailable.
    let traffic: MountTraffic[] | null = null;
    try {
      traffic = await services().stats.mountTraffic();
    } catch {
      traffic = null;
    }
    const mounts: MountSummary[] = deps.mounts.map((mount) => {
      const summary = traffic?.find((t) => t.host === mount.host);
      return {
        host: mount.host,
        prefix: mount.prefix,
        fallback: mount.fallback,
        link_count: linkCountByHost.get(mount.host) ?? 0,
        requests_7d: traffic === null ? null : summary ? summary.clicks + summary.misses : 0,
      };
    });
    const identityRows = await identities();
    let analytics: AnalyticsStatus;
    try {
      analytics = await services().stats.analyticsStatus();
    } catch {
      analytics = { ok: false, checked_at: now, error: "Analytics Engine status could not be read" };
    }
    let last_rollup: RollupRun | null = null;
    try {
      last_rollup = (await services().rollup.recentRuns(1))[0] ?? null;
    } catch {
      last_rollup = null;
    }
    return {
      settings,
      mounts,
      admin_host: deps.env.ADMIN_HOST,
      report_tz: deps.env.REPORT_TZ,
      analytics,
      last_rollup,
      schema_version: await schemaVersion(),
      retention_days: 90,
      identities: identityRows,
    };
  };

  /** Everyone who created or changed a link, with their link count and last activity. */
  const identities = async (): Promise<SettingsOverview["identities"]> => {
    const { results } = await db
      .prepare(
        "SELECT identity, SUM(links_created) AS links_created, MAX(last_update_at) AS last_update_at FROM (" +
          "  SELECT created_by AS identity, COUNT(*) AS links_created, MAX(updated_at) AS last_update_at" +
          "  FROM links GROUP BY created_by" +
          "  UNION ALL" +
          "  SELECT updated_by AS identity, 0 AS links_created, MAX(updated_at) AS last_update_at" +
          "  FROM links GROUP BY updated_by" +
          ") GROUP BY identity ORDER BY links_created DESC, identity",
      )
      .all<{ identity: string; links_created: number; last_update_at: string | null }>();
    return results.map((row) => ({
      identity: row.identity,
      links_created: row.links_created,
      last_update_at: row.last_update_at,
    }));
  };

  /** Name of the last applied D1 migration, from the migration bookkeeping table; null when unknown. */
  const schemaVersion = async (): Promise<string | null> => {
    try {
      const row = await db.prepare("SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1").first<{ name: string }>();
      return row?.name ?? null;
    } catch {
      return null;
    }
  };

  return {
    get,

    async update(rawPatch, actor) {
      const patch = parseInput(SettingsPatchSchema, rawPatch);
      const rows = settingsPatchToRows(patch);
      if (rows.length > 0) {
        const now = deps.now().toISOString();
        const actorString = identityToString(actor);
        await db.batch(
          rows.map((row) =>
            db
              .prepare(
                "INSERT INTO settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?) " +
                  "ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
              )
              .bind(row.key, row.value, actorString, now),
          ),
        );
      }
      return get();
    },

    overview,
  };
};
