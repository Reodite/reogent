import { Heading } from "@/src/components/ui/heading";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

export function AnnouncementMarkdown({ content }: { content: string }) {
  return (
    <div className="assistant-markdown">
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          h1: ({ children }) => <Heading>{children}</Heading>,
          table: ({ children }) => (
            // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users scroll wide tables within the article.
            <section className="markdown-table-wrap" aria-label="Announcement table" tabIndex={0}>
              <table>{children}</table>
            </section>
          ),
          pre: ({ children }) => (
            // biome-ignore lint/a11y/noNoninteractiveTabindex lint/a11y/useSemanticElements: The named pre retains code formatting and supports keyboard scrolling.
            <pre role="region" aria-label="Code example" tabIndex={0}>
              {children}
            </pre>
          ),
        }}
      >
        {content}
      </Markdown>
    </div>
  );
}
