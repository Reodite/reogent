import { createHash } from "node:crypto";
import { decodeJwt, SignJWT } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasAdminRole,
  readCookie,
  requireDeletionUser,
  requirePageUser,
  requireUser,
  sessionCookie,
  signToken,
} from "./auth";

const mocks = vi.hoisted(() => ({
  connectDatabase: vi.fn(),
  userExists: vi.fn(),
  userFindOne: vi.fn(),
  cookieValue: undefined as string | undefined,
}));
vi.mock("./db", () => ({ connectDatabase: mocks.connectDatabase }));
vi.mock("./db/models", () => ({ User: { exists: mocks.userExists, findOne: mocks.userFindOne } }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => (mocks.cookieValue ? { value: mocks.cookieValue } : undefined) }),
}));

const secret = "fixture-signing-secret-with-more-than-32-bytes";
const key = new TextEncoder().encode(secret);
const req = (token: string, user = "user-1") =>
  new Request("http://localhost", {
    headers: { cookie: `theme=dark; reodite_session=${token}`, "x-reodite-user": user },
  });

beforeEach(() => {
  mocks.connectDatabase.mockReset().mockResolvedValue(undefined);
  mocks.userExists.mockReset().mockResolvedValue({ _id: "user-1" });
  mocks.userFindOne.mockReset().mockReturnValue({
    select: () => ({ lean: async () => ({ role: 0 }) }),
  });
  mocks.cookieValue = undefined;
  vi.stubEnv("JWT_SECRET", secret);
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("AUTH_ENABLED", "false");
});
afterEach(() => vi.unstubAllEnvs());

describe("JWT admission", () => {
  it("accepts issued tokens and keeps the development bypass disabled in production", async () => {
    expect(await requireUser(req(await signToken("user-1", "alice")))).toEqual({ sub: "user-1", username: "alice" });
    expect(((await requireUser(new Request("http://localhost"))) as Response).status).toBe(401);
  });

  it.each(["HS384", "HS512"])("rejects the nonissued algorithm %s", async (alg) => {
    const token = await new SignJWT({ username: "alice" })
      .setProtectedHeader({ alg })
      .setSubject("user-1")
      .setIssuedAt()
      .setExpirationTime("7d")
      .sign(key);
    expect(((await requireUser(req(token))) as Response).status).toBe(401);
  });

  it("requires expiration and issued-at claims", async () => {
    for (const includeExpiry of [true, false]) {
      let jwt = new SignJWT({ username: "alice" }).setProtectedHeader({ alg: "HS256" }).setSubject("user-1");
      jwt = includeExpiry ? jwt.setExpirationTime("7d") : jwt.setIssuedAt();
      expect(((await requireUser(req(await jwt.sign(key)))) as Response).status).toBe(401);
    }
  });

  it("rejects invalid identity shapes", async () => {
    const token = await new SignJWT({ username: { role: "admin" } })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("user-1")
      .setIssuedAt()
      .setExpirationTime("7d")
      .sign(key);
    expect(((await requireUser(req(token))) as Response).status).toBe(401);
  });

  it("rejects expired and tampered tokens", async () => {
    const expired = await new SignJWT({ username: "alice" })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("user-1")
      .setIssuedAt()
      .setExpirationTime("-1s")
      .sign(key);
    expect(((await requireUser(req(expired))) as Response).status).toBe(401);
    expect(((await requireUser(req(`${await signToken("user-1", "alice")}x`))) as Response).status).toBe(401);
  });

  it("refuses weak production signing secrets", async () => {
    vi.stubEnv("JWT_SECRET", "change-me-in-production");
    await expect(signToken("user-1", "alice")).rejects.toThrow(/32/);
  });

  it("rejects deleted or deletion-pending accounts despite a valid token", async () => {
    const token = await signToken("user-1", "alice");
    mocks.userExists.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    expect((await requireUser(req(token))).status).toBe(401);
    expect((await requireUser(req(token))).status).toBe(401);
    expect(mocks.userExists).toHaveBeenCalledWith({ _id: "user-1", deletionPending: { $ne: true } });
  });

  it("verifies page sessions from the request cookie before checking account availability", async () => {
    expect(await requirePageUser()).toBeNull();
    expect(mocks.userExists).not.toHaveBeenCalled();

    mocks.cookieValue = "invalid";
    expect(await requirePageUser()).toBeNull();
    expect(mocks.userExists).not.toHaveBeenCalled();

    mocks.cookieValue = await signToken("user-1", "alice");
    await expect(requirePageUser()).resolves.toEqual({ sub: "user-1", username: "alice" });
    expect(mocks.userExists).toHaveBeenCalledWith({ _id: "user-1", deletionPending: { $ne: true } });
  });

  it("rejects deleted page sessions and keeps the auth-bypass user non-admin", async () => {
    mocks.cookieValue = await signToken("user-1", "alice");
    mocks.userExists.mockResolvedValueOnce(null);
    await expect(requirePageUser()).resolves.toBeNull();

    vi.stubEnv("AUTH_ENABLED", "false");
    vi.stubEnv("NODE_ENV", "development");
    await expect(requirePageUser()).resolves.toEqual({ sub: "default", username: "local" });
    await expect(hasAdminRole("default")).resolves.toBe(false);
  });

  it("returns a digest and expiry for the verified deletion token only", async () => {
    const token = await new SignJWT({ username: "alice" })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("user-1")
      .setIssuedAt()
      .setExpirationTime("30d")
      .sign(key);
    const user = await requireDeletionUser(req(token));
    const payload = decodeJwt(token);

    expect(user).toMatchObject({
      sub: "user-1",
      username: "alice",
      tokenDigest: createHash("sha256").update(token).digest("hex"),
    });
    if (!(user instanceof Response)) {
      expect(user.tokenExpiresAt).toEqual(new Date(Math.min(payload.exp!, payload.iat! + 7 * 24 * 60 * 60) * 1000));
    }
    expect(await requireDeletionUser(req(token, "other-user"))).toMatchObject({ status: 401 });
  });
});

