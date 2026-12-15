// Map-driving tool-call interpretation, shared by the chat renderers (which
// emit map highlight state) and the chat panel (which clears it when the
// latest response has no map-driving call).

import { isToolError, type RouteResponse, type ToolCall, type WalkingDistanceResult } from "@/src/lib/api-types";
import type { CanvasView } from "@/src/shared/panes";
import type { LngLat } from "@/src/shared/types";

/** True when `point` carries finite WGS84 `lat` and `lon` values. */
function hasCoordinates<T extends { lat?: unknown; lon?: unknown }>(
  point: T,
): point is T & { lat: number; lon: number } {
  const { lat, lon } = point;
  return (
    typeof lat === "number" &&
    typeof lon === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

/** The building a places result centers on: the tool's answer first, then the requested building. */
function nearBuilding(call: ToolCall, result: { near_building?: unknown }): string | null {
  return (
    (typeof result.near_building === "string" && result.near_building) ||
    (typeof call.input.near_building === "string" && call.input.near_building) ||
    null
  );
}

interface WalkingHighlight {
  kind: "route";
  /** Building identifiers as the tool reported them (code preferred). */
  from: string;
  to: string;
  meters: number;
  minutes: number;
  method: "network" | "estimate" | null;
  path?: LngLat[];
}

interface BuildingRef {
  code: string;
  name: string;
  lat: number;
  lon: number;
}

interface BuildingsHighlight {
  kind: "buildings";
  buildings: BuildingRef[];
  showEntrances?: boolean;
  detailKind?: "building" | "spaces";
}

interface PlacePin {
  name: string;
  lat: number;
  lon: number;
  service_type: string | null;
}

interface PlacesHighlight {
  kind: "places";
  /** Building code the search was anchored to, when given. */
  near: string | null;
  places: PlacePin[];
}

/** What the campus map renders: a walking route, focused buildings, or POI pins. */
export type MapHighlight = WalkingHighlight | BuildingsHighlight | PlacesHighlight;

/** Returns only verified network path geometry; estimates remain text-only. */
export function drawableRoutePath(route: RouteResponse): LngLat[] | null {
  if (route.method !== "network" || route.polyline.length < 2) return null;
  const valid = route.polyline.every(
    ([longitude, latitude]) =>
      Number.isFinite(longitude) &&
      Number.isFinite(latitude) &&
      longitude >= -180 &&
      longitude <= 180 &&
      latitude >= -90 &&
      latitude <= 90,
  );
  if (!valid) return null;
  const [firstLongitude, firstLatitude] = route.polyline[0];
  return route.polyline.some(([longitude, latitude]) => longitude !== firstLongitude || latitude !== firstLatitude)
    ? route.polyline
    : null;
}

/**
 * A map-renderable highlight from a walking_distance, route or walk_time call, or null when the
 * call failed (`status: "error"`) or the payload is malformed. Building
 * identifiers come from the `result` — the backend's canonical BLDG_CODEs,
 * which is what the map matches footprints against (the raw input may be a
 * colloquial alias like "IKB" that resolves to IBLC). Input is only a
 * fallback for malformed results.
 */
export function extractWalkingHighlight(call: ToolCall): WalkingHighlight | null {
  if (!["walking_distance", "route", "walk_time"].includes(call.name) || isToolError(call.result)) return null;
  const result = call.result as Partial<WalkingDistanceResult> | undefined;
  if (typeof result?.meters !== "number" || typeof result.minutes !== "number") return null;
  // Reject non-finite or negative values
  if (!Number.isFinite(result.meters) || !Number.isFinite(result.minutes)) return null;
  if (result.meters < 0 || result.minutes < 0) return null;
  const from =
    (typeof result.from === "string" && result.from) ||
    (typeof call.input.from_building === "string" && call.input.from_building) ||
    (typeof call.input.from === "string" && call.input.from) ||
    "";
  const to =
    (typeof result.to === "string" && result.to) ||
    (typeof call.input.to_building === "string" && call.input.to_building) ||
    (typeof call.input.to === "string" && call.input.to) ||
    "";
  if (!from || !to) return null;
  const method = result.method === "network" || result.method === "estimate" ? result.method : null;
  return { kind: "route", from, to, meters: result.meters, minutes: result.minutes, method };
}

/**
 * A building highlight from a healthy find_building call: the map highlights
 * the footprint and flies to it.
 */
export function extractBuildingHighlight(call: ToolCall): BuildingsHighlight | null {
  if (call.name !== "find_building" || isToolError(call.result)) return null;
  const result = call.result as Partial<BuildingRef> | undefined;
  if (!result || typeof result.code !== "string" || !result.code || !hasCoordinates(result)) return null;
  const name = typeof result.name === "string" && result.name ? result.name : result.code;
  return { kind: "buildings", buildings: [{ code: result.code, name, lat: result.lat, lon: result.lon }] };
}

/**
 * POI pins from a healthy find_places or find_food call: every result with a name and
 * coordinates becomes a map marker.
 */
export function extractPlacesHighlight(call: ToolCall): PlacesHighlight | null {
  if ((call.name !== "find_places" && call.name !== "find_food") || isToolError(call.result)) return null;
  const result = call.result as { near_building?: unknown; places?: unknown } | undefined;
  if (!Array.isArray(result?.places)) return null;
  const places: PlacePin[] = [];
  for (const p of result.places as Partial<PlacePin>[]) {
    if (typeof p?.name !== "string" || !p.name || !hasCoordinates(p)) continue;
    places.push({
      name: p.name,
      lat: p.lat,
      lon: p.lon,
      service_type: typeof p.service_type === "string" ? p.service_type : null,
    });
  }
  if (places.length === 0) return null;
  return { kind: "places", near: nearBuilding(call, result), places };
}

/**
 * Parking pins from a find_places call with category "parking" (or the legacy
 * find_parking tool): each lot with a name and coordinates becomes a map marker.
 */
export function extractParkingHighlight(call: ToolCall): PlacesHighlight | null {
  if (isToolError(call.result)) return null;
  const isParking = call.name === "find_parking" || (call.name === "find_places" && call.input.category === "parking");
  if (!isParking) return null;
  const result = call.result as { near_building?: unknown; parking?: unknown } | undefined;
  if (!Array.isArray(result?.parking)) return null;
  const places: PlacePin[] = [];
  for (const p of result.parking as Partial<{ name: string; lat: number; lon: number }>[]) {
    if (typeof p?.name !== "string" || !p.name || !hasCoordinates(p)) continue;
    places.push({ name: p.name, lat: p.lat, lon: p.lon, service_type: null });
  }
  if (places.length === 0) return null;
  return { kind: "places", near: nearBuilding(call, result), places };
}

/**
 * Office buildings from a healthy find_person call: each distinct resolved
 * office building becomes a highlighted footprint. People without a resolved
 * building contribute nothing.
 */
export function extractPeopleHighlight(call: ToolCall): BuildingsHighlight | null {
  if (call.name !== "find_person" || isToolError(call.result)) return null;
  const result = call.result as { people?: unknown } | undefined;
  if (!Array.isArray(result?.people)) return null;
  const byCode = new Map<string, BuildingRef>();
  for (const person of result.people as { building?: Partial<BuildingRef> }[]) {
    const b = person?.building;
    if (!b || typeof b.code !== "string" || !b.code || !hasCoordinates(b)) continue;
    if (!byCode.has(b.code)) {
      byCode.set(b.code, { code: b.code, name: b.name || b.code, lat: b.lat, lon: b.lon });
    }
  }
  if (byCode.size === 0) return null;
  return { kind: "buildings", buildings: [...byCode.values()] };
}

function richBuildingHighlight(
  data: Record<string, unknown> | undefined,
  options: Pick<BuildingsHighlight, "showEntrances" | "detailKind"> = {},
): BuildingsHighlight | null {
  const building = data?.building as { code?: unknown; name?: unknown; centroid?: unknown } | undefined;
  if (
    typeof building?.code !== "string" ||
    !building.code ||
    !Array.isArray(building.centroid) ||
    !hasCoordinates({ lat: building.centroid[1], lon: building.centroid[0] })
  ) {
    return null;
  }
  const [lon, lat] = building.centroid as [number, number];
  return {
    kind: "buildings",
    buildings: [
      { code: building.code, name: typeof building.name === "string" ? building.name : building.code, lat, lon },
    ],
    ...options,
  };
}

/** Tries every map-driving extractor; only one matches a given call name. */
function extractMapHighlight(call: ToolCall): MapHighlight | null {
  return (
    extractWalkingHighlight(call) ??
    extractPlacesHighlight(call) ??
    extractBuildingHighlight(call) ??
    extractParkingHighlight(call) ??
    extractPeopleHighlight(call)
  );
}

/**
 * The canvas pane a tool call should load, or null when the call does not map
 * to a pane. Only show_widget opens non-map panes: data tools fetch facts for
 * the model's context and must never drive the canvas on their own, since
 * auto-seeding from raw results displayed arbitrary items (e.g. courses[0])
 * the model never chose to present. Map extractors stay available for data
 * tools so spatial answers still light up the map. Error results yield null.
 */
export function toolCallToCanvasView(call: ToolCall): CanvasView | null {
  const highlight = extractMapHighlight(call);
  if (highlight) return { paneId: "map", state: { highlight } };

  if (call.name !== "show_widget") return null;

  const outer = call.result as { type?: string; result?: unknown } | undefined;
  const data = outer?.result as Record<string, unknown> | undefined;
  switch (outer?.type) {
    case "building_detail": {
      const rich = richBuildingHighlight(data, { detailKind: "building" });
      return rich ? { paneId: "map", state: { highlight: rich } } : null;
    }
    case "building_entrances": {
      const rich = richBuildingHighlight(data, { showEntrances: true });
      return rich ? { paneId: "map", state: { highlight: rich } } : null;
    }
    case "building_spaces": {
      const rich = richBuildingHighlight(data, { detailKind: "spaces" });
      return rich ? { paneId: "map", state: { highlight: rich } } : null;
    }
    case "route": {
      const r = data as { from?: string; to?: string; meters?: number; minutes?: number; method?: unknown } | undefined;
      if (typeof r?.meters !== "number" || typeof r.minutes !== "number" || !r.from || !r.to) return null;
      const highlightRoute: MapHighlight = {
        kind: "route",
        from: r.from,
        to: r.to,
        meters: r.meters,
        minutes: r.minutes,
        method: r.method === "network" || r.method === "estimate" ? r.method : null,
      };
      return { paneId: "map", state: { highlight: highlightRoute } };
    }
    case "building": {
      const b = data as { code?: string; name?: string; lat?: number; lon?: number } | undefined;
      if (!b?.code || !hasCoordinates(b)) return null;
      const highlightBuildings: MapHighlight = {
        kind: "buildings",
        buildings: [{ code: b.code, name: b.name ?? b.code, lat: b.lat, lon: b.lon }],
      };
      return { paneId: "map", state: { highlight: highlightBuildings } };
    }
    case "places": {
      const p = data as
        | {
            near_building?: string;
            places?: { name?: string; lat?: number; lon?: number; service_type?: string | null }[];
          }
        | undefined;
      if (!Array.isArray(p?.places)) return null;
      const places = p.places
        .filter((pl) => typeof pl?.name === "string" && hasCoordinates(pl))
        .map((pl) => ({
          name: pl.name as string,
          lat: pl.lat as number,
          lon: pl.lon as number,
          service_type: pl.service_type ?? null,
        }));
      if (places.length === 0) return null;
      const highlightPlaces: MapHighlight = { kind: "places", near: p.near_building ?? null, places };
      return { paneId: "map", state: { highlight: highlightPlaces } };
    }
    case "parking": {
      const p = data as
        { near_building?: string; parking?: { name?: string; lat?: number; lon?: number }[] } | undefined;
      if (!Array.isArray(p?.parking)) return null;
      const places = p.parking
        .filter((pl) => typeof pl?.name === "string" && hasCoordinates(pl))
        .map((pl) => ({
          name: pl.name as string,
          lat: pl.lat as number,
          lon: pl.lon as number,
          service_type: null,
        }));
      if (places.length === 0) return null;
      const highlightParking: MapHighlight = { kind: "places", near: p.near_building ?? null, places };
      return { paneId: "map", state: { highlight: highlightParking } };
    }
    case "course": {
      const c = data as { code?: string } | undefined;
      if (!c?.code) return null;
      return { paneId: "course-lookup", state: { code: c.code } };
    }
    case "courses": {
      const list = data as { courses?: { code?: string }[] } | undefined;
      const first = Array.isArray(list?.courses) ? list.courses[0] : undefined;
      if (!first?.code) return null;
      return { paneId: "course-lookup", state: { code: first.code } };
    }
    case "key_dates": {
      const list = data as { dates?: unknown[] } | undefined;
      if (!Array.isArray(list?.dates) || list.dates.length === 0) return null;
      return {
        paneId: "calendar",
        state: { cursor: new Date().toISOString().slice(0, 7), kinds: ["academic", "holiday"] },
      };
    }
  }
  return null;
}
