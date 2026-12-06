import { env } from "cloudflare:workers";
import { generateKeyPair, type JWTPayload, SignJWT } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { type AccessKeySource, authenticate } from "../../src/auth";
import { SignpostError } from "../../src/contract";

/**
 * Unit tests of the Access verifier. The key source is injected (`authenticate(..., { key })`), so
 * tokens are signed with a locally generated RSA key pair and nothing touches the network.
 */
const teamDomain = env.ACCESS_TEAM_DOMAIN;
const aud = env.ACCESS_AUD;
const adminHost = env.ADMIN_HOST;

let privateKey: CryptoKey;
let publicKey: AccessKeySource;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256", { extractable: true });
  privateKey = pair.privateKey as CryptoKey;
  publicKey = pair.publicKey as AccessKeySource;
});

/** Signs an Access JWT with the given claims (plus the standard iss, aud, iat and exp). */
async function signJwt(claims: JWTPayload = {}): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256" })
    .setIssuedAt()
    .setExpirationTime("10m")
    .setIssuer(`https://${teamDomain}`)
    .setAudience(aud)
    .sign(privateKey);
}

const request = (init: HeadersInit = {}, method = "GET"): Request =>
  new Request(`https://${adminHost}/api/v1/links`, { headers: init, method });

const identityOf = async (jwt: string, options: { key?: AccessKeySource; cookie?: string } = {}) =>
  authenticate(
    request({
      "Cf-Access-Jwt-Assertion": jwt,
      ...(options.cookie ? { Cookie: options.cookie } : {}),
    }),
    env,
    options.key ? { key: options.key } : {},
  );

const expectError = async (promise: Promise<unknown>, code: string, status: number) => {
  try {
    await promise;
    expect.unreachable(`expected ${code}`);
  } catch (error) {
    expect(error).toBeInstanceOf(SignpostError);
    const e = error as SignpostError;
    expect(e.code).toBe(code);
    expect(e.status).toBe(status);
  }
};

describe("Access JWT verification", () => {
  it("rejects a missing header, whatever other Access headers say", async () => {
    await expectError(identityOf("garbage"), "unauthenticated", 401);
    const headerOnly = request({
      "Cf-Access-Authenticated-User-Email": "alice@example.com",
      "Cf-Access-Jwt-Assertion": "garbage",
    });
    await expectError(authenticate(headerOnly, env, { key: publicKey }), "unauthenticated", 401);
    const spoofed = request({ "Cf-Access-Authenticated-User-Email": "alice@example.com" });
    await expectError(authenticate(spoofed, env, { key: publicKey }), "unauthenticated", 401);
  });

  it("rejects garbage, expired, wrong-audience and wrong-issuer tokens", async () => {
    const expired = await new SignJWT({ email: "alice@example.com" })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuedAt()
      .setExpirationTime("-1h")
      .setIssuer(`https://${teamDomain}`)
      .setAudience(aud)
      .sign(privateKey);
    await expectError(identityOf(expired, { key: publicKey }), "unauthenticated", 401);

    const wrongAud = await new SignJWT({ email: "alice@example.com" })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuedAt()
      .setExpirationTime("10m")
      .setIssuer(`https://${teamDomain}`)
      .setAudience("another-audience")
      .sign(privateKey);
    await expectError(identityOf(wrongAud, { key: publicKey }), "unauthenticated", 401);

    const wrongIss = await new SignJWT({ email: "alice@example.com" })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuedAt()
      .setExpirationTime("10m")
      .setIssuer("https://other.cloudflareaccess.com")
      .setAudience(aud)
      .sign(privateKey);
    await expectError(identityOf(wrongIss, { key: publicKey }), "unauthenticated", 401);
  });

  it("maps the email claim to a user and common_name to a service token", async () => {
    const emailJwt = await signJwt({ email: "alice@example.com" });
    expect(await identityOf(emailJwt, { key: publicKey })).toEqual({ kind: "user", id: "alice@example.com" });

    const serviceJwt = await signJwt({ common_name: "abc123.access" });
    expect(await identityOf(serviceJwt, { key: publicKey })).toEqual({ kind: "service", id: "abc123.access" });
  });

  it("refuses a valid token with neither email nor common_name", async () => {
    const anonymous = await signJwt({});
    await expectError(identityOf(anonymous, { key: publicKey }), "forbidden", 403);
  });
});

describe("team domain configuration", () => {
  it("accepts a value configured with a leading https:// too", async () => {
    const prefixed = { ...env, ACCESS_TEAM_DOMAIN: `https://${teamDomain}` } as typeof env;
    const emailJwt = await signJwt({ email: "bob@example.com" });
    expect(await authenticate(request({ "Cf-Access-Jwt-Assertion": emailJwt }), prefixed, { key: publicKey })).toEqual({
      kind: "user",
      id: "bob@example.com",
    });
    // A wrong issuer is still rejected under either form.
    const wrongIss = await new SignJWT({ email: "bob@example.com" })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuedAt()
      .setExpirationTime("10m")
      .setIssuer(teamDomain)
      .setAudience(aud)
      .sign(privateKey);
    await expectError(
      authenticate(request({ "Cf-Access-Jwt-Assertion": wrongIss }), prefixed, { key: publicKey }),
      "unauthenticated",
      401,
    );
  });
});

describe("CSRF for browser writes", () => {
  // Access forwards its cookie on every authenticated request, service tokens included.
  const cookie = "CF_Authorization=eyJhbGciOiJSUzI1NiJ9.t.x";
  const auth = (jwt: string, headers: Record<string, string>, method = "POST") =>
    authenticate(request({ "Cf-Access-Jwt-Assertion": jwt, Cookie: cookie, ...headers }, method), env, {
      key: publicKey,
    });

  it("refuses a browser write from another origin", async () => {
    const jwt = await signJwt({ email: "alice@example.com" });
    await expectError(auth(jwt, { Origin: "https://evil.example" }), "forbidden", 403);
    await expectError(auth(jwt, { Origin: "null" }), "forbidden", 403);
    await expectError(auth(jwt, { Origin: `http://${adminHost}` }), "forbidden", 403);
    await expectError(auth(jwt, { "Sec-Fetch-Site": "cross-site" }), "forbidden", 403);
    await expectError(auth(jwt, { "Sec-Fetch-Site": "same-site", Origin: `https://${adminHost}` }), "forbidden", 403);
  });

  it("accepts a browser write from the admin origin", async () => {
    const jwt = await signJwt({ email: "alice@example.com" });
    expect(await auth(jwt, { Origin: `https://${adminHost}`, "Sec-Fetch-Site": "same-origin" })).toEqual({
      kind: "user",
      id: "alice@example.com",
    });
  });

  it("accepts non-browser writes (no Origin, no Sec-Fetch-Site) even with the forwarded cookie, and reads", async () => {
    const jwt = await signJwt({ common_name: "svc.access" });
    expect(await auth(jwt, {})).toEqual({ kind: "service", id: "svc.access" });
    expect(await auth(jwt, { Origin: "https://evil.example" }, "GET")).toEqual({ kind: "service", id: "svc.access" });
  });
});
