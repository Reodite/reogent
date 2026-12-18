import { describe, expect, it } from "vitest";
import { canonicalize, extractCourseCodes, isOkanagan, normalizeCourseCode, stripCampusSuffix } from "./course-code";

describe("canonicalize", () => {
  it("strips _V and canonicalizes a Vancouver code", () => {
    expect(canonicalize("AANB_V 500")).toEqual({
      kind: "code",
      subject: "AANB",
      number: "500",
      raw: "AANB 500",
    });
    expect(canonicalize("cpsc 110")).toEqual({
      kind: "code",
      subject: "CPSC",
      number: "110",
      raw: "CPSC 110",
    });
    expect(canonicalize("STAT 447B")).toEqual({
      kind: "code",
      subject: "STAT",
      number: "447B",
      raw: "STAT 447B",
    });
    // Multi-space between subject and number collapses to a single space.
    expect(canonicalize("cpsc   110")).toEqual({
      kind: "code",
      subject: "CPSC",
      number: "110",
      raw: "CPSC 110",
    });
    // No space between subject and number still canonicalizes.
    expect(canonicalize("AANB500")).toEqual({
      kind: "code",
      subject: "AANB",
      number: "500",
      raw: "AANB 500",
    });
  });

  it("rejects Okanagan (_O) codes", () => {
    const r = canonicalize("CPSC_O 110");
    expect(r).toEqual({ kind: "rejected", reason: "okanagan", raw: "CPSC_O 110" });
  });

  it("classifies a bare subject as a subject prefix", () => {
    expect(canonicalize("cpsc")).toEqual({ kind: "subject", subject: "CPSC", raw: "CPSC" });
    expect(canonicalize("PHARM")).toEqual({ kind: "subject", subject: "PHARM", raw: "PHARM" });
  });

  it("returns null for unrelated text", () => {
    expect(canonicalize("hello world")).toBeNull();
    expect(canonicalize("")).toBeNull();
    expect(canonicalize("30 credits")).toBeNull();
  });

  it("is idempotent through the raw field", () => {
    const cases = ["AANB_V 500", "cpsc 110", "CPSC_O 110", "cpsc", "hello", "STAT 447B"];
    for (const s of cases) {
      const first = canonicalize(s);
      const second = canonicalize(first?.raw ?? s);
      expect(second).toEqual(first);
    }
  });
});

describe("isOkanagan", () => {
  it("detects the _O campus suffix", () => {
    expect(isOkanagan("CPSC_O 110")).toBe(true);
    expect(isOkanagan("CPSC 110")).toBe(false);
    expect(isOkanagan("CPSC_V 110")).toBe(false);
  });
});

describe("extractCourseCodes", () => {
  it("pulls canonical codes out of free-form text, deduped, _V stripped, _O skipped", () => {
    expect(extractCourseCodes("Take CPSC_V 110 and cpsc 210 before CPSC_O 999")).toEqual(["CPSC 110", "CPSC 210"]);
    expect(extractCourseCodes("no codes here")).toEqual([]);
    expect(extractCourseCodes("")).toEqual([]);
  });

  it("does not read a subject before a level number as a course code", () => {
    expect(extractCourseCodes("Which 300-level CPSC course has the highest average?")).toEqual([]);
    expect(extractCourseCodes("CPSC 300-level highest average")).toEqual([]);
    expect(extractCourseCodes("CPSC 300 level courses")).toEqual([]);
    expect(extractCourseCodes("CPSC 300-level courses and CPSC 319")).toEqual(["CPSC 319"]);
  });

  it("keeps real course codes followed by a level phrase", () => {
    expect(extractCourseCodes("What is the level of CPSC 110 level 100?")).toEqual(["CPSC 110"]);
    expect(extractCourseCodes("What is the CPSC 110 level of difficulty?")).toEqual(["CPSC 110"]);
    expect(extractCourseCodes("CPSC 300 level 100 and CPSC 319")).toEqual(["CPSC 300", "CPSC 319"]);
  });
});

describe("course code display", () => {
  it("strips only a trailing-word Vancouver suffix", () => {
    expect(stripCampusSuffix("CPSC_V 110")).toBe("CPSC 110");
    expect(stripCampusSuffix("CPSC_V")).toBe("CPSC");
    expect(stripCampusSuffix("Intro to CPSC")).toBe("Intro to CPSC");
  });

  it("normalizes case, suffix, and spacing for catalog and Workday codes", () => {
    expect(normalizeCourseCode(" cpsc_v   221 ")).toBe("CPSC 221");
    expect(normalizeCourseCode("MATH 100")).toBe("MATH 100");
  });
});
