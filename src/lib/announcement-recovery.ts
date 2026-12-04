export type AnnouncementRecoveryFields = {
  slug: string;
  title: string;
  date: string;
  summary: string;
  author: string;
  content: string;
};

export type AnnouncementRecoveryCopy = {
  version: 1;
  accountId: string;
  editorKey: string;
  baseRevision: number | null;
  copyId: string;
  fields: AnnouncementRecoveryFields;
};

const STORAGE_PREFIX = "reodite.admin.announcement-recovery.v1";
const FIELD_NAMES = ["slug", "title", "date", "summary", "author", "content"] as const;

function storageKey(accountId: string, editorKey: string): string {
  return `${STORAGE_PREFIX}:${encodeURIComponent(accountId)}:${encodeURIComponent(editorKey)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseFields(value: unknown): AnnouncementRecoveryFields | null {
  if (!isRecord(value) || !FIELD_NAMES.every((field) => typeof value[field] === "string")) return null;
  return {
    slug: value.slug as string,
    title: value.title as string,
    date: value.date as string,
    summary: value.summary as string,
    author: value.author as string,
    content: value.content as string,
  };
}

function parseCopy(value: unknown): AnnouncementRecoveryCopy | null {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    typeof value.accountId !== "string" ||
    typeof value.editorKey !== "string" ||
    (value.baseRevision !== null &&
      (!Number.isSafeInteger(value.baseRevision) || (value.baseRevision as number) < 0)) ||
    typeof value.copyId !== "string"
  ) {
    return null;
  }
  const fields = parseFields(value.fields);
  if (!fields) return null;
  return {
    version: 1,
    accountId: value.accountId,
    editorKey: value.editorKey,
    baseRevision: value.baseRevision as number | null,
    copyId: value.copyId,
    fields,
  };
}

function currentStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readAnnouncementRecoveryCopy(accountId: string, editorKey: string): AnnouncementRecoveryCopy | null {
  const storage = currentStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(storageKey(accountId, editorKey));
    if (!raw) return null;
    const copy = parseCopy(JSON.parse(raw));
    return copy?.accountId === accountId && copy.editorKey === editorKey ? copy : null;
  } catch {
    return null;
  }
}

export function writeAnnouncementRecoveryCopy(
  accountId: string,
  editorKey: string,
  baseRevision: number | null,
  fields: AnnouncementRecoveryFields,
): AnnouncementRecoveryCopy | null {
  const storage = currentStorage();
  if (!storage || !accountId || !editorKey) return null;
  try {
    const copy: AnnouncementRecoveryCopy = {
      version: 1,
      accountId,
      editorKey,
      baseRevision,
      copyId: crypto.randomUUID(),
      fields,
    };
    storage.setItem(storageKey(accountId, editorKey), JSON.stringify(copy));
    return copy;
  } catch {
    return null;
  }
}

export function clearAnnouncementRecoveryCopy(accountId: string, editorKey: string, expectedCopyId?: string): boolean {
  const storage = currentStorage();
  if (!storage) return false;
  const key = storageKey(accountId, editorKey);
  try {
    if (expectedCopyId) {
      const current = storage.getItem(key);
      if (!current || parseCopy(JSON.parse(current))?.copyId !== expectedCopyId) return false;
    }
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
