"use client";

// The card for the assistant's proposed degree-plan changes. Nothing changes until the
// student presses Allow: the browser then reads the saved plan, applies the edits, saves
// it and updates the planner.
import { useAppAuth } from "@/src/components/auth/app-auth";
import { migratePersistedPlan, usePlanner } from "@/src/components/degree-planner/planner-store";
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

type Phase = "pending" | "saving" | "applied" | "declined" | "failed";

export function PlanEditCard({ call }: { call: ToolCall }) {
  const api = useApi();
  const { user, isGuest } = useAppAuth();
  const proposal = isProposal(call.result) ? call.result : null;
  const edits = proposal?.edits ?? [];
  const [phase, setPhase] = useState<Phase>("pending");
  const [error, setError] = useState<string | null>(null);
  if (!proposal || !edits.length) return null;

  async function allow() {
    if (!user || isGuest) {
      setError("Sign in to save changes to your plan.");
      setPhase("failed");
      return;
    }
    setPhase("saving");
    setError(null);
    try {
      const { plan } = await api.getPlan();
      const base = migratePersistedPlan(plan ?? usePlanner.getState());
      // Pressing Allow again on a reloaded chat leaves a plan that already has the changes alone.
      if (edits.every((e) => isEditApplied(base as unknown as EditablePlan, e))) {
        setPhase("applied");
        return;
      }
      const next = applyPlanEdits(base, edits);
      if ("error" in next) throw new Error(next.error);
      await api.savePlan(next.plan);
      if (usePlanner.getState().ownerId === user.userId) {
        const { schemaVersion: _, ...fields } = next.plan;
        usePlanner.setState({ ...fields, past: [], future: [] });
      }
      setPhase("applied");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save your plan. Try again.");
      setPhase("failed");
    }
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
          <Button variant="ghost" size="compact" onClick={() => setPhase("declined")} disabled={phase === "saving"}>
            Don't allow
          </Button>
        </div>
      ) : null}
    </div>
  );
}
