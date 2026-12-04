import { connectDatabase } from "@/src/server/db";
import { AnnouncementRecord } from "@/src/server/db/models";
import type { InferSchemaType as InferMongooseSchemaType } from "mongoose";

export const MAX_ANNOUNCEMENT_REQUEST_BYTES = 64 * 1024;
export const MAX_ANNOUNCEMENT_CONTENT_BYTES = 48 * 1024;

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CREATE_FIELDS = ["slug", "title", "date", "summary", "author", "content"] as const;
const PATCH_FIELDS = ["title", "date", "summary", "author", "content"] as const;

export type AnnouncementStatus = "draft" | "published" | "unpublished";
export type AnnouncementStatusFilter = AnnouncementStatus | "all";
export type AnnouncementDocument = InferMongooseSchemaType<typeof AnnouncementRecord.schema>;
export type AnnouncementCreate = Omit<AnnouncementEditable, "slug"> & { slug: string };
export type AnnouncementPatch = Partial<Omit<AnnouncementEditable, "slug">>;
type AnnouncementEditable = {
  slug: string;
  title: string;
  date: string;
  summary: string;
  author: string;
  content: string;
};

const ANNOUNCEMENT_STATUSES = new Set<AnnouncementStatus>(["draft", "published", "unpublished"]);

export function isAnnouncementStatusFilter(value: string): value is AnnouncementStatusFilter {
  return value === "all" || ANNOUNCEMENT_STATUSES.has(value as AnnouncementStatus);
}

export class AnnouncementError extends Error {
  constructor(
    readonly code: "validation" | "not_found" | "conflict",
    message: string,
    readonly fields?: string[],
  ) {
    super(message);
    this.name = "AnnouncementError";
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}

function normalize(raw: unknown, fields: readonly string[], requiredFields: readonly string[]): Record<string, string> {
  if (!isObject(raw)) throw new AnnouncementError("validation", "Body must be an object", ["body"]);
  const errors: string[] = [];
  const values: Record<string, string> = {};

  for (const key of Object.keys(raw)) {
    if (!fields.includes(key)) errors.push(`${key} is not allowed`);
  }
  for (const field of fields) {
    if (!Object.hasOwn(raw, field)) continue;
    const value = raw[field];
    if (typeof value !== "string") {
      errors.push(`${field} must be a string`);
      continue;
    }
    if (field === "content" && Buffer.byteLength(value, "utf8") > MAX_ANNOUNCEMENT_CONTENT_BYTES) {
      errors.push(`content must not exceed ${MAX_ANNOUNCEMENT_CONTENT_BYTES} UTF-8 bytes`);
      continue;
    }
    const normalized = value.trim();
    if (!normalized) {
      errors.push(`${field} must be a non-empty string`);
      continue;
    }
    if (field === "slug" && !SLUG.test(normalized)) errors.push("slug must be lowercase letters, numbers, and hyphens");
    if (field === "date" && !validDate(normalized)) errors.push("date must be a valid YYYY-MM-DD calendar date");
    Object.assign(values, { [field]: normalized });
  }

  for (const field of requiredFields) {
    if (!Object.hasOwn(values, field)) errors.push(`${field} is required`);
  }
  if (requiredFields.length === 0 && Object.keys(values).length === 0)
    errors.push("At least one editable field is required");
  if (errors.length) throw new AnnouncementError("validation", "Invalid announcement", errors);
  return values;
}

export function validateAnnouncementCreate(raw: unknown): AnnouncementCreate {
  const values = normalize(raw, CREATE_FIELDS, CREATE_FIELDS);
  const required = (field: (typeof CREATE_FIELDS)[number]) => {
    const value = values[field];
    if (value === undefined) throw new Error(`Validated announcement is missing ${field}`);
    return value;
  };
  return {
    slug: required("slug"),
    title: required("title"),
    date: required("date"),
    summary: required("summary"),
    author: required("author"),
    content: required("content"),
  };
}

export function validateAnnouncementPatch(raw: unknown): AnnouncementPatch {
  const values = normalize(raw, PATCH_FIELDS, []);
  return Object.fromEntries(
    PATCH_FIELDS.filter((field) => Object.hasOwn(values, field)).flatMap((field) => {
      const value = values[field];
      return value === undefined ? [] : [[field, value]];
    }),
  ) as AnnouncementPatch;
}

function toAdminDocument(document: AnnouncementDocument) {
  return {
    slug: document.slug,
    title: document.title,
    date: document.date,
    summary: document.summary,
    author: document.author,
    content: document.content,
    status: document.status as AnnouncementStatus,
    revision: document.revision ?? 0,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
    publishedAt: document.publishedAt,
  };
}

function revisionFilter(revision: number) {
  return revision === 0 ? { $or: [{ revision: 0 }, { revision: { $exists: false } }] } : { revision };
}

export async function listAnnouncements(status: AnnouncementStatusFilter = "all") {
  if (!isAnnouncementStatusFilter(status)) {
    throw new AnnouncementError("validation", "Invalid announcement status filter", ["status"]);
  }
  await connectDatabase();
  const filter = status === "all" ? {} : { status };
  const documents = await AnnouncementRecord.find(filter).sort({ date: -1, slug: 1 }).lean();
  return documents.map((document) => toAdminDocument(document as AnnouncementDocument));
}

export async function createAnnouncement(input: AnnouncementCreate) {
  await connectDatabase();
  try {
    const document = await AnnouncementRecord.create({ ...input, status: "draft", revision: 0, publishedAt: null });
    return toAdminDocument(document.toObject() as AnnouncementDocument);
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === 11000) {
      throw new AnnouncementError("conflict", "An announcement with this slug already exists", ["slug"]);
    }
    throw error;
  }
}

