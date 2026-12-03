import { afterEach, describe, expect, it, vi } from "vitest";
import { createChatApi } from "./api";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("public map API client", () => {
  it("loads public map data without requesting an account token", async () => {
    const getUserId = vi.fn(async () => null);
    const onUnauthorized = vi.fn();
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ type: "FeatureCollection", features: [] }), {
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const api = createChatApi({ getUserId, onUnauthorized });

    await api.getGeo("buildings");

    expect(getUserId).not.toHaveBeenCalled();
    expect(onUnauthorized).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/geo/buildings",
      expect.objectContaining({ headers: expect.not.objectContaining({ "X-Reodite-User": expect.anything() }) }),
    );
  });

  it("passes cancellation signals to public building and route requests", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: "TEST", name: "Test" })))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ from: "TEST", to: "DEST", meters: 100, minutes: 2, method: "network", polyline: [] }),
        ),
      );
    vi.stubGlobal("fetch", fetchMock);
    const api = createChatApi({ getUserId: async () => null });
    const buildingController = new AbortController();
    const routeController = new AbortController();

    await api.getBuildingDetails("TEST", buildingController.signal);
    await api.getRoute("TEST", "DEST", routeController.signal);

    expect(fetchMock.mock.calls[0][1]?.signal).toBe(buildingController.signal);
    expect(fetchMock.mock.calls[1][1]?.signal).toBe(routeController.signal);
  });

  it("authenticates favorite reads and idempotent state updates", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ codes: ["IBLC"] })));
    vi.stubGlobal("fetch", fetchMock);
    const api = createChatApi({ getUserId: async () => "jwt" });

    await api.getBuildingFavorites();
    await api.setBuildingFavorite("IBLC", true);

    expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({ "X-Reodite-User": "jwt" });
    expect(fetchMock.mock.calls[1][1]).toMatchObject({
      method: "PUT",
      body: JSON.stringify({ code: "IBLC", saved: true }),
    });
  });

  it("fetches every session page in order", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            sessions: [{ session_id: "s1", title: "First", updatedAt: "2026-10-02T00:00:00.000Z" }],
            next_cursor: "cursor one",
          }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            sessions: [{ session_id: "s2", title: "Second", updatedAt: "2026-10-01T00:00:00.000Z" }],
            next_cursor: null,
          }),
        ),
      );
    vi.stubGlobal("fetch", fetchMock);
    const api = createChatApi({ getUserId: async () => "jwt" });

    await expect(api.listSessions()).resolves.toMatchObject([{ session_id: "s1" }, { session_id: "s2" }]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/sessions?limit=100");
    expect(fetchMock.mock.calls[1][0]).toBe("/api/sessions?limit=100&cursor=cursor+one");
    expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({ "X-Reodite-User": "jwt" });
  });

  it("returns an empty session list without fetching another page", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ sessions: [], next_cursor: null })));
    vi.stubGlobal("fetch", fetchMock);
    const api = createChatApi({ getUserId: async () => "jwt" });

    await expect(api.listSessions()).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("rejects a session response that repeats its continuation cursor", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ sessions: [], next_cursor: "same-cursor" })));
    vi.stubGlobal("fetch", fetchMock);
    const api = createChatApi({ getUserId: async () => "jwt" });

    await expect(api.listSessions()).rejects.toMatchObject({
      status: 500,
      message: "Session pagination did not advance",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps private account requests authenticated", async () => {
    const getUserId = vi.fn(async () => null);
    const onUnauthorized = vi.fn();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const api = createChatApi({ getUserId, onUnauthorized });

    await expect(api.listSessions()).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
