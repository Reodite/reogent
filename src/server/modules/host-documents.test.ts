import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { DataReader } from "../core/types";
import { readHostDocuments, type HostDocument } from "./host-documents";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const documentId = (host: string, sourceUrl: string) =>
  `documents:${host}:${sha256(`${host}\n${sourceUrl}`).slice(0, 24)}`;

function makeDocument(overrides: Partial<HostDocument> = {}): HostDocument {
  const host = overrides.host ?? "support.ubc.ca";
  const source_url = overrides.source_url ?? `https://${host}/guidance/`;
  const title = overrides.title ?? "Graduate student guidance";
  const content_markdown =
    overrides.content_markdown ?? "  # Guidance\r\n\r\nCafé, staff and alumni.\n\n---\n\tKeep this spacing.  ";
  const id = overrides.id ?? documentId(host, source_url);
  return {
    id,
    host,
    source_url,
    title,
    content_sha256: overrides.content_sha256 ?? sha256(`${title}\n${content_markdown}`),
    markdown_id: overrides.markdown_id ?? `${sha256(id)}.md`,
    campus: overrides.campus === undefined ? "vancouver" : overrides.campus,
    source_modified_at: overrides.source_modified_at === undefined ? null : overrides.source_modified_at,
    retrieved_at: overrides.retrieved_at ?? "2026-09-20T14:42:18.576Z",
    source_records: overrides.source_records ?? [{ path: "campus-services/student_services_pages.json", id: 7 }],
    links: overrides.links ?? [{ text: "Help", url: "https://support.ubc.ca/help/" }],
    warnings: overrides.warnings ?? ["Source modification date unavailable."],
    alternate_urls: overrides.alternate_urls ?? [`https://${host}/old-guidance/`],
    content_markdown,
  };
}

function stored(document: HostDocument): Record<string, unknown> {
  const { content_markdown: _content, ...row } = document;
  return row;
}

interface CorpusOptions {
  chunkSize?: number;
  fullChunkPaths?: boolean;
}

function corpus(documents: HostDocument[] = [makeDocument()], options: CorpusOptions = {}) {
  const grouped = new Map<string, HostDocument[]>();
  for (const document of documents) {
    grouped.set(document.host, [...(grouped.get(document.host) ?? []), document]);
  }
  const index = {
    format: "documents-index-v1",
    hosts: [] as Record<string, unknown>[],
  };
  const json = new Map<string, unknown>();
  const texts = new Map<string, string>();
  for (const [host, hostDocuments] of grouped) {
    const folder = `documents/${host}`;
    index.hosts.push({
      host,
      folder,
      articles_path: `${folder}/articles.json`,
      markdown_path: `${folder}/markdown`,
      articles: hostDocuments.length,
    });
    const rows = hostDocuments.map(stored);
    if (options.chunkSize) {
      const chunks: string[] = [];
      const size = options.chunkSize;
      for (let start = 0; start < rows.length; start += size) {
        const part = start / size + 1;
        const name = `articles.${String(part).padStart(3, "0")}.json`;
        chunks.push(name);
        json.set(`${folder}/${name}`, {
          part,
          parts: Math.ceil(rows.length / size),
          items: rows.slice(start, start + size),
        });
      }
      const parts = Math.ceil(rows.length / size);
      const names = options.fullChunkPaths ? chunks.map((name) => `${folder}/${name}`) : chunks;
      json.set(`${folder}/articles.json`, { parts, chunks: names, items: rows.length });
    } else {
      json.set(`${folder}/articles.json`, rows);
    }
    for (const document of hostDocuments) {
      texts.set(`${folder}/markdown/${document.markdown_id}`, document.content_markdown);
    }
  }
  json.set("documents-index.json", index);
  const store = {
    getJson: vi.fn(async (key: string): Promise<unknown> => {
      if (!json.has(key)) throw new Error(`Missing dataset: ${key}`);
      return json.get(key);
    }),
    getText: vi.fn(async (key: string) => {
      const value = texts.get(key);
      if (value === undefined) throw new Error(`Missing text: ${key}`);
      return value;
    }),
    list: vi.fn(async () => []),
  } satisfies DataReader;
  return { index, json, texts, store };
}

