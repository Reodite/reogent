// @vitest-environment happy-dom
import { render, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import AdminHomePage from "./page";

describe("AdminHomePage", () => {
  it("offers the announcement and Pulse administration sections", () => {
    const view = render(<AdminHomePage />);
    const navigation = within(view.getByRole("navigation", { name: "Admin tools" }));

    expect(navigation.getByRole("link", { name: /Announcements/ }).getAttribute("href")).toBe("/admin/announcements");
    expect(navigation.getByRole("link", { name: /Pulse/ }).getAttribute("href")).toBe("/admin/pulse");
  });
});
