import { z } from "@hono/zod-openapi";
import { type Issue, invalidInputIssues, SignpostError } from "./errors";

/**
 * Mounts: where short links live. Configuration (`MOUNTS` var), not data.
 * A link is identified by `(host, path)` because a host has exactly one mount.
 */
export const MountSchema = z
  .object({
    host: z.string().openapi({ example: "example.com", description: "Lower-case host name, no port." }),
    prefix: z
      .string()
      .openapi({ example: "/go/", description: 'Starts and ends with "/". "/" mounts the whole host.' }),
    fallback: z.string().openapi({ example: "https://example.com/", description: "http(s) URL for unknown paths." }),
  })
  .openapi("Mount");
export type Mount = z.infer<typeof MountSchema>;
/** The shape accepted in configuration. Same as `Mount`. */
export type MountConfig = Mount;

export const PATH_MIN_LENGTH = 1;
export const PATH_MAX_LENGTH = 200;
const SEGMENT = /^[A-Za-z0-9._~-]+$/;
const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

/** Why a path is not acceptable, or null if it is. `path` is what follows the mount prefix. */
export function pathProblem(path: string): string | null {
  if (path.length < PATH_MIN_LENGTH || path.length > PATH_MAX_LENGTH) {
    return `Path must be ${PATH_MIN_LENGTH}-${PATH_MAX_LENGTH} characters`;
  }
  for (const segment of path.split("/")) {
    if (segment === "") return "Path must not contain empty segments";
    if (segment === "." || segment === "..") return 'Path must not contain "." or ".." segments';
    if (!SEGMENT.test(segment)) return "Path segments may only contain A-Z a-z 0-9 . _ ~ -";
  }
  return null;
}

export function isValidPath(path: string): boolean {
  return pathProblem(path) === null;
}

function isHttpUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

/** True if `url` points inside any mount (same host, path under the prefix). Used to prevent redirect loops. */
export function pointsAtMount(url: URL, mounts: readonly Mount[]): Mount | null {
  // Compare bare lower-case hosts: strip one trailing dot so an FQDN form (`example.com.`) still matches.
  const hostname = url.hostname.toLowerCase();
  const host = hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
  for (const mount of mounts) {
    if (mount.host === host && url.pathname.startsWith(mount.prefix)) return mount;
  }
  return null;
}

/**
 * Validates `MOUNTS` and returns clean mounts. Accepts JSON text or an array.
 * Rules: at least one mount; host is a lower-case DNS name without port; one mount per host; no mount on the
 * admin host; prefix starts and ends with "/" and its segments follow the path rules; fallback is an http(s) URL
 * without credentials that does not point back into any mount (a root mount's fallback must be on another host).
 * Throws `invalid_input` listing every problem.
 */
export function parseMounts(raw: unknown, adminHost: string): Mount[] {
  const issues: Issue[] = [];
  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      throw invalidInputIssues([{ path: "MOUNTS", message: "MOUNTS is not valid JSON" }]);
    }
  }
  if (!Array.isArray(value) || value.length === 0) {
    throw invalidInputIssues([{ path: "MOUNTS", message: "MOUNTS must be a non-empty array" }]);
  }
  const mounts: Mount[] = [];
  const seen = new Set<string>();
  value.forEach((item, i) => {
    const at = `MOUNTS.${i}`;
    const parsed = MountSchema.safeParse(item);
    if (!parsed.success) {
      issues.push({ path: at, message: "Each mount needs string host, prefix and fallback" });
      return;
    }
    const { host, prefix, fallback } = parsed.data;
    if (!HOST.test(host))
      issues.push({ path: `${at}.host`, message: "Host must be a lower-case DNS name without port" });
    if (host === adminHost.toLowerCase())
      issues.push({ path: `${at}.host`, message: "A mount must not use the admin host" });
    if (seen.has(host)) issues.push({ path: `${at}.host`, message: "Only one mount per host" });
    seen.add(host);
    if (!prefix.startsWith("/") || !prefix.endsWith("/")) {
      issues.push({ path: `${at}.prefix`, message: 'Prefix must start and end with "/"' });
    } else if (prefix !== "/") {
      const inner = prefix.slice(1, -1);
      if (pathProblem(inner)) issues.push({ path: `${at}.prefix`, message: "Prefix segments follow the path rules" });
    }
    if (!isHttpUrl(fallback)) issues.push({ path: `${at}.fallback`, message: "Fallback must be an http(s) URL" });
    mounts.push({ host, prefix, fallback });
  });
  // Loop check needs every mount, so it runs after the loop.
  mounts.forEach((mount, i) => {
    const url = isHttpUrl(mount.fallback);
    if (url && pointsAtMount(url, mounts)) {
      issues.push({ path: `MOUNTS.${i}.fallback`, message: "Fallback must not point into a mount (redirect loop)" });
    }
  });
  if (issues.length > 0) throw invalidInputIssues(issues);
  return mounts;
}

const cache = new Map<string, Mount[]>();

/** `parseMounts` for the Worker env, memoised per distinct configuration. */
export function getMounts(env: { MOUNTS: unknown; ADMIN_HOST: string }): Mount[] {
  const key = `${env.ADMIN_HOST}\n${typeof env.MOUNTS === "string" ? env.MOUNTS : JSON.stringify(env.MOUNTS)}`;
  let mounts = cache.get(key);
  if (!mounts) {
    mounts = parseMounts(env.MOUNTS, env.ADMIN_HOST);
    cache.set(key, mounts);
  }
  return mounts;
}

export interface ResolvedMount {
  mount: Mount;
  /** What follows the prefix, exactly as requested (still percent-encoded). May be invalid; see `valid`. */
  path: string;
  /** `isValidPath(path)`. When false the request goes to the fallback without touching the database. */
  valid: boolean;
}

/**
 * Maps a request URL to its mount. Returns null when the host has no mount or the pathname is outside the prefix
 * (such a request is not Signpost's). A request inside the prefix always resolves, even with a malformed path.
 */
export function resolveMount(url: URL, mounts: readonly Mount[]): ResolvedMount | null {
  const host = url.hostname.toLowerCase();
  const mount = mounts.find((m) => m.host === host);
  if (!mount || !url.pathname.startsWith(mount.prefix)) return null;
  const path = url.pathname.slice(mount.prefix.length);
  return { mount, path, valid: isValidPath(path) };
}

/** `https://host/prefix/path`, the public short URL of a link. */
export function shortUrl(mount: Pick<Mount, "host" | "prefix">, path: string): string {
  return `https://${mount.host}${mount.prefix}${path}`;
}

/** Finds the mount for a host, or throws `invalid_input`. */
export function requireMount(host: string, mounts: readonly Mount[]): Mount {
  const mount = mounts.find((m) => m.host === host.toLowerCase());
  if (!mount) {
    throw new SignpostError("invalid_input", `host: ${host} is not a configured mount`, {
      issues: [
        { path: "host", message: `Not a configured mount host; use one of: ${mounts.map((m) => m.host).join(", ")}` },
      ],
    });
  }
  return mount;
}
