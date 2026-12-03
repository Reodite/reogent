import type { Citation } from "@/src/shared/citations/citation";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connectDatabase: vi.fn(),
  sessionFind: vi.fn(),
  sessionFindById: vi.fn(),
  sessionFindOneAndUpdate: vi.fn(),
  sessionExists: vi.fn(),
  sessionCreate: vi.fn(),
  sessionUpdateOne: vi.fn(),
  sessionDeleteOne: vi.fn(),
  sessionStartSession: vi.fn(),
  messageFind: vi.fn(),
  messageCreate: vi.fn(),
  messageDeleteMany: vi.fn(),
  userCreate: vi.fn(),
  userFindOne: vi.fn(),
  userFindById: vi.fn(),
  userFindOneAndUpdate: vi.fn(),
  userStartSession: vi.fn(),
}));

const mongoSession = {
  withTransaction: vi.fn(async (callback: () => Promise<void>) => callback()),
  endSession: vi.fn(),
};

vi.mock("../auth", () => ({ getSecret: () => new TextEncoder().encode("test-secret-for-pagination-cursors") }));
vi.mock("../db", () => ({ connectDatabase: mocks.connectDatabase }));
vi.mock("../db/models", () => ({
  Session: {
    find: mocks.sessionFind,
    findById: mocks.sessionFindById,
    findOneAndUpdate: mocks.sessionFindOneAndUpdate,
    exists: mocks.sessionExists,
    create: mocks.sessionCreate,
    updateOne: mocks.sessionUpdateOne,
    deleteOne: mocks.sessionDeleteOne,
    startSession: mocks.sessionStartSession,
  },
  Message: { find: mocks.messageFind, create: mocks.messageCreate, deleteMany: mocks.messageDeleteMany },
  User: {
    create: mocks.userCreate,
    findOne: mocks.userFindOne,
    findById: mocks.userFindById,
    findOneAndUpdate: mocks.userFindOneAndUpdate,
    startSession: mocks.userStartSession,
  },
  OAuthAccount: { findOne: vi.fn(), updateOne: vi.fn(), create: vi.fn() },
}));

function lean(value: unknown) {
  return { lean: async () => value };
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.connectDatabase.mockResolvedValue(undefined);
  mocks.sessionStartSession.mockResolvedValue(mongoSession);
  mocks.userStartSession.mockResolvedValue(mongoSession);
  mocks.userFindOneAndUpdate.mockResolvedValue({ _id: "u1" });
  mongoSession.withTransaction.mockReset().mockImplementation(async (callback) => callback());
  mongoSession.endSession.mockReset().mockResolvedValue(undefined);
});

