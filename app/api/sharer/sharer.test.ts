import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.JWT_SECRET = "test-secret";

const store = vi.hoisted(() => ({
  getPerson: vi.fn(),
  savePerson: vi.fn(async (_sub: string, b: { handle: string }) => ({
    id: "u1",
    handle: b.handle,
    avatar: null,
    schedule: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
  })),
  listGroups: vi.fn(async () => [
    { code: "aB12cD34", name: "Crew", memberCount: 2, updatedAt: "2026-01-01T00:00:00.000Z" },
  ]),
  createGroup: vi.fn(async (_sub: string, name: string) => ({
    group: {
      code: "aB12cD34",
      name,
      createdBy: "u1",
      createdAt: "2026-01-01T00:00:00.000Z",
      members: [],
    },
    reason: null,
  })),
  getGroupForMember: vi.fn(async (_sub: string, code: string) => ({
    code,
    name: "Crew",
    createdBy: "u1",
    createdAt: "x",
    members: [],
  })),
  joinGroup: vi.fn(async (_sub: string, code: string) =>
    code === "zzzzzzzz"
      ? { group: null, reason: "unknown-group" as const }
      : { group: { code, name: "Crew", createdBy: "u1", createdAt: "x", members: [] }, reason: null },
  ),
  leaveGroup: vi.fn(async () => true),
}));
vi.mock("@/src/server/sharer/store", () => ({ ...store, CODE_PATTERN: /^[0-9A-Za-z]{8}$/ }));

const { GET: getSchedule, PUT: putSchedule } = await import("./schedule/route");
const { GET: getGroups, POST: postGroups } = await import("./groups/route");
const { GET: readGroup, POST: joinGroup, DELETE: leaveGroup } = await import("./groups/[code]/route");

const ctx = (code: string) => ({ params: Promise.resolve({ code }) });
const json = (body: unknown) =>
  new Request("http://x", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const validPerson = {
  handle: "ada",
  avatar: { kind: "initials", initials: "AD", color: "#4d9de0" },
  schedule: {
    sections: [
      {
        id: "CPSC-221-101",
        courseCode: "CPSC_V 221",
        title: "Basic Algorithms and Data Structures",
        component: "Lecture",
        instructors: ["A. Instructor"],
        meetings: [{ days: ["Mon", "Wed", "Fri"], startMin: 780, endMin: 840, raw: "MWF 1:00–2:00" }],
      },
    ],
    importedAt: "2026-01-01T00:00:00.000Z",
  },
};

// AUTH_ENABLED=false bypasses JWT outside production; force production-style
// 401s out of scope — every test exercises the bypass user.
process.env.AUTH_ENABLED = "false";

beforeEach(() => vi.clearAllMocks());

describe("sharer schedule routes", () => {
  it("GET returns the stored person", async () => {
    store.getPerson.mockResolvedValueOnce({
      id: "u1",
      handle: "ada",
      avatar: {},
      schedule: { sections: [] },
      updatedAt: "x",
    });
    const res = await getSchedule(new Request("http://x"));
    expect(res.status).toBe(200);
    expect((await res.json()).person.handle).toBe("ada");
  });

  it("PUT rejects a missing handle", async () => {
    const res = await putSchedule(json({ avatar: {} }));
    expect(res.status).toBe(400);
    expect(store.savePerson).not.toHaveBeenCalled();
  });

  it("PUT saves a valid person", async () => {
    const res = await putSchedule(json(validPerson));
    expect(res.status).toBe(200);
    expect(store.savePerson).toHaveBeenCalledWith("default", expect.objectContaining({ handle: "ada" }));
  });

  it("PUT rejects null and malformed schedules", async () => {
    expect((await putSchedule(json(null))).status).toBe(400);
    expect(
      (await putSchedule(json({ ...validPerson, avatar: { kind: "emoji", emoji: "x".repeat(17), color: "#4d9de0" } })))
        .status,
    ).toBe(400);
    expect((await putSchedule(json({ ...validPerson, schedule: { sections: [{}], importedAt: "x" } }))).status).toBe(
      400,
    );
    expect(store.savePerson).not.toHaveBeenCalled();
  });
});

describe("sharer group routes", () => {
  it("GET lists the caller's groups", async () => {
    const res = await getGroups(new Request("http://x"));
    expect((await res.json()).groups[0].code).toBe("aB12cD34");
  });

  it("POST creates a group with the given name", async () => {
    const res = await postGroups(json({ name: "Weekend crew" }));
    expect(res.status).toBe(201);
    expect(store.createGroup).toHaveBeenCalledWith("default", "Weekend crew");
  });

  it("POST reports the per-user group cap", async () => {
    store.createGroup.mockResolvedValueOnce({ group: null, reason: "group-limit" });
    const res = await postGroups(json({ name: "Weekend crew" }));
    expect(res.status).toBe(409);
  });

  it("POST rejects an empty name or null body", async () => {
    expect((await postGroups(json({ name: "   " }))).status).toBe(400);
    expect((await postGroups(json(null))).status).toBe(400);
  });

  it("reads an existing membership without joining again", async () => {
    expect((await readGroup(new Request("http://x"), ctx("aB12cD34"))).status).toBe(200);
    expect(store.getGroupForMember).toHaveBeenCalledWith("default", "aB12cD34");
    expect(store.joinGroup).not.toHaveBeenCalled();
  });

  it("join and leave hit the store with the caller's id", async () => {
    expect((await joinGroup(new Request("http://x", { method: "POST" }), ctx("aB12cD34"))).status).toBe(200);
    expect(store.joinGroup).toHaveBeenCalledWith("default", "aB12cD34");
    expect((await joinGroup(new Request("http://x", { method: "POST" }), ctx("nope!"))).status).toBe(400);
    expect((await leaveGroup(new Request("http://x", { method: "DELETE" }), ctx("aB12cD34"))).status).toBe(204);
    expect(store.leaveGroup).toHaveBeenCalledWith("default", "aB12cD34");
  });

  it.each([
    ["group-limit", "You can belong to at most 50 groups"],
    ["member-limit", "This group already has 20 members"],
  ] as const)("join reports the %s quota", async (reason, error) => {
    store.joinGroup.mockResolvedValueOnce({ group: null, reason });
    const response = await joinGroup(new Request("http://x", { method: "POST" }), ctx("aB12cD34"));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error });
  });

  it("rejects six-character legacy codes", async () => {
    expect((await readGroup(new Request("http://x"), ctx("aB12cD"))).status).toBe(400);
  });
});
