"use client";

import { useAppAuth } from "@/src/components/auth/app-auth";
import { Icon } from "@/src/components/icons";
import { Button, ButtonLink } from "@/src/components/ui/button";
import { RetryAlert } from "@/src/components/ui/feedback";
import { Heading } from "@/src/components/ui/heading";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { PulseConfirmDialog } from "./pulse-confirm-dialog";
import { PulseDraftEditor } from "./pulse-draft-editor";
import { PulseDraftList, PulseRoundList } from "./pulse-lists";
import { PulsePublishDialog } from "./pulse-publish-dialog";
import {
  validatePulseFields,
  type PulseDraft,
  type PulseFieldError,
  type PulseFields,
  type PulseRoundRecord,
} from "./pulse-types";

type ApiError = { error?: string; fields?: string[] };
type EditorState = { draft: PulseDraft | null; isNew: boolean };
type Confirmation =
  | { kind: "delete-draft"; draft: PulseDraft }
  | { kind: "unpublish" | "republish" | "delete-round"; round: PulseRoundRecord }
  | { kind: "leave-editor" };

const EMPTY_FIELDS: PulseFields = { title: "", questions: [""] };

async function readApiError(response: Response): Promise<ApiError> {
  try {
    const value: unknown = await response.json();
    return value !== null && typeof value === "object" ? (value as ApiError) : {};
  } catch {
    return {};
  }
}

function cloneFields(fields: PulseFields): PulseFields {
  return { title: fields.title, questions: [...fields.questions] };
}

function sameFields(left: PulseFields, right: PulseFields): boolean {
  return (
    left.title === right.title &&
    left.questions.length === right.questions.length &&
    left.questions.every((question, index) => question === right.questions[index])
  );
}

function fieldErrorsFromServer(fields: string[] = []): PulseFieldError[] {
  return fields.map((message) => {
    const match = message.match(/^questions\[(\d+)\]/);
    if (match) return { field: "question", index: Number(match[1]), message };
    if (message.startsWith("title")) return { field: "title", message };
    return { field: "question", message };
  });
}

function fieldsForDraft(draft: PulseDraft): PulseFields {
  return { title: draft.title ?? "", questions: [...draft.questions] };
}

