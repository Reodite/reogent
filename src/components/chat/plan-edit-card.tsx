"use client";

// The card for the assistant's proposed degree-plan changes. The assistant's turn ends on
// it. Nothing changes until the student presses Allow: the browser then applies the edits
// to the student's plan as it was at the press (the planner's own copy when it holds their
// server plan, else the saved one), saves it and updates the planner. Either button then
// sends a message saying what the student chose, so the assistant carries on. Once the
// conversation has moved past the card, it only shows what happened.
import { useAppAuth } from "@/src/components/auth/app-auth";
import { useChatAnswer, useChatReply } from "@/src/components/chat/chat-reply-context";
import {
  migratePersistedPlan,
  persistedSlice,
  usePlanner,
  type PersistedPlan,
} from "@/src/components/degree-planner/planner-store";
import { holdPlanSync, isPlanHydrated } from "@/src/components/degree-planner/use-plan-sync";
import { Icon } from "@/src/components/icons";
import { useApi } from "@/src/components/providers";
import { Button } from "@/src/components/ui/button";
import type { ToolCall } from "@/src/lib/api-types";
import { applyPlanEdits, areEditsApplied, describeEdit, type PlanEdit } from "@/src/lib/plan-edits";
import { useState } from "react";

interface Proposal {
  edits: PlanEdit[];
}

function isProposal(value: unknown): value is Proposal {
  return !!value && typeof value === "object" && Array.isArray((value as Proposal).edits);
}

// The assistant's turn pauses on the card; this message tells it what the student chose.
export const ALLOWED_REPLY = "I allowed the plan changes.";
export const DECLINED_REPLY = "I didn't allow the plan changes.";

type Phase = "pending" | "saving" | "applied" | "declined" | "failed" | "closed";

// Counts the plans Allow has put in the planner, so a press can tell that an earlier one
// finished after it and build on that plan.
let plannerWrites = 0;

/** How a card the conversation has moved past ended, from what the student wrote next. */
function answeredPhase(answer: string): Phase {
  const text = answer.trim();
  return text === ALLOWED_REPLY ? "applied" : text === DECLINED_REPLY ? "declined" : "closed";
}

export function PlanEditCard({ call }: { call: ToolCall }) {
  const api = useApi();
  const { user, isGuest, getUserId } = useAppAuth();
  const proposal = isProposal(call.result) ? call.result : null;
  const edits = proposal?.edits ?? [];
  const [phase, setPhase] = useState<Phase>("pending");
  const [error, setError] = useState<string | null>(null);
  const reply = useChatReply();
  // What the student wrote after the card's message; null while the card still waits.
  const answer = useChatAnswer();
  if (!proposal || !edits.length) return null;
  const shown = phase === "pending" && answer !== null ? answeredPhase(answer) : phase;
  const pressable = phase === "saving" || ((shown === "pending" || shown === "failed") && answer === null);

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
    try {
      // Sync is held until the save lands, so planner edits made meanwhile are dropped. Holds
      // run one at a time, so this one starts once an earlier press has saved.
      await holdPlanSync(async () => {
        const { plan } = await api.getPlan();
        const saved = plan ? migratePersistedPlan(plan) : null;
        // An earlier press put its plan in the planner since this one: build on that plan.
        const fromPlanner =
          local && plannerWrites !== writesAtPress && owned() ? persistedSlice(usePlanner.getState()) : local;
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
        usePlanner.setState({ ...fields, past: [], future: [] });
        plannerWrites++;
        return true;
      });
      setPhase("applied");
      reply?.(ALLOWED_REPLY);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save your plan. Try again.");
      setPhase("failed");
    }
  }

  function decline() {
    setPhase("declined");
    setError(null);
    reply?.(DECLINED_REPLY);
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
              : shown === "closed"
                ? "Plan not changed"
                : "Change your degree plan?"}
        </span>
      </div>
      <ul className="text-on-surface-variant flex list-disc flex-col gap-1 pl-5 text-sm">
        {edits.map((edit, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the list never reorders
          <li key={i}>{describeEdit(edit)}</li>
        ))}
      </ul>
      {error ? (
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
