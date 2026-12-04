"use client";

import { useAppAuth } from "@/src/components/auth/app-auth";
import { Icon } from "@/src/components/icons";
import { Button, ButtonLink } from "@/src/components/ui/button";
import { DialogActions, DialogHeader, DialogPanel, DialogRoot } from "@/src/components/ui/dialog";
import { RetryAlert } from "@/src/components/ui/feedback";
import { Heading } from "@/src/components/ui/heading";
import {
  clearAnnouncementRecoveryCopy,
  readAnnouncementRecoveryCopy,
  writeAnnouncementRecoveryCopy,
  type AnnouncementRecoveryCopy,
  type AnnouncementRecoveryFields,
} from "@/src/lib/announcement-recovery";
import { useCallback, useEffect, useRef, useState } from "react";
import { AnnouncementEditor } from "./announcement-editor";
import { AnnouncementList } from "./announcement-list";
import {
  editorKey,
  EMPTY_FIELDS,
  fieldsFor,
  sameFields,
  type AnnouncementAdmin,
  type EditorTarget,
  type StatusFilter,
} from "./announcement-types";

type ApiError = { error?: string; fields?: string[] };

async function readApiError(response: Response): Promise<ApiError> {
  try {
    const value: unknown = await response.json();
    return value !== null && typeof value === "object" ? (value as ApiError) : {};
  } catch {
    return {};
  }
}

