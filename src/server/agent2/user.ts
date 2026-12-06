// The signed-in student's own records, read through get("u:plan") and get("u:schedule").

type Rec = Record<string, unknown>;

/** Loaders for the student's saved records; each resolves to null when nothing is saved. */
export interface StudentRecords {
  plan?: () => Promise<unknown | null>;
  schedule?: () => Promise<unknown | null>;
}

const SEASONS: Record<string, string> = {
  w1: "Winter Term 1",
  w2: "Winter Term 2",
  s1: "Summer Term 1",
  s2: "Summer Term 2",
};

/** A saved degree plan as one line per term. */
export function compactPlan(plan: unknown): Rec {
  const p = (plan ?? {}) as Rec;
  const years = Array.isArray(p.years) ? (p.years as Rec[]) : [];
  const terms: string[] = [];
  for (const year of years) {
    for (const term of (year.terms as Rec[] | undefined) ?? []) {
      const label = `${year.label}, ${SEASONS[String(term.season)] ?? term.season}`;
      const codes = ((term.blocks as Rec[] | undefined) ?? []).map((b) => String(b.code));
      if (term.kind === "coop") terms.push(`${label}: co-op`);
      else if (codes.length) terms.push(`${label}: ${codes.join(", ")}`);
    }
  }
  return {
    ref: "u:plan",
    title: "Your degree plan",
    ...(p.faculty ? { faculty: p.faculty } : {}),
    ...(p.major ? { major: p.major } : {}),
    ...(p.minor ? { minor: p.minor } : {}),
    ...(p.coop ? { coop: true } : {}),
    terms: terms.length ? terms : "No courses planned yet.",
  };
}

/** A saved timetable as one line per section. */
export function compactSchedule(schedule: unknown): Rec {
  const entries = ((schedule ?? {}) as Rec).entries;
  const lines = Array.isArray(entries) ? (entries as Rec[]).map((e) => `${e.code} ${e.section} (${e.term})`) : [];
  return { ref: "u:schedule", title: "Your saved timetable", sections: lines.length ? lines : "No sections saved." };
}

export async function getUserRecord(id: string, records: StudentRecords): Promise<Rec> {
  if (id === "plan" && records.plan) {
    const plan = await records.plan();
    return plan ? compactPlan(plan) : { ref: "u:plan", note: "The student hasn't saved a degree plan." };
  }
  if (id === "schedule" && records.schedule) {
    const schedule = await records.schedule();
    return schedule ? compactSchedule(schedule) : { ref: "u:schedule", note: "The student hasn't saved a timetable." };
  }
  throw new Error(`u:${id} is not available. Student records: u:plan, u:schedule (signed-in students only).`);
}
