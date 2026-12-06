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
  // A reloaded chat shows the card as applied when the planner already has the changes.
  const alreadyApplied = usePlanner(
    (s) => edits.length > 0 && edits.every((e) => isEditApplied(s as unknown as EditablePlan, e)),
  );
  const [phase, setPhase] = useState<Phase>("pending");
  const [error, setError] = useState<string | null>(null);
  if (!proposal || !edits.length) return null;
  const shown: Phase = phase === "pending" && alreadyApplied ? "applied" : phase;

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
              : "Change your degree plan?"}
        </span>
      </div>
      <ul className="text-on-surface-variant flex list-disc flex-col gap-1 pl-5 text-sm">
        {edits.map((edit) => (
          <li key={describeEdit(edit)}>{describeEdit(edit)}</li>
        ))}
      </ul>
      {error ? (
        <p className="text-error flex items-center gap-1.5 text-xs" role="alert">
          <Icon name="alert" size={14} />
          {error}
        </p>
      ) : null}
      {shown === "pending" || shown === "saving" || shown === "failed" ? (
        <div className="flex gap-2">
          <Button variant="primary" size="compact" onClick={allow} disabled={shown === "saving"}>
            <Icon name="check" size={14} />
            {shown === "saving" ? "Saving…" : "Allow"}
          </Button>
          <Button variant="ghost" size="compact" onClick={() => setPhase("declined")} disabled={shown === "saving"}>
            Don't allow
          </Button>
        </div>
      ) : null}
    </div>
  );
}