export async function updateAnnouncement(slug: string, expectedRevision: number, patch: AnnouncementPatch) {
  await connectDatabase();
  const document = await AnnouncementRecord.findOneAndUpdate(
    { slug, ...revisionFilter(expectedRevision) },
    { $set: { ...patch, revision: expectedRevision + 1, updatedAt: new Date() } },
    { returnDocument: "after", runValidators: true },
  ).lean();
  if (!document) {
    if (!(await AnnouncementRecord.exists({ slug })))
      throw new AnnouncementError("not_found", "Announcement not found");
    throw new AnnouncementError("conflict", "Announcement changed since it was loaded");
  }
  return toAdminDocument(document as AnnouncementDocument);
}

export async function deleteAnnouncement(slug: string, expectedRevision: number) {
  await connectDatabase();
  const deleted = await AnnouncementRecord.findOneAndDelete({
    slug,
    status: { $in: ["draft", "unpublished"] },
    ...revisionFilter(expectedRevision),
  }).lean();
  if (deleted) return toAdminDocument(deleted as AnnouncementDocument);
  const existing = await AnnouncementRecord.findOne({ slug }).select({ status: 1, revision: 1 }).lean();
  if (!existing) throw new AnnouncementError("not_found", "Announcement not found");
  throw new AnnouncementError("conflict", "Announcement changed or must be unpublished before deletion");
}

async function transitionAnnouncement(
  slug: string,
  expectedRevision: number,
  from: AnnouncementStatus[],
  to: AnnouncementStatus,
) {
  await connectDatabase();
  const now = new Date();
  const update =
    to === "published"
      ? { $set: { status: to, publishedAt: now, updatedAt: now, revision: expectedRevision + 1 } }
      : { $set: { status: to, updatedAt: now, revision: expectedRevision + 1 } };
  const document = await AnnouncementRecord.findOneAndUpdate(
    { slug, status: { $in: from }, ...revisionFilter(expectedRevision) },
    update,
    { returnDocument: "after", runValidators: true },
  ).lean();
  if (document) return toAdminDocument(document as AnnouncementDocument);
  if (!(await AnnouncementRecord.exists({ slug }))) throw new AnnouncementError("not_found", "Announcement not found");
  throw new AnnouncementError(
    "conflict",
    `Cannot transition announcement to ${to} from the current revision or status`,
  );
}

export function publishAnnouncement(slug: string, expectedRevision: number) {
  return transitionAnnouncement(slug, expectedRevision, ["draft", "unpublished"], "published");
}

export function unpublishAnnouncement(slug: string, expectedRevision: number) {
  return transitionAnnouncement(slug, expectedRevision, ["published"], "unpublished");
}
