"use client";

import { Button } from "@/src/components/ui/button";
import { DialogActions, DialogHeader, DialogPanel, DialogRoot } from "@/src/components/ui/dialog";
import { RetryAlert } from "@/src/components/ui/feedback";
import { useId, type ReactNode } from "react";

type AdminConfirmDialogProps = {
  title: string;
  description: ReactNode;
  confirmLabel: string;
  error: string | null;
  pending: boolean;
  danger?: boolean;
  returnFocusFallback?: () => HTMLElement | null;
  onConfirm: () => void;
  onCancel: () => void;
};

/** Confirms an admin action and keeps a failed attempt recoverable in place. */
export function AdminConfirmDialog({
  title,
  description,
  confirmLabel,
  error,
  pending,
  danger = false,
  returnFocusFallback,
  onConfirm,
  onCancel,
}: AdminConfirmDialogProps) {
  const titleId = useId();
  const descriptionId = useId();

  return (
    <DialogRoot
      onDismiss={onCancel}
      dismissDisabled={pending}
      backdropLabel={`Cancel: ${title}`}
      returnFocusFallback={returnFocusFallback}
    >
      <DialogPanel aria-labelledby={titleId} aria-describedby={descriptionId}>
        <DialogHeader title={title} titleId={titleId} description={<span id={descriptionId}>{description}</span>} />
        {error ? (
          <RetryAlert variant="soft" className="mt-4">
            {error}
          </RetryAlert>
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
