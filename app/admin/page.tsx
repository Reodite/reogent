import { AdminPageFrame } from "@/src/components/admin/admin-page-frame";
import { Icon, type IconName } from "@/src/components/icons";
import { Heading } from "@/src/components/ui/heading";
import Link from "next/link";

const TOOLS: { href: string; icon: IconName; label: string; description: string }[] = [
  {
    href: "/admin/announcements",
    icon: "announcement",
    label: "Announcements",
    description: "Create, edit, and publish updates.",
  },
  {
    href: "/admin/pulse",
    icon: "group",
    label: "Pulse",
    description: "Prepare rounds and manage visibility.",
  },
];

export default function AdminHomePage() {
  return (
    <AdminPageFrame>
      <header className="flex flex-col gap-2">
        <Heading as="h1" size="title">
          Admin console
        </Heading>
        <p className="text-muted max-w-prose text-sm leading-relaxed">Manage announcements and prepare Pulse rounds.</p>
      </header>

      <nav aria-label="Admin tools" className="grid gap-3 sm:grid-cols-2">
        {TOOLS.map((tool) => (
          <Link
            key={tool.href}
            href={tool.href}
            className="neu-panel bg-surface focus-visible:ring-primary/40 hover:bg-surface-container-low flex items-start gap-3 rounded-2xl p-4 transition-colors focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none"
          >
            <span
              aria-hidden="true"
              className="bg-surface-container text-primary flex size-10 shrink-0 items-center justify-center rounded-lg"
            >
              <Icon name={tool.icon} size={20} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="text-on-surface block text-base leading-6 font-medium">{tool.label}</span>
              <span className="text-muted mt-0.5 block text-sm">{tool.description}</span>
            </span>
            <Icon name="right" size={16} className="text-muted mt-2 shrink-0" />
          </Link>
        ))}
      </nav>
    </AdminPageFrame>
  );
}
