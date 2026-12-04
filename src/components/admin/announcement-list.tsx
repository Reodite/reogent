"use client";

import { Button } from "@/src/components/ui/button";
import { RetryAlert } from "@/src/components/ui/feedback";
import { Field, SelectInput } from "@/src/components/ui/form-controls";
import { InfoChip } from "@/src/components/ui/info-chip";
import { SkeletonList } from "@/src/components/ui/skeleton";
import { AdminEmptyState } from "./admin-chrome";
import { STATUS_LABEL, type AnnouncementAdmin, type StatusFilter } from "./announcement-types";

const dateTime = new Intl.DateTimeFormat("en-CA", { dateStyle: "medium", timeStyle: "short" });

type AnnouncementListProps = {
  records: AnnouncementAdmin[];
  status: StatusFilter;
  loading: boolean;
  error: string | null;
  pendingAction: string | null;
  onStatusChange: (status: StatusFilter) => void;
  onRetry: () => void;
  onCreate: () => void;
  onEdit: (record: AnnouncementAdmin) => void;
  onPublish: (record: AnnouncementAdmin) => void;
  onUnpublish: (record: AnnouncementAdmin) => void;
  onDelete: (record: AnnouncementAdmin) => void;
};

export function AnnouncementList({
  records,
  status,
  loading,
  error,
  pendingAction,
  onStatusChange,
  onRetry,
  onCreate,
  onEdit,
  onPublish,
  onUnpublish,
  onDelete,
}: AnnouncementListProps) {
  const count = records.length;
  const countLabel = `${count} ${count === 1 ? "announcement" : "announcements"}`;

  return (
    <section aria-label="Announcement management" className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        {!loading && !error && count > 0 ? (
          <p className="text-muted text-sm" aria-live="polite">
            {countLabel}
          </p>
        ) : null}
        <Field label="Filter by status" htmlFor="announcement-status-filter" className="w-full sm:w-52">
          <SelectInput
            controlSize="compact"
            id="announcement-status-filter"
            value={status}
            onChange={(event) => onStatusChange(event.target.value as StatusFilter)}
          >
            <option value="all">All statuses</option>
            <option value="draft">Draft</option>
            <option value="published">Published</option>
            <option value="unpublished">Unpublished</option>
          </SelectInput>
        </Field>
      </div>

      {error ? <RetryAlert onRetry={onRetry}>{error}</RetryAlert> : null}
      {loading ? <SkeletonList label="Loading announcements" rows={3} padding="none" /> : null}
      {!loading && !error && count === 0 ? (
        <AdminEmptyState
          title="No announcements in this view"
          description="Create a draft to start preparing an update."
          action={
            <Button variant="primary" onClick={onCreate}>
              Create announcement
            </Button>
          }
        />
      ) : null}
      {!loading && !error && count > 0 ? (
        <ul className="flex flex-col gap-2">
          {records.map((record) => (
            <li
              key={record.slug}
              className="neu-panel bg-surface flex flex-col gap-3 rounded-2xl p-4 sm:flex-row sm:items-center"
            >
              <button
                type="button"
                onClick={() => onEdit(record)}
                className="focus-visible:ring-primary/40 enabled:hover:bg-surface-container-low enabled:active:bg-surface-container min-w-0 flex-1 rounded-lg p-1 text-left focus-visible:ring-2 focus-visible:ring-offset-2"
              >
                <span className="text-on-surface block text-sm font-medium break-words">{record.title}</span>
                <span className="text-muted mt-1 block text-xs break-words">
                  {`/${record.slug} · ${record.date} · Updated ${dateTime.format(new Date(record.updatedAt))}`}
                </span>
              </button>
              <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
                <InfoChip>{STATUS_LABEL[record.status]}</InfoChip>
                {record.status === "published" ? (
                  <Button size="compact" onClick={() => onUnpublish(record)} disabled={pendingAction !== null}>
                    Unpublish
                  </Button>
                ) : (
                  <Button
                    size="compact"
                    variant="primary"
                    onClick={() => onPublish(record)}
                    disabled={pendingAction !== null}
                  >
                    {record.status === "unpublished" ? "Republish" : "Publish"}
                  </Button>
                )}
                {record.status !== "published" ? (
                  <Button
                    size="compact"
                    variant="danger"
                    onClick={() => onDelete(record)}
                    disabled={pendingAction !== null}
                  >
                    Delete
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
