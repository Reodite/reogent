import type { AnnouncementRecoveryFields } from "@/src/lib/announcement-recovery";
import type { AnnouncementStatus } from "@/src/server/announcements/publishing";

export type StatusFilter = "all" | AnnouncementStatus;

export type AnnouncementAdmin = AnnouncementRecoveryFields & {
  status: AnnouncementStatus;
  revision: number;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
};

export type EditorTarget = { kind: "new" } | { kind: "existing"; record: AnnouncementAdmin };

export const STATUS_LABEL: Record<AnnouncementStatus, string> = {
  draft: "Draft",
  published: "Published",
  unpublished: "Unpublished",
};

export const EMPTY_FIELDS: AnnouncementRecoveryFields = {
  slug: "",
  title: "",
  date: "",
  summary: "",
  author: "",
  content: "",
};

export function editorKey(target: EditorTarget): string {
  return target.kind === "new" ? "new-announcement" : `announcement:${target.record.slug}`;
}

export function fieldsFor(target: EditorTarget): AnnouncementRecoveryFields {
  return target.kind === "new"
    ? EMPTY_FIELDS
    : {
        slug: target.record.slug,
        title: target.record.title,
        date: target.record.date,
        summary: target.record.summary,
        author: target.record.author,
        content: target.record.content,
      };
}

export function sameFields(a: AnnouncementRecoveryFields, b: AnnouncementRecoveryFields): boolean {
  return (
    a.slug === b.slug &&
    a.title === b.title &&
    a.date === b.date &&
    a.summary === b.summary &&
    a.author === b.author &&
    a.content === b.content
  );
}
