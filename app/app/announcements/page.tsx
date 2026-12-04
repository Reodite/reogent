import { AnnouncementsFeed } from "@/src/components/unity/announcements";
import { getAnnouncements } from "@/src/server/announcements";
import type { Metadata } from "next";
import { connection } from "next/server";

export const metadata: Metadata = {
  title: "Announcements | Reodite",
  description: "Updates from the Reodite developers.",
};

export default async function AnnouncementsPage() {
  await connection();
  return <AnnouncementsFeed announcements={await getAnnouncements()} />;
}
