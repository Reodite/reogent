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

const getPlan = vi.fn();
const savePlan = vi.fn();
vi.mock("@/src/server/plans", () => ({
  getPlan: (...args: unknown[]) => getPlan(...args),
  savePlan: (...args: unknown[]) => savePlan(...args),
}));

const { GET, PUT } = await import("./route");
const { plannerData, programById } = await import("@/src/server/agent2/progress");
const { parseProgramYears, requirementKey } = await import("@/src/lib/program-years");

const req = (init?: RequestInit, auth = true) =>
  new Request("http://localhost/api/plan", {
    ...init,
    headers: {
      ...(auth ? { cookie: "reodite_session=token", "x-reodite-user": "u1" } : {}),
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...init?.headers,
    },
  });

const PLAN = {
  schemaVersion: 2,
  years: Array.from({ length: 3 }, (_, index) => ({
    id: `y${index + 1}`,
    label: `Year ${index + 1}`,
    terms: [
      { season: "w1", kind: "study", blocks: [] },
      { season: "w2", kind: "study", blocks: [] },
    ],
  })),
  faculty: null,
  major: null,
  minor: null,
  coop: false,
  sidebarCollapsed: false,
  lookupQuery: "",
  ignoredBlocks: [],
  checkedRequirements: [],
};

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
  getPlan.mockReset();
  savePlan.mockReset().mockResolvedValue(undefined);
});

describe("GET /api/plan", () => {
  it("401 without a bearer token", async () => {
    expect((await GET(req(undefined, false))).status).toBe(401);
  });

  it("returns the caller's plan, null when none saved", async () => {
    getPlan.mockResolvedValue(PLAN);
    expect(await (await GET(req())).json()).toEqual({ plan: PLAN });
    expect(getPlan).toHaveBeenCalledWith("u1");
    getPlan.mockResolvedValue(null);
    expect(await (await GET(req())).json()).toEqual({ plan: null });
  });
});

describe("PUT /api/plan", () => {
  it("401 without a bearer token", async () => {
    expect((await PUT(req({ method: "PUT", body: JSON.stringify(PLAN) }, false))).status).toBe(401);
  });

  it("saves a valid plan for the caller and returns 204", async () => {
    const res = await PUT(req({ method: "PUT", body: JSON.stringify(PLAN) }));
    expect(res.status).toBe(204);
    expect(savePlan).toHaveBeenCalledWith("u1", PLAN);
  });

  it("400 when the body doesn't match the complete plan schema", async () => {
    expect((await PUT(req({ method: "PUT", body: JSON.stringify({ nope: 1 }) }))).status).toBe(400);
    expect(
      (await PUT(req({ method: "PUT", body: "not json", headers: { "content-type": "application/json" } }))).status,
    ).toBe(400);
    expect(savePlan).not.toHaveBeenCalled();
  });

  it("400 when a nested block is malformed", async () => {
    const malformed = {
      ...PLAN,
      years: PLAN.years.map((year, index) =>
        index === 0
          ? {
              ...year,
              terms: [{ ...year.terms[0], blocks: [{ id: "b1", code: "CPSC 110", extra: true }] }, year.terms[1]],
            }
          : year,
      ),
    };
    expect((await PUT(req({ method: "PUT", body: JSON.stringify(malformed) }))).status).toBe(400);
    expect(savePlan).not.toHaveBeenCalled();
  });

  // The endpoint checks program ids against the planner's registry, not only the plan's shape.
  it("400 when the plan names a program the planner doesn't have", async () => {
    const bogus = { ...PLAN, major: "not-a-program", faculty: "The Faculty of Science" };
    expect((await PUT(req({ method: "PUT", body: JSON.stringify(bogus) }))).status).toBe(400);
    expect(savePlan).not.toHaveBeenCalled();
  });

  it("saves registry programs and refuses a minor named as the major", async () => {
    const major = "arts-ancient-mediterranean-and-near-eastern-studies-major";
    const minor = "arts-african-studies-minor";
    const ok = { ...PLAN, faculty: "The Faculty of Arts", major, minor };
    expect((await PUT(req({ method: "PUT", body: JSON.stringify(ok) }))).status).toBe(204);
    expect(savePlan).toHaveBeenCalledTimes(1);
    const swapped = { ...ok, major: minor, minor: major };
    expect((await PUT(req({ method: "PUT", body: JSON.stringify(swapped) }))).status).toBe(400);
    expect(savePlan).toHaveBeenCalledTimes(1);
  });

  it("drops ticked requirements that aren't checklist items of the plan's programs", async () => {
    const major = "fory-forest-operations-major";
    const entry = await programById(major);
    const records = await (await plannerData()).records();
    const url = [entry?.url ?? "", ...(entry?.source_urls ?? [])].find((u) => records.has(u)) ?? "";
    const year = parseProgramYears(records.get(url)?.text ?? "").years[0];
    const key = requirementKey(url, year.label, year.items[0]);
    const plan = {
      ...PLAN,
      faculty: "The Faculty of Forestry",
      major,
      checkedRequirements: [key, "made-up", key, "https://other.example::First Year::X"],
    };
    expect((await PUT(req({ method: "PUT", body: JSON.stringify(plan) }))).status).toBe(204);
    expect(savePlan).toHaveBeenCalledWith("u1", { ...plan, checkedRequirements: [key] });

    // With no major, no tick names anything.
    await PUT(req({ method: "PUT", body: JSON.stringify({ ...PLAN, checkedRequirements: [key] }) }));
    expect(savePlan).toHaveBeenLastCalledWith("u1", PLAN);
  });

  // This certificate's calendar page has a checklist that parses to no years, so no tick can be
  // checked against it; saving must not delete the student's ticks.
  it("keeps every tick as sent when the major's checklist can't be parsed", async () => {
    const major = "educ-teacher-librarianship-certificate";
    const entry = await programById(major);
    const records = await (await plannerData()).records();
    const url = [entry?.url ?? "", ...(entry?.source_urls ?? [])].find((u) => records.has(u)) ?? "";
    expect(url).not.toBe("");
    expect(parseProgramYears(records.get(url)?.text ?? "").years).toEqual([]);
    const ticks = [`${url}::First Year::EDUC 500`, "older-client-key"];
    const plan = { ...PLAN, major, checkedRequirements: [...ticks, ticks[0]] };
    expect((await PUT(req({ method: "PUT", body: JSON.stringify(plan) }))).status).toBe(204);
    expect(savePlan).toHaveBeenCalledWith("u1", { ...plan, checkedRequirements: ticks });

    // A minor alongside it doesn't make the major's ticks checkable.
    const minor = "arts-african-studies-minor";
    await PUT(req({ method: "PUT", body: JSON.stringify({ ...plan, minor }) }));
    expect(savePlan).toHaveBeenLastCalledWith("u1", { ...plan, minor, checkedRequirements: ticks });
  });

  it("400 when a plan sends more ticked requirements than the schema allows", async () => {
    const plan = { ...PLAN, checkedRequirements: Array.from({ length: 3001 }, (_, i) => `k${i}`) };
    expect((await PUT(req({ method: "PUT", body: JSON.stringify(plan) }))).status).toBe(400);
    expect(savePlan).not.toHaveBeenCalled();
  });

  it("413 when the payload exceeds the size ceiling", async () => {
    const huge = JSON.stringify({ years: [], pad: "x".repeat(300_000) });
    expect((await PUT(req({ method: "PUT", body: huge }))).status).toBe(413);
  });
});
