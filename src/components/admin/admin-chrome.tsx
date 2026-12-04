import { BackButton, BackLink } from "@/src/components/ui/button";
import { Heading } from "@/src/components/ui/heading";
import type { ReactNode } from "react";

type AdminBackTarget = { label: string; href: string } | { label: string; onBack: () => void };

type AdminPageHeaderProps = {
  /** Names the destination, not the direction. */
  back: AdminBackTarget;
  title: string;
  description?: string;
  actions?: ReactNode;
};

/** Renders an admin route title row with its back control, supporting copy, and page actions. */
export function AdminPageHeader({ back, title, description, actions }: AdminPageHeaderProps) {
  return (
    <header className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        {"href" in back ? (
          <BackLink href={back.href} prefetch={false} label={back.label} />
        ) : (
          <BackButton label={back.label} onClick={back.onBack} />
        )}
        <Heading as="h1" size="title" className="min-w-0 flex-1 truncate">
          {title}
        </Heading>
        {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      {description ? (
        // Aligns with the title, past the 44px back control and its 12px gap.
        <p className="text-muted pl-[3.5rem] text-sm">{description}</p>
      ) : null}
    </header>
  );
}

type AdminEmptyStateProps = {
  title?: string;
  description: string;
  action?: ReactNode;
};

/** Explains an empty admin list and offers its starting action. */
export function AdminEmptyState({ title, description, action }: AdminEmptyStateProps) {
  return (
    <div className="neu-panel bg-surface flex min-h-40 flex-col items-start justify-center gap-2 rounded-2xl p-6">
      {title ? (
        <Heading as="h3" size="subsection">
          {title}
        </Heading>
      ) : null}
      <p className="text-muted max-w-prose text-sm">{description}</p>
      {action ? <div className="mt-1">{action}</div> : null}
    </div>
  );
}

type ConflictNoticeProps = {
  message: string;
  action: ReactNode;
};

/** Reports a stale server revision and keeps the caller's recovery action beside it. */
export function ConflictNotice({ message, action }: ConflictNoticeProps) {
  return (
    <div
      role="alert"
      className="border-error/30 bg-error-container/30 flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-sm"
    >
      <p className="min-w-0 flex-1 basis-64">{message}</p>
      {action}
    </div>
  );
}
