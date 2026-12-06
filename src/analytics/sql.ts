import {
  AE_COLUMNS,
  AE_DIMENSION_COLUMN,
  assertSqlIdentifier,
  BOT_FILTERS,
  BREAKDOWN_DIMENSIONS,
  type BreakdownDimension,
  CLICK_KIND,
  isRealDay,
  MISS_KIND,
  sqlTimestamp,
} from "../contract";

/**
 * Analytics Engine SQL builders.
 *
 * The SQL API has no parameter binding (https://developers.cloudflare.com/analytics/analytics-engine/sql-api/), so a
 * query is a string and every interpolated value must be proven safe first. Rules:
 *
 * - Values enter a query only through the `sql*` validators below (integers, `YYYY-MM-DD`, UTC timestamps, enumerated
 *   dimension names, the dataset name). Each throws a `RangeError` for anything else; nothing is escaped or quoted
 *   from free text, so there is no string a caller can send that reaches the query.
 * - Builders take typed arguments and call the validators themselves, so a caller cannot skip validation.
 * - Counts always use `SUM(_sample_interval)`, never `COUNT()`, because Analytics Engine may sample.
 */

// ----- Validators -------------------------------------------------------------------------------------------------

/** Dataset name: letters, digits and underscore, not starting with a digit (it is written unquoted). */
export function sqlDataset(name: string): string {
  if (typeof name !== "string" || !/^[A-Za-z0-9_]{1,64}$/.test(name)) throw new RangeError("Not a safe dataset name");
  return assertSqlIdentifier(name);
}

/** A non-negative integer, as digits. */
export function sqlNonNegInt(value: number): string {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new RangeError("Not a non-negative safe integer");
  }
  return String(value);
}

/** A link id as the quoted text `index1` holds (`'42'`). Link ids are positive integers; never filter by the double. */
export function sqlLinkIndex(id: number): string {
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) throw new RangeError("Not a link id");
  return `'${id}'`;
}

/** `'YYYY-MM-DD'` literal of a real calendar day. */
export function sqlDay(day: string): string {
  if (typeof day !== "string" || !isRealDay(day)) throw new RangeError("Not a YYYY-MM-DD day");
  return `'${day}'`;
}

/** `toDateTime('YYYY-MM-DD HH:MM:SS')` (UTC) for an instant; years outside 2000-2100 are refused. */
export function sqlInstant(date: Date): string {
  const text = sqlTimestamp(date);
  if (!/^(20\d\d|2100)-\d\d-\d\d \d\d:\d\d:\d\d$/.test(text)) throw new RangeError("Instant out of range");
  return `toDateTime('${text}')`;
}

/** The SQL expression for a breakdown dimension; only the enumerated names are accepted. */
export function sqlDimension(dimension: string): string {
  if (!(BREAKDOWN_DIMENSIONS as readonly string[]).includes(dimension)) throw new RangeError("Unknown dimension");
  const column = AE_DIMENSION_COLUMN[dimension as BreakdownDimension];
  // `bot` is a 0/1 double; report it with readable keys.
  if (dimension === "bot") return `if(${column} = 1, 'bot', 'human')`;
  return column;
}

/** A bot filter from the fixed list. */
export function sqlBotFilter(filter: string): string | null {
  if (!(BOT_FILTERS as readonly string[]).includes(filter)) throw new RangeError("Unknown bot filter");
  if (filter === "exclude") return `${AE_COLUMNS.bot} = 0`;
  if (filter === "only") return `${AE_COLUMNS.bot} = 1`;
  return null;
}

/** 1 to 1,000,000 rows. */
function sqlLimit(value: number): string {
  if (!Number.isSafeInteger(value) || value < 1 || value > 1_000_000) throw new RangeError("Not a safe LIMIT");
  return String(value);
}

// ----- Builders ---------------------------------------------------------------------------------------------------

const SAMPLE = "SUM(_sample_interval)";

export interface RollupQueryInput {
  dataset: string;
  /** Inclusive start instant. */
  start: Date;
  /** Exclusive end instant. */
  end: Date;
  /** Bucket width in minutes: 60, or 15 for zones whose day boundaries are not on the hour. */
  bucketMinutes: 15 | 60;
  limit: number;
  offset: number;
}

