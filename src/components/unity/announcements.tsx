import { Icon } from "@/src/components/icons";
import { BackLink } from "@/src/components/ui/button";
import { Heading } from "@/src/components/ui/heading";
import { WorkspaceCanvas, WorkspacePage } from "@/src/components/ui/workspace";
import { AnnouncementMarkdown } from "@/src/components/unity/announcement-markdown";
import type { Announcement } from "@/src/server/announcements";
import Link from "next/link";

const dateFormat = new Intl.DateTimeFormat("en-CA", { dateStyle: "long", timeZone: "UTC" });

function AnnouncementByline({ date, author }: Pick<Announcement, "date" | "author">) {
  return (
    <span className="text-muted inline-flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      <time dateTime={date}>{dateFormat.format(new Date(date))}</time>
      <span aria-hidden="true">·</span>
      <span>{author}</span>
    </span>
  );
}

/** Renders a newest-first feed of full-card announcement links. */
export function AnnouncementsFeed({ announcements }: { announcements: Announcement[] }) {
  return (
    <WorkspacePage composition="single" title="Announcements" description="Updates from the Reodite developers.">
      <WorkspaceCanvas padding="md" role="region" aria-label="Announcements feed" tabIndex={0}>
        {announcements.length ? (
          <ol className="mx-auto flex w-full max-w-3xl flex-col gap-4">
            {announcements.map((announcement) => (
              <li key={announcement.slug}>
                <Link
                  href={`/app/announcements/${announcement.slug}`}
                  aria-labelledby={`announcement-${announcement.slug}`}
                  className="neu-raised neu-shadow-on-surface-container-low bg-surface hover:bg-surface-container-high focus-visible:ring-primary/40 block rounded-xl p-4 transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-offset-2 sm:p-6"
                >
                  <Heading id={`announcement-${announcement.slug}`} className="break-words">
                    {announcement.title}
                  </Heading>
                  <p className="mt-1">
                    <AnnouncementByline {...announcement} />
                  </p>
                  <p className="text-on-surface-variant mt-3 text-sm leading-relaxed break-words">
                    {announcement.summary}
                  </p>
                  <span className="text-primary mt-4 inline-flex items-center gap-1.5 text-sm font-medium">
                    Read announcement
                    <Icon name="right" size={16} />
                  </span>
                </Link>
              </li>
            ))}
          </ol>
        ) : (
          <div className="mx-auto w-full max-w-prose py-8 text-center">
            <Heading>No announcements yet</Heading>
            <p className="text-muted mt-2 text-sm">Check back for updates from the Reodite team.</p>
          </div>
        )}
      </WorkspaceCanvas>
    </WorkspacePage>
  );
}

/** Renders a complete announcement with safe Markdown and a stable return destination. */
export function AnnouncementDetails({ announcement }: { announcement: Announcement }) {
  return (
    <WorkspacePage
      composition="single"
      title={announcement.title}
      description={<AnnouncementByline {...announcement} />}
      keepDescriptionOnPhones
      leading={<BackLink href="/app/announcements" label="Back to Announcements" />}
    >
      <WorkspaceCanvas padding="md" role="region" aria-label="Announcement details" tabIndex={0}>
        <article className="mx-auto w-full max-w-[70ch] text-sm">
          <p className="text-on-surface-variant mb-6 text-base leading-relaxed break-words">{announcement.summary}</p>
          <AnnouncementMarkdown content={announcement.content} />
        </article>
      </WorkspaceCanvas>
    </WorkspacePage>
  );
}
