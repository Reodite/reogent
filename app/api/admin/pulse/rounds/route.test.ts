import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  hasAdminRole: vi.fn(),
  publishPulseRound: vi.fn(),
}));

vi.mock("@/src/server/auth", () => ({ requireUser: mocks.requireUser, hasAdminRole: mocks.hasAdminRole }));
vi.mock("@/src/server/pulse/publishing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/src/server/pulse/publishing")>();
  return { ...actual, publishPulseRound: mocks.publishPulseRound };
});
const { POST } = await import("./route");

const request = (body: string, contentType = "application/json") =>
  new Request("http://localhost/api/admin/pulse/rounds", {
    method: "POST",
    headers: { "content-type": contentType },
    body,
  });

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue({ sub: "admin-1", username: "admin" });
  mocks.hasAdminRole.mockReset().mockResolvedValue(true);
  mocks.publishPulseRound.mockReset().mockResolvedValue({
    roundId: 3,
    lockedRoundId: 2,
    publishedAt: "2026-12-03T00:00:00.000Z",
  });
});

describe("POST /api/admin/pulse/rounds", () => {
  it("requires an authenticated publisher before reading the body", async () => {
    mocks.requireUser.mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect((await POST(request("{}"))).status).toBe(401);

    mocks.hasAdminRole.mockResolvedValueOnce(false);
    expect((await POST(request("{}"))).status).toBe(403);
    expect(mocks.publishPulseRound).not.toHaveBeenCalled();
  });

  it("applies the configured body limit and returns the committed result", async () => {
    const response = await POST(request(JSON.stringify({ title: "Week 1", questions: ["Statement"] })));
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      round: { id: 3, title: "Week 1", published_at: "2026-12-03T00:00:00.000Z" },
      locked_round_id: 2,
    });
    const { MAX_PULSE_PUBLISH_BYTES } = await import("@/src/server/pulse/publishing");
    expect(MAX_PULSE_PUBLISH_BYTES).toBe(32 * 1024);
    expect(mocks.publishPulseRound).toHaveBeenCalledWith({ title: "Week 1", questions: ["Statement"] });
  });

  it("returns validation errors without publishing", async () => {
    const response = await POST(request(JSON.stringify({ questions: [] })));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: "Invalid Pulse round",
      fields: ["questions must not be empty"],
    });
    expect(mocks.publishPulseRound).not.toHaveBeenCalled();
  });

  it("rejects invalid and oversized HTTP bodies and hides storage errors", async () => {
    expect((await POST(request("{}", "text/plain"))).status).toBe(415);
    expect((await POST(request("{"))).status).toBe(400);
    expect((await POST(request(JSON.stringify(["not an object"])))).status).toBe(400);
    const { MAX_PULSE_PUBLISH_BYTES } = await import("@/src/server/pulse/publishing");
    expect((await POST(request(`{"pad":"${"x".repeat(MAX_PULSE_PUBLISH_BYTES)}"}`))).status).toBe(413);
    expect(mocks.publishPulseRound).not.toHaveBeenCalled();

    mocks.publishPulseRound.mockRejectedValueOnce(new Error("database detail"));
    const response = await POST(request(JSON.stringify({ questions: ["Statement"] })));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Internal server error" });
  });
});
