import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.JWT_SECRET = "test-secret";

const verify = vi.fn();
vi.mock("jose", () => ({
  jwtVerify: (...args: unknown[]) => verify(...args),
  SignJWT: vi.fn(),
}));

const userExists = vi.fn();
vi.mock("@/src/server/db", () => ({ connectDatabase: vi.fn() }));
vi.mock("@/src/server/db/models", () => ({ User: { exists: (...args: unknown[]) => userExists(...args) } }));

const getProfile = vi.fn();
const saveProfile = vi.fn();
vi.mock("@/src/server/profile", () => ({
  getProfile: (...args: unknown[]) => getProfile(...args),
  saveProfile: (...args: unknown[]) => saveProfile(...args),
}));

const { GET, PUT } = await import("./route");

const req = (init?: RequestInit, auth = true) =>
  new Request("http://localhost/api/profile", {
    ...init,
    headers: {
      ...(auth ? { cookie: "reodite_session=token", "x-reodite-user": "u1" } : {}),
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...init?.headers,
    },
  });

const PROFILE = { program: "Computer Science", year: 3, student_type: "international" };
const put = (body: string) => PUT(req({ method: "PUT", body }));

beforeEach(() => {
  verify.mockReset().mockResolvedValue({
    payload: {
      sub: "u1",
      username: "testuser",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
  });
  userExists.mockReset().mockResolvedValue({ _id: "u1" });
  getProfile.mockReset();
  saveProfile.mockReset().mockResolvedValue(undefined);
});

describe("GET /api/profile", () => {
  it("401 without a bearer token", async () => {
    expect((await GET(req(undefined, false))).status).toBe(401);
  });

  it("returns the caller's profile, null when none saved", async () => {
    getProfile.mockResolvedValue(PROFILE);
    expect(await (await GET(req())).json()).toEqual({ profile: PROFILE });
    expect(getProfile).toHaveBeenCalledWith("u1");
    getProfile.mockResolvedValue(null);
    expect(await (await GET(req())).json()).toEqual({ profile: null });
  });
});

describe("PUT /api/profile", () => {
  it("401 without a bearer token", async () => {
    expect((await PUT(req({ method: "PUT", body: JSON.stringify(PROFILE) }, false))).status).toBe(401);
  });

  it("saves a valid profile for the caller and returns 204", async () => {
    expect((await put(JSON.stringify(PROFILE))).status).toBe(204);
    expect(saveProfile).toHaveBeenCalledWith("u1", PROFILE);
  });

  it("drops a blank program and accepts an empty profile", async () => {
    expect((await put(JSON.stringify({ program: "  " }))).status).toBe(204);
    expect(saveProfile).toHaveBeenCalledWith("u1", {});
  });

  it("stores onboarding details, preferences, and completion together", async () => {
    const profile = { ...PROFILE, preferred_name: "  Sam  ", theme: "dark", onboarding_completed: true };
    expect((await put(JSON.stringify(profile))).status).toBe(204);
    expect(saveProfile).toHaveBeenCalledWith("u1", { ...profile, preferred_name: "Sam" });
    expect((await put(JSON.stringify({ preferred_name: "  ", theme: "light" }))).status).toBe(204);
    expect(saveProfile).toHaveBeenLastCalledWith("u1", { theme: "light" });
  });

  it.each([
    { preferred_name: 123 },
    { preferred_name: "x".repeat(65) },
    { theme: "sepia" },
    { theme: "system" },
    { onboarding_completed: "true" },
  ])("rejects invalid onboarding fields: %j", async (profile) => {
    expect((await put(JSON.stringify(profile))).status).toBe(400);
    expect(saveProfile).not.toHaveBeenCalled();
  });

  it.each([1, 8, 9, 10])("accepts year %s", async (year) => {
    expect((await put(JSON.stringify({ year }))).status).toBe(204);
    expect(saveProfile).toHaveBeenCalledWith("u1", { year });
  });

  it.each([0, -1, 11, 2.5, "3", null])("rejects invalid year %j", async (year) => {
    const response = await put(JSON.stringify({ year }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "year must be an integer from 1 to 10" });
    expect(saveProfile).not.toHaveBeenCalled();
  });

  it("400 on unknown keys, bad student type, or invalid JSON", async () => {
    expect((await put(JSON.stringify({ nope: 1 }))).status).toBe(400);
    expect((await put(JSON.stringify({ student_type: "alien" }))).status).toBe(400);
    expect((await put(JSON.stringify([1]))).status).toBe(400);
    expect((await put("not json")).status).toBe(400);
    expect(saveProfile).not.toHaveBeenCalled();
  });

  it("413 when the payload exceeds the size ceiling", async () => {
    expect((await put(JSON.stringify({ program: "x".repeat(5000) }))).status).toBe(413);
  });
});
