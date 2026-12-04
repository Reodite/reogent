"use client";

import { Button } from "@/src/components/ui/button";
import { DialogActions, DialogHeader, DialogPanel, DialogRoot } from "@/src/components/ui/dialog";

type PulseConfirmDialogProps = {
  title: string;
  description: string;
  confirmLabel: string;
  error: string | null;
  pending: boolean;
  danger?: boolean;
  returnFocusFallback?: () => HTMLElement | null;
  onConfirm: () => void;
  onCancel: () => void;
};

/** Confirms a Pulse lifecycle action and keeps its failure recoverable in place. */
export function PulseConfirmDialog({
  title,
  description,
  confirmLabel,
  error,
  pending,
  danger = false,
  returnFocusFallback,
  onConfirm,
  onCancel,
}: PulseConfirmDialogProps) {
  return (
    <DialogRoot
      onDismiss={onCancel}
      dismissDisabled={pending}
      backdropLabel={`Cancel: ${title}`}
      returnFocusFallback={returnFocusFallback}
    >
      <DialogPanel aria-labelledby="pulse-confirm-title" aria-describedby="pulse-confirm-description">
        <DialogHeader
          title={title}
          titleId="pulse-confirm-title"
          description={<span id="pulse-confirm-description">{description}</span>}
        />
        {error ? (
          <p role="alert" className="text-error mt-4 text-sm">
            {error}
          </p>
        ) : null}
        <DialogActions>
          <Button data-dialog-initial-focus variant="ghost" onClick={onCancel} disabled={pending}>
            Cancel
          </Button>
          <Button variant={danger ? "danger" : "primary"} onClick={onConfirm} disabled={pending}>
            {pending ? "Working…" : confirmLabel}
          </Button>
        </DialogActions>
      </DialogPanel>
    </DialogRoot>
  );
}
