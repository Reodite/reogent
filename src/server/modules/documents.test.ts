import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DataReader, SearchClient } from "../core/types";
import { sanitizeMeiliId } from "../ingest";
import { documents, documentSearchSections, readDocuments } from "./documents";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const host = "workday.students.ubc.ca";
const title = "Synthetic Workday guide";
const body = "## Registration\n\n1. Select a course.\n2. Review its prerequisites.\n\nConditions apply.\n";
const sourceUrl = "https://workday.students.ubc.ca/guide/?view=student";
const id = `documents:${host}:${hash(`${host}\n${sourceUrl}`).slice(0, 24)}`;
const markdownId = `${hash(id)}.md`;
function row(overrides: Record<string, unknown> = {}) {
  return {
    id,
    host,
    source_url: sourceUrl,
    title,
    content_sha256: hash(`${title}\n${body}`),
    markdown_id: markdownId,
    campus: "vancouver",
    source_modified_at: "2026-05-19T20:07+00:00",
    retrieved_at: "2026-09-11T05:07:27.466Z",
    source_records: [{ path: "campus-services/student_services_pages.json", id: null }],
    links: [{ text: "Help", url: "https://workday.students.ubc.ca/help" }],
    warnings: ["Images remain source links; no OCR."],
    alternate_urls: ["https://workday.students.ubc.ca/old-guide/"],
    ...overrides,
  };
}
function store(rows: unknown[] = [row()], overrides: Record<string, unknown> = {}): DataReader {
  const index = {
    format: "documents-index-v1",
    hosts: [
      {
        host,
        folder: `documents/${host}`,
        articles_path: `documents/${host}/articles.json`,
        markdown_path: `documents/${host}/markdown`,
        articles: rows.length,
      },
    ],
  };
  const tables: Record<string, unknown> = {
    "documents-index.json": index,
    [`documents/${host}/articles.json`]: rows,
    [`documents/${host}/markdown/${markdownId}`]: body,
    ...overrides,
  };
  return {
    getJson: vi.fn(async (key) => {
      if (!Object.hasOwn(tables, key)) throw new Error(`Missing dataset ${key}`);
      return tables[key];
    }),
    getText: vi.fn(async (key) => {
      if (!Object.hasOwn(tables, key)) throw new Error(`Missing dataset ${key}`);
      return tables[key] as string;
    }),
    list: vi.fn(),
  };
}
const expected = {
  original_id: id,
  category: "documents",
  format: "markdown",
  hostname: host,
  title,
  content_markdown: body,
  content_sha256: hash(`${title}\n${body}`),
  source_url: sourceUrl,
  campus: "vancouver",
  source_modified_at: "2026-05-19T20:07+00:00",
  retrieved_at: "2026-09-11T05:07:27.466Z",
  source_records: [{ path: "campus-services/student_services_pages.json", id: null }],
  links: [{ text: "Help", url: "https://workday.students.ubc.ca/help" }],
  warnings: ["Images remain source links; no OCR."],
  alternate_urls: ["https://workday.students.ubc.ca/old-guide/"],
};
async function collect(input: DataReader) {
  return Array.fromAsync(readDocuments(input));
}

afterEach(() => vi.unstubAllEnvs());

describe("unified host document ingestion", () => {
  it("preserves complete Markdown, identities, timestamps and provenance", async () => {
    const articles = await collect(store());
    expect(articles).toEqual([{ id, doc: expected }]);
    expect(articles[0]!.doc).not.toHaveProperty("subcategory");
    expect(articles[0]!.doc).not.toHaveProperty("source_id");
    expect(articles[0]!.doc).not.toHaveProperty("document_category");
  });

  it("rejects a markdown_id that does not match the document ID", async () => {
    const article = row({ markdown_id: `${hash("other body")}.md` });
    await expect(collect(store([article]))).rejects.toThrow(/markdown_id mismatch/);
  });

  it("supports an explicitly empty snapshot", async () => {
    expect(await collect(store([], { "documents-index.json": { format: "documents-index-v1", hosts: [] } }))).toEqual(
      [],
    );
    expect(documents.indices[0].replace).toBe(true);
  });

  it("declares the host facets the app queries", () => {
    expect(documents.indices[0].settings.filterableAttributes).toEqual(["hostname", "source_url"]);
  });

  it("rejects duplicate document IDs before publication", async () => {
    await expect(collect(store([row(), row()]))).rejects.toThrow(/Duplicate document ID/);
  });

  it("rejects a missing documents index", async () => {
    await expect(collect(store([row()], { "documents-index.json": undefined }))).rejects.toThrow();
  });
});

