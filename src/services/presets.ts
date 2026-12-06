import {
  type Identity,
  identityToString,
  mergeUtm,
  normalizeUtm,
  PresetIdSchema,
  type PresetService,
  parseInput,
  pickUtm,
  type ServiceFactory,
  SignpostError,
  toSignpostError,
  UTM_FIELDS,
  type UtmPreset,
  type UtmPresetInput,
  UtmPresetInputSchema,
  type UtmPresetPatch,
  UtmPresetPatchSchema,
} from "../contract";

/** A `utm_presets` row as D1 returns it. */
interface PresetRow {
  id: number;
  name: string;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_term: string | null;
  utm_content: string | null;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

function rowToPreset(row: PresetRow): UtmPreset {
  return {
    id: row.id,
    name: row.name,
    utm_source: row.utm_source,
    utm_medium: row.utm_medium,
    utm_campaign: row.utm_campaign,
    utm_term: row.utm_term,
    utm_content: row.utm_content,
    created_by: row.created_by,
    updated_by: row.updated_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/** Owner: U3a. Presets are hard deleted and matched by name ignoring ASCII case (NOCASE column). */
export const createPresetService: ServiceFactory<PresetService> = (deps, services) => {
  const db = deps.env.DB;

  const rowById = async (id: number): Promise<PresetRow | null> =>
    (await db.prepare("SELECT * FROM utm_presets WHERE id = ?").bind(id).first<PresetRow>()) ?? null;

  const rowByName = async (name: string): Promise<PresetRow | null> =>
    (await db.prepare("SELECT * FROM utm_presets WHERE name = ?").bind(name).first<PresetRow>()) ?? null;

  const notFoundPreset = (id: number): SignpostError => new SignpostError("not_found", `preset ${id} not found`);

  const nameTaken = (name: string): SignpostError =>
    new SignpostError("name_taken", `name: a preset named "${name}" already exists`);

  return {
    async list(): Promise<UtmPreset[]> {
      const { results } = await db.prepare("SELECT * FROM utm_presets ORDER BY name").all<PresetRow>();
      return results.map(rowToPreset);
    },

    async get(rawId: number): Promise<UtmPreset> {
      const id = parseInput(PresetIdSchema, rawId);
      const row = await rowById(id);
      if (!row) throw notFoundPreset(id);
      return rowToPreset(row);
    },

    async create(rawInput: UtmPresetInput, actor: Identity): Promise<UtmPreset> {
      const input = parseInput(UtmPresetInputSchema, rawInput);
      const actorString = identityToString(actor);
      const settings = await services().settings.get();
      // Presets are partial: every field is optional, so the "required" rule is skipped.
      const utm = normalizeUtm(pickUtm(input), settings.utm, { partial: true });
      if (await rowByName(input.name)) throw nameTaken(input.name);
      const now = deps.now().toISOString();
      try {
        const result = await db
          .prepare(
            "INSERT INTO utm_presets (name, utm_source, utm_medium, utm_campaign, utm_term, utm_content, " +
              "created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .bind(
            input.name,
            utm.utm_source,
            utm.utm_medium,
            utm.utm_campaign,
            utm.utm_term,
            utm.utm_content,
            actorString,
            actorString,
            now,
            now,
          )
          .run();
        const row = await rowById(result.meta.last_row_id);
        if (!row) throw new SignpostError("internal", "Internal error");
        return rowToPreset(row);
      } catch (error) {
        if (isUniqueNameViolation(error)) throw nameTaken(input.name);
        throw toSignpostError(error);
      }
    },

    async update(rawId: number, rawPatch: UtmPresetPatch, actor: Identity): Promise<UtmPreset> {
      const id = parseInput(PresetIdSchema, rawId);
      const patch = parseInput(UtmPresetPatchSchema, rawPatch);
      const actorString = identityToString(actor);
      const current = await rowById(id);
      if (!current) throw notFoundPreset(id);
      if (patch.name !== undefined && patch.name !== current.name) {
        const clash = await rowByName(patch.name);
        if (clash && clash.id !== id) throw nameTaken(patch.name);
      }
      const settings = await services().settings.get();
      // Explicit fields win, `null` clears, omitted fields keep their value.
      const utm = normalizeUtm(mergeUtm(pickUtm(current), null, patch), settings.utm, { partial: true });
      const set: string[] = [];
      const params: unknown[] = [];
      if (patch.name !== undefined) {
        set.push("name = ?");
        params.push(patch.name);
      }
      for (const field of UTM_FIELDS) {
        set.push(`${field} = ?`);
        params.push(utm[field]);
      }
      const now = deps.now().toISOString();
      set.push("updated_by = ?", "updated_at = ?");
      params.push(actorString, now, id);
      try {
        await db
          .prepare(`UPDATE utm_presets SET ${set.join(", ")} WHERE id = ?`)
          .bind(...params)
          .run();
      } catch (error) {
        if (isUniqueNameViolation(error) && patch.name !== undefined) throw nameTaken(patch.name);
        throw toSignpostError(error);
      }
      const updated = await rowById(id);
      if (!updated) throw notFoundPreset(id);
      return rowToPreset(updated);
    },

    async delete(rawId: number): Promise<void> {
      const id = parseInput(PresetIdSchema, rawId);
      const result = await db.prepare("DELETE FROM utm_presets WHERE id = ?").bind(id).run();
      if (result.meta.changes === 0) throw notFoundPreset(id);
    },

    async findByName(name: string): Promise<UtmPreset | null> {
      const row = await rowByName(name);
      return row ? rowToPreset(row) : null;
    },
  };
};

/** D1 prefixes `D1_ERROR:` and may append text, so never compare the message exactly. */
function isUniqueNameViolation(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("UNIQUE constraint failed: utm_presets.name");
}
