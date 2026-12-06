import { createRemoteJWKSet, type JWTPayload, type JWTVerifyGetKey, jwtVerify, type KeyInput } from "jose";
import type { Identity } from "../contract";
import { SignpostError } from "../contract";
import type { Env } from "../env";

/**
 * Cloudflare Access verification, shared by every entry point on the admin host (REST, MCP, admin UI).
 *
 * Rules (docs/design.md "Authentication"):
 * - The caller is proved only by the `Cf-Access-Jwt-Assertion` JWT: RS256, issued by the team domain,
 *   audience `ACCESS_AUD`, not expired. No other header is trusted, and the mere presence of a header
 *   never authenticates a request: requests can reach this code without passing Access (service
 *   bindings, RPC `fetch`, workers.dev).
 * - The identity comes from the claims: `email` is a person, `common_name` is a service token; with
 *   neither, the request is refused.
 * - A write that a browser sends (it carries `Origin` or `Sec-Fetch-Site`) must come from the admin
 *   origin (cross-site request forgery protection). Non-browser clients send neither and pass.
 */
export type { JWTPayload };

/** Verification key: a static public key, or a resolver such as the default remote JWKS fetcher. */
export type AccessKeySource = KeyInput | JWTVerifyGetKey;

export interface AuthenticateOptions {
  /** Overrides the key source for this call (tests sign with a local key pair). */
  key?: AccessKeySource;
}

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const UNAUTHENTICATED = "Missing or invalid Access JWT";

/**
 * The team domain as a bare host (`src/env.ts` documents it without a scheme, for example
 * "example.cloudflareaccess.com"). A value configured with a leading `https://` is stripped once, so
 * the JWKS URL and the expected `iss` are right either way.
 */
function teamDomainOf(env: Env): string {
  const raw = env.ACCESS_TEAM_DOMAIN.trim().toLowerCase();
  return raw.startsWith("https://") ? raw.slice("https://".length) : raw;
}

/** One JWKS fetcher per team domain per isolate; every request reuses the fetcher's cached key set. */
const remoteJwksByTeam = new Map<string, JWTVerifyGetKey>();
/** Per-team key sources registered for tests or deployments that verify against local keys. */
const keyOverrides = new Map<string, AccessKeySource>();

/**
 * Registers a verification key source for a team domain, replacing the remote JWKS endpoint
 * (`https://<team>/cdn-cgi/access/certs`). Tests use it with a locally generated key pair; a
 * self-hosted deployment may pin its keys. Call before the first request.
 */
export function useAccessKeys(teamDomain: string, key: AccessKeySource): void {
  keyOverrides.set(teamDomain.toLowerCase(), key);
}

function remoteJwks(teamDomain: string): JWTVerifyGetKey {
  let jwks = remoteJwksByTeam.get(teamDomain);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`https://${teamDomain}/cdn-cgi/access/certs`));
    remoteJwksByTeam.set(teamDomain, jwks);
  }
  return jwks;
}

/**
 * CSRF for browser writes. Cloudflare Access forwards its `CF_Authorization` cookie to the origin for every
 * authenticated request, service tokens included, so the cookie cannot tell a browser apart. Browsers do tell
 * on themselves: every write they send carries `Origin` (and modern ones `Sec-Fetch-Site`). So a write is
 * refused when it carries an `Origin` other than `https://<ADMIN_HOST>`, or `Sec-Fetch-Site: cross-site` /
 * `same-site`. Non-browser clients (service tokens, MCP clients) send neither header and pass.
 */
function assertBrowserWriteOrigin(request: Request, env: Env): void {
  if (!WRITE_METHODS.has(request.method)) return;
  const forbidden = () => new SignpostError("forbidden", `Browser writes must send Origin https://${env.ADMIN_HOST}`);
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  if (fetchSite === "cross-site" || fetchSite === "same-site") throw forbidden();
  const origin = request.headers.get("Origin");
  if (origin === null) return;
  let matches = false;
  try {
    const url = new URL(origin);
    matches =
      url.protocol === "https:" && url.hostname.toLowerCase() === env.ADMIN_HOST.toLowerCase() && url.port === "";
  } catch {
    // Not a URL (including the literal "null"): never a match.
  }
  if (!matches) throw forbidden();
}

/**
 * Verifies the Access JWT of `request` and returns the caller's identity. This is the one entry
 * point REST, MCP and the admin UI use; it also enforces CSRF for browser writes, so a caller
 * cannot forget it.
 *
 * Throws 401 `unauthenticated` when the header is missing or the JWT is invalid (wrong signature,
 * issuer, audience or expiry), 403 `forbidden` when the JWT is valid but carries neither `email`
 * nor `common_name`, and 403 when a browser write comes from another origin.
 */
export async function authenticate(request: Request, env: Env, options: AuthenticateOptions = {}): Promise<Identity> {
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (token === null) throw new SignpostError("unauthenticated", UNAUTHENTICATED);

  const teamDomain = teamDomainOf(env);
  const key = options.key ?? keyOverrides.get(teamDomain) ?? remoteJwks(teamDomain);
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, key, {
      issuer: `https://${teamDomain}`,
      audience: env.ACCESS_AUD,
    }));
  } catch {
    throw new SignpostError("unauthenticated", UNAUTHENTICATED);
  }

  // Identity: the `email` claim (a person) or the `common_name` claim (a service token). Headers
  // such as `Cf-Access-Authenticated-User-Email` are never trusted.
  let identity: Identity;
  if (typeof payload.email === "string" && payload.email !== "") {
    identity = { kind: "user", id: payload.email };
  } else if (typeof payload.common_name === "string" && payload.common_name !== "") {
    identity = { kind: "service", id: payload.common_name };
  } else {
    throw new SignpostError("forbidden", "Valid Access JWT without an email or common_name claim");
  }

  // CSRF for browser writes: a write from a browser must come from the admin origin. Doing it here means every caller (REST, MCP, UI) is protected without remembering to.
  assertBrowserWriteOrigin(request, env);
  return identity;
}