describe("session reads", () => {
  it("connects before listing sessions and returns summaries", async () => {
    const updatedAt = new Date("2026-10-01T12:00:00.000Z");
    mocks.sessionFind.mockReturnValue({
      sort: () => ({ limit: () => lean([{ _id: "sid", title: null, updatedAt }]) }),
    });
    const { listSessions } = await import("./store");

    await expect(listSessions("u1")).resolves.toEqual({
      sessions: [{ session_id: "sid", title: "", updatedAt: updatedAt.toISOString() }],
      next_cursor: null,
    });
    expect(mocks.connectDatabase).toHaveBeenCalledOnce();
    expect(mocks.sessionFind).toHaveBeenCalledWith({ userId: "u1" });
  });

  it("limits each session query and builds a stable continuation cursor", async () => {
    const updatedAt = new Date("2026-10-01T12:00:00.000Z");
    let queryLimit = 0;
    mocks.sessionFind.mockReturnValue({
      sort: (sort: unknown) => {
        expect(sort).toEqual({ updatedAt: -1, _id: -1 });
        return {
          limit: (limit: number) => {
            queryLimit = limit;
            return lean([
              { _id: "sid-b", title: "B", updatedAt },
              { _id: "sid-a", title: "A", updatedAt },
              { _id: "sentinel", title: "ignored", updatedAt },
            ]);
          },
        };
      },
    });
    const { listSessions } = await import("./store");

    const firstPage = await listSessions("u1", { limit: 2 });

    expect(queryLimit).toBe(3);
    expect(firstPage.sessions.map(({ session_id }) => session_id)).toEqual(["sid-b", "sid-a"]);
    expect(firstPage.next_cursor).toBeTruthy();
    const [payload] = firstPage.next_cursor!.split(".");
    const cursor = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    expect(cursor).toEqual({ v: 1, updatedAt: updatedAt.getTime(), sessionId: "sid-a" });
  });

  it("rejects a session cursor with a modified signature", async () => {
    mocks.sessionFind.mockReturnValue({
      sort: () => ({
        limit: () =>
          lean([
            { _id: "sid-a", title: "A", updatedAt: new Date("2026-10-01T00:00:00Z") },
            { _id: "sid-b", title: "B", updatedAt: new Date("2026-09-30T00:00:00Z") },
          ]),
      }),
    });
    const { listSessions } = await import("./store");
    const page = await listSessions("u1", { limit: 1 });
    const [payload, signature] = page.next_cursor!.split(".");
    const tampered = `${payload}.${signature.startsWith("A") ? "B" : "A"}${signature.slice(1)}`;

    await expect(listSessions("u1", { cursor: tampered })).rejects.toThrow("Invalid session cursor");
  });

  it("applies the cursor seek with the authenticated user's filter", async () => {
    mocks.sessionFind
      .mockReturnValueOnce({
        sort: () => ({
          limit: () =>
            lean([
              { _id: "sid-a", title: "A", updatedAt: new Date("2026-10-01T00:00:00Z") },
              { _id: "sid-b", title: "B", updatedAt: new Date("2026-09-30T00:00:00Z") },
              { _id: "sentinel", title: "ignored", updatedAt: new Date("2026-09-29T00:00:00Z") },
            ]),
        }),
      })
      .mockReturnValueOnce({ sort: () => ({ limit: () => lean([]) }) });
    const { listSessions } = await import("./store");

    const firstPage = await listSessions("u1", { limit: 2 });
    await listSessions("u1", { limit: 2, cursor: firstPage.next_cursor! });

    expect(mocks.sessionFind).toHaveBeenNthCalledWith(2, {
      userId: "u1",
      $or: [
        { updatedAt: { $lt: new Date("2026-09-30T00:00:00Z") } },
        { updatedAt: new Date("2026-09-30T00:00:00Z"), _id: { $lt: "sid-b" } },
      ],
    });
  });

  it.each([0, -1, 1.5, 101, Number.MAX_SAFE_INTEGER])("rejects invalid session page limit %s", async (limit) => {
    const { listSessions } = await import("./store");
    await expect(listSessions("u1", { limit })).rejects.toThrow("Session page limit is out of range");
    expect(mocks.sessionFind).not.toHaveBeenCalled();
  });

  it.each([
    "%%invalid%%",
    Buffer.from(JSON.stringify({ v: 1, updatedAt: -1, sessionId: "sid" })).toString("base64url"),
    Buffer.from(JSON.stringify({ v: 1, updatedAt: 1, sessionId: "sid", extra: true })).toString("base64url"),
    `${Buffer.from(JSON.stringify({ v: 1, updatedAt: 1, sessionId: "sid" })).toString("base64url")}.${"A".repeat(43)}`,
  ])("rejects malformed cursors before querying the database", async (cursor) => {
    const { listSessions } = await import("./store");
    await expect(listSessions("u1", { cursor })).rejects.toThrow("Invalid session cursor");
    expect(mocks.sessionFind).not.toHaveBeenCalled();
  });

  it("checks ownership and reads messages in the same snapshot transaction", async () => {
    mocks.sessionExists.mockReturnValue({ session: () => lean({ _id: "sid", userId: "u1" }) });
    mocks.messageFind.mockReturnValue({
      sort: () => ({
        session: () => lean([{ role: "assistant", content: "answer", activity: null, citations: null }]),
      }),
    });
    const { getSessionMessages } = await import("./store");

    await expect(getSessionMessages("u1", "sid")).resolves.toEqual([
      { role: "assistant", content: "answer", citations: null },
    ]);
    expect(mocks.messageFind).toHaveBeenCalledWith({ sessionId: "sid" });
    expect(mongoSession.withTransaction).toHaveBeenCalledOnce();

    mocks.sessionExists.mockReturnValue({ session: () => lean(null) });
    await expect(getSessionMessages("attacker", "sid")).resolves.toBeNull();
    expect(mocks.messageFind).toHaveBeenCalledOnce();
  });

  it("rejects deleted session IDs in the write preflight", async () => {
    mocks.sessionFindById.mockReturnValue({ select: () => lean(null) });
    const { canWriteSession } = await import("./store");

    await expect(canWriteSession("u1", "sid")).resolves.toBe(false);
  });
});

