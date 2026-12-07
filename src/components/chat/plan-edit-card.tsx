"use client";

// The card for the assistant's proposed degree-plan changes. The assistant's turn ends on
// it. Nothing changes until the student presses Allow: the browser then applies the edits
// to the student's plan as it was at the press (the planner's own copy when it holds their
// server plan, else the saved one), saves it and updates the planner. Either button then
// sends a message saying what the student chose, so the assistant carries on. Once the
// conversation has moved past the card, it only shows what happened: what its own press did
// when this tab saw it, else whether the student's plan now has the changes. The reply text
// alone never settles a card, since a message may hold several cards and the student may
// type the same words.
import { useAppAuth } from "@/src/components/auth/app-auth";
import { useChatAnswer, useChatPlanCards, useChatReply } from "@/src/components/chat/chat-reply-context";
import {
  migratePersistedPlan,
  persistedSlice,
  usePlanner,
  type PersistedPlan,
} from "@/src/components/degree-planner/planner-store";
import { holdPlanSync, isPlanHydrated, samePersistedSlice } from "@/src/components/degree-planner/use-plan-sync";
import { Icon } from "@/src/components/icons";
import { useApi } from "@/src/components/providers";
import { Button } from "@/src/components/ui/button";
import type { ToolCall } from "@/src/lib/api-types";
import {
  applyPlanEdits,
  areEditsApplied,
  describeEdit,
  MAX_PLAN_EDITS,
  type EditablePlan,
  type PlanEdit,
} from "@/src/lib/plan-edits";
import { useEffect, useState } from "react";

interface Proposal {
  edits: PlanEdit[];
}

function isProposal(value: unknown): value is Proposal {
  return !!value && typeof value === "object" && Array.isArray((value as Proposal).edits);
}

// The assistant's turn pauses on the card; this message tells it what the student chose.
export const ALLOWED_REPLY = "I allowed the plan changes.";
export const DECLINED_REPLY = "I didn't allow the plan changes.";

/** The reply for a press. When the message holds several cards it names this card's changes. */
export function planReply(allowed: boolean, edits: PlanEdit[], named: boolean): string {
  if (!named) return allowed ? ALLOWED_REPLY : DECLINED_REPLY;
  const changes = edits.map(describeEdit).join("; ");
  return `${allowed ? "I allowed" : "I didn't allow"} the plan changes: ${changes}.`;
}

export const DISCARDED_NOTE = "Planner changes made while saving were discarded.";

// "settled": the conversation moved past a card whose press this tab didn't see, and the
// student's plan doesn't have its changes; the card then claims neither outcome.
type Phase = "pending" | "saving" | "applied" | "declined" | "failed" | "settled";

interface Outcome {
  phase: "applied" | "declined";
  discarded: boolean;
}

// What each press did, by account and card, so a card that remounts in this tab still shows
// it. Nothing is stored anywhere else: after a reload the card checks the plan instead.
const outcomes = new Map<string, Outcome>();

type Api = ReturnType<typeof useApi>;

// The saved-plan read in flight, shared by the settled cards that mount together (say, on a
// reload); a card mounted later reads again, so it never sees an older plan.
const savedPlanReads = new WeakMap<Api, Promise<EditablePlan | null>>();

function readSavedPlan(api: Api): Promise<EditablePlan | null> {
  let read = savedPlanReads.get(api);
  if (!read) {
    read = api.getPlan().then(({ plan }) => (plan ? migratePersistedPlan(plan) : null));
    const done = () => savedPlanReads.delete(api);
    read.then(done, done);
    savedPlanReads.set(api, read);
  }
  return read;
}

/**
 * Whether the student's plan has the edits: the planner's copy when it holds their server
 * plan, else the saved one. Undefined while unknown or when `enabled` is false.
 */
