"use client";

import { Icon } from "@/src/components/icons";
import { Button } from "@/src/components/ui/button";
import { StatusLine } from "@/src/components/ui/feedback";
import { Field, TextInput } from "@/src/components/ui/form-controls";
import { Heading } from "@/src/components/ui/heading";
import { MAX_PULSE_QUESTION_LENGTH, MAX_PULSE_QUESTIONS } from "@/src/shared/pulse-limits";
import type { FormEvent } from "react";
import { AdminPageHeader, ConflictNotice } from "./admin-chrome";
import type { PulseDraft, PulseFieldError, PulseFields } from "./pulse-types";

type PulseDraftEditorProps = {
  draft: PulseDraft | null;
  fields: PulseFields;
  questionKeys: number[];
  dirty: boolean;
  saving: boolean;
  errors: PulseFieldError[];
  message: string | null;
  conflict: PulseDraft | null;
  conflictPending: boolean;
  onTitleChange: (title: string) => void;
  onQuestionChange: (index: number, value: string) => void;
  onAddQuestion: () => void;
  onRemoveQuestion: (index: number) => void;
  onMoveQuestion: (index: number, delta: -1 | 1) => void;
  onSave: (event: FormEvent<HTMLFormElement>) => void;
  onReview: () => void;
  onLoadLatest: () => void;
  onRetryLatest: () => void;
  onBack: () => void;
};

/** Edits one shared Pulse draft while preserving its current question order. */
export function PulseDraftEditor({
  draft,
  fields,
  questionKeys,
  dirty,
  saving,
  errors,
  message,
  conflict,
  conflictPending,
  onTitleChange,
  onQuestionChange,
  onAddQuestion,
  onRemoveQuestion,
  onMoveQuestion,
  onSave,
  onReview,
  onLoadLatest,
  onRetryLatest,
  onBack,
}: PulseDraftEditorProps) {
  const titleError = errors.find((error) => error.field === "title");
  const questionError = (index: number) => errors.find((error) => error.field === "question" && error.index === index);
  const listError = errors.find((error) => error.field === "question" && error.index === undefined);
  const canReview = draft !== null && !dirty && !conflictPending;

  return (
    <section
      aria-label={draft ? `Edit Pulse draft ${draft.id}` : "New Pulse draft"}
      className="flex min-h-0 flex-1 flex-col gap-4"
    >
      <AdminPageHeader
        back={{ label: "Back to Pulse", onBack }}
        title={draft ? "Edit Pulse draft" : "New Pulse draft"}
        description={draft ? `Shared draft · Revision ${draft.revision}` : "Save a shared draft before publishing."}
      />

      {message && !conflictPending ? <StatusLine>{message}</StatusLine> : null}
      {conflictPending ? (
        <ConflictNotice
          message={`${message ?? "This draft changed on the server."} Your form values are unchanged.`}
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

      <form onSubmit={onSave} className="flex min-h-0 flex-1 flex-col gap-4">
        <div className="neu-panel bg-surface flex flex-col gap-5 rounded-2xl p-4 sm:p-6">
          <Field label="Title (optional)" htmlFor="pulse-draft-title" error={titleError?.message}>
            <TextInput
              id="pulse-draft-title"
              value={fields.title}
              onChange={(event) => onTitleChange(event.target.value)}
              aria-invalid={titleError ? true : undefined}
              aria-describedby={titleError ? "pulse-draft-title-error" : undefined}
              disabled={saving}
            />
          </Field>

          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="min-w-0">
                <Heading as="h2" size="subsection">
                  Ordered questions
                </Heading>
                <p className="text-muted mt-1 text-xs">
                  Publication requires 1–{MAX_PULSE_QUESTIONS} unique questions, each up to {MAX_PULSE_QUESTION_LENGTH}{" "}
                  characters.
                </p>
              </div>
              <Button
                type="button"
                size="compact"
                onClick={onAddQuestion}
                disabled={saving || fields.questions.length >= MAX_PULSE_QUESTIONS}
              >
                <Icon name="add" size={14} />
                Add question
              </Button>
            </div>

            {listError ? (
              <p role="alert" className="text-error text-sm">
                {listError.message}
              </p>
            ) : null}

            {fields.questions.length === 0 ? (
              <p className="neu-inset bg-surface-container-low text-muted rounded-lg p-4 text-sm">
                No questions yet. Add one to continue.
              </p>
            ) : (
              <ol className="flex flex-col">
                {fields.questions.map((question, index) => {
                  const key = questionKeys[index] ?? index;
                  const error = questionError(index);
                  const fieldId = `pulse-question-${key}`;
                  const length = question.trim().length;
                  return (
                    <li
                      key={key}
                      className="border-border-subtle flex min-w-0 flex-col gap-2 border-b py-4 first:pt-0 last:border-b-0 last:pb-0"
                    >
                      <Field label={`Question ${index + 1}`} htmlFor={fieldId} error={error?.message}>
                        <textarea
                          id={fieldId}
                          value={question}
                          onChange={(event) => onQuestionChange(index, event.target.value)}
                          aria-invalid={error ? true : undefined}
                          aria-describedby={error ? `${fieldId}-error` : `${fieldId}-hint`}
                          disabled={saving}
                          className="neu-inset bg-surface-container-low text-on-surface placeholder:text-muted focus-visible:ring-primary/40 aria-[invalid=true]:ring-error/30 min-h-20 w-full rounded-lg px-3 py-2 text-sm leading-relaxed focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:outline-none disabled:opacity-55 aria-[invalid=true]:ring-2"
                        />
                      </Field>
                      <div className="flex items-center justify-between gap-2">
                        <p id={`${fieldId}-hint`} className="text-muted text-xs">
                          {length} / {MAX_PULSE_QUESTION_LENGTH}
                        </p>
                        <div className="flex items-center gap-1">
                          <Button
                            size="denseIcon"
                            aria-label={`Move question ${index + 1} up`}
                            onClick={() => onMoveQuestion(index, -1)}
                            disabled={saving || index === 0}
                          >
                            <Icon name="arrowUp" size={16} />
                          </Button>
                          <Button
                            size="denseIcon"
                            aria-label={`Move question ${index + 1} down`}
                            onClick={() => onMoveQuestion(index, 1)}
                            disabled={saving || index === fields.questions.length - 1}
                          >
                            <Icon name="arrowDown" size={16} />
                          </Button>
                          <Button
                            size="denseIcon"
                            variant="danger"
                            aria-label={`Remove question ${index + 1}`}
                            onClick={() => onRemoveQuestion(index)}
                            disabled={saving}
                          >
                            <Icon name="trash" size={16} />
                          </Button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>

          <footer className="border-border-subtle flex flex-wrap items-center justify-between gap-3 border-t pt-4">
            <p className="text-muted text-xs">
              {dirty ? "Unsaved changes" : draft ? "Saved on server" : "New shared draft"}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="primary" disabled={saving || !dirty || conflictPending}>
                {saving ? "Saving…" : "Save draft"}
              </Button>
              <Button type="button" onClick={onReview} disabled={!canReview || saving}>
                Review &amp; publish
              </Button>
            </div>
          </footer>
        </div>
      </form>
    </section>
  );
}
