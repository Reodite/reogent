"use client";

import { Button } from "@/src/components/ui/button";
import { StatusLine } from "@/src/components/ui/feedback";
import { Field, TextInput } from "@/src/components/ui/form-controls";
import { Heading } from "@/src/components/ui/heading";
import { AnnouncementMarkdown } from "@/src/components/unity/announcement-markdown";
import type { AnnouncementRecoveryFields } from "@/src/lib/announcement-recovery";
import { useRef } from "react";
import { ConflictNotice } from "./admin-chrome";
import { STATUS_LABEL, type AnnouncementAdmin, type EditorTarget } from "./announcement-types";

const TEXTAREA_CLASSES =
  "neu-inset bg-surface-container-low text-on-surface placeholder:text-muted focus-visible:ring-primary/40 aria-[invalid=true]:ring-error/30 w-full rounded-lg px-3 py-2 text-sm leading-relaxed focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:outline-none aria-[invalid=true]:ring-2";

type AnnouncementEditorProps = {
  target: EditorTarget;
  fields: AnnouncementRecoveryFields;
  dirty: boolean;
  saving: boolean;
  errors: string[];
  message: string | null;
  tab: "form" | "preview";
  conflict: AnnouncementAdmin | null;
  conflictPending: boolean;
  onChange: (fields: AnnouncementRecoveryFields) => void;
  onSave: (event: React.FormEvent<HTMLFormElement>) => void;
  onTabChange: (tab: "form" | "preview") => void;
  onLoadLatest: () => void;
  onRetryLatest: () => void;
};