describe("complete searchable text", () => {
  it("indexes the tail of long documents and overlaps boundary phrases", () => {
    const content = `${"first ".repeat(1998)}boundaryneedle ${"middle ".repeat(70000)}tailneedle`;
    const sections = Object.values(documentSearchSections(content));
    expect(sections.length).toBeGreaterThan(2);
    expect(sections.every((section) => section.length <= 12_000)).toBe(true);
    expect(sections.some((section) => section.includes("boundaryneedle"))).toBe(true);
    expect(sections.at(-1)).toContain("tailneedle");
    expect(sections.map((section, index) => (index === 0 ? section : section.slice(500))).join("")).toBe(content);
  });

  it("keeps searchable fields valid UTF-8 without changing the source Markdown", async () => {
    const content = `${"x".repeat(11999)}🦉${"y".repeat(1000)}`;
    expect(Object.values(documentSearchSections(content)).every((section) => section.isWellFormed())).toBe(true);
    const article = {
      id,
      doc: { ...expected, content_markdown: content, content_sha256: hash(`${title}\n${content}`) },
    };
    const indexed = documents.indices[0].transform(article);
    expect(indexed?.doc).toMatchObject({ content_markdown: content, content_sha256: article.doc.content_sha256 });
  });
});

describe("indexed full document retrieval", () => {
  const tool = documents.tools[0];
  function client(value = expected) {
    const getDocument = vi.fn().mockResolvedValue({
      ...value,
      id: sanitizeMeiliId(value.original_id),
      search_sections: documentSearchSections(value.content_markdown),
    });
    const index = vi.fn(() => ({ getDocument }));
    return { getDocument, index, search: { index } as unknown as SearchClient };
  }

  it.each(["development", "production"])("retrieves full content without filesystem access in %s", async (mode) => {
    vi.stubEnv("NODE_ENV", mode);
    vi.stubEnv("DATA_PATH", "/nonexistent-corpus");
    const f = client();
    expect(await tool.execute({ article_id: id }, f.search)).toEqual(expected);
    expect(f.index).toHaveBeenCalledExactlyOnceWith("documents");
    expect(f.getDocument).toHaveBeenCalledExactlyOnceWith(sanitizeMeiliId(id));
  });

  it("omits the ingest digest and search sections from retrieved documents", async () => {
    const f = client();
    f.getDocument.mockResolvedValue({
      ...expected,
      id: sanitizeMeiliId(id),
      search_sections: documentSearchSections(body),
      ingest_digest: "a".repeat(64),
    });

    const result = await tool.execute({ article_id: id }, f.search);

    expect(result).toEqual(expected);
    expect(result).not.toHaveProperty("ingest_digest");
    expect(result).not.toHaveProperty("search_sections");
  });

  it.each([
    undefined,
    "133",
    "student-support:service:133",
    "prose:workday:133",
    "documents:official-web:1234567890abcdef12345678",
    "documents:workday.students.ubc.ca:bad",
    "documents:Workday.students.ubc.ca:1234567890abcdef12345678",
    `${id}\u0000`,
  ])("rejects incomplete or invalid identifiers %j before searching", async (article_id) => {
    const f = client();
    await expect(tool.execute({ article_id }, f.search)).rejects.toThrow();
    expect(f.index).not.toHaveBeenCalled();
  });

  it("rejects identity mismatches and corrupt indexed bodies", async () => {
    const mismatch = client({ ...expected, original_id: `documents:${host}:${"0".repeat(24)}` });
    mismatch.getDocument.mockResolvedValue({
      ...expected,
      original_id: `documents:${host}:${"0".repeat(24)}`,
      id: sanitizeMeiliId(id),
    });
    await expect(tool.execute({ article_id: id }, mismatch.search)).rejects.toThrow("identity mismatch");
    const f = client();
    f.getDocument.mockResolvedValue({ ...expected, content_markdown: "Corrupt" });
    await expect(tool.execute({ article_id: id }, f.search)).rejects.toThrow("content hash mismatch");
  });

  it("propagates missing indexed documents", async () => {
    const f = client();
    f.getDocument.mockRejectedValue(new Error("document_not_found"));
    await expect(tool.execute({ article_id: id }, f.search)).rejects.toThrow("document_not_found");
  });
});