describe("session writes", () => {
  it("creates sessions through the database model", async () => {
    mocks.sessionCreate.mockResolvedValue([{ _id: "server-id" }]);
    const { createSession } = await import("./store");

    await expect(createSession("u1")).resolves.toBe("server-id");
    expect(mocks.sessionCreate).toHaveBeenCalledExactlyOnceWith([{ userId: "u1" }], { session: mongoSession });
  });

  it("writes paired messages in one ordered transaction", async () => {
    mocks.sessionFindOneAndUpdate.mockResolvedValue({ nextMessageOrder: 2 });
    mocks.sessionExists.mockReturnValue({ session: () => lean({ _id: "sid" }) });
    mocks.messageCreate.mockResolvedValue([]);
    const { appendExchange } = await import("./store");

    await appendExchange("u1", "sid", "question", "answer");

    expect(mocks.sessionCreate).not.toHaveBeenCalled();
    expect(mocks.userFindOneAndUpdate).toHaveBeenCalledWith(
      { _id: "u1", deletionPending: { $ne: true } },
      { $currentDate: { sharerGroupUpdatedAt: true } },
      { session: mongoSession, returnDocument: "after" },
    );
    expect(mocks.messageCreate).toHaveBeenCalledWith(
      [
        { sessionId: "sid", order: 0, role: "user", content: "question" },
        expect.objectContaining({ sessionId: "sid", order: 1, role: "assistant", content: "answer" }),
      ],
      { ordered: true, session: mongoSession },
    );
    expect(mongoSession.withTransaction).toHaveBeenCalledOnce();
  });

  it("rejects an unknown session without inserting messages", async () => {
    mocks.sessionFindOneAndUpdate.mockResolvedValue(null);
    const { appendExchange } = await import("./store");

    await expect(appendExchange("attacker", "sid", "question", "answer")).rejects.toThrow("Session not found");
    expect(mocks.messageCreate).not.toHaveBeenCalled();
    expect(mocks.sessionFindOneAndUpdate).toHaveBeenCalledWith(
      { _id: "sid", userId: "attacker" },
      { $inc: { nextMessageOrder: 2 }, $set: { updatedAt: expect.any(Date) } },
      { returnDocument: "after", session: mongoSession },
    );
    expect(mongoSession.endSession).toHaveBeenCalledOnce();
  });

  it("rejects appends when the owner is pending deletion", async () => {
    mocks.userFindOneAndUpdate.mockResolvedValue(null);
    const { appendExchange } = await import("./store");

    await expect(appendExchange("u1", "sid", "question", "answer")).rejects.toThrow("User reference does not exist");
    expect(mocks.sessionFindOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.messageCreate).not.toHaveBeenCalled();
  });

  it("rejects malformed message metadata before connecting", async () => {
    const { appendExchange } = await import("./store");
    await expect(
      appendExchange("u1", "sid", "question", "answer", [{ type: "invalid" as never, content: "x" }]),
    ).rejects.toThrow("value[0].type");
    await expect(appendExchange("u1", "sid", "question", "answer", undefined, [{ index: 0 } as never])).rejects.toThrow(
      "value[0].index",
    );
    expect(mocks.connectDatabase).not.toHaveBeenCalled();
    expect(mocks.messageCreate).not.toHaveBeenCalled();
  });

  it("rejects oversized metadata before connecting", async () => {
    const { appendExchange } = await import("./store");
    const activity = [{ type: "thinking" as const, content: "x", result: "x".repeat(262_145) }];
    await expect(appendExchange("u1", "sid", "question", "answer", activity)).rejects.toThrow(
      "Message metadata exceeds the size limit",
    );
    expect(mocks.connectDatabase).not.toHaveBeenCalled();
  });

  it("does not delete a missing session ID", async () => {
    mocks.sessionExists.mockReturnValue({ session: () => lean(null) });
    const { deleteSession } = await import("./store");

    await expect(deleteSession("u1", "sid")).resolves.toBe(false);
    expect(mocks.sessionDeleteOne).not.toHaveBeenCalled();
  });

  it("updates only the untouched first-exchange title", async () => {
    mocks.sessionUpdateOne.mockResolvedValue({ matchedCount: 1 });
    const { updateSessionTitle, renameSession } = await import("./store");

    await updateSessionTitle("u1", "sid", "Generated title");
    expect(mocks.sessionUpdateOne).toHaveBeenCalledWith(
      { _id: "sid", userId: "u1", title: null, nextMessageOrder: 2 },
      { $set: { title: "Generated title", updatedAt: expect.any(Date) } },
      { session: mongoSession },
    );
    await expect(renameSession("u1", "sid", "Renamed")).resolves.toBe(true);
    expect(mocks.sessionUpdateOne).toHaveBeenLastCalledWith(
      { _id: "sid", userId: "u1" },
      { $set: { title: "Renamed", updatedAt: expect.any(Date) } },
      { session: mongoSession },
    );
  });

  it("skips generated titles and renames when the owner is pending deletion", async () => {
    mocks.userFindOneAndUpdate.mockResolvedValue(null);
    const { updateSessionTitle, renameSession } = await import("./store");

    await expect(updateSessionTitle("u1", "sid", "Generated title")).resolves.toBeUndefined();
    await expect(renameSession("u1", "sid", "Renamed")).resolves.toBe(false);
    expect(mocks.sessionUpdateOne).not.toHaveBeenCalled();
  });

  it("propagates database failures while locking a title update", async () => {
    mocks.userFindOneAndUpdate.mockRejectedValue(new Error("database unavailable"));
    const { updateSessionTitle } = await import("./store");

    await expect(updateSessionTitle("u1", "sid", "Generated title")).rejects.toThrow("database unavailable");
    expect(mocks.sessionUpdateOne).not.toHaveBeenCalled();
  });

  it("preserves citation payloads without normalizing them", async () => {
    const citations: Citation[] = [{ index: 1, label: "CPSC 110", kind: "course", used: true, tool: "get_course" }];
    mocks.sessionExists.mockReturnValue({ session: () => lean({ _id: "sid" }) });
    mocks.sessionFindOneAndUpdate.mockResolvedValue({ nextMessageOrder: 2 });
    mocks.messageCreate.mockResolvedValue([]);
    const { appendExchange } = await import("./store");

    await appendExchange("u1", "sid", "question", "answer", [], citations);

    expect(mocks.messageCreate).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ citations })]), {
      ordered: true,
      session: mongoSession,
    });
  });
});
