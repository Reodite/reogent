"use client";

import { useAppAuth } from "@/src/components/auth/app-auth";
import { Button } from "@/src/components/ui/button";
import { DialogActions, DialogHeader, DialogPanel, DialogRoot } from "@/src/components/ui/dialog";
import { RetryAlert, StatusLine } from "@/src/components/ui/feedback";
import {
  clearAnnouncementRecoveryCopy,
  readAnnouncementRecoveryCopy,
  writeAnnouncementRecoveryCopy,
  type AnnouncementRecoveryFields,
} from "@/src/lib/announcement-recovery";
import { useCallback, useEffect, useRef, useState } from "react";
import { AdminPageHeader } from "./admin-chrome";
import { AdminPageFrame } from "./admin-page-frame";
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
  const attemptedRecoveryKeys = useRef(new Set<string>());
  const recoveryCopyIds = useRef(new Map<string, string>());
  const [conflictSlug, setConflictSlug] = useState<string | null>(null);
  const [conflictRecord, setConflictRecord] = useState<AnnouncementAdmin | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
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
    if (!editor || !user?.userId || !dirty) return;
    const accountId = user.userId;
    const key = editorKey(editor);
    const baseRevision = editor.kind === "existing" ? editor.record.revision : null;
    const timer = window.setTimeout(() => {
      const copy = writeAnnouncementRecoveryCopy(accountId, key, baseRevision, fields);
      if (copy) recoveryCopyIds.current.set(key, copy.copyId);
      else setMessage("Could not save local recovery in this browser. Your edits remain here.");
    }, 180);
    return () => window.clearTimeout(timer);
  }, [dirty, editor, fields, user?.userId]);

  const openNew = () => {
    setEditor({ kind: "new" });
    setFields(EMPTY_FIELDS);
    setSavedFields(EMPTY_FIELDS);
    setValidationErrors([]);
    setMessage(null);
    setConflictRecord(null);
    setEditorTab("form");
  };

  const openExisting = (record: AnnouncementAdmin) => {
    const key = editorKey({ kind: "existing", record });
    const serverFields = fieldsFor({ kind: "existing", record });
    const copy =
      user?.userId && !attemptedRecoveryKeys.current.has(key) ? readAnnouncementRecoveryCopy(user.userId, key) : null;
    attemptedRecoveryKeys.current.add(key);
    const recover = copy?.baseRevision === record.revision;
    if (copy && user?.userId) clearAnnouncementRecoveryCopy(user.userId, key, copy.copyId);
    const nextFields = recover ? copy.fields : serverFields;
    if (recover && copy) recoveryCopyIds.current.set(key, copy.copyId);
    setEditor({ kind: "existing", record });
    setFields(nextFields);
    setSavedFields(serverFields);
    setValidationErrors([]);
    setMessage(null);
    setConflictRecord(null);
    setEditorTab("form");
  };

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
          if (submittedCopy) {
            clearAnnouncementRecoveryCopy(accountId, key, submittedCopy.copyId);
            if (recoveryCopyIds.current.get(key) === submittedCopy.copyId) recoveryCopyIds.current.delete(key);
          }
        } else if (sameEditor) {
          if (submittedCopy) clearAnnouncementRecoveryCopy(accountId, key, submittedCopy.copyId);
          const rebasedCopy = writeAnnouncementRecoveryCopy(
            accountId,
            editorKey({ kind: "existing", record: saved }),
            saved.revision,
            fieldsRef.current,
          );
          if (rebasedCopy) recoveryCopyIds.current.set(key, rebasedCopy.copyId);
          if (!rebasedCopy) setMessage("Local recovery is unavailable in this browser.");
        } else if (submittedCopy) {
          clearAnnouncementRecoveryCopy(accountId, key, submittedCopy.copyId);
        }
      }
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
    const key = editorKey({ kind: "existing", record: conflictRecord });
    const copyId = recoveryCopyIds.current.get(key);
    if (user?.userId && copyId) clearAnnouncementRecoveryCopy(user.userId, key, copyId);
    recoveryCopyIds.current.delete(key);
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
        const key = editorKey({ kind: "existing", record });
        const copyId = recoveryCopyIds.current.get(key);
        if (copyId) clearAnnouncementRecoveryCopy(user.userId, key, copyId);
        recoveryCopyIds.current.delete(key);
      }
      if (editor?.kind === "existing" && editor.record.slug === record.slug) {
        if (action === "delete") {
          setEditor(null);
          setFields(EMPTY_FIELDS);
          setSavedFields(EMPTY_FIELDS);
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
      setConfirmDiscard(true);
      return;
    }
    setEditor(null);
  };

  const confirmDiscardAction = () => {
    if (editor && user?.userId) {
      const key = editorKey(editor);
      const copyId = recoveryCopyIds.current.get(key);
      if (copyId) clearAnnouncementRecoveryCopy(user.userId, key, copyId);
      recoveryCopyIds.current.delete(key);
    }
    setEditor(null);
    setFields(EMPTY_FIELDS);
    setSavedFields(EMPTY_FIELDS);
    setConfirmDiscard(false);
  };

  const visibleRecords = status === "all" ? records : records.filter((record) => record.status === status);

  return (
    <AdminPageFrame reserveBottom>
      <AdminPageHeader
        back={
          editor
            ? { label: "Back to announcement list", onBack: returnToList }
            : { label: "Back to admin console", href: "/admin" }
        }
        title="Announcements"
        description="Create, edit, and publish campus updates."
        actions={
          editor ? null : (
            <Button onClick={beginNew} variant="primary">
              New announcement
            </Button>
          )
        }
      />

      {!editor && message ? <StatusLine>{message}</StatusLine> : null}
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
          conflict={conflictRecord}
          conflictPending={conflictSlug !== null}
          onChange={setFields}
          onSave={save}
          onTabChange={setEditorTab}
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
        <DialogRoot onDismiss={() => setConfirmDiscard(false)} backdropLabel="Cancel discarding announcement changes">
          <DialogPanel aria-labelledby="discard-announcement-title" aria-describedby="discard-announcement-description">
            <DialogHeader
              title="Discard unsaved changes?"
              titleId="discard-announcement-title"
              description={
                <span id="discard-announcement-description">
                  This discards the current form values and clears their local recovery copy.
                </span>
              }
            />
            <DialogActions>
              <Button data-dialog-initial-focus variant="ghost" onClick={() => setConfirmDiscard(false)}>
                Cancel
              </Button>
              <Button variant="danger" onClick={confirmDiscardAction}>
                Discard changes
              </Button>
            </DialogActions>
          </DialogPanel>
        </DialogRoot>
      ) : null}
    </AdminPageFrame>
  );
}
