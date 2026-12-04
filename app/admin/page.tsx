import { Icon } from "@/src/components/icons";
import { ButtonLink } from "@/src/components/ui/button";
import { Heading } from "@/src/components/ui/heading";

export default function AdminHomePage() {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-5xl flex-col gap-8 p-6 sm:p-10">
      <header className="flex flex-col gap-2">
        <p className="text-muted text-sm font-medium">Reodite administration</p>
        <Heading as="h1" size="title">
          Admin console
        </Heading>
        <p className="text-on-surface-variant max-w-prose text-sm leading-relaxed">
          Manage announcements and prepare Pulse rounds.
        </p>
      </header>

      <nav aria-label="Admin tools" className="grid gap-4 sm:grid-cols-2">
        <ButtonLink
          href="/admin/announcements"
          variant="secondary"
          size="large"
          className="min-h-32 justify-between rounded-2xl p-6 text-left"
        >
          <span className="flex flex-col gap-2">
            <span className="text-lg">Announcements</span>
            <span className="text-on-surface-variant text-sm font-normal">Create, edit, and publish updates.</span>
          </span>
          <Icon name="announcement" size={24} />
        </ButtonLink>

        <ButtonLink
          href="/admin/pulse"
          variant="secondary"
          size="large"
          className="min-h-32 justify-between rounded-2xl p-6 text-left"
        >
          <span className="flex flex-col gap-2">
            <span className="text-lg">Pulse</span>
            <span className="text-on-surface-variant text-sm font-normal">Prepare rounds and manage visibility.</span>
          </span>
          <Icon name="group" size={24} />
        </ButtonLink>
      </nav>
    </main>
  );
}
