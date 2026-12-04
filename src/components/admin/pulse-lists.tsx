"use client";

import { Button } from "@/src/components/ui/button";
import { Heading } from "@/src/components/ui/heading";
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
    <section aria-labelledby="pulse-drafts-heading" className="flex min-w-0 flex-col gap-3">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Heading as="h2" size="section" id="pulse-drafts-heading">
            Shared drafts
          </Heading>
          <p className="text-muted mt-1 text-sm">Drafts are shared with every current administrator.</p>
        </div>
        <Button variant="primary" onClick={onCreate} disabled={pending}>
          New draft
        </Button>
      </header>
      {loading ? (
        <p role="status" className="text-muted py-6 text-sm">
          Loading Pulse drafts…
        </p>
      ) : null}
      {!loading && !error && drafts.length === 0 ? (
        <div className="neu-panel bg-surface flex min-h-40 flex-col items-start justify-center gap-3 rounded-2xl p-5">
          <Heading as="h3" size="subsection">
            No shared drafts yet
          </Heading>
          <p className="text-muted text-sm">Create a draft to prepare an ordered set of questions.</p>
          <Button variant="primary" onClick={onCreate} disabled={pending}>
            Create draft
          </Button>
        </div>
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
                    className="focus-visible:ring-primary/40 w-full rounded-lg text-left focus-visible:ring-2 focus-visible:ring-offset-2"
                  >
                    <span className="text-on-surface block truncate text-sm font-medium">
                      {draft.title || "Untitled draft"}
                    </span>
                    <span className="text-muted mt-1 block text-xs">
                      {draft.questions.length} {draft.questions.length === 1 ? "question" : "questions"} · Updated{" "}
                      {dateFormat.format(new Date(draft.updatedAt))}
                    </span>
                  </button>
                ) : (
                  <div>
                    <span className="text-on-surface block truncate text-sm font-medium">
                      {draft.title || "Untitled draft"}
                    </span>
                    <span className="text-muted mt-1 block text-xs">
                      {draft.questions.length} {draft.questions.length === 1 ? "question" : "questions"} · Updated{" "}
                      {dateFormat.format(new Date(draft.updatedAt))}
                      {draft.publishedRoundId ? ` · Round ${draft.publishedRoundId}` : ""}
                    </span>
                  </div>
                )}
              </div>
              <span className="bg-surface-container text-on-surface-variant inline-flex min-h-8 shrink-0 items-center rounded-full px-3 text-xs">
                {STATUS_LABEL[draft.status]} · r{draft.revision}
              </span>
              {draft.status === "draft" ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="compact"
                    aria-label={`Edit draft ${draft.title || draft.id}`}
                    onClick={() => onEdit(draft)}
                    disabled={pending}
                  >
                    Edit
                  </Button>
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
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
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
    <section aria-labelledby="pulse-rounds-heading" className="flex min-w-0 flex-col gap-3">
      <header>
        <Heading as="h2" size="section" id="pulse-rounds-heading">
          Published rounds
        </Heading>
        <p className="text-muted mt-1 text-sm">Active rounds appear together in the public feed.</p>
      </header>
      {loading ? (
        <p role="status" className="text-muted py-6 text-sm">
          Loading Pulse rounds…
        </p>
      ) : null}
      {!loading && !error && rounds.length === 0 ? (
        <div className="neu-panel bg-surface flex min-h-32 items-center rounded-2xl p-5">
          <p className="text-muted text-sm">No rounds have been published.</p>
        </div>
      ) : null}
      {!loading && !error && rounds.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {rounds.map((round) => (
            <li
              key={round.id}
              className="neu-panel bg-surface flex min-w-0 flex-col gap-3 rounded-2xl p-4 sm:flex-row sm:items-center"
            >
              <div className="min-w-0 flex-1">
                <p className="text-on-surface truncate text-sm font-medium">{round.title || "Untitled round"}</p>
                <p className="text-muted mt-1 text-xs">
                  Round {round.id} · Published {dateFormat.format(new Date(round.publishedAt))} · Revision{" "}
                  {round.revision}
                </p>
              </div>
              <span className="bg-surface-container text-on-surface-variant inline-flex min-h-8 shrink-0 items-center rounded-full px-3 text-xs">
                {STATUS_LABEL[round.status]}
              </span>
              <div className="flex flex-wrap gap-2">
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
