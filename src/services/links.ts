import {
  addDays,
  type CreateLinkResult,
  dayOf,
  daysBetween,
  EMPTY_UTM,
  generatePath,
  type Identity,
  identityToString,
  invalidInput,
  isSameCreate,
  type Link,
  LinkDeleteOptionsSchema,
  type LinkFacets,
  LinkIdSchema,
  type LinkInput,
  LinkInputSchema,
  type LinkListItem,
  type LinkListStats,
  type LinkPatch,
  LinkPatchSchema,
  type LinkRow,
  type LinkService,
  type ListLinksQuery,
  ListLinksQuerySchema,
  mergeUtm,
  normalizeTags,
  normalizeTimestamp,
  normalizeUtm,
  PATH_GENERATION_ATTEMPTS,
  type Page,
  parseInput,
  pickUtm,
  resolveCreateHost,
  resolveRange,
  rowToLink,
  type ServiceFactory,
  SignpostError,
  toSignpostError,
  UTM_FIELDS,
  validateLinkPath,
  validateTargetUrl,
} from "../contract";

/** Owner: U3a. All reads and writes go to the primary database (`env.DB`), never `withSession`. */
export const createLinkService: ServiceFactory<LinkService> = (deps, services) => {
  const db = deps.env.DB;
  const mounts = deps.mounts;

  const rowById = async (id: number): Promise<LinkRow | null> =>
    (await db.prepare("SELECT * FROM links WHERE id = ?").bind(id).first<LinkRow>()) ?? null;

  const rowByExternalRef = async (externalRef: string): Promise<LinkRow | null> =>
    (await db.prepare("SELECT * FROM links WHERE external_ref = ?").bind(externalRef).first<LinkRow>()) ?? null;

  const rowByHostPath = async (host: string, path: string): Promise<LinkRow | null> =>
    (await db.prepare("SELECT * FROM links WHERE host = ? AND path = ?").bind(host, path).first<LinkRow>()) ?? null;

  const notFoundLink = (id: number): SignpostError => new SignpostError("not_found", `link ${id} not found`);

  /** Resolves `utm_preset`; an unknown name is 400 on `utm_preset`. */
  const resolveUtmPreset = async (name: string) => {
    const preset = await services().presets.findByName(name);
    if (!preset) throw invalidInput("utm_preset", `Unknown preset: ${name}`);
    return preset;
  };

  /**
   * The three `external_ref` rules, applied both before inserting and after a lost create race.
   * Returns the existing link on a replay, throws `link_deleted` / `external_ref_conflict` otherwise.
   */
  const externalRefResult = (
    row: LinkRow,
    wanted: { host: string; path: string | undefined; target_url: string } & ReturnType<typeof pickUtm>,
  ): CreateLinkResult => {
    if (row.deleted_at !== null)
      throw new SignpostError("link_deleted", "external_ref: the link with this external_ref has been deleted");
    if (!isSameCreate(rowToLink(row, mounts), wanted))
      throw new SignpostError(
        "external_ref_conflict",
        "external_ref: a link with this external_ref already exists with different content",
      );
    return { link: rowToLink(row, mounts), created: false };
  };

  const pathTakenError = async (host: string, path: string): Promise<SignpostError> => {
    const holder = await rowByHostPath(host, path);
    return new SignpostError("path_taken", `path: "${path}" is already taken on ${host}`, {
      details: holder ? { link_id: holder.id, deleted: holder.deleted_at !== null } : undefined,
    });
  };

  const firstDataDay = async (): Promise<string | null> => {
    const row = await db.prepare("SELECT MIN(day) AS d FROM link_daily").first<{ d: string | null }>();
    return row?.d ?? null;
  };

  return {
    async create(rawInput: LinkInput, actor: Identity): Promise<CreateLinkResult> {
      const input = parseInput(LinkInputSchema, rawInput);
      const actorString = identityToString(actor);
      const settings = await services().settings.get();
      const mount = resolveCreateHost(input.host, settings.defaults.host, mounts);
      const host = mount.host;
      const preset = input.utm_preset === undefined ? null : await resolveUtmPreset(input.utm_preset);
      const utm = normalizeUtm(mergeUtm(EMPTY_UTM, preset, input), settings.utm);
      const target = validateTargetUrl(input.target_url, mounts);
      const tags = normalizeTags(input.tags ?? []);
      const path = input.path === undefined ? undefined : validateLinkPath(input.path);
      const status = input.status ?? "active";
      const redirectCode = input.redirect_code ?? settings.defaults.redirect_code;
      const expiresAt =
        input.expires_at === undefined || input.expires_at === null ? null : normalizeTimestamp(input.expires_at);
      const wanted = { host, path, target_url: target, ...utm };

      // Idempotency: look the reference up before inserting.
      if (input.external_ref !== undefined) {
        const existing = await rowByExternalRef(input.external_ref);
        if (existing) return externalRefResult(existing, wanted);
      }

      const now = deps.now().toISOString();
      const insert = db.prepare(
        "INSERT INTO links (host, path, target_url, utm_source, utm_medium, utm_campaign, utm_term, utm_content, " +
          "status, expires_at, redirect_code, external_ref, tags, version, created_by, updated_by, created_at, updated_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)",
      );
      for (let attempt = 1; ; attempt++) {
        const pathValue = path ?? generatePath(settings.defaults.path_length, deps.random);
        try {
          await insert
            .bind(
              host,
              pathValue,
              target,
              utm.utm_source,
              utm.utm_medium,
              utm.utm_campaign,
              utm.utm_term,
              utm.utm_content,
              status,
              expiresAt,
              redirectCode,
              input.external_ref ?? null,
              JSON.stringify(tags),
              actorString,
              actorString,
              now,
              now,
            )
            .run();
          const row = await rowByHostPath(host, pathValue);
          if (!row) throw new SignpostError("internal", "Internal error");
          return { link: rowToLink(row, mounts), created: true };
        } catch (error) {
          // D1 prefixes `D1_ERROR:` and may append text, so never compare the message exactly.
          if (isUniqueViolation(error, "links.external_ref") && input.external_ref !== undefined) {
            const existing = await rowByExternalRef(input.external_ref);
            if (existing) return externalRefResult(existing, wanted);
          } else if (isUniqueViolation(error, "links.host, links.path")) {
            // The loser of a create race with the same external_ref re-reads and applies the same rules.
            if (input.external_ref !== undefined) {
              const existing = await rowByExternalRef(input.external_ref);
              if (existing) return externalRefResult(existing, wanted);
            }
            if (path !== undefined) throw await pathTakenError(host, pathValue);
            if (attempt >= PATH_GENERATION_ATTEMPTS)
              throw new SignpostError("internal", "Internal error: could not generate a free path");
            continue;
          }
          throw toSignpostError(error);
        }
      }
    },

    async get(rawId: number): Promise<Link> {
      const id = parseInput(LinkIdSchema, rawId);
      const row = await rowById(id);
      if (!row) throw notFoundLink(id);
      return rowToLink(row, mounts);
    },

    async list(rawQuery: ListLinksQuery): Promise<Page<LinkListItem>> {
      const q = parseInput(ListLinksQuerySchema, rawQuery);
      const tz = deps.env.REPORT_TZ;
      const now = deps.now();
      const today = dayOf(now, tz);
      const status = q.status ?? "all";
      const sort = q.sort ?? "created_at";
      const desc = (q.order ?? "desc") === "desc";
      const limit = q.limit ?? 50;

      const where: string[] = [];
      const filterParams: unknown[] = [];
      if (status === "active") where.push("status = 'active' AND deleted_at IS NULL");
      else if (status === "disabled") where.push("status = 'disabled' AND deleted_at IS NULL");
      else if (status === "deleted") where.push("deleted_at IS NOT NULL");
      if (q.host !== undefined) {
        where.push("host = ?");
        filterParams.push(q.host.toLowerCase());
      }
      if (q.tag !== undefined) {
        where.push("EXISTS (SELECT 1 FROM json_each(links.tags) WHERE value = ?)");
        filterParams.push(q.tag);
      }
      if (q.utm === "none")
        where.push(
          "utm_source IS NULL AND utm_medium IS NULL AND utm_campaign IS NULL AND utm_term IS NULL AND utm_content IS NULL",
        );
      else if (q.utm === "any")
        where.push(
          "(utm_source IS NOT NULL OR utm_medium IS NOT NULL OR utm_campaign IS NOT NULL OR utm_term IS NOT NULL OR utm_content IS NOT NULL)",
        );
      const utmFilters = {
        utm_source: q.utm_source,
        utm_medium: q.utm_medium,
        utm_campaign: q.utm_campaign,
      };
      for (const [field, value] of Object.entries(utmFilters)) {
        if (value !== undefined) {
          where.push(`${field} = ?`);
          filterParams.push(value);
        }
      }
      if (q.external_ref !== undefined) {
        where.push("external_ref = ?");
        filterParams.push(q.external_ref);
      }
      if (q.created_by !== undefined) {
        where.push("created_by = ?");
        filterParams.push(q.created_by);
      }
      if (q.q !== undefined) {
        const pattern = `%${escapeLike(q.q)}%`;
        where.push(
          "(path LIKE ? ESCAPE '\\' OR target_url LIKE ? ESCAPE '\\' OR external_ref LIKE ? ESCAPE '\\' " +
            "OR EXISTS (SELECT 1 FROM json_each(links.tags) WHERE value LIKE ? ESCAPE '\\'))",
        );
        filterParams.push(pattern, pattern, pattern, pattern);
      }
      const filterSql = where.length > 0 ? ` WHERE ${where.join(" AND ")}` : " WHERE 1 = 1";

      // Per-link stats range (default last 7 days) and the fixed 14-day trend window.
      const earliest = await firstDataDay();
      const range = resolveRange({ period: q.period, from: q.from, to: q.to }, now, tz, {
        defaultPeriod: "7d",
        earliestDay: earliest,
      });
      const trendDays = daysBetween(addDays(today, -13), today);

      const dir = desc ? "DESC" : "ASC";
      const cmp = desc ? "<" : ">";
      const cursor = q.cursor === undefined ? null : decodeCursor(q.cursor, sort);

      let sql: string;
      let params: unknown[];
      if (sort === "clicks") {
        // Ordered by the aggregated range clicks; the join and its range parameters come before the filters.
        const keyset = cursor ? ` AND (range_clicks ${cmp} ? OR (range_clicks = ? AND id ${cmp} ?))` : "";
        sql =
          "SELECT * FROM (" +
          "  SELECT links.*, COALESCE(s.clicks, 0) AS range_clicks, COALESCE(s.bot_clicks, 0) AS range_bot_clicks" +
          "  FROM links LEFT JOIN (" +
          "    SELECT link_id, SUM(clicks) AS clicks, SUM(bot_clicks) AS bot_clicks" +
          "    FROM link_daily WHERE day >= ? AND day <= ? GROUP BY link_id" +
          "  ) s ON s.link_id = links.id" +
          filterSql +
          `) WHERE 1 = 1${keyset} ORDER BY range_clicks ${dir}, id ${dir} LIMIT ?`;
        params = [
          range.from,
          range.to,
          ...filterParams,
          ...(cursor ? [cursor.value, cursor.value, cursor.id] : []),
          limit + 1,
        ];
      } else {
        const keyset = cursor ? ` AND (${sort} ${cmp} ? OR (${sort} = ? AND id ${cmp} ?))` : "";
        sql = `SELECT links.* FROM links${filterSql}${keyset} ORDER BY ${sort} ${dir}, id ${dir} LIMIT ?`;
        params = [...filterParams, ...(cursor ? [cursor.value, cursor.value, cursor.id] : []), limit + 1];
      }
      const { results } = await db
        .prepare(sql)
        .bind(...params)
        .all<LinkRow & { range_clicks?: number }>();
      const hasMore = results.length > limit;
      const pageRows = hasMore ? results.slice(0, limit) : results;
      const last = pageRows[pageRows.length - 1];
      const next_cursor = hasMore && last ? encodeCursor(sortValue(last, sort), last.id) : null;

      // Range sums and 14-day trend for the page's links, with the ids as one JSON parameter.
      const ids = [...new Set(pageRows.map((r) => r.id))];
      const statsById = new Map<number, { clicks: number; bot_clicks: number }>();
      const trendById = new Map<number, Map<string, number>>();
      if (ids.length > 0) {
        const json = JSON.stringify(ids);
        const sums = await db
          .prepare(
            "SELECT link_id, SUM(clicks) AS c, SUM(bot_clicks) AS b FROM link_daily " +
              "WHERE link_id IN (SELECT value FROM json_each(?)) AND day >= ? AND day <= ? GROUP BY link_id",
          )
          .bind(json, range.from, range.to)
          .all<{ link_id: number; c: number | null; b: number | null }>();
        for (const row of sums.results) statsById.set(row.link_id, { clicks: row.c ?? 0, bot_clicks: row.b ?? 0 });
        const trend = await db
          .prepare(
            "SELECT link_id, day, SUM(clicks) AS c FROM link_daily " +
              "WHERE link_id IN (SELECT value FROM json_each(?)) AND day >= ? AND day <= ? GROUP BY link_id, day",
          )
          .bind(json, trendDays[0], trendDays[trendDays.length - 1])
          .all<{ link_id: number; day: string; c: number | null }>();
        for (const row of trend.results) {
          const existing = trendById.get(row.link_id);
          const byDay = existing ?? new Map<string, number>();
          byDay.set(row.day, row.c ?? 0);
          if (!existing) trendById.set(row.link_id, byDay);
        }
      }
      const items: LinkListItem[] = pageRows.map((row) => {
        const sums = statsById.get(row.id) ?? { clicks: 0, bot_clicks: 0 };
        const byDay = trendById.get(row.id);
        const stats: LinkListStats = {
          clicks: sums.clicks,
          bot_clicks: sums.bot_clicks,
          trend: trendDays.map((day) => byDay?.get(day) ?? 0),
        };
        return { ...rowToLink(row, mounts), stats };
      });
      return { items, next_cursor };
    },

    async update(rawId: number, rawPatch: LinkPatch, actor: Identity): Promise<Link> {
      const id = parseInput(LinkIdSchema, rawId);
      const patch = parseInput(LinkPatchSchema, rawPatch);
      const actorString = identityToString(actor);
      const current = await rowById(id);
      if (!current) throw notFoundLink(id);
      if (current.deleted_at !== null) throw new SignpostError("link_deleted", `link ${id} has been deleted`);

      const set: string[] = [];
      const params: unknown[] = [];
      if (patch.target_url !== undefined) {
        set.push("target_url = ?");
        params.push(validateTargetUrl(patch.target_url, mounts));
      }
      // UTM is only resolved and validated when the patch touches it (an explicit utm_* field or utm_preset).
      // Otherwise the stored values are kept exactly as they are: an unrelated update must not fail or
      // rewrite them under UTM rules that changed after the link was created.
      if (UTM_FIELDS.some((field) => patch[field] !== undefined) || patch.utm_preset !== undefined) {
        const settings = await services().settings.get();
        const preset = patch.utm_preset === undefined ? null : await resolveUtmPreset(patch.utm_preset);
        const utm = normalizeUtm(mergeUtm(pickUtm(current), preset, patch), settings.utm);
        for (const field of UTM_FIELDS) {
          set.push(`${field} = ?`);
          params.push(utm[field]);
        }
      }
      if (patch.status !== undefined) {
        set.push("status = ?");
        params.push(patch.status);
      }
      if (patch.expires_at !== undefined) {
        set.push("expires_at = ?");
        params.push(patch.expires_at === null ? null : normalizeTimestamp(patch.expires_at));
      }
      if (patch.redirect_code !== undefined) {
        set.push("redirect_code = ?");
        params.push(patch.redirect_code);
      }
      if (patch.tags !== undefined) {
        set.push("tags = ?");
        params.push(JSON.stringify(normalizeTags(patch.tags)));
      }
      const now = deps.now().toISOString();
      set.push("updated_by = ?", "updated_at = ?");
      params.push(actorString, now, id, patch.version);
      const result = await db
        .prepare(
          `UPDATE links SET ${set.join(", ")}, version = version + 1 ` +
            "WHERE id = ? AND version = ? AND deleted_at IS NULL",
        )
        .bind(...params)
        .run();
      if (result.meta.changes === 0) {
        const row = await rowById(id);
        if (!row) throw notFoundLink(id);
        if (row.deleted_at !== null) throw new SignpostError("link_deleted", `link ${id} has been deleted`);
        throw new SignpostError("version_conflict", "version: the link was changed by someone else", {
          details: { current_version: row.version },
        });
      }
      const updated = await rowById(id);
      if (!updated) throw notFoundLink(id);
      return rowToLink(updated, mounts);
    },

    async delete(rawId: number, actor: Identity, rawOptions?): Promise<Link> {
      const id = parseInput(LinkIdSchema, rawId);
      const options = parseInput(LinkDeleteOptionsSchema, rawOptions ?? {});
      const actorString = identityToString(actor);
      const now = deps.now().toISOString();
      const result =
        options.version === undefined
          ? await db
              .prepare(
                "UPDATE links SET deleted_at = ?, version = version + 1, updated_by = ?, updated_at = ? " +
                  "WHERE id = ? AND deleted_at IS NULL",
              )
              .bind(now, actorString, now, id)
              .run()
          : await db
              .prepare(
                "UPDATE links SET deleted_at = ?, version = version + 1, updated_by = ?, updated_at = ? " +
                  "WHERE id = ? AND version = ? AND deleted_at IS NULL",
              )
              .bind(now, actorString, now, id, options.version)
              .run();
      if (result.meta.changes === 0) {
        const row = await rowById(id);
        if (!row) throw notFoundLink(id);
        if (row.deleted_at !== null) return rowToLink(row, mounts); // Already deleted: unchanged.
        throw new SignpostError("version_conflict", "version: the link was changed by someone else", {
          details: { current_version: row.version },
        });
      }
      const row = await rowById(id);
      if (!row) throw notFoundLink(id);
      return rowToLink(row, mounts);
    },

    async facets(): Promise<LinkFacets> {
      const values = (column: string) =>
        db.prepare(
          `SELECT DISTINCT links.${column} AS v FROM links WHERE links.deleted_at IS NULL AND links.${column} IS NOT NULL ORDER BY v`,
        );
      const [hosts, tags, campaigns, sources, mediums] = await db.batch<{ v: string }>([
        db.prepare("SELECT DISTINCT links.host AS v FROM links WHERE links.deleted_at IS NULL ORDER BY v"),
        db.prepare(
          "SELECT DISTINCT je.value AS v FROM links, json_each(links.tags) AS je WHERE links.deleted_at IS NULL ORDER BY v",
        ),
        values("utm_campaign"),
        values("utm_source"),
        values("utm_medium"),
      ]);
      const list = (result: { results: { v: string }[] }) => result.results.map((row) => row.v);
      return {
        hosts: list(hosts),
        tags: list(tags),
        campaigns: list(campaigns),
        sources: list(sources),
        mediums: list(mediums),
      };
    },
  };
};

