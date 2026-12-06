"use client";

// The card for the assistant's proposed degree-plan changes. The assistant's turn ends on
// it. Nothing changes until the student presses Allow: the browser then applies the edits
// to the student's plan as it was at the press (the planner's own copy when it belongs to
// them, else the saved one), saves it and updates the planner. Either button then sends a
// message saying what the student chose, so the assistant carries on.
import { useAppAuth } from "@/src/components/auth/app-auth";
import { useChatReply } from "@/src/components/chat/chat-reply-context";
import { migratePersistedPlan, persistedSlice, usePlanner } from "@/src/components/degree-planner/planner-store";
import { holdPlanSync } from "@/src/components/degree-planner/use-plan-sync";
import { Icon } from "@/src/components/icons";
import { useApi } from "@/src/components/providers";
import { Button } from "@/src/components/ui/button";
import type { ToolCall } from "@/src/lib/api-types";
import { applyPlanEdits, describeEdit, isEditApplied, type EditablePlan, type PlanEdit } from "@/src/lib/plan-edits";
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

type Phase = "pending" | "saving" | "applied" | "declined" | "failed";

export function PlanEditCard({ call }: { call: ToolCall }) {
  const api = useApi();
  const { user, isGuest } = useAppAuth();
  const proposal = isProposal(call.result) ? call.result : null;
  const edits = proposal?.edits ?? [];
  const [phase, setPhase] = useState<Phase>("pending");
  const [error, setError] = useState<string | null>(null);
  const reply = useChatReply();
  if (!proposal || !edits.length) return null;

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
    // The planner as it is when Allow is pressed. It is the newest copy when it is the
    // student's: it may hold a change still waiting for its debounced save.
    const local = owned() ? persistedSlice(usePlanner.getState()) : null;
    const applied = (p: unknown) => edits.every((e) => isEditApplied(p as EditablePlan, e));
    try {
      // Sync is held until the save lands, so planner edits made meanwhile are dropped.
      await holdPlanSync(async () => {
        const { plan } = await api.getPlan();
        const saved = plan ? migratePersistedPlan(plan) : null;
        // Pressing Allow again on a reloaded chat leaves a plan that already has the changes alone.
        if (saved && applied(saved)) return false;
        // Otherwise edit the saved plan, or an empty one, which is what the server checked
        // the edits against.
        const base = local ?? saved ?? migratePersistedPlan(null);
        const next = applied(base) ? { plan: base } : applyPlanEdits(base, edits);
        if ("error" in next) throw new Error(next.error);
        await api.savePlan(next.plan);
        if (!local || !owned()) return false;
        const { schemaVersion: _, ...fields } = next.plan;
        usePlanner.setState({ ...fields, past: [], future: [] });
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
    <div className="bg-surface-container-low flex flex-col gap-3 rounded-lg p-3" data-plan-edit={phase}>
      <div className="flex items-center gap-2">
        <span className="bg-secondary-container text-on-secondary-container flex size-9 shrink-0 items-center justify-center rounded-lg">
          <Icon name="mortarboard" size={18} />
        </span>
        <span className="text-on-surface text-base leading-6 font-medium">
          {phase === "applied"
            ? "Plan updated"
            : phase === "declined"
              ? "Changes declined"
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
      {phase === "pending" || phase === "saving" || phase === "failed" ? (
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