export function AnnouncementsManager() {
  const { user, getUserId, refresh: refreshAuth } = useAppAuth();
  const [records, setRecords] = useState<AnnouncementAdmin[]>([]);
  const [status, setStatus] = useState<StatusFilter>("all");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorTarget | null>(null);
  const [fields, setFields] = useState<AnnouncementRecoveryFields>(EMPTY_FIELDS);
  const [savedFields, setSavedFields] = useState<AnnouncementRecoveryFields>(EMPTY_FIELDS);
  const [saving, setSaving] = useState(false);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AnnouncementAdmin | null>(null);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [editorTab, setEditorTab] = useState<"form" | "preview">("form");
  const [recovery, setRecovery] = useState<AnnouncementRecoveryCopy | null>(null);
  const [recoveryNotice, setRecoveryNotice] = useState<string | null>(null);
  const [conflictSlug, setConflictSlug] = useState<string | null>(null);
  const [conflictRecord, setConflictRecord] = useState<AnnouncementAdmin | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState<"copy" | "leave" | null>(null);
  const listRequestId = useRef(0);
  const fieldsRef = useRef(fields);
  const editorRef = useRef(editor);
  fieldsRef.current = fields;
  editorRef.current = editor;
  const dirty = !sameFields(fields, savedFields);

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

  const loadRecords = useCallback(async () => {
    const requestId = ++listRequestId.current;
    setLoading(true);
    setLoadError(null);
    try {
      const query = status === "all" ? "" : `?status=${status}`;
      const response = await apiRequest(`/api/admin/announcements${query}`);
      if (!response.ok) {
        if (response.status === 401) refreshAuth();
        if (response.status === 403 || response.status === 401)
          throw new Error("You no longer have announcement access.");
        throw new Error("Could not load announcements. Try again.");
      }
      const result = (await response.json()) as { announcements: AnnouncementAdmin[] };
      if (requestId === listRequestId.current) setRecords(result.announcements);
    } catch (error) {
      if (requestId === listRequestId.current)
        setLoadError(error instanceof Error ? error.message : "Could not load announcements.");
    } finally {
      if (requestId === listRequestId.current) setLoading(false);
    }
  }, [apiRequest, refreshAuth, status]);

  useEffect(() => {
    void loadRecords();
    return () => {
      listRequestId.current += 1;
    };
  }, [loadRecords]);

  useEffect(() => {
    if (!editor || !user?.userId) {
      setRecovery(null);
      setRecoveryNotice(null);
      return;
    }
    const current = readAnnouncementRecoveryCopy(user.userId, editorKey(editor));
    setRecovery(current);
    setRecoveryNotice(null);
  }, [user?.userId, editor]);

  useEffect(() => {
    if (!editor || !user?.userId || !dirty) return;
    const accountId = user.userId;
    const key = editorKey(editor);
    const baseRevision = editor.kind === "existing" ? editor.record.revision : null;
    const timer = window.setTimeout(() => {
      const copy = writeAnnouncementRecoveryCopy(accountId, key, baseRevision, fields);
      if (copy) {
        setRecovery(copy);
        setRecoveryNotice(null);
      } else {
        setRecoveryNotice("Local recovery is unavailable in this browser.");
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [dirty, editor, fields, user?.userId]);

  const openNew = () => {
    setEditor({ kind: "new" });
    setFields(EMPTY_FIELDS);
    setSavedFields(EMPTY_FIELDS);
    setRecovery(null);
    setValidationErrors([]);
    setMessage(null);
    setConflictRecord(null);
    setEditorTab("form");
  };

  const openExisting = (record: AnnouncementAdmin) => {
    const nextFields = fieldsFor({ kind: "existing", record });
    setEditor({ kind: "existing", record });
    setFields(nextFields);
    setSavedFields(nextFields);
    setValidationErrors([]);
    setMessage(null);
    setConflictRecord(null);
    setEditorTab("form");
  };

  const restoreRecovery = () => {
    if (!recovery) return;
    setFields(recovery.fields);
    setRecoveryNotice("Recovered local edits. Save to keep them on the server.");
    setMessage(null);
  };

  const requestDiscardRecovery = () => setConfirmDiscard("copy");

  const save = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editor || saving) return;
    setSaving(true);
    setValidationErrors([]);
    setMessage(null);
    const accountId = user?.userId;
    const key = editorKey(editor);
    const baseRevision = editor.kind === "existing" ? editor.record.revision : null;
    const submittedFields = fields;
    const submittedEditorKey = key;
    const submittedCopy = accountId
      ? writeAnnouncementRecoveryCopy(accountId, key, baseRevision, submittedFields)
      : null;
    try {
      const response =
        editor.kind === "new"
          ? await apiRequest("/api/admin/announcements", { method: "POST", body: JSON.stringify(submittedFields) })
          : await apiRequest(`/api/admin/announcements/${encodeURIComponent(editor.record.slug)}`, {
              method: "PATCH",
              body: JSON.stringify({
                title: submittedFields.title,
                date: submittedFields.date,
                summary: submittedFields.summary,
                author: submittedFields.author,
                content: submittedFields.content,
                revision: editor.record.revision,
              }),
            });
      if (!response.ok) {
        const error = await readApiError(response);
        if (response.status === 409 && editor.kind === "existing") {
          const latest = await fetchLatest(editor.record.slug);
          setConflictSlug(editor.record.slug);
          if (latest) setConflictRecord(latest);
          setMessage(
            latest
              ? (error.error ?? "This announcement changed since you loaded it.")
              : "This announcement changed. Your edits remain here; reload the list to fetch its latest version.",
          );
          return;
        }
        if (response.status === 401) refreshAuth();
        setValidationErrors(error.fields ?? []);
        setMessage(error.error ?? "Could not save announcement. Your changes are still here.");
        return;
      }
      const result = (await response.json()) as { announcement: AnnouncementAdmin };
      const saved = result.announcement;
      const nextFields = fieldsFor({ kind: "existing", record: saved });
      const currentEditor = editorRef.current;
      const sameEditor = currentEditor !== null && editorKey(currentEditor) === submittedEditorKey;
      const fieldsUnchanged = sameFields(fieldsRef.current, submittedFields);
      if (sameEditor) {
        setEditor({ kind: "existing", record: saved });
        if (fieldsUnchanged) setFields(nextFields);
        setSavedFields(nextFields);
        setConflictSlug(null);
        setConflictRecord(null);
      }
      setMessage(editor.kind === "new" ? "Announcement draft created." : "Announcement changes saved.");
      if (accountId) {
        if (sameEditor && fieldsUnchanged) {
          clearAnnouncementRecoveryCopy(accountId, key);
        } else if (sameEditor) {
          if (submittedCopy) clearAnnouncementRecoveryCopy(accountId, key, submittedCopy.copyId);
          const rebasedCopy = writeAnnouncementRecoveryCopy(
            accountId,
            editorKey({ kind: "existing", record: saved }),
            saved.revision,
            fieldsRef.current,
          );
          setRecovery(rebasedCopy);
          if (!rebasedCopy) setRecoveryNotice("Local recovery is unavailable in this browser.");
        } else if (submittedCopy) {
          clearAnnouncementRecoveryCopy(accountId, key, submittedCopy.copyId);
        }
      }
      if (sameEditor && fieldsUnchanged) setRecovery(null);
      await loadRecords();
    } catch {
      setMessage("Could not reach the server. Your changes are still here.");
    } finally {
      setSaving(false);
    }
  };

  const fetchLatest = async (slug: string): Promise<AnnouncementAdmin | null> => {
    try {
      const response = await apiRequest("/api/admin/announcements");
      if (!response.ok) return null;
      const result = (await response.json()) as { announcements: AnnouncementAdmin[] };
      return result.announcements.find((record) => record.slug === slug) ?? null;
    } catch {
      return null;
    }
  };

  const reloadConflict = () => {
    if (!conflictRecord) return;
    const nextFields = fieldsFor({ kind: "existing", record: conflictRecord });
    setEditor({ kind: "existing", record: conflictRecord });
    setFields(nextFields);
    setSavedFields(nextFields);
    setConflictSlug(null);
    setConflictRecord(null);
    setMessage("Loaded the latest server version.");
    if (user?.userId)
      clearAnnouncementRecoveryCopy(user.userId, editorKey({ kind: "existing", record: conflictRecord }));
    setRecovery(null);
  };

  const retryConflictLoad = async () => {
    if (!conflictSlug) return;
    const latest = await fetchLatest(conflictSlug);
    if (latest) setConflictRecord(latest);
    else setMessage("Could not load the latest server version. Your local edits are still here.");
  };

  const transition = async (record: AnnouncementAdmin, action: "publish" | "unpublish" | "delete") => {
    if (pendingAction) return;
    const actionKey = `${action}:${record.slug}`;
    setPendingAction(actionKey);
    setMessage(null);
    const method = action === "delete" ? "DELETE" : "POST";
    const path =
      action === "delete"
        ? `/api/admin/announcements/${encodeURIComponent(record.slug)}`
        : `/api/admin/announcements/${encodeURIComponent(record.slug)}/${action}`;
    try {
      const response = await apiRequest(path, { method, body: JSON.stringify({ revision: record.revision }) });
      if (!response.ok) {
        const error = await readApiError(response);
        if (response.status === 409) {
          if (editor?.kind === "existing" && editor.record.slug === record.slug) {
            setConflictSlug(record.slug);
            setConflictRecord(await fetchLatest(record.slug));
          }
          setMessage(
            "This announcement changed or its status no longer allows that action. The list has been refreshed.",
          );
          await loadRecords();
        } else {
          if (response.status === 401) refreshAuth();
          setMessage(error.error ?? "Could not update announcement. Try again.");
        }
        return;
      }
      setDeleteTarget(null);
      setMessage(
        action === "delete"
          ? "Announcement permanently deleted."
          : `Announcement ${action === "publish" ? "published" : "unpublished"}.`,
      );
      if (action === "delete" && user?.userId) {
        clearAnnouncementRecoveryCopy(user.userId, editorKey({ kind: "existing", record }));
      }
      if (editor?.kind === "existing" && editor.record.slug === record.slug) {
        if (action === "delete") {
          setEditor(null);
          setFields(EMPTY_FIELDS);
          setSavedFields(EMPTY_FIELDS);
          setRecovery(null);
        } else {
          const result = (await response.json()) as { announcement: AnnouncementAdmin };
          openExisting(result.announcement);
        }
      }
      await loadRecords();
    } catch {
      setMessage("Could not reach the server. Try again.");
    } finally {
      setPendingAction(null);
    }
  };

  const beginEditing = (record: AnnouncementAdmin) => {
    openExisting(record);
  };

  const beginNew = () => {
    openNew();
  };

  const returnToList = () => {
    if (saving) return;
    if (dirty) {
      setConfirmDiscard("leave");
      return;
    }
    setEditor(null);
    setRecovery(null);
  };

  const confirmDiscardAction = () => {
    if (confirmDiscard === "copy") {
      if (editor && user?.userId) clearAnnouncementRecoveryCopy(user.userId, editorKey(editor));
      setRecovery(null);
      setRecoveryNotice("Local recovery copy discarded.");
      setConfirmDiscard(null);
      return;
    }
    if (editor && user?.userId) clearAnnouncementRecoveryCopy(user.userId, editorKey(editor));
    setEditor(null);
    setFields(EMPTY_FIELDS);
    setSavedFields(EMPTY_FIELDS);
    setRecovery(null);
    setRecoveryNotice(null);
    setConfirmDiscard(null);
  };

  const visibleRecords = status === "all" ? records : records.filter((record) => record.status === status);

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-7xl flex-col gap-6 p-4 pb-24 sm:p-6 sm:pb-24 lg:p-8 lg:pb-8">
      <header className="flex flex-wrap items-center gap-3">
        {editor ? (
          <Button variant="ghost" onClick={returnToList}>
            Back to list
          </Button>
        ) : (
          <ButtonLink
            href="/admin"
            prefetch={false}
            variant="ghost"
            size="fieldIcon"
            aria-label="Back to admin console"
          >
            <Icon name="arrowLeft" size={20} />
          </ButtonLink>
        )}
        <div className="min-w-0 flex-1">
          <Heading as="h1" size="title">
            Announcements
          </Heading>
          <p className="text-muted mt-1 text-sm">Create, edit, and publish campus updates.</p>
        </div>
        {!editor ? (
          <Button onClick={beginNew} variant="primary">
            New announcement
          </Button>
        ) : null}
      </header>

      {!editor && message ? (
        <p role="status" aria-live="polite" className="text-on-surface-variant text-sm">
          {message}
        </p>
      ) : null}
      {editor && loadError ? <RetryAlert onRetry={() => void loadRecords()}>{loadError}</RetryAlert> : null}

      {editor ? (
        <AnnouncementEditor
          target={editor}
          fields={fields}
          dirty={dirty}
          saving={saving}
          errors={validationErrors}
          message={message}
          tab={editorTab}
          recovery={recovery}
          recoveryNotice={recoveryNotice}
          conflict={conflictRecord}
          conflictPending={conflictSlug !== null}
          onChange={setFields}
          onSave={save}
          onTabChange={setEditorTab}
          onRestoreRecovery={restoreRecovery}
          onDiscardRecovery={requestDiscardRecovery}
          onLoadLatest={reloadConflict}
          onRetryLatest={() => void retryConflictLoad()}
        />
      ) : (
        <AnnouncementList
          records={visibleRecords}
          status={status}
          loading={loading}
          error={loadError}
          pendingAction={pendingAction}
          onStatusChange={setStatus}
          onRetry={() => void loadRecords()}
          onCreate={beginNew}
          onEdit={beginEditing}
          onPublish={(record) => void transition(record, "publish")}
          onUnpublish={(record) => void transition(record, "unpublish")}
          onDelete={setDeleteTarget}
        />
      )}

      {deleteTarget ? (
        <DialogRoot onDismiss={() => setDeleteTarget(null)} backdropLabel="Cancel announcement deletion">
          <DialogPanel aria-labelledby="delete-announcement-title" aria-describedby="delete-announcement-description">
            <DialogHeader
              title="Delete announcement?"
              titleId="delete-announcement-title"
              description={
                <span id="delete-announcement-description">
                  This permanently deletes “{deleteTarget.title}” and its admin history.
                </span>
              }
            />
            <DialogActions>
              <Button data-dialog-initial-focus variant="ghost" onClick={() => setDeleteTarget(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                disabled={pendingAction !== null}
                onClick={() => void transition(deleteTarget, "delete")}
              >
                Delete permanently
              </Button>
            </DialogActions>
          </DialogPanel>
        </DialogRoot>
      ) : null}
      {confirmDiscard ? (
        <DialogRoot onDismiss={() => setConfirmDiscard(null)} backdropLabel="Cancel discarding announcement changes">
          <DialogPanel aria-labelledby="discard-announcement-title" aria-describedby="discard-announcement-description">
            <DialogHeader
              title={confirmDiscard === "copy" ? "Discard local recovery copy?" : "Discard unsaved changes?"}
              titleId="discard-announcement-title"
              description={
                <span id="discard-announcement-description">
                  {confirmDiscard === "copy"
                    ? "This removes the saved browser recovery copy. Your current form values remain open."
                    : "This discards the current form values and clears their local recovery copy."}
                </span>
              }
            />
            <DialogActions>
              <Button data-dialog-initial-focus variant="ghost" onClick={() => setConfirmDiscard(null)}>
                Cancel
              </Button>
              <Button variant="danger" onClick={confirmDiscardAction}>
                {confirmDiscard === "copy" ? "Discard local copy" : "Discard changes"}
              </Button>
            </DialogActions>
          </DialogPanel>
        </DialogRoot>
      ) : null}
    </main>
  );
}