function sortValue(
  row: LinkRow & { range_clicks?: number },
  sort: "created_at" | "updated_at" | "path" | "clicks",
): string | number {
  if (sort === "clicks") return row.range_clicks ?? 0;
  if (sort === "path") return row.path;
  if (sort === "updated_at") return row.updated_at;
  return row.created_at;
}

/** D1 prefixes `D1_ERROR:` and may append text, so unique violations are matched with `includes`. */
function isUniqueViolation(error: unknown, columns: string): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes(`UNIQUE constraint failed: ${columns}`);
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

// ----- Opaque cursor -----------------------------------------------------------------------------------------------

function encodeCursor(value: string | number, id: number): string {
  const bytes = new TextEncoder().encode(JSON.stringify([value, id]));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeCursor(cursor: string, sort: string): { value: string | number; id: number } {
  let parsed: unknown;
  try {
    const normalized = cursor.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(normalized + "=".repeat((4 - (normalized.length % 4)) % 4));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw invalidInput("cursor", "Invalid cursor");
  }
  if (!Array.isArray(parsed) || parsed.length !== 2) throw invalidInput("cursor", "Invalid cursor");
  const value = (parsed as unknown[])[0];
  const id = (parsed as unknown[])[1];
  if (sort === "clicks") {
    if (typeof value !== "number") throw invalidInput("cursor", "Invalid cursor");
  } else if (typeof value !== "string") {
    throw invalidInput("cursor", "Invalid cursor");
  }
  if (typeof id !== "number" || !Number.isInteger(id)) throw invalidInput("cursor", "Invalid cursor");
  return { value, id };
}
