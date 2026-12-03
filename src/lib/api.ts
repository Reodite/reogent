// Typed client for the /api/* contract. GeoJSON responses are cached client-side after the
// first fetch.

import {
  ApiError,
  type BuildingDetails,
  type ChatMessage,
  type ChatResponse,
  type Citation,
  type CourseDoc,
  type GeoName,
  type PulseFeed,
  type PulseHistory,
  type PulseVoteResult,
  type RouteResponse,
  type SessionPage,
  type SessionSummary,
} from "@/src/lib/api-types";
import type { CourseIndexEntry } from "@/src/shared/course-index";
import type { AccountDetails, StudentProfile } from "@/src/shared/profile";
import type { FeatureCollection } from "geojson";

/** Handlers for the NDJSON events streamed by POST /api/chat. */
export interface ChatCallbacks {
  onSession?: (sessionId: string) => void;
  onDelta?: (text: string) => void;
  onTextClear?: () => void;
  onThinking?: (text: string) => void;
  onToolStart?: (name: string, input: Record<string, unknown>) => void;
  onToolEnd?: (name: string, result: unknown) => void;
  onTurnStart?: () => void;
  onCitations?: (citations: Citation[]) => void;
}

export interface ChatApi {
  /** POST /api/chat — streams NDJSON events; calls onDelta for text, returns final ChatResponse. */
  chat(
    sessionId: string | null,
    messages: ChatMessage[],
    callbacks?: ChatCallbacks,
    signal?: AbortSignal,
  ): Promise<ChatResponse>;
  /** GET /api/sessions — caller's sessions, most recently updated first. Fetches every page. */
  listSessions(): Promise<SessionSummary[]>;
  /** GET /api/sessions/{id} — messages in chronological order; 404 if not the caller's. */
  getSession(id: string): Promise<ChatMessage[]>;
  /** DELETE /api/sessions/{id} — delete a session and its messages. */
  deleteSession(id: string): Promise<void>;
  /** PATCH /api/sessions/{id} — rename a session. */
  renameSession(id: string, title: string): Promise<void>;
  /** GET /api/geo/{name} — GeoJSON FeatureCollection. */
  getGeo(name: GeoName): Promise<FeatureCollection>;
  /** GET /api/route?from=&to= — public walking route or labeled distance estimate. */
  getRoute(from: string, to: string, signal?: AbortSignal): Promise<RouteResponse>;
  /** GET /api/building/{code} — public building, room, service, and entrance details. */
  getBuildingDetails(code: string, signal?: AbortSignal): Promise<BuildingDetails>;
  /** GET /api/building-favorites — caller's favorite building codes. */
  getBuildingFavorites(): Promise<{ codes: string[] }>;
  /** PUT /api/building-favorites — applies one idempotent saved state. */
  setBuildingFavorite(code: string, saved: boolean): Promise<{ codes: string[] }>;
  /** GET /api/courses/{code}?session=: public course record; 404 on miss. Defaults to latest winter. */
  getCourse(
    code: string,
    session?: string,
  ): Promise<CourseDoc & { session?: string; average?: number; reported?: number; buckets?: Record<string, number> }>;
  /** GET /api/courses: public prefix/subject/level-operator/partial-number search, plus session sort. */
  searchCourses(params: {
    q?: string;
    subject?: string;
    number?: string;
    level?: "eq" | "plus" | "minus";
    digit?: number;
    session?: string;
    sort?: string;
    faculty?: string;
  }): Promise<{
    courses: (CourseDoc & {
      session?: string;
      average?: number;
      reported?: number;
      buckets?: Record<string, number>;
    })[];
    subject_total?: number;
    session?: string;
  }>;
  /** GET /api/course-index: public code/title/prereq/coreq catalog for client-side prerequisite graphs. */
  getCourseIndex(): Promise<{ courses: CourseIndexEntry[] }>;
  /** GET /api/pulse — active round feed; tallies included only for questions the caller voted on. */
  getPulseFeed(): Promise<PulseFeed>;
  /** POST /api/pulse/vote — records a first-write-wins vote; returns the stored vote with tallies. */
  votePulse(questionId: number, agree: boolean): Promise<PulseVoteResult>;
  /** GET /api/pulse/history — locked rounds with final tallies, newest first. */
  getPulseHistory(): Promise<PulseHistory>;
  /** GET /api/plan — the caller's saved degree plan, or null. Opaque to this layer; the planner store owns the shape. */
  getPlan(): Promise<{ plan: unknown | null }>;
  /** GET /api/schedule — the caller's saved timetable, or null. Entries carry section identifiers only. */
  getSchedule(): Promise<{ schedule: unknown | null }>;
  /** PUT /api/schedule — replaces the caller's saved timetable. */
  saveSchedule(schedule: unknown): Promise<void>;
  /** PUT /api/plan — replaces the caller's saved degree plan. */
  savePlan(plan: unknown): Promise<void>;
  /** Fetches the caller's account details and recorded activity. */
  getAccount(): Promise<AccountDetails>;
  /** DELETE /api/account — permanently removes the caller's account data. */
  deleteAccount(): Promise<void>;
  /** GET /api/profile — the caller's student profile, or null. */
  getProfile(): Promise<{ profile: StudentProfile | null }>;
  /** PUT /api/profile — replaces the caller's student profile. */
  saveProfile(profile: StudentProfile): Promise<void>;
}

