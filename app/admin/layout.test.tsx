import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requirePageUser: vi.fn(),
  hasAdminRole: vi.fn(),
  notFound: vi.fn(),
  redirect: vi.fn(),
}));

vi.mock("@/src/server/auth", () => ({ requirePageUser: mocks.requirePageUser, hasAdminRole: mocks.hasAdminRole }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (destination: string) => {
    mocks.redirect(destination);
    throw new Error("NEXT_REDIRECT");
  },
}));
const { default: AdminLayout } = await import("./layout");

beforeEach(() => {
  mocks.requirePageUser.mockReset().mockResolvedValue({ sub: "admin-1", username: "admin" });
  mocks.hasAdminRole.mockReset().mockResolvedValue(true);
  mocks.notFound.mockReset();
  mocks.redirect.mockReset();
});

describe("AdminLayout", () => {
  it("redirects signed-out visitors before rendering children", async () => {
    mocks.requirePageUser.mockResolvedValueOnce(null);
    await expect(AdminLayout({ children: <div>private admin data</div> })).rejects.toThrow("NEXT_REDIRECT");
    expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith("/login?redirect=%2Fadmin");
    expect(mocks.hasAdminRole).not.toHaveBeenCalled();
  });

  it("returns not-found for signed-in non-admins before rendering children", async () => {
    mocks.hasAdminRole.mockResolvedValueOnce(false);
    await expect(AdminLayout({ children: <div>private admin data</div> })).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.hasAdminRole).toHaveBeenCalledExactlyOnceWith("admin-1");
  });

  it("does not render admin children when the current role lookup fails", async () => {
    mocks.hasAdminRole.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(AdminLayout({ children: <div>private admin data</div> })).rejects.toThrow("database unavailable");
  });

  it("renders children only after the current database role allows access", async () => {
    const children = <div>private admin data</div>;
    await expect(AdminLayout({ children })).resolves.toBe(children);
    expect(mocks.requirePageUser).toHaveBeenCalledOnce();
    expect(mocks.hasAdminRole).toHaveBeenCalledExactlyOnceWith("admin-1");
  });
});
