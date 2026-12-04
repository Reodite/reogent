"use client";

import { Button } from "@/src/components/ui/button";
import { DialogActions, DialogHeader, DialogPanel, DialogRoot } from "@/src/components/ui/dialog";
import { RetryAlert } from "@/src/components/ui/feedback";
import type { PulseDraft, PulseFields } from "./pulse-types";

type PulsePublishDialogProps = {
  draft: PulseDraft;
  fields: PulseFields;
  activeRoundCount: number;
  pending: boolean;
  error: string | null;
  returnFocusFallback?: () => HTMLElement | null;
  onConfirm: () => void;
  onCancel: () => void;
};

/** Reviews the exact saved draft revision before final publication confirmation. */
export function PulsePublishDialog({
  draft,
  fields,
  activeRoundCount,
  pending,
  error,
  returnFocusFallback,
  onConfirm,
  onCancel,
}: PulsePublishDialogProps) {
  return (
    <DialogRoot
      onDismiss={onCancel}
      dismissDisabled={pending}
      backdropLabel="Cancel Pulse publication review"
      returnFocusFallback={returnFocusFallback}
    >
      <DialogPanel aria-labelledby="pulse-publish-title" aria-describedby="pulse-publish-description">
        <DialogHeader
          title="Review Pulse round"
          titleId="pulse-publish-title"
          description={
            <span id="pulse-publish-description">
              {activeRoundCount === 0
                ? "Publishing will create the first active round."
                : `Publishing adds another active round. ${activeRoundCount} existing ${activeRoundCount === 1 ? "round stays" : "rounds stay"} active.`}
            </span>
          }
        />
        <div className="mt-5 flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <p className="text-muted text-xs">Title</p>
            <p className="text-on-surface text-sm font-medium break-words">{fields.title || "Untitled round"}</p>
          </div>
          <div className="flex flex-col gap-1">
            <p className="text-muted text-xs">Questions in order</p>
            <ol aria-label="Reviewed question order" className="list-decimal space-y-2 pl-6 text-sm">
              {fields.questions.map((question) => (
                <li key={`${draft.id}:${question}`} className="text-on-surface break-words">
                  {question}
                </li>
              ))}
            </ol>
          </div>
          <p className="text-muted text-xs">Reviewed draft revision {draft.revision}.</p>
          {error ? <RetryAlert variant="soft">{error}</RetryAlert> : null}
        </div>
        <DialogActions>
          <Button data-dialog-initial-focus variant="ghost" onClick={onCancel} disabled={pending}>
            Cancel
          </Button>
          <Button variant="primary" onClick={onConfirm} disabled={pending}>
            {pending ? "Publishing…" : "Confirm publication"}
          </Button>
        </DialogActions>
      </DialogPanel>
    </DialogRoot>
  );
}
