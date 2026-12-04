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

  it("leads each tool card with its topic icon and closes it with the direction cue", () => {
    const view = render(<AdminHomePage />);
    const navigation = within(view.getByRole("navigation", { name: "Admin tools" }));
    const card = navigation.getByRole("link", { name: /Announcements/ });

    const leadingTile = card.firstElementChild;
    expect(leadingTile?.getAttribute("aria-hidden")).toBe("true");
    expect(leadingTile?.querySelector("[data-icon='announcement']")).toBeTruthy();
    expect(card.lastElementChild?.getAttribute("data-icon")).toBe("right");
  });
});