async function collect(store: DataReader): Promise<HostDocument[]> {
  const documents: HostDocument[] = [];
  for await (const document of readHostDocuments(store)) documents.push(document);
  return documents;
}

describe("readHostDocuments", () => {
  it("reads every indexed host through data-root-relative article and Markdown keys", async () => {
    const documents = [
      makeDocument(),
      makeDocument({
        host: "news.ubc.ca",
        source_url: "https://news.ubc.ca/guidance/",
        alternate_urls: [],
      }),
    ];
    const { store } = corpus(documents);
    expect(await collect(store)).toEqual(documents);
    expect(store.getJson.mock.calls.map(([key]) => key)).toEqual([
      "documents-index.json",
      "documents/support.ubc.ca/articles.json",
      "documents/news.ubc.ca/articles.json",
    ]);
    expect(store.getText.mock.calls.map(([key]) => key)).toEqual([
      `documents/support.ubc.ca/markdown/${documents[0]!.markdown_id}`,
      `documents/news.ubc.ca/markdown/${documents[1]!.markdown_id}`,
    ]);
  });

  it("merges chunked article files in order, accepting bare and folder-relative chunk names", async () => {
    const documents = [
      makeDocument(),
      makeDocument({ source_url: "https://support.ubc.ca/second-guidance/", alternate_urls: [] }),
      makeDocument({ source_url: "https://support.ubc.ca/third-guidance/", alternate_urls: [] }),
    ];
    expect(await collect(corpus(documents, { chunkSize: 1 }).store)).toEqual(documents);
    expect(await collect(corpus(documents, { chunkSize: 2, fullChunkPaths: true }).store)).toEqual(documents);
  });

  it("accepts a source URL on another public UBC host and derives its ID from the folder host", async () => {
    const original = makeDocument({
      host: "about.library.ubc.ca",
      source_url: "https://ask.library.ubc.ca/ask/",
      alternate_urls: [],
    });
    expect(await collect(corpus([original]).store)).toEqual([original]);
  });

  it("preserves exact body bytes, provenance and supplied classification", async () => {
    const original = makeDocument({ source_modified_at: "2023-06-06T17:57:19Z" });
    const [loaded] = await collect(corpus([original]).store);
    expect(loaded).toEqual(original);
    expect(Buffer.from(loaded!.content_markdown)).toEqual(Buffer.from(original.content_markdown));
  });

  it("accepts a large standalone Markdown body", async () => {
    const original = makeDocument({ content_markdown: "x".repeat(1024 * 1024 + 32) });
    expect(await collect(corpus([original]).store)).toEqual([original]);
  });

  it("accepts an explicitly empty documents index without reading Markdown", async () => {
    const { store, json } = corpus([]);
    json.set("documents-index.json", { format: "documents-index-v1", hosts: [] });
    expect(await collect(store)).toEqual([]);
    expect(store.getText).not.toHaveBeenCalled();
  });

  it.each([null, {}, [], { format: "documents-index-v0", hosts: [] }, { format: "documents-index-v1", hosts: {} }])(
    "rejects malformed documents index %j",
    async (value) => {
      const { store, json } = corpus();
      json.set("documents-index.json", value);
      await expect(collect(store)).rejects.toThrow();
      expect(store.getText).not.toHaveBeenCalled();
    },
  );

  it("propagates a missing documents index", async () => {
    const { store, json } = corpus();
    json.delete("documents-index.json");
    await expect(collect(store)).rejects.toThrow("Missing dataset: documents-index.json");
  });

  it.each(["../support.ubc.ca", "support.ubc.ca/evil", "Support.ubc.ca", "support..ubc.ca", "-support.ubc.ca"])(
    "rejects invalid hostname %s before reading Markdown",
    async (host) => {
      const { index, store } = corpus();
      index.hosts[0]!.host = host;
      await expect(collect(store)).rejects.toThrow(/document host/);
      expect(store.getText).not.toHaveBeenCalled();
    },
  );

  it("rejects duplicate hosts in the documents index", async () => {
    const { index, store } = corpus();
    index.hosts.push({ ...index.hosts[0]! });
    await expect(collect(store)).rejects.toThrow(/Duplicate document host/);
  });

  it.each(["folder", "articles_path", "markdown_path"])("rejects an invalid index %s", async (field) => {
    const { index, store } = corpus();
    index.hosts[0]![field] = "documents/../support.ubc.ca";
    await expect(collect(store)).rejects.toThrow(/Invalid document paths/);
  });

  it.each([-1, 1.5, "1", null, Number.MAX_SAFE_INTEGER + 1])("rejects invalid article count %j", async (articles) => {
    const { index, store } = corpus();
    index.hosts[0]!.articles = articles;
    await expect(collect(store)).rejects.toThrow(/article count/);
  });

  it.each([0, 2])("rejects article listings with %i rows instead of the indexed count", async (length) => {
    const { store, json } = corpus();
    json.set(
      "documents/support.ubc.ca/articles.json",
      Array.from({ length }, () => stored(makeDocument())),
    );
    await expect(collect(store)).rejects.toThrow(/Document count mismatch/);
  });

  it.each([
    [
      "zero parts",
      (pointer: Record<string, unknown>) => {
        pointer.parts = 0;
      },
    ],
    [
      "chunk count",
      (pointer: Record<string, unknown>) => {
        (pointer.chunks as string[]).pop();
      },
    ],
    [
      "missing item count",
      (pointer: Record<string, unknown>) => {
        pointer.items = "2";
      },
    ],
    [
      "unsafe chunk name",
      (pointer: Record<string, unknown>) => {
        (pointer.chunks as string[])[0] = "../articles.001.json";
      },
    ],
    [
      "wrong chunk part",
      (_pointer: Record<string, unknown>, files: Map<string, unknown>) => {
        (files.get("documents/support.ubc.ca/articles.001.json") as Record<string, unknown>).part = 2;
      },
    ],
    [
      "item count",
      (pointer: Record<string, unknown>) => {
        pointer.items = 1;
      },
    ],
  ] as const)("rejects a malformed article pointer: %s", async (_label, mutate) => {
    const documents = [
      makeDocument(),
      makeDocument({ source_url: "https://support.ubc.ca/second/", alternate_urls: [] }),
    ];
    const { store, json } = corpus(documents, { chunkSize: 1 });
    const pointer = json.get("documents/support.ubc.ca/articles.json") as Record<string, unknown>;
    mutate(pointer, json);
    await expect(collect(store)).rejects.toThrow();
  });

  it.each([
    [
      "host",
      (row: Record<string, unknown>) => {
        row.host = "other.ubc.ca";
      },
    ],
    [
      "id",
      (row: Record<string, unknown>) => {
        row.id = `documents:support.ubc.ca:${"0".repeat(24)}`;
      },
    ],
    [
      "title",
      (row: Record<string, unknown>) => {
        row.title = " ";
      },
    ],
    [
      "content hash",
      (row: Record<string, unknown>) => {
        row.content_sha256 = "0".repeat(64);
      },
    ],
    [
      "content hash format",
      (row: Record<string, unknown>) => {
        row.content_sha256 = "not-a-sha";
      },
    ],
    [
      "markdown_id",
      (row: Record<string, unknown>) => {
        row.markdown_id = "../../etc/passwd";
      },
    ],
    [
      "markdown_id hash",
      (row: Record<string, unknown>) => {
        row.markdown_id = `${"0".repeat(64)}.md`;
      },
    ],
    [
      "campus",
      (row: Record<string, unknown>) => {
        row.campus = "misc";
      },
    ],
    [
      "modification timestamp",
      (row: Record<string, unknown>) => {
        row.source_modified_at = "yesterday";
      },
    ],
    [
      "missing modification timestamp",
      (row: Record<string, unknown>) => {
        delete row.source_modified_at;
      },
    ],
    [
      "retrieval timestamp",
      (row: Record<string, unknown>) => {
        row.retrieved_at = "2026-02-30T00:00:00Z";
      },
    ],
    [
      "retrieval timestamp timezone",
      (row: Record<string, unknown>) => {
        row.retrieved_at = "2026-09-20T14:42:18";
      },
    ],
    [
      "source record path",
      (row: Record<string, unknown>) => {
        row.source_records = [{ path: "../outside.json", id: 1 }];
      },
    ],
    [
      "source record id",
      (row: Record<string, unknown>) => {
        row.source_records = [{ path: "table.json", id: undefined }];
      },
    ],
    [
      "source record array",
      (row: Record<string, unknown>) => {
        row.source_records = {};
      },
    ],
    [
      "link destination",
      (row: Record<string, unknown>) => {
        row.links = [{ text: "Unsafe", url: "javascript:alert(1)" }];
      },
    ],
    [
      "link credentials",
      (row: Record<string, unknown>) => {
        row.links = [{ text: "Unsafe", url: "https://user:pass@support.ubc.ca/" }];
      },
    ],
    [
      "warnings",
      (row: Record<string, unknown>) => {
        row.warnings = [false];
      },
    ],
    [
      "alternate URL",
      (row: Record<string, unknown>) => {
        row.alternate_urls = ["https://other.ca/"];
      },
    ],
    [
      "alternate URL array",
      (row: Record<string, unknown>) => {
        row.alternate_urls = null;
      },
    ],
    [
      "duplicate alternate URL",
      (row: Record<string, unknown>) => {
        row.alternate_urls = ["https://support.ubc.ca/old/", "https://support.ubc.ca/old/"];
      },
    ],
    [
      "source as alternate URL",
      (row: Record<string, unknown>) => {
        row.alternate_urls = [row.source_url];
      },
    ],
  ] as const)("rejects corrupt %s metadata", async (_label, mutate) => {
    const { store, json } = corpus();
    const rows = json.get("documents/support.ubc.ca/articles.json") as Record<string, unknown>[];
    mutate(rows[0]!);
    await expect(collect(store)).rejects.toThrow();
  });

  it.each([
    "http://support.ubc.ca/guidance/",
    "https://other.ca/guidance/",
    "https://user:password@support.ubc.ca/guidance/",
    "https://support.ubc.ca:8443/guidance/",
    "https://support.ubc.ca/guidance/#fragment",
    "https://support.ubc.ca/guidance/%0a",
    "https://support.ubc.ca/\\tguidance/",
    "javascript:alert(1)",
  ])("rejects unsafe source URL %s", async (source_url) => {
    const original = makeDocument({ source_url, alternate_urls: [] });
    const { store, json } = corpus();
    const rows = json.get("documents/support.ubc.ca/articles.json") as Record<string, unknown>[];
    rows[0] = stored(original);
    await expect(collect(store)).rejects.toThrow();
  });

  it("rejects duplicate document IDs", async () => {
    const original = makeDocument();
    await expect(collect(corpus([original, original]).store)).rejects.toThrow(/Duplicate document ID/);
  });

  it("propagates a missing Markdown file with its dataset key", async () => {
    const { store, texts } = corpus();
    texts.clear();
    await expect(collect(store)).rejects.toThrow(
      `Missing document Markdown: documents/support.ubc.ca/markdown/${makeDocument().markdown_id}`,
    );
  });

  it.each(["", " \n\t "])("rejects empty Markdown body %j", async (content_markdown) => {
    await expect(collect(corpus([makeDocument({ content_markdown })]).store)).rejects.toThrow(
      /Empty document Markdown/,
    );
  });

  it("rejects corrupted Markdown bytes against the content hash", async () => {
    const original = makeDocument();
    const { store, texts } = corpus([original]);
    texts.set(`documents/support.ubc.ca/markdown/${original.markdown_id}`, `${original.content_markdown}\n`);
    await expect(collect(store)).rejects.toThrow(/content hash mismatch/);
  });
});
