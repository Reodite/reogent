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
  tombstoneFindById: vi.fn(),
  tombstoneFindOneAndUpdate: vi.fn(),
  messageFind: vi.fn(),
  messageCreate: vi.fn(),
  messageDeleteMany: vi.fn(),
  userCreate: vi.fn(),
  userFindOne: vi.fn(),
  userFindById: vi.fn(),
}));

const mongoSession = {
  withTransaction: vi.fn(async (callback: () => Promise<void>) => callback()),
  endSession: vi.fn(),
};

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
  SessionTombstone: {
    findById: mocks.tombstoneFindById,
    findOneAndUpdate: mocks.tombstoneFindOneAndUpdate,
  },
  Message: { find: mocks.messageFind, create: mocks.messageCreate, deleteMany: mocks.messageDeleteMany },
  User: { create: mocks.userCreate, findOne: mocks.userFindOne, findById: mocks.userFindById },
  OAuthAccount: { findOne: vi.fn(), updateOne: vi.fn(), create: vi.fn() },
}));

function lean(value: unknown) {
  return { lean: async () => value };
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.connectDatabase.mockResolvedValue(undefined);
  mocks.sessionStartSession.mockResolvedValue(mongoSession);
  mongoSession.withTransaction.mockReset().mockImplementation(async (callback) => callback());
  mongoSession.endSession.mockReset().mockResolvedValue(undefined);
  mocks.tombstoneFindOneAndUpdate.mockImplementation(
    (_filter: { _id: string }, update: { $setOnInsert: { userId: string } }) =>
      lean({ userId: update.$setOnInsert.userId, deletedAt: null }),
  );
});

describe("session reads", () => {
  it("connects before listing sessions and returns summaries", async () => {
    const updatedAt = new Date("2026-10-01T12:00:00.000Z");
    mocks.sessionFind.mockReturnValue({
      sort: () => lean([{ _id: "sid", title: null, updatedAt }]),
    });
    const { listSessions } = await import("./store");

    await expect(listSessions("u1")).resolves.toEqual([
      { session_id: "sid", title: "", updatedAt: updatedAt.toISOString() },
    ]);
    expect(mocks.connectDatabase).toHaveBeenCalledOnce();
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
    mocks.tombstoneFindById.mockReturnValue({ select: () => lean({ userId: "u1", deletedAt: new Date() }) });
    const { canWriteSession } = await import("./store");

    await expect(canWriteSession("u1", "sid")).resolves.toBe(false);
  });
});

describe("session writes", () => {
  it("writes paired messages in one ordered transaction", async () => {
    mocks.tombstoneFindOneAndUpdate.mockReturnValue({ lean: async () => ({ userId: "u1", deletedAt: null }) });
    mocks.sessionFindOneAndUpdate.mockResolvedValue(null);
    mocks.sessionExists.mockReturnValue({ session: () => lean(null) });
    mocks.sessionCreate.mockResolvedValue([{ _id: "sid" }]);
    mocks.messageCreate.mockResolvedValue([]);
    const { appendExchange } = await import("./store");

    await appendExchange("u1", "sid", "question", "answer");

    expect(mocks.sessionCreate).toHaveBeenCalledWith(
      [{ _id: "sid", userId: "u1", title: "question", updatedAt: expect.any(Date), nextMessageOrder: 2 }],
      { ordered: true, session: mongoSession },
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

  it("rejects another user's session without inserting messages", async () => {
    mocks.tombstoneFindOneAndUpdate.mockReturnValue({
      lean: async () => ({ userId: "someone-else", deletedAt: null }),
    });
    const { appendExchange } = await import("./store");

    await expect(appendExchange("attacker", "sid", "question", "answer")).rejects.toThrow("Session not found");
    expect(mocks.messageCreate).not.toHaveBeenCalled();
    expect(mongoSession.endSession).toHaveBeenCalledOnce();
  });

  it("claims a missing session ID during deletion", async () => {
    mocks.tombstoneFindById.mockReturnValue({ session: () => lean(null) });
    mocks.sessionDeleteOne.mockResolvedValue({ deletedCount: 0 });
    mocks.sessionExists.mockReturnValue({ session: () => lean(null) });
    mocks.messageDeleteMany.mockResolvedValue({ deletedCount: 0 });
    const { deleteSession } = await import("./store");

    await expect(deleteSession("u1", "sid")).resolves.toBe(true);
    expect(mocks.tombstoneFindOneAndUpdate).toHaveBeenCalledWith(
      { _id: "sid", userId: "u1" },
      { $setOnInsert: { userId: "u1" }, $set: { deletedAt: expect.any(Date) }, $inc: { revision: 1 } },
      { upsert: true, returnDocument: "after", session: mongoSession },
    );
  });

  it("updates only the untouched first-exchange title", async () => {
    mocks.sessionUpdateOne.mockResolvedValue({ matchedCount: 1 });
    const { updateSessionTitle, renameSession } = await import("./store");

    await updateSessionTitle("u1", "sid", "Initial title", "Generated title");
    expect(mocks.sessionUpdateOne).toHaveBeenCalledWith(
      { _id: "sid", userId: "u1", title: "Initial title", nextMessageOrder: 2 },
      { $set: { title: "Generated title", updatedAt: expect.any(Date) } },
    );
    await expect(renameSession("u1", "sid", "Renamed")).resolves.toBe(true);
  });

  it("preserves citation payloads without normalizing them", async () => {
    const citations: Citation[] = [{ index: 1, label: "CPSC 110", kind: "course", used: true, tool: "get_course" }];
    mocks.sessionFindOneAndUpdate.mockResolvedValue(null);
    mocks.sessionExists.mockReturnValue({ session: () => lean(null) });
    mocks.sessionCreate.mockResolvedValue([{ _id: "sid" }]);
    mocks.messageCreate.mockResolvedValue([]);
    const { appendExchange } = await import("./store");

    await appendExchange("u1", "sid", "question", "answer", [], citations);

    expect(mocks.messageCreate).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ citations })]), {
      ordered: true,
      session: mongoSession,
    });
  });
});