export function AnnouncementEditor({
  target,
  fields,
  dirty,
  saving,
  errors,
  message,
  tab,
  conflict,
  conflictPending,
  onChange,
  onSave,
  onTabChange,
  onLoadLatest,
  onRetryLatest,
}: AnnouncementEditorProps) {
  const formTabRef = useRef<HTMLButtonElement>(null);
  const previewTabRef = useRef<HTMLButtonElement>(null);
  const fieldError = (field: keyof AnnouncementRecoveryFields) => errors.find((item) => item.startsWith(field));
  const describedBy = (field: keyof AnnouncementRecoveryFields) =>
    fieldError(field) ? `announcement-${field}-error` : undefined;
  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, current: "form" | "preview") => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next =
      event.key === "Home" || (event.key === "ArrowLeft" && current === "preview")
        ? "form"
        : event.key === "End" || (event.key === "ArrowRight" && current === "form")
          ? "preview"
          : current;
    onTabChange(next);
    (next === "form" ? formTabRef : previewTabRef).current?.focus();
  };

  return (
    <section
      aria-label={target.kind === "new" ? "New announcement editor" : `Edit ${target.record.slug}`}
      className="flex min-h-0 flex-1 flex-col gap-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-2">
        <Heading as="h2" size="section">
          {target.kind === "new" ? "New draft" : "Edit announcement"}
        </Heading>
        {target.kind === "existing" ? (
          <p className="text-muted text-xs">
            Revision {target.record.revision} · {STATUS_LABEL[target.record.status]}
          </p>
        ) : null}
      </div>

      {message && !conflictPending ? <StatusLine>{message}</StatusLine> : null}
      {conflictPending ? (
        <ConflictNotice
          message={`${message ?? "This announcement changed on the server."} Load its latest version before saving.`}
          action={
            conflict ? (
              <Button size="compact" onClick={onLoadLatest}>
                Load latest server version
              </Button>
            ) : (
              <Button size="compact" onClick={onRetryLatest}>
                Retry loading latest
              </Button>
            )
          }
        />
      ) : null}

      <div
        role="tablist"
        aria-label="Announcement editor view"
        className="neu-panel bg-surface fixed inset-x-4 bottom-4 z-20 mx-auto grid max-w-sm grid-cols-2 gap-1 rounded-lg p-1 lg:hidden"
      >
        <button
          ref={formTabRef}
          id="announcement-form-tab"
          type="button"
          role="tab"
          aria-selected={tab === "form"}
          aria-controls="announcement-form-panel"
          tabIndex={tab === "form" ? 0 : -1}
          onKeyDown={(event) => handleTabKeyDown(event, "form")}
          onClick={() => onTabChange("form")}
          className={`focus-visible:ring-primary/40 min-h-9 rounded-sm px-3 text-sm focus-visible:ring-2 focus-visible:ring-offset-1 ${tab === "form" ? "neu-inset bg-surface-container text-on-surface" : "text-on-surface-variant"}`}
        >
          Form
        </button>
        <button
          ref={previewTabRef}
          id="announcement-preview-tab"
          type="button"
          role="tab"
          aria-selected={tab === "preview"}
          aria-controls="announcement-preview-panel"
          tabIndex={tab === "preview" ? 0 : -1}
          onKeyDown={(event) => handleTabKeyDown(event, "preview")}
          onClick={() => onTabChange("preview")}
          className={`focus-visible:ring-primary/40 min-h-9 rounded-sm px-3 text-sm focus-visible:ring-2 focus-visible:ring-offset-1 ${tab === "preview" ? "neu-inset bg-surface-container text-on-surface" : "text-on-surface-variant"}`}
        >
          Preview
        </button>
      </div>

      <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-2">
        <div
          role="tabpanel"
          id="announcement-form-panel"
          aria-labelledby="announcement-form-tab"
          className={`neu-panel bg-surface min-w-0 rounded-2xl p-4 sm:p-6 ${tab === "form" ? "block" : "hidden"} lg:block`}
        >
          <form onSubmit={onSave} className="flex flex-col gap-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Title" htmlFor="announcement-title" error={fieldError("title")}>
                <TextInput
                  id="announcement-title"
                  required
                  aria-invalid={fieldError("title") ? true : undefined}
                  aria-describedby={describedBy("title")}
                  value={fields.title}
                  onChange={(event) => onChange({ ...fields, title: event.target.value })}
                />
              </Field>
              <Field
                label="Slug"
                htmlFor="announcement-slug"
                hint={
                  target.kind === "existing"
                    ? "The slug cannot be changed after creation."
                    : "Use lowercase letters, numbers, and single hyphens."
                }
                error={fieldError("slug")}
              >
                <TextInput
                  id="announcement-slug"
                  required
                  disabled={target.kind === "existing"}
                  aria-invalid={fieldError("slug") ? true : undefined}
                  aria-describedby={fieldError("slug") ? "announcement-slug-error" : "announcement-slug-hint"}
                  pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
                  value={fields.slug}
                  onChange={(event) => onChange({ ...fields, slug: event.target.value })}
                />
              </Field>
              <Field label="Date" htmlFor="announcement-date" error={fieldError("date")}>
                <TextInput
                  id="announcement-date"
                  type="date"
                  required
                  aria-invalid={fieldError("date") ? true : undefined}
                  aria-describedby={describedBy("date")}
                  value={fields.date}
                  onChange={(event) => onChange({ ...fields, date: event.target.value })}
                />
              </Field>
              <Field label="Author" htmlFor="announcement-author" error={fieldError("author")}>
                <TextInput
                  id="announcement-author"
                  required
                  aria-invalid={fieldError("author") ? true : undefined}
                  aria-describedby={describedBy("author")}
                  value={fields.author}
                  onChange={(event) => onChange({ ...fields, author: event.target.value })}
                />
              </Field>
            </div>
            <Field label="Summary" htmlFor="announcement-summary" error={fieldError("summary")}>
              <textarea
                id="announcement-summary"
                required
                aria-invalid={fieldError("summary") ? true : undefined}
                aria-describedby={describedBy("summary")}
                value={fields.summary}
                onChange={(event) => onChange({ ...fields, summary: event.target.value })}
                className={`${TEXTAREA_CLASSES} min-h-24`}
              />
            </Field>
            <Field
              label="Markdown content"
              htmlFor="announcement-content"
              hint="HTML is disabled in the public renderer."
              error={fieldError("content")}
            >
              <textarea
                id="announcement-content"
                required
                aria-invalid={fieldError("content") ? true : undefined}
                aria-describedby={fieldError("content") ? "announcement-content-error" : "announcement-content-hint"}
                value={fields.content}
                onChange={(event) => onChange({ ...fields, content: event.target.value })}
                className={`${TEXTAREA_CLASSES} min-h-72 font-mono`}
              />
            </Field>
            <div className="border-border-subtle flex flex-wrap items-center justify-between gap-3 border-t pt-4">
              <p className="text-muted text-xs">
                {dirty ? "Unsaved changes" : target.kind === "existing" ? "Saved on server" : "New draft"}
              </p>
              <Button type="submit" variant="primary" disabled={saving || !dirty || conflictPending}>
                {saving ? "Saving…" : "Save draft"}
              </Button>
            </div>
          </form>
        </div>

        <div
          role="tabpanel"
          id="announcement-preview-panel"
          aria-labelledby="announcement-preview-tab"
          className={`neu-panel bg-surface min-w-0 rounded-2xl p-4 sm:p-6 ${tab === "preview" ? "block" : "hidden"} lg:block`}
        >
          <div className="border-border-subtle mb-5 border-b pb-4">
            <p className="text-muted text-xs">
              {fields.date || "Date"} · {fields.author || "Author"}
            </p>
            <Heading as="h2" size="section" className="mt-2 break-words">
              {fields.title || "Announcement title"}
            </Heading>
            <p className="text-on-surface-variant mt-2 text-sm leading-relaxed">
              {fields.summary || "Announcement summary"}
            </p>
          </div>
          <AnnouncementMarkdown content={fields.content || "Write Markdown to preview the announcement."} />
        </div>
      </div>
    </section>
  );
}