function useEditsInPlan(edits: PlanEdit[], enabled: boolean): boolean | undefined {
  const api = useApi();
  const { user, isGuest } = useAppAuth();
  const userId = user && !isGuest ? user.userId : null;
  const ownerId = usePlanner((s) => s.ownerId);
  const years = usePlanner((s) => s.years);
  const faculty = usePlanner((s) => s.faculty);
  const major = usePlanner((s) => s.major);
  const minor = usePlanner((s) => s.minor);
  const fromPlanner = !!userId && ownerId === userId && isPlanHydrated(api);
  const [saved, setSaved] = useState<{ plan: EditablePlan | null } | null>(null);
  useEffect(() => {
    if (!enabled || !userId || fromPlanner) return;
    let live = true;
    readSavedPlan(api).then(
      (plan) => live && setSaved({ plan }),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [api, enabled, userId, fromPlanner]);
  if (!enabled || !userId) return undefined;
  if (fromPlanner) return areEditsApplied({ years, faculty, major, minor }, edits);
  return saved ? !!saved.plan && areEditsApplied(saved.plan, edits) : undefined;
}

// Counts the plans Allow has put in the planner, so a press can tell that an earlier one
// finished after it and build on that plan.
let plannerWrites = 0;

export function PlanEditCard({ call, callKey }: { call: ToolCall; callKey?: string }) {
  const api = useApi();
  const { user, isGuest, getUserId } = useAppAuth();
  const proposal = isProposal(call.result) ? call.result : null;
  // The server refuses longer proposals; a card never shows or writes more than that.
  const edits = (proposal?.edits ?? []).slice(0, MAX_PLAN_EDITS);
  // This card's own record, kept apart from any other card in the same message.
  const outcomeKey = callKey && user && !isGuest ? `${user.userId}:${callKey}` : null;
  const recorded = outcomeKey ? outcomes.get(outcomeKey) : undefined;
  const [phase, setPhase] = useState<Phase>(recorded?.phase ?? "pending");
  const [discarded, setDiscarded] = useState(recorded?.discarded ?? false);
  const [error, setError] = useState<string | null>(null);
  const reply = useChatReply();
  const named = useChatPlanCards() > 1;
  // What the student wrote after the card's message; null while the card still waits.
  const answer = useChatAnswer();
  // The conversation moved past a card this tab saw no press on.
  const unknown = answer !== null && (phase === "pending" || phase === "failed");
  const inPlan = useEditsInPlan(edits, unknown);
  if (!proposal || !edits.length) return null;
  const shown: Phase = unknown ? (inPlan ? "applied" : "settled") : phase;
  const pressable = phase === "saving" || ((phase === "pending" || phase === "failed") && answer === null);

  function record(outcome: Outcome) {
    if (outcomeKey) outcomes.set(outcomeKey, outcome);
    setPhase(outcome.phase);
    setDiscarded(outcome.discarded);
  }

  async function allow() {
    if (!user || isGuest) {
      setError("Sign in to save changes to your plan.");
      setPhase("failed");
      return;
    }
    setPhase("saving");
    setError(null);
    const userId = user.userId;
    const owned = () => usePlanner.getState().ownerId === userId;
    // The planner as it is when Allow is pressed, when it holds the student's server plan:
    // it is the newest copy and may hold a change still waiting for its debounced save.
    // Edits made after the press are left out.
    const local = owned() && isPlanHydrated(api) ? persistedSlice(usePlanner.getState()) : null;
    const writesAtPress = plannerWrites;
    // Whether the student changed the planner after the plan this press builds on was taken:
    // those changes are replaced when the allowed plan lands, and the card says so.
    let changedSinceBase = false;
    let writing = false;
    const stopWatching = usePlanner.subscribe((state, prev) => {
      if (writing || state.ownerId !== userId || prev.ownerId !== userId) return;
      if (!samePersistedSlice(persistedSlice(state), persistedSlice(prev))) changedSinceBase = true;
    });
    let dropped = false;
    try {
      // Sync is held until the save lands, so planner edits made meanwhile are dropped. Holds
      // run one at a time, so this one starts once an earlier press has saved.
      await holdPlanSync(async () => {
        const { plan } = await api.getPlan();
        const saved = plan ? migratePersistedPlan(plan) : null;
        // An earlier press put its plan in the planner since this one: build on that plan.
        const rebased = !!local && plannerWrites !== writesAtPress && owned();
        const fromPlanner = rebased ? persistedSlice(usePlanner.getState()) : local;
        if (rebased) changedSinceBase = false;
        let next: PersistedPlan;
        if (saved && areEditsApplied(saved, edits)) {
          // Already saved, by an earlier press: save nothing. A planner that lacks the changes
          // gets the saved plan, so its next save doesn't undo them.
          if (!owned() || (fromPlanner && areEditsApplied(fromPlanner, edits))) return false;
          next = saved;
        } else {
          // Otherwise edit the saved plan, or an empty one, which is what the server checked
          // the edits against.
          const base = fromPlanner ?? saved ?? migratePersistedPlan(null);
          const out = areEditsApplied(base, edits) ? { plan: base } : applyPlanEdits(base, edits);
          if ("error" in out) throw new Error(out.error);
          next = out.plan;
          // The account may have changed while the plan loaded.
          if ((await getUserId()) !== userId || (local && !owned()))
            throw new Error("You signed in as someone else. Your plan wasn't changed.");
          await api.savePlan(next);
          // The planner gets the plan too, so its next save keeps the changes.
          if (!owned()) return false;
        }
        const { schemaVersion: _, ...fields } = next;
        // Planner edits made since the base was taken are replaced here, as asked for.
        dropped = changedSinceBase;
        writing = true;
        try {
          usePlanner.setState({ ...fields, past: [], future: [] });
        } finally {
          writing = false;
        }
        plannerWrites++;
        return true;
      });
      record({ phase: "applied", discarded: dropped });
      reply?.(planReply(true, edits, named));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save your plan. Try again.");
      setPhase("failed");
    } finally {
      stopWatching();
    }
  }

  function decline() {
    record({ phase: "declined", discarded: false });
    setError(null);
    reply?.(planReply(false, edits, named));
  }

  return (
    <div className="bg-surface-container-low flex flex-col gap-3 rounded-lg p-3" data-plan-edit={shown}>
      <div className="flex items-center gap-2">
        <span className="bg-secondary-container text-on-secondary-container flex size-9 shrink-0 items-center justify-center rounded-lg">
          <Icon name="mortarboard" size={18} />
        </span>
        <span className="text-on-surface text-base leading-6 font-medium">
          {shown === "applied"
            ? "Plan updated"
            : shown === "declined"
              ? "Changes declined"
              : shown === "settled"
                ? "Plan changes proposed"
                : "Change your degree plan?"}
        </span>
      </div>
      <ul className="text-on-surface-variant flex list-disc flex-col gap-1 pl-5 text-sm">
        {edits.map((edit, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the list never reorders
          <li key={i}>{describeEdit(edit)}</li>
        ))}
      </ul>
      {shown === "applied" && discarded ? (
        <p className="text-on-surface-variant flex items-center gap-1.5 text-xs" role="status">
          <Icon name="alert" size={14} />
          {DISCARDED_NOTE}
        </p>
      ) : null}
      {error && !unknown ? (
        <p className="text-error flex items-center gap-1.5 text-xs" role="alert">
          <Icon name="alert" size={14} />
          {error}
        </p>
      ) : null}
      {pressable ? (
        <div className="flex gap-2">
          <Button variant="primary" size="compact" onClick={allow} disabled={phase === "saving"}>
            <Icon name="check" size={14} />
            {phase === "saving" ? "Saving…" : "Allow"}
          </Button>
          <Button variant="ghost" size="compact" onClick={decline} disabled={phase === "saving"}>
            Don't allow
          </Button>
        </div>
      ) : null}
    </div>
  );
}