export function PulseManager() {
  const { getUserId, refresh: refreshAuth } = useAppAuth();
  const [drafts, setDrafts] = useState<PulseDraft[]>([]);
  const [rounds, setRounds] = useState<PulseRoundRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [fields, setFields] = useState<PulseFields>(EMPTY_FIELDS);
  const [savedFields, setSavedFields] = useState<PulseFields | null>(null);
  const [questionKeys, setQuestionKeys] = useState<number[]>([]);
  const [fieldErrors, setFieldErrors] = useState<PulseFieldError[]>([]);
  const [saving, setSaving] = useState(false);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [conflictDraft, setConflictDraft] = useState<PulseDraft | null>(null);
  const [conflictDraftId, setConflictDraftId] = useState<string | null>(null);
  const [reviewDraft, setReviewDraft] = useState<PulseDraft | null>(null);
  const [reviewFields, setReviewFields] = useState<PulseFields | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [confirmationError, setConfirmationError] = useState<string | null>(null);
  const listRequestId = useRef(0);
  const questionKeyCounter = useRef(0);
  const fieldsRef = useRef(fields);
  const editorRef = useRef(editor);
  fieldsRef.current = fields;
  editorRef.current = editor;
  const dirty = savedFields === null || !sameFields(fields, savedFields);
  const pending = saving || pendingAction !== null;

  const apiRequest = useCallback(
    async (path: string, init: RequestInit = {}) => {
      const userId = await getUserId();
      if (!userId) throw new Error("Your session changed. Sign in again.");
      const headers = new Headers(init.headers);
      headers.set("X-Reodite-User", userId);
      if (init.body !== undefined) headers.set("content-type", "application/json");
      return fetch(path, { ...init, headers, cache: "no-store" });
    },
    [getUserId],
  );

  const loadData = useCallback(async () => {
    const requestId = ++listRequestId.current;
    setLoading(true);
    setLoadError(null);
    try {
      const [draftResponse, roundResponse] = await Promise.all([
        apiRequest("/api/admin/pulse/drafts"),
        apiRequest("/api/admin/pulse/rounds"),
      ]);
      if (!draftResponse.ok || !roundResponse.ok) {
        const failedResponse = !draftResponse.ok ? draftResponse : roundResponse;
        if (failedResponse.status === 401) refreshAuth();
        const apiError = await readApiError(failedResponse);
        throw new Error(apiError.error ?? "Could not load Pulse management data. Try again.");
      }
      const [draftResult, roundResult] = (await Promise.all([draftResponse.json(), roundResponse.json()])) as [
        { drafts: PulseDraft[] },
        { rounds: PulseRoundRecord[] },
      ];
      if (requestId === listRequestId.current) {
        setDrafts(draftResult.drafts);
        setRounds(roundResult.rounds);
      }
    } catch (error) {
      if (requestId === listRequestId.current) {
        setLoadError(error instanceof Error ? error.message : "Could not load Pulse management data.");
      }
    } finally {
      if (requestId === listRequestId.current) setLoading(false);
    }
  }, [apiRequest, refreshAuth]);

  useEffect(() => {
    void loadData();
    return () => {
      listRequestId.current += 1;
    };
  }, [loadData]);

  const nextQuestionKey = () => ++questionKeyCounter.current;

  const openNew = () => {
    setEditor({ draft: null, isNew: true });
    setFields(cloneFields(EMPTY_FIELDS));
    setSavedFields(null);
    setQuestionKeys([nextQuestionKey()]);
    setFieldErrors([]);
    setConflictDraft(null);
    setConflictDraftId(null);
    setMessage(null);
  };

  const openDraft = (draft: PulseDraft) => {
    const nextFields = fieldsForDraft(draft);
    setEditor({ draft, isNew: false });
    setFields(nextFields);
    setSavedFields(cloneFields(nextFields));
    setQuestionKeys(draft.questions.map(() => nextQuestionKey()));
    setFieldErrors([]);
    setConflictDraft(null);
    setConflictDraftId(null);
    setMessage(null);
  };

  const closeEditor = () => {
    setEditor(null);
    setFields(cloneFields(EMPTY_FIELDS));
    setSavedFields(null);
    setQuestionKeys([]);
    setFieldErrors([]);
    setConflictDraft(null);
    setConflictDraftId(null);
    setMessage(null);
  };

  const saveDraft = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editor || saving || conflictDraftId === editor.draft?.id) return;
    setSaving(true);
    setMessage(null);
    setFieldErrors([]);
    const submitted = cloneFields(fields);
    const body = { title: submitted.title.trim() || null, questions: submitted.questions };
    const existingDraft = editor.draft;
    try {
      let response: Response;
      if (editor.isNew) {
        response = await apiRequest("/api/admin/pulse/drafts", { method: "POST", body: JSON.stringify(body) });
      } else if (existingDraft) {
        response = await apiRequest(`/api/admin/pulse/drafts/${encodeURIComponent(existingDraft.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ ...body, revision: existingDraft.revision }),
        });
      } else {
        throw new Error("Choose a saved draft before editing.");
      }
      if (!response.ok) {
        const apiError = await readApiError(response);
        if (response.status === 401) refreshAuth();
        if (response.status === 409 && existingDraft) {
          const latest = await fetchDraft(existingDraft.id);
          setConflictDraft(latest);
          setConflictDraftId(existingDraft.id);
          setMessage(
            latest
              ? "This draft changed on the server. Your form values are preserved; load the latest version before saving or publishing."
              : "This draft changed or is no longer available. Your form values are preserved.",
          );
          void loadData();
          return;
        }
        setFieldErrors(fieldErrorsFromServer(apiError.fields));
        setMessage(apiError.error ?? "Could not save this Pulse draft. Your edits are still here.");
        return;
      }
      const result = (await response.json()) as { draft: PulseDraft };
      const saved = result.draft;
      const currentEditor = editorRef.current;
      if (currentEditor?.isNew || currentEditor?.draft?.id === saved.id) {
        setEditor({ draft: saved, isNew: false });
        setFields(submitted);
        setSavedFields(cloneFields(submitted));
        setConflictDraft(null);
      }
      setDrafts((current) => [saved, ...current.filter((draft) => draft.id !== saved.id)]);
      setMessage(editor.isNew ? "Shared Pulse draft created." : "Pulse draft saved.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not reach the server. Your edits are still here.");
    } finally {
      setSaving(false);
    }
  };

  const fetchDraft = async (draftId: string): Promise<PulseDraft | null> => {
    try {
      const response = await apiRequest("/api/admin/pulse/drafts");
      if (!response.ok) return null;
      const result = (await response.json()) as { drafts: PulseDraft[] };
      const latest = result.drafts.find((draft) => draft.id === draftId) ?? null;
      if (latest) setDrafts(result.drafts);
      return latest;
    } catch {
      return null;
    }
  };

  const loadLatestDraft = () => {
    if (!conflictDraft) return;
    if (conflictDraft.status !== "draft") {
      const publishedRoundId = conflictDraft.publishedRoundId;
      closeEditor();
      setConflictDraftId(null);
      setMessage(
        publishedRoundId
          ? `This draft has already been published as round ${publishedRoundId}.`
          : "This draft is no longer editable.",
      );
      return;
    }
    openDraft(conflictDraft);
    setConflictDraftId(null);
    setMessage("Loaded the latest server version.");
  };

  const retryLatestDraft = async () => {
    const draftId = editor?.draft?.id;
    if (!draftId) return;
    const latest = await fetchDraft(draftId);
    setConflictDraft(latest);
    setConflictDraftId(draftId);
    setMessage(
      latest
        ? "Latest server version loaded. Choose Load latest server version to replace your form."
        : "Could not load the latest draft. Your form values remain here.",
    );
  };

  const openReview = async (selected: PulseDraft) => {
    if (editor?.draft?.id === selected.id && (dirty || conflictDraftId === selected.id)) {
      setMessage("Save your changes and resolve the draft conflict before reviewing it.");
      return;
    }
    setMessage(null);
    setFieldErrors([]);
    const latest = await fetchDraft(selected.id);
    if (latest?.status !== "draft") {
      setMessage("This draft is no longer available for publication. The list has been refreshed.");
      void loadData();
      return;
    }
    if (latest.revision !== selected.revision) {
      if (editor?.draft?.id === selected.id) {
        setConflictDraft(latest);
        setConflictDraftId(selected.id);
        setMessage(
          "This draft changed after it was loaded. Your edits are preserved; load the latest version before reviewing.",
        );
      } else {
        openDraft(selected);
        setConflictDraft(latest);
        setConflictDraftId(selected.id);
        setMessage("This draft changed on the server. Review the latest version before publishing.");
      }
      return;
    }
    const saved = fieldsForDraft(latest);
    const errors = validatePulseFields(saved);
    if (errors.length) {
      if (editor?.draft?.id !== selected.id) openDraft(latest);
      setFieldErrors(errors);
      setMessage("Fix the highlighted questions before publication.");
      return;
    }
    setReviewError(null);
    setReviewFields({ title: saved.title.trim(), questions: saved.questions.map((question) => question.trim()) });
    setReviewDraft(latest);
  };

  const publishReviewedDraft = async () => {
    if (!reviewDraft || pendingAction) return;
    const reviewed = reviewDraft;
    setPendingAction(`publish:${reviewed.id}`);
    setReviewError(null);
    try {
      const response = await apiRequest(`/api/admin/pulse/drafts/${encodeURIComponent(reviewed.id)}/publish`, {
        method: "POST",
        body: JSON.stringify({ revision: reviewed.revision }),
      });
      if (!response.ok) {
        const apiError = await readApiError(response);
        if (response.status === 401) refreshAuth();
        if (response.status === 409) {
          setReviewDraft(null);
          setReviewFields(null);
          const latest = await fetchDraft(reviewed.id);
          if (!editorRef.current || editorRef.current.draft?.id !== reviewed.id) openDraft(reviewed);
          setConflictDraft(latest);
          setConflictDraftId(reviewed.id);
          setMessage(
            latest
              ? "This draft changed during review. Your values remain; load the latest version, then review again."
              : "This draft is no longer available. Your review was cancelled.",
          );
          void loadData();
          return;
        }
        setReviewError(
          apiError.fields?.length
            ? `${apiError.error ?? "Pulse draft validation failed"}: ${apiError.fields.join("; ")}`
            : (apiError.error ?? "Publication failed. The shared draft remains saved."),
        );
        return;
      }
      setReviewDraft(null);
      setReviewFields(null);
      if (editorRef.current?.draft?.id === reviewed.id) closeEditor();
      setMessage("Pulse round published. Existing active rounds remain active.");
      await loadData();
    } catch (error) {
      setReviewError(
        error instanceof Error ? error.message : "Could not reach the server. The shared draft remains saved.",
      );
    } finally {
      setPendingAction(null);
    }
  };

  const requestConfirmation = (action: Confirmation) => {
    setConfirmationError(null);
    setConfirmation(action);
  };

  const confirmAction = async () => {
    if (!confirmation || pendingAction) return;
    if (confirmation.kind === "leave-editor") {
      closeEditor();
      setConfirmation(null);
      setMessage("Unsaved editor changes discarded.");
      return;
    }
    const action = confirmation;
    const key =
      action.kind === "delete-draft" ? `delete-draft:${action.draft.id}` : `${action.kind}:${action.round.id}`;
    setPendingAction(key);
    setConfirmationError(null);
    try {
      const response =
        action.kind === "delete-draft"
          ? await apiRequest(`/api/admin/pulse/drafts/${encodeURIComponent(action.draft.id)}`, {
              method: "DELETE",
              body: JSON.stringify({ revision: action.draft.revision }),
            })
          : action.kind === "delete-round"
            ? await apiRequest(`/api/admin/pulse/rounds/${action.round.id}`, {
                method: "DELETE",
                body: JSON.stringify({ revision: action.round.revision }),
              })
            : await apiRequest(`/api/admin/pulse/rounds/${action.round.id}/${action.kind}`, {
                method: "POST",
                body: JSON.stringify({ revision: action.round.revision }),
              });
      if (!response.ok) {
        const apiError = await readApiError(response);
        if (response.status === 401) refreshAuth();
        if (response.status === 409) {
          setConfirmation(null);
          setMessage(apiError.error ?? "This Pulse record changed. The lists have been refreshed.");
          await loadData();
          return;
        }
        setConfirmationError(apiError.error ?? "Could not complete this action. Try again.");
        return;
      }
      setConfirmation(null);
      setMessage(
        action.kind === "delete-draft"
          ? "Pulse draft permanently deleted."
          : action.kind === "delete-round"
            ? "Pulse round and linked draft permanently deleted."
            : action.kind === "unpublish"
              ? "Pulse round unpublished. Votes remain stored."
              : "The same Pulse round is active again with its votes preserved.",
      );
      await loadData();
    } catch (error) {
      setConfirmationError(error instanceof Error ? error.message : "Could not reach the server. Try again.");
    } finally {
      setPendingAction(null);
    }
  };

  const addQuestion = () => {
    if (fields.questions.length >= 64) return;
    setFields((current) => ({ ...current, questions: [...current.questions, ""] }));
    setQuestionKeys((current) => [...current, nextQuestionKey()]);
    setFieldErrors([]);
  };

  const removeQuestion = (index: number) => {
    setFields((current) => ({
      ...current,
      questions: current.questions.filter((_, itemIndex) => itemIndex !== index),
    }));
    setQuestionKeys((current) => current.filter((_, itemIndex) => itemIndex !== index));
    setFieldErrors([]);
  };

  const moveQuestion = (index: number, delta: -1 | 1) => {
    const destination = index + delta;
    if (destination < 0 || destination >= fields.questions.length) return;
    setFields((current) => {
      const questions = [...current.questions];
      const moving = questions.splice(index, 1)[0];
      if (moving !== undefined) questions.splice(destination, 0, moving);
      return { ...current, questions };
    });
    setQuestionKeys((current) => {
      const keys = [...current];
      const moving = keys.splice(index, 1)[0];
      if (moving !== undefined) keys.splice(destination, 0, moving);
      return keys;
    });
    setFieldErrors([]);
  };

  const changeQuestion = (index: number, value: string) => {
    setFields((current) => ({
      ...current,
      questions: current.questions.map((question, itemIndex) => (itemIndex === index ? value : question)),
    }));
    setFieldErrors([]);
  };

  const backToList = () => {
    if (saving) return;
    if (dirty) {
      requestConfirmation({ kind: "leave-editor" });
      return;
    }
    closeEditor();
  };

  const activeRoundCount = rounds.filter((round) => round.status === "active").length;
  const pendingLabel = pendingAction;
  const focusPulseList = () => document.getElementById("pulse-new-draft");

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-7xl flex-col gap-6 p-4 pb-24 sm:p-6 sm:pb-24 lg:p-8 lg:pb-8">
      {!editor ? (
        <header className="flex flex-wrap items-center gap-3">
          <ButtonLink
            href="/admin"
            prefetch={false}
            variant="ghost"
            size="fieldIcon"
            aria-label="Back to admin console"
          >
            <Icon name="arrowLeft" size={20} />
          </ButtonLink>
          <div className="min-w-0 flex-1">
            <Heading as="h1" size="title">
              Pulse
            </Heading>
            <p className="text-muted mt-1 text-sm">Prepare shared drafts and manage public round visibility.</p>
          </div>
          <Button id="pulse-new-draft" variant="primary" onClick={openNew} disabled={pending}>
            New draft
          </Button>
        </header>
      ) : null}
      {!editor && message ? (
        <p role="status" aria-live="polite" className="text-on-surface-variant text-sm">
          {message}
        </p>
      ) : null}
      {loadError ? <RetryAlert onRetry={() => void loadData()}>{loadError}</RetryAlert> : null}

      {editor ? (
        <PulseDraftEditor
          draft={editor.draft}
          fields={fields}
          questionKeys={questionKeys}
          dirty={dirty}
          saving={saving}
          errors={fieldErrors}
          message={message}
          conflict={conflictDraft}
          conflictMessage={message}
          conflictPending={editor.draft !== null && conflictDraftId === editor.draft.id}
          onTitleChange={(title) => {
            setFields((current) => ({ ...current, title }));
            setFieldErrors([]);
          }}
          onQuestionChange={changeQuestion}
          onAddQuestion={addQuestion}
          onRemoveQuestion={removeQuestion}
          onMoveQuestion={moveQuestion}
          onSave={(event) => void saveDraft(event)}
          onReview={() => editor.draft && void openReview(editor.draft)}
          onLoadLatest={loadLatestDraft}
          onRetryLatest={() => void retryLatestDraft()}
          onBack={backToList}
        />
      ) : (
        <div className="grid min-w-0 gap-8 lg:grid-cols-2">
          <PulseDraftList
            drafts={drafts}
            loading={loading}
            error={loadError}
            pending={pending}
            onCreate={openNew}
            onEdit={openDraft}
            onReview={(draft) => void openReview(draft)}
            onDelete={(draft) => requestConfirmation({ kind: "delete-draft", draft })}
          />
          <PulseRoundList
            rounds={rounds}
            loading={loading}
            error={loadError}
            pending={pending}
            onUnpublish={(round) => requestConfirmation({ kind: "unpublish", round })}
            onRepublish={(round) => requestConfirmation({ kind: "republish", round })}
            onDelete={(round) => requestConfirmation({ kind: "delete-round", round })}
          />
        </div>
      )}

      {reviewDraft && reviewFields ? (
        <PulsePublishDialog
          draft={reviewDraft}
          fields={reviewFields}
          activeRoundCount={activeRoundCount}
          pending={pendingLabel === `publish:${reviewDraft.id}`}
          error={reviewError}
          returnFocusFallback={focusPulseList}
          onConfirm={() => void publishReviewedDraft()}
          onCancel={() => {
            setReviewDraft(null);
            setReviewFields(null);
            setReviewError(null);
          }}
        />
      ) : null}
      {confirmation ? (
        <PulseConfirmDialog
          title={
            confirmation.kind === "leave-editor"
              ? "Discard unsaved draft changes?"
              : confirmation.kind === "delete-draft"
                ? "Delete shared draft?"
                : confirmation.kind === "delete-round"
                  ? "Delete unpublished round?"
                  : confirmation.kind === "unpublish"
                    ? "Unpublish Pulse round?"
                    : "Republish Pulse round?"
          }
          description={
            confirmation.kind === "leave-editor"
              ? "Your unsaved form changes will be discarded. The saved server draft remains unchanged."
              : confirmation.kind === "delete-draft"
                ? `This permanently deletes “${confirmation.draft.title || "Untitled draft"}”.`
                : confirmation.kind === "delete-round"
                  ? `This permanently deletes round ${confirmation.round.id}, its questions and votes, and its linked draft record.`
                  : confirmation.kind === "unpublish"
                    ? `Round ${confirmation.round.id} will leave the public feed and history. Its votes and round identity will be retained.`
                    : `Round ${confirmation.round.id} will return to the public feed and history with its existing votes and identity.`
          }
          confirmLabel={
            confirmation.kind === "leave-editor"
              ? "Discard changes"
              : confirmation.kind.startsWith("delete")
                ? "Delete permanently"
                : confirmation.kind === "unpublish"
                  ? "Unpublish round"
                  : "Republish round"
          }
          danger={confirmation.kind === "delete-draft" || confirmation.kind === "delete-round"}
          pending={pendingAction !== null}
          error={confirmationError}
          returnFocusFallback={focusPulseList}
          onConfirm={() => void confirmAction()}
          onCancel={() => {
            setConfirmation(null);
            setConfirmationError(null);
          }}
        />
      ) : null}
    </main>
  );
}
