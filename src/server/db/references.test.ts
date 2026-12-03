import { beforeEach, describe, expect, it, vi } from "vitest";

const exists = vi.fn();
vi.mock("./models", () => ({ User: { exists } }));

const { requireUserReference } = await import("./references");

beforeEach(() => exists.mockReset());

describe("user references", () => {
  it("accepts an existing user", async () => {
    exists.mockResolvedValue({ _id: "u1" });
    await expect(requireUserReference("u1")).resolves.toBeUndefined();
    expect(exists).toHaveBeenCalledExactlyOnceWith({ _id: "u1", deletionPending: { $ne: true } });
  });

  it("rejects empty and missing user references", async () => {
    await expect(requireUserReference("")).rejects.toThrow("Invalid user reference");
    expect(exists).not.toHaveBeenCalled();
    exists.mockResolvedValue(null);
    await expect(requireUserReference("missing")).rejects.toThrow("User reference does not exist");
  });
});
