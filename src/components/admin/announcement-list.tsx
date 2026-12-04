"use client";

import { Button } from "@/src/components/ui/button";
import { RetryAlert } from "@/src/components/ui/feedback";
import { Field, SelectInput } from "@/src/components/ui/form-controls";
import { Heading } from "@/src/components/ui/heading";
import { SkeletonList } from "@/src/components/ui/skeleton";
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
  return (
    <section aria-label="Announcement management" className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Heading as="h2" size="section">
            All announcements
          </Heading>
          <p className="text-muted mt-1 text-sm">Drafts stay private until published.</p>
        </div>
        <Field label="Filter by status" htmlFor="announcement-status-filter" className="w-full sm:w-52">
          <SelectInput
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
      {!loading && !error && records.length === 0 ? (
        <div className="neu-panel bg-surface flex min-h-52 flex-col items-start justify-center gap-3 rounded-2xl p-6">
          <Heading as="h3" size="subsection">
            No announcements in this view
          </Heading>
          <p className="text-muted text-sm">Create a draft to start preparing an update.</p>
          <Button variant="primary" onClick={onCreate}>
            Create announcement
          </Button>
        </div>
      ) : null}
      {!loading && !error && records.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {records.map((record) => (
            <li
              key={record.slug}
              className="neu-panel bg-surface flex flex-col gap-3 rounded-2xl p-4 sm:flex-row sm:items-center sm:gap-4"
            >
              <button
                type="button"
                onClick={() => onEdit(record)}
                className="focus-visible:ring-primary/40 min-w-0 flex-1 rounded-lg text-left focus-visible:ring-2 focus-visible:ring-offset-2"
              >
                <span className="text-on-surface block truncate text-sm font-medium">{record.title}</span>
                <span className="text-muted mt-1 block truncate text-xs">
                  /{record.slug} · {record.date} · Updated {dateTime.format(new Date(record.updatedAt))}
                </span>
              </button>
              <span className="bg-surface-container text-on-surface-variant inline-flex min-h-8 items-center rounded-full px-3 text-xs">
                {STATUS_LABEL[record.status]}
              </span>
              <div className="flex flex-wrap gap-2">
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