interface ChatApiOptions {
  /** Returns the signed-in user id sent as X-Reodite-User, or null when signed out. */
  getUserId: () => Promise<string | null>;
  /** Called once per 401 so the app can redirect to sign-in. */
  onUnauthorized?: () => void;
  baseUrl?: string;
}

export function createChatApi(options: ChatApiOptions): ChatApi {
  return withGeoCache(createHttpApi(options));
}

async function parseError(response: Response): Promise<ApiError> {
  let message = `Request failed with status ${response.status}`;
  try {
    const body = (await response.json()) as { error?: string };
    if (typeof body.error === "string" && body.error) message = body.error;
  } catch {
    // Non-JSON error body; keep the status message.
  }
  return new ApiError(response.status, message);
}

/**
 * Fetches a JSON endpoint with a 30s default timeout and a JSON content type for bodies.
 * Throws ApiError with the response's `error` message on non-2xx; resolves 204 to undefined.
 */
export async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    signal: init?.signal ?? AbortSignal.timeout(30_000),
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  if (!response.ok) throw await parseError(response);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

function createHttpApi({ getUserId, onUnauthorized, baseUrl = "/api" }: ChatApiOptions): ChatApi {
  let courseIndex: Promise<{ courses: CourseIndexEntry[] }> | undefined;
  let courseIndexLoadedAt: number | undefined;

  async function userHeader(): Promise<{ "X-Reodite-User": string }> {
    const userId = await getUserId();
    if (!userId) {
      onUnauthorized?.();
      throw new ApiError(401, "Not signed in");
    }
    return { "X-Reodite-User": userId };
  }

  function reportUnauthorized(error: unknown): void {
    if (error instanceof ApiError && error.status === 401) onUnauthorized?.();
  }

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const headers = { ...(await userHeader()), ...init?.headers };
    try {
      return await fetchJson<T>(`${baseUrl}${path}`, { ...init, headers });
    } catch (error) {
      reportUnauthorized(error);
      throw error;
    }
  }

  const publicRequest = <T>(path: string, init?: RequestInit): Promise<T> => fetchJson<T>(`${baseUrl}${path}`, init);

  async function chatStream(
    sessionId: string | null,
    messages: ChatMessage[],
    callbacks?: ChatCallbacks,
    signal?: AbortSignal,
  ): Promise<ChatResponse> {
    const response = await fetch(`${baseUrl}/chat`, {
      method: "POST",
      headers: { ...(await userHeader()), "Content-Type": "application/json" },
      body: JSON.stringify({ ...(sessionId ? { session_id: sessionId } : {}), messages }),
      signal,
    });
    if (!response.ok) {
      const error = await parseError(response);
      reportUnauthorized(error);
      throw error;
    }
    if (!response.body) throw new ApiError(500, "No response body");

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let result: ChatResponse | null = null;
    let issuedSessionId: string | null = null;
    const STALL_TIMEOUT_MS = 60_000;
    const MAX_LINE_BYTES = 1_048_576; // 1 MB

    try {
      for (;;) {
        let watchdog: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<never>((_, reject) => {
          watchdog = setTimeout(
            () => reject(new ApiError(504, "Stream stalled — no data received for 60s")),
            STALL_TIMEOUT_MS,
          );
        });
        const { done, value } = await Promise.race([reader.read(), timeout]).finally(() => clearTimeout(watchdog));
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        if (buffer.length > MAX_LINE_BYTES) throw new ApiError(500, "Stream line exceeded 1 MB limit");

        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const event = JSON.parse(line);
            if (event.type === "session" && typeof event.session_id === "string") {
              issuedSessionId = event.session_id;
              callbacks?.onSession?.(event.session_id);
            } else if (event.type === "text" && callbacks?.onDelta) {
              callbacks.onDelta(event.delta);
            } else if (event.type === "text_clear" && callbacks?.onTextClear) {
              callbacks.onTextClear();
            } else if (event.type === "thinking" && callbacks?.onThinking) {
              callbacks.onThinking(event.delta);
            } else if (event.type === "tool_start" && callbacks?.onToolStart) {
              callbacks.onToolStart(event.name, event.input);
            } else if (event.type === "tool_end" && callbacks?.onToolEnd) {
              callbacks.onToolEnd(event.name, event.result);
            } else if (event.type === "citations" && callbacks?.onCitations) {
              callbacks.onCitations(event.citations);
            } else if (event.type === "turn_start" && callbacks?.onTurnStart) {
              callbacks.onTurnStart();
            } else if (event.type === "done") {
              result = {
                session_id: typeof event.session_id === "string" ? event.session_id : (issuedSessionId ?? ""),
                message: event.message,
                tool_calls: event.tool_calls,
                citations: event.citations,
                warning: event.warning,
                follow_ups: event.follow_ups,
              };
              if (callbacks?.onCitations && event.citations) {
                callbacks.onCitations(event.citations);
              }
            } else if (event.type === "error") {
              throw new ApiError(500, event.message);
            }
          } catch (error) {
            if (error instanceof ApiError) throw error;
          }
        }
      }

      if (!result) throw new ApiError(500, "Stream ended without a done event");
      if (typeof result.session_id !== "string" || !result.session_id) {
        throw new ApiError(500, "Stream did not include a session ID");
      }
      return result;
    } finally {
      try {
        await reader.cancel();
      } catch {
        // Cancellation is best-effort after the stream settles.
      }
      reader.releaseLock();
    }
  }

  return {
    chat: chatStream,
    listSessions: async () => {
      const sessions: SessionSummary[] = [];
      let cursor: string | null = null;
      const seenCursors = new Set<string>();
      do {
        const params = new URLSearchParams({ limit: "100" });
        if (cursor) params.set("cursor", cursor);
        const page = await request<SessionPage>(`/sessions?${params}`);
        sessions.push(...page.sessions);
        if (page.next_cursor !== null && seenCursors.has(page.next_cursor)) {
          throw new ApiError(500, "Session pagination did not advance");
        }
        if (page.next_cursor !== null) seenCursors.add(page.next_cursor);
        cursor = page.next_cursor;
      } while (cursor !== null);
      return sessions;
    },
    getSession: (id) => request<ChatMessage[]>(`/sessions/${encodeURIComponent(id)}`),
    deleteSession: (id) => request<void>(`/sessions/${encodeURIComponent(id)}`, { method: "DELETE" }),
    renameSession: (id, title) =>
      request<void>(`/sessions/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ title }) }),
    getGeo: (name) => publicRequest<FeatureCollection>(`/geo/${name}`),
    getRoute: (from, to, signal) =>
      publicRequest<RouteResponse>(`/route?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, { signal }),
    getBuildingDetails: (code, signal) =>
      publicRequest<BuildingDetails>(`/building/${encodeURIComponent(code)}`, { signal }),
    getBuildingFavorites: () => request<{ codes: string[] }>("/building-favorites"),
    setBuildingFavorite: (code, saved) =>
      request<{ codes: string[] }>("/building-favorites", {
        method: "PUT",
        body: JSON.stringify({ code, saved }),
      }),
    getCourse: (code, session) => {
      const sp = new URLSearchParams();
      if (session) sp.set("session", session);
      const qs = sp.toString();
      return publicRequest<CourseDoc>(`/courses/${encodeURIComponent(code)}${qs ? `?${qs}` : ""}`);
    },
    searchCourses: (params) => {
      const sp = new URLSearchParams();
      if (params.q) sp.set("q", params.q);
      if (params.subject) sp.set("subject", params.subject);
      if (params.number) sp.set("number", params.number);
      if (params.level) sp.set("level", params.level);
      if (params.digit !== undefined) sp.set("digit", String(params.digit));
      if (params.session) sp.set("session", params.session);
      if (params.sort) sp.set("sort", params.sort);
      if (params.faculty) sp.set("faculty", params.faculty);
      return publicRequest<{ courses: CourseDoc[]; subject_total?: number; session?: string }>(
        `/courses?${sp.toString()}`,
      );
    },
    getCourseIndex: () => {
      if (courseIndexLoadedAt !== undefined && Date.now() - courseIndexLoadedAt >= 60 * 60 * 1000) {
        courseIndex = undefined;
        courseIndexLoadedAt = undefined;
      }
      courseIndex ??= publicRequest<{ courses: CourseIndexEntry[] }>("/course-index")
        .then((result) => {
          courseIndexLoadedAt = Date.now();
          return result;
        })
        .catch((error) => {
          courseIndex = undefined;
          throw error;
        });
      return courseIndex;
    },
    getPulseFeed: () => request<PulseFeed>("/pulse"),
    votePulse: (questionId, agree) =>
      request<PulseVoteResult>("/pulse/vote", {
        method: "POST",
        body: JSON.stringify({ question_id: questionId, agree }),
      }),
    getPulseHistory: () => request<PulseHistory>("/pulse/history"),
    getPlan: () => request<{ plan: unknown | null }>("/plan"),
    savePlan: (plan) => request<void>("/plan", { method: "PUT", body: JSON.stringify(plan) }),
    getSchedule: () => request<{ schedule: unknown | null }>("/schedule"),
    saveSchedule: (schedule) => request<void>("/schedule", { method: "PUT", body: JSON.stringify(schedule) }),
    getAccount: () => request<AccountDetails>("/account"),
    deleteAccount: () =>
      request<void>("/account", {
        method: "DELETE",
        body: JSON.stringify({ confirmation: "DELETE" }),
        signal: AbortSignal.timeout(180_000),
      }),
    getProfile: () => request<{ profile: StudentProfile | null }>("/profile"),
    saveProfile: (profile) => request<void>("/profile", { method: "PUT", body: JSON.stringify(profile) }),
  };
}

/** Memoizes `getGeo` per dataset; a failed fetch is evicted so it can be retried. */
function withGeoCache(api: ChatApi): ChatApi {
  const cache = new Map<GeoName, Promise<FeatureCollection>>();
  return {
    ...api,
    getGeo(name) {
      const hit = cache.get(name);
      if (hit) return hit;
      const pending = api.getGeo(name).catch((error) => {
        cache.delete(name);
        throw error;
      });
      cache.set(name, pending);
      return pending;
    },
  };
}