describe("admin role lookup", () => {
  it("reads the role from the current account document", async () => {
    mocks.userFindOne.mockReturnValueOnce({ select: () => ({ lean: async () => ({ role: 1 }) }) });
    await expect(hasAdminRole("user-1")).resolves.toBe(true);
    expect(mocks.userFindOne).toHaveBeenCalledWith({ _id: "user-1", deletionPending: { $ne: true } });
  });

  it.each([0, 2, undefined, "1", Number.MAX_SAFE_INTEGER + 1])("rejects non-admin role value %s", async (role) => {
    mocks.userFindOne.mockReturnValueOnce({ select: () => ({ lean: async () => ({ role }) }) });
    await expect(hasAdminRole("user-1")).resolves.toBe(false);
  });

  it("does not grant the local auth-bypass account admin access", async () => {
    vi.stubEnv("AUTH_ENABLED", "false");
    vi.stubEnv("NODE_ENV", "development");
    await expect(hasAdminRole("default")).resolves.toBe(false);
    expect(mocks.userFindOne).not.toHaveBeenCalled();
  });
});

describe("session cookie", () => {
  it("keeps the token away from page scripts and cross-site subrequests", async () => {
    const cookie = await sessionCookie("user-1", "alice");
    expect(cookie).toMatch(
      /^reodite_session=[\w-]+\.[\w-]+\.[\w-]+; Path=\/; Max-Age=604800; HttpOnly; SameSite=Lax; Secure$/,
    );
    vi.stubEnv("NODE_ENV", "development");
    expect(await sessionCookie("user-1", "alice")).not.toContain("Secure");
  });

  it("reads one named cookie", () => {
    const request = new Request("http://localhost", { headers: { cookie: "a=1; reodite_session=x=y; b" } });
    expect(readCookie(request, "reodite_session")).toBe("x=y");
    expect(readCookie(request, "b")).toBeUndefined();
  });

  it("requires the request to name the signed-in account", async () => {
    const token = await signToken("user-1", "alice");
    expect(((await requireUser(req(token, "user-2"))) as Response).status).toBe(401);
    const unnamed = new Request("http://localhost", { headers: { cookie: `reodite_session=${token}` } });
    expect(((await requireUser(unnamed)) as Response).status).toBe(401);
  });
});
