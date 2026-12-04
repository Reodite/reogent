"use client";

import { Button } from "@/src/components/ui/button";
import { Heading } from "@/src/components/ui/heading";
import { InfoChip } from "@/src/components/ui/info-chip";
import { SkeletonList } from "@/src/components/ui/skeleton";
import { AdminEmptyState } from "./admin-chrome";
import type { PulseDraft, PulseRoundRecord } from "./pulse-types";

const STATUS_LABEL = {
  draft: "Draft",
  published: "Published",
  active: "Active",
  locked: "Locked",
  unpublished: "Unpublished",
} as const;

const dateFormat = new Intl.DateTimeFormat("en-CA", { dateStyle: "medium", timeStyle: "short" });

type PulseDraftListProps = {
  drafts: PulseDraft[];
  loading: boolean;
  error: string | null;
  pending: boolean;
  onCreate: () => void;
  onEdit: (draft: PulseDraft) => void;
  onReview: (draft: PulseDraft) => void;
  onDelete: (draft: PulseDraft) => void;
};

/** Lists shared Pulse drafts and published draft records. */
export function PulseDraftList({
  drafts,
  loading,
  error,
  pending,
  onCreate,
  onEdit,
  onReview,
  onDelete,
}: PulseDraftListProps) {
  return (
    <section aria-labelledby="pulse-drafts-heading" className="flex min-w-0 flex-col gap-4">
      <header className="flex flex-col gap-1">
        <Heading as="h2" size="section" id="pulse-drafts-heading">
          Shared drafts
        </Heading>
        <p className="text-muted text-sm">Every current administrator shares these drafts.</p>
      </header>
      {loading ? <SkeletonList label="Loading Pulse drafts" rows={2} padding="none" /> : null}
      {!loading && !error && drafts.length === 0 ? (
        <AdminEmptyState
          title="No shared drafts yet"
          description="Create a draft to prepare an ordered set of questions."
          action={
            <Button variant="primary" onClick={onCreate} disabled={pending}>
              Create draft
            </Button>
          }
        />
      ) : null}
      {!loading && !error && drafts.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {drafts.map((draft) => (
            <li
              key={draft.id}
              className="neu-panel bg-surface flex min-w-0 flex-col gap-3 rounded-2xl p-4 sm:flex-row sm:items-center"
            >
              <div className="min-w-0 flex-1">
                {draft.status === "draft" ? (
                  <button
                    type="button"
                    onClick={() => onEdit(draft)}
                    disabled={pending}
                    aria-label={`Edit draft ${draft.title || draft.id}`}
                    className="focus-visible:ring-primary/40 enabled:hover:bg-surface-container-low enabled:active:bg-surface-container w-full rounded-lg p-1 text-left focus-visible:ring-2 focus-visible:ring-offset-2"
                  >
                    <span className="text-on-surface block text-sm font-medium break-words">
                      {draft.title || "Untitled draft"}
                    </span>
                    <span className="text-muted mt-1 block text-xs break-words">{metaLine(draft)}</span>
                  </button>
                ) : (
                  <div className="p-1">
                    <span className="text-on-surface block text-sm font-medium break-words">
                      {draft.title || "Untitled draft"}
                    </span>
                    <span className="text-muted mt-1 block text-xs break-words">{metaLine(draft)}</span>
                  </div>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
                <InfoChip>{STATUS_LABEL[draft.status]}</InfoChip>
                {draft.status === "draft" ? (
                  <>
                    <Button
                      size="compact"
                      variant="primary"
                      aria-label={`Review and publish ${draft.title || draft.id}`}
                      onClick={() => onReview(draft)}
                      disabled={pending}
                    >
                      Review &amp; publish
                    </Button>
                    <Button
                      size="compact"
                      variant="danger"
                      aria-label={`Delete draft ${draft.title || draft.id}`}
                      onClick={() => onDelete(draft)}
                      disabled={pending}
                    >
                      Delete
                    </Button>
                  </>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function metaLine(draft: PulseDraft): string {
  const count = draft.questions.length;
  const parts = [
    `${count} ${count === 1 ? "question" : "questions"}`,
    `Updated ${dateFormat.format(new Date(draft.updatedAt))}`,
  ];
  if (draft.publishedRoundId) parts.push(`Round ${draft.publishedRoundId}`);
  return parts.join(" · ");
}

type PulseRoundListProps = {
  rounds: PulseRoundRecord[];
  loading: boolean;
  error: string | null;
  pending: boolean;
  onUnpublish: (round: PulseRoundRecord) => void;
  onRepublish: (round: PulseRoundRecord) => void;
  onDelete: (round: PulseRoundRecord) => void;
};

/** Lists public round records with revision-aware lifecycle actions. */
export function PulseRoundList({
  rounds,
  loading,
  error,
  pending,
  onUnpublish,
  onRepublish,
  onDelete,
}: PulseRoundListProps) {
  return (
    <section aria-labelledby="pulse-rounds-heading" className="flex min-w-0 flex-col gap-4">
      <header className="flex flex-col gap-1">
        <Heading as="h2" size="section" id="pulse-rounds-heading">
          Published rounds
        </Heading>
        <p className="text-muted text-sm">Active rounds appear together in the public feed.</p>
      </header>
      {loading ? <SkeletonList label="Loading Pulse rounds" rows={2} padding="none" /> : null}
      {!loading && !error && rounds.length === 0 ? (
        <AdminEmptyState description="No rounds have been published." />
      ) : null}
      {!loading && !error && rounds.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {rounds.map((round) => (
            <li
              key={round.id}
              className="neu-panel bg-surface flex min-w-0 flex-col gap-3 rounded-2xl p-4 sm:flex-row sm:items-center"
            >
              <div className="min-w-0 flex-1 p-1">
                <p className="text-on-surface text-sm font-medium break-words">{round.title || "Untitled round"}</p>
                <p className="text-muted mt-1 text-xs break-words">
                  {`Round ${round.id} · Published ${dateFormat.format(new Date(round.publishedAt))} · Revision ${round.revision}`}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
                <InfoChip>{STATUS_LABEL[round.status]}</InfoChip>
                {round.status === "unpublished" ? (
                  <>
                    <Button
                      size="compact"
                      variant="primary"
                      aria-label={`Republish round ${round.id}`}
                      onClick={() => onRepublish(round)}
                      disabled={pending}
                    >
                      Republish
                    </Button>
                    <Button
                      size="compact"
                      variant="danger"
                      aria-label={`Delete round ${round.id}`}
                      onClick={() => onDelete(round)}
                      disabled={pending}
                    >
                      Delete
                    </Button>
                  </>
                ) : (
                  <Button
                    size="compact"
                    aria-label={`Unpublish round ${round.id}`}
                    onClick={() => onUnpublish(round)}
                    disabled={pending}
                  >
                    Unpublish
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