/**
 * Clicks per (UTC bucket, link, bot flag). The bucket is returned as epoch seconds so no time-zone text is parsed;
 * the caller maps buckets to REPORT_TZ days (the SQL API's time-zone support is not relied on).
 * The order is total, so `LIMIT` / `OFFSET` pages are stable.
 */
export function rollupQuery(input: RollupQueryInput): string {
  const dataset = sqlDataset(input.dataset);
  if (input.bucketMinutes !== 15 && input.bucketMinutes !== 60) throw new RangeError("Unsupported bucket width");
  return [
    `SELECT toUnixTimestamp(toStartOfInterval(timestamp, INTERVAL '${input.bucketMinutes}' MINUTE)) AS bucket,`,
    `${AE_COLUMNS.index} AS link, ${AE_COLUMNS.bot} AS bot, ${SAMPLE} AS n`,
    `FROM ${dataset}`,
    `WHERE ${AE_COLUMNS.kind} = '${CLICK_KIND}' AND timestamp >= ${sqlInstant(input.start)} AND timestamp < ${sqlInstant(input.end)}`,
    "GROUP BY bucket, link, bot",
    "ORDER BY bucket, link, bot",
    `LIMIT ${sqlLimit(input.limit)} OFFSET ${sqlNonNegInt(input.offset)}`,
    "FORMAT JSON",
  ].join(" ");
}

export interface BreakdownQueryInput {
  dataset: string;
  dimension: string;
  linkId?: number | undefined;
  bots: string;
  start: Date;
  end: Date;
  limit: number;
}

function breakdownWhere(input: Omit<BreakdownQueryInput, "limit" | "dimension"> & { dimension: string }): string {
  const parts = [
    `${AE_COLUMNS.kind} = '${CLICK_KIND}'`,
    `timestamp >= ${sqlInstant(input.start)}`,
    `timestamp < ${sqlInstant(input.end)}`,
  ];
  if (input.linkId !== undefined) parts.push(`${AE_COLUMNS.index} = ${sqlLinkIndex(input.linkId)}`);
  // The bot dimension shows both values, so the filter does not apply to it.
  const bot = input.dimension === "bot" ? null : sqlBotFilter(input.bots);
  if (bot) parts.push(bot);
  return parts.join(" AND ");
}

/** Top `limit` values of one dimension with their counts. */
export function breakdownItemsQuery(input: BreakdownQueryInput): string {
  const dataset = sqlDataset(input.dataset);
  return [
    `SELECT ${sqlDimension(input.dimension)} AS dim, ${SAMPLE} AS n`,
    `FROM ${dataset}`,
    `WHERE ${breakdownWhere(input)}`,
    "GROUP BY dim",
    "ORDER BY n DESC, dim ASC",
    `LIMIT ${sqlLimit(input.limit)}`,
    "FORMAT JSON",
  ].join(" ");
}

/** The total behind a breakdown, so `other` can be derived without fetching every value. */
export function breakdownTotalQuery(input: Omit<BreakdownQueryInput, "limit">): string {
  const dataset = sqlDataset(input.dataset);
  sqlDimension(input.dimension);
  return [`SELECT ${SAMPLE} AS n`, `FROM ${dataset}`, `WHERE ${breakdownWhere(input)}`, "FORMAT JSON"].join(" ");
}

/** Requests per host and kind (click or miss) since `start`, bots included. */
export function mountTrafficQuery(input: { dataset: string; start: Date }): string {
  const dataset = sqlDataset(input.dataset);
  return [
    `SELECT ${AE_COLUMNS.host} AS host, ${AE_COLUMNS.kind} AS kind, ${SAMPLE} AS n`,
    `FROM ${dataset}`,
    `WHERE (${AE_COLUMNS.kind} = '${CLICK_KIND}' OR ${AE_COLUMNS.kind} = '${MISS_KIND}') AND timestamp >= ${sqlInstant(input.start)}`,
    "GROUP BY host, kind",
    "ORDER BY host, kind",
    "LIMIT 1000",
    "FORMAT JSON",
  ].join(" ");
}

/** Cheapest query that proves the token and the endpoint work. */
export function probeQuery(): string {
  return "SELECT 1 AS ok FORMAT JSON";
}
