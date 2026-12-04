import { connectDatabase } from "@/src/server/db";
import { AnnouncementRecord } from "@/src/server/db/models";

/** A published announcement and its public feed metadata. */
export interface Announcement {
  slug: string;
  title: string;
  date: string;
  summary: string;
  author: string;
  content: string;
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function toPublicAnnouncement(record: {
  slug: string;
  title: string;
  date: string;
  summary: string;
  author: string;
  content: string;
}): Announcement {
  return {
    slug: record.slug,
    title: record.title,
    date: record.date,
    summary: record.summary,
    author: record.author,
    content: record.content,
  };
}

/** Reads published announcements newest first with a stable slug tie-break. */
export async function getAnnouncements(): Promise<Announcement[]> {
  await connectDatabase();
  const records = await AnnouncementRecord.find({ status: "published" })
    .select({ _id: 0, slug: 1, title: 1, date: 1, summary: 1, author: 1, content: 1 })
    .sort({ date: -1, slug: 1 })
    .lean();
  return records.map(toPublicAnnouncement);
}

/** Finds a published announcement by its canonical slug. */
export async function getAnnouncement(slug: string): Promise<Announcement | undefined> {
  if (!SLUG.test(slug)) return undefined;
  await connectDatabase();
  const record = await AnnouncementRecord.findOne({ slug, status: "published" })
    .select({ _id: 0, slug: 1, title: 1, date: 1, summary: 1, author: 1, content: 1 })
    .lean();
  return record ? toPublicAnnouncement(record) : undefined;
}
