"use client";

// Syncs the planner store with the account's server-side plan. Signed-in
// users get their plan back on any device; guests stay localStorage-only.
//
// The server wins on the first mount per auth session. A missing server plan
// adopts only the account's cache or an explicitly owned guest plan. The auth
// provider clears foreign plans before publishing identity changes.
// Changes debounce and flush on pane unmount while ownership still matches.
// Saves use last-write-wins without cross-device conflict merging.
import { useAppAuth } from "@/src/components/auth/app-auth";
import { useApi } from "@/src/components/providers";
import { useEffect } from "react";
import { migratePersistedPlan, persistedSlice, usePlanner, type PersistedPlan } from "./planner-store";

const SAVE_DEBOUNCE_MS = 1000;

// The API instance belongs to one auth session. Pane remounts keep local
// edits; signing back in hydrates again even for the same account.
let hydratedApi: ReturnType<typeof useApi> | null = null;

export function samePersistedSlice(a: PersistedPlan, b: PersistedPlan): boolean {
  // The store replaces fields immutably, so reference equality per field is an
  // exact change signal — no deep compare needed.
  return (Object.keys(a) as (keyof PersistedPlan)[]).every((k) => a[k] === b[k]);
}

/** True when the payload looks like a plan this store version can apply. */
function isApplicablePlan(plan: unknown): plan is Partial<PersistedPlan> {
  return !!plan && typeof plan === "object" && Array.isArray((plan as { years?: unknown }).years);
}

/** Whether the planner holds the server's plan for this auth session, not only a local copy. */
export function isPlanHydrated(api: ReturnType<typeof useApi>): boolean {
  return hydratedApi === api;
}

// While the assistant's plan change saves, planner edits are not saved: the assistant's plan
// replaces them when its save lands. If nothing gets saved, the edits are saved as usual.
// Holds run one after another, so each builds on the plan the one before it put in the planner.
let holds = 0;
// Counts holds ever started, so a server read that overlapped one can tell.
let holdGeneration = 0;
let holdChain: Promise<unknown> = Promise.resolve();
// The accounts whose planner edits weren't saved because sync was held, one entry per account
// so that switching accounts during a hold neither loses one account's held edits nor saves
// them into another. Kept here, not in a pane, so the edits are still saved when the pane
// closed during the hold.
const heldChangeOwners = new Set<string>();
const holdListeners = new Set<(event: "start" | "release") => void>();

/**
 * Runs `save` with plan sync held, after any earlier hold has finished. `save` resolves to the
 * account whose plan it saved and put in the planner, or null when it put none there; that
 * account's planner edits made before then are dropped. Edits that the planner still holds
 * unsaved are saved once the last hold ends. Resolves to what `save` resolved to.
 */
export async function holdPlanSync(save: () => Promise<string | null>): Promise<string | null> {
  holds++;
  holdGeneration++;
  for (const listener of holdListeners) listener("start");
  const run = holdChain.then(async () => {
    const wrote = await save();
    // The plan just put in the planner replaced the held edits of the account it was written
    // for, and nobody else's: the planner may belong to another account by now.
    if (wrote) heldChangeOwners.delete(wrote);
    return wrote;
  });
  holdChain = run.catch(() => {});
  try {
    return await run;
  } finally {
    holds--;
    if (holds === 0) for (const listener of holdListeners) listener("release");
  }
}

export function usePlanSync(): void {
  const api = useApi();
  const { user, isGuest } = useAppAuth();
  const userId = !isGuest && user ? user.userId : null;

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    let unsubscribe: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pending: PersistedPlan | null = null;

    const flush = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (!pending || usePlanner.getState().ownerId !== userId) {
        pending = null;
        return;
      }
      const plan = pending;
      pending = null;
      api.savePlan(plan).catch(() => {
        // Transient failure — the next change (or next mount's adoption pass)
        // sends the full slice again.
      });
    };

    (async () => {
      if (hydratedApi !== api) {
        try {
          for (;;) {
            if (holds > 0) await holdChain;
            if (cancelled) return;
            const generation = holdGeneration;
            const { plan } = await api.getPlan();
            if (cancelled || usePlanner.getState().ownerId !== userId) return;
            // A plan change saved while the request was out may be newer than its answer: ask again.
            if (holds > 0 || generation !== holdGeneration) continue;
            hydratedApi = api;
            if (isApplicablePlan(plan)) {
              // Server wins: migrate legacy term names before applying the plan,
              // then start with fresh undo history.
              const { schemaVersion: _, ...migrated } = migratePersistedPlan(plan);
              usePlanner.setState({ ...migrated, ownerId: userId, past: [], future: [], flashBlockId: null });
            } else {
              // The auth boundary has already claimed or cleared the local cache.
              api.savePlan(persistedSlice(usePlanner.getState())).catch(() => {});
            }
            break;
          }
        } catch {
          // Server unreachable — keep local; saves retry on later changes.
        }
      }
      if (cancelled || usePlanner.getState().ownerId !== userId) return;
      const schedule = (plan: PersistedPlan) => {
        pending = plan;
        if (timer) clearTimeout(timer);
        timer = setTimeout(flush, SAVE_DEBOUNCE_MS);
      };
      const drop = () => {
        if (timer) clearTimeout(timer);
        timer = null;
        if (pending) heldChangeOwners.add(userId);
        pending = null;
      };
      // Saves edits held back while the pane was closed or the planner was held.
      const saveHeld = () => {
        // Only this account's held edits, and only into its own planner: another account's
        // stay held until that account's sync runs again.
        if (!heldChangeOwners.has(userId) || usePlanner.getState().ownerId !== userId) return;
        heldChangeOwners.delete(userId);
        schedule(persistedSlice(usePlanner.getState()));
      };
      const onHold = (event: "start" | "release") => {
        if (event === "start") drop();
        else saveHeld();
      };
      holdListeners.add(onHold);
      if (holds === 0) saveHeld();
      const unsubscribeStore = usePlanner.subscribe((state, prev) => {
        if (state.ownerId !== userId || prev.ownerId !== userId) return;
        const next = persistedSlice(state);
        if (samePersistedSlice(next, persistedSlice(prev))) return;
        if (holds > 0) {
          heldChangeOwners.add(userId);
          return;
        }
        schedule(next);
      });
      unsubscribe = () => {
        holdListeners.delete(onHold);
        unsubscribeStore();
      };
    })();

    return () => {
      cancelled = true;
      unsubscribe?.();
      flush(); // an edit made just before switching tools still lands
    };
  }, [api, userId]);
}
