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

const getActiveFeed = vi.fn();
vi.mock("@/src/server/pulse/store", () => ({ getActiveFeed: (...args: unknown[]) => getActiveFeed(...args) }));

const { GET } = await import("./route");

const req = (auth = true) =>
  new Request("http://localhost/api/pulse", {
    headers: auth ? { cookie: "reodite_session=token", "x-reodite-user": "u1" } : {},
  });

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
  getActiveFeed.mockReset();
});

describe("GET /api/pulse", () => {
  it("401 without a bearer token", async () => {
    const res = await GET(req(false));
    expect(res.status).toBe(401);
  });

  it("returns empty round and question lists when nothing is active", async () => {
    getActiveFeed.mockResolvedValue({ rounds: [], questions: [] });
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ rounds: [], questions: [] });
    expect(getActiveFeed).toHaveBeenCalledWith("u1");
  });

  it("includes tallies for voted questions and strips them for unvoted ones", async () => {
    getActiveFeed.mockResolvedValue({
      rounds: [
        { id: 3, title: "Week 1", publishedAt: "2026-08-25T00:00:00.000Z", status: "active" },
        { id: 4, title: null, publishedAt: "2026-08-26T00:00:00.000Z", status: "active" },
      ],
      questions: [
        { id: 10, text: "Q1", roundId: 3, roundTitle: "Week 1", myAgree: true, agreeCount: 6, disagreeCount: 4 },
        { id: 11, text: "Q2", roundId: 4, roundTitle: null, myAgree: null, agreeCount: 9, disagreeCount: 1 },
      ],
    });
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      rounds: [
        { id: 3, title: "Week 1", published_at: "2026-08-25T00:00:00.000Z", status: "active" },
        { id: 4, title: null, published_at: "2026-08-26T00:00:00.000Z", status: "active" },
      ],
      questions: [
        { id: 10, text: "Q1", round_id: 3, round_title: "Week 1", my_agree: true, agree_count: 6, disagree_count: 4 },
        { id: 11, text: "Q2", round_id: 4, round_title: null },
      ],
    });
  });
});
