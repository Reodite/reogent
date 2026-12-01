import { beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE } from "./route";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  rateLimitResponse: vi.fn(),
  deleteSession: vi.fn(),
}));

vi.mock("@/src/server/auth", () => ({ requireUser: mocks.requireUser }));
vi.mock("@/src/server/rate-limit", () => ({ rateLimitResponse: mocks.rateLimitResponse }));
vi.mock("@/src/server/sessions/store", () => ({
  deleteSession: mocks.deleteSession,
  getSessionMessages: vi.fn(),
  renameSession: vi.fn(),
}));

const request = new Request("http://localhost/api/sessions/id", { method: "DELETE" });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireUser.mockResolvedValue({ sub: "user-1", username: "student" });
  mocks.rateLimitResponse.mockReturnValue(null);
  mocks.deleteSession.mockResolvedValue(true);
});

describe("DELETE /api/sessions/[id]", () => {
  it("rejects malformed IDs before rate limiting or database work", async () => {
    const response = await DELETE(request, params("not-a-uuid"));

    expect(response.status).toBe(404);
    expect(mocks.rateLimitResponse).not.toHaveBeenCalled();
    expect(mocks.deleteSession).not.toHaveBeenCalled();
  });

  it("rate limits valid UUID deletes before creating a tombstone", async () => {
    const limited = new Response(JSON.stringify({ error: "Too many requests" }), { status: 429 });
    mocks.rateLimitResponse.mockReturnValue(limited);
    const response = await DELETE(request, params("550e8400-e29b-41d4-a716-446655440000"));

    expect(response).toBe(limited);
    expect(mocks.rateLimitResponse).toHaveBeenCalledWith("delete-session:user-1", {
      windowMs: 60_000,
      maxRequests: 30,
    });
    expect(mocks.deleteSession).not.toHaveBeenCalled();
  });

  it("keeps valid UUID deletion and first-write cancellation behavior", async () => {
    const id = "550e8400-e29b-41d4-a716-446655440000";
    const response = await DELETE(request, params(id));

    expect(response.status).toBe(204);
    expect(mocks.deleteSession).toHaveBeenCalledWith("user-1", id);
  });
});
