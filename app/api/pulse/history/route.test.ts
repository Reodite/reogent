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

const getRoundHistory = vi.fn();
vi.mock("@/src/server/pulse/store", () => ({ getRoundHistory: (...args: unknown[]) => getRoundHistory(...args) }));

const { GET } = await import("./route");
const request = (authenticated = true) =>
  new Request("http://localhost/api/pulse/history", {
    headers: authenticated ? { cookie: "reodite_session=token", "x-reodite-user": "u1" } : {},
  });

beforeEach(() => {
  verify.mockReset().mockResolvedValue({
    payload: { sub: "u1", username: "student", iat: 1, exp: Math.floor(Date.now() / 1000) + 3600 },
  });
  userExists.mockReset().mockResolvedValue({ _id: "u1" });
  getRoundHistory.mockReset().mockResolvedValue([
    {
      round: { id: 7, title: "Active again", publishedAt: "2026-10-01T00:00:00.000Z", status: "active" },
      questions: [
        { id: 12, text: "Statement", myAgree: null, agreeCount: 1, disagreeCount: 0 },
        { id: 13, text: "Voted statement", myAgree: true, agreeCount: 2, disagreeCount: 1 },
      ],
    },
    {
      round: { id: 6, title: "Locked round", publishedAt: "2026-09-01T00:00:00.000Z", status: "locked" },
      questions: [{ id: 11, text: "Old statement", myAgree: null, agreeCount: 3, disagreeCount: 2 }],
    },
  ]);
});

describe("GET /api/pulse/history", () => {
  it("requires a signed-in user", async () => {
    expect((await GET(request(false))).status).toBe(401);
  });

  it("returns public round questions with final tallies", async () => {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      rounds: [
        {
          id: 7,
          title: "Active again",
          published_at: "2026-10-01T00:00:00.000Z",
          status: "active",
          questions: [
            { id: 12, text: "Statement" },
            { id: 13, text: "Voted statement", my_agree: true, agree_count: 2, disagree_count: 1 },
          ],
        },
        {
          id: 6,
          title: "Locked round",
          published_at: "2026-09-01T00:00:00.000Z",
          status: "locked",
          questions: [{ id: 11, text: "Old statement", my_agree: null, agree_count: 3, disagree_count: 2 }],
        },
      ],
    });
    expect(getRoundHistory).toHaveBeenCalledWith("u1");
  });
});
