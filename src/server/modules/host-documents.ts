import { createHash } from "node:crypto";
import type { DataReader } from "../core/types";
import { array, record } from "../core/validate";
import { publisherTimestamp, timestamp } from "./undergraduate";

const HOSTNAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const MARKDOWN_ID = /^[a-f0-9]{64}\.md$/;
const SOURCE_RECORD_PATH = /^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/;

/** A validated host document with the body read from its standalone Markdown file. */
export interface HostDocument {
  id: string;
  host: string;
  source_url: string;
  title: string;
  content_sha256: string;
  markdown_id: string;
  campus: "vancouver" | "okanagan" | null;
  source_modified_at: string | null;
  retrieved_at: string;
  source_records: { path: string; id: string | number | null }[];
  links: { text: string; url: string }[];
  warnings: string[];
  alternate_urls: string[];
  content_markdown: string;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function text(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.isWellFormed()) throw new Error(`Invalid ${label}`);
  return value;
}

function nonEmpty(value: unknown, label: string): string {
  const result = text(value, label);
  if (!result.trim()) throw new Error(`Empty ${label}`);
  return result;
}

function hostname(value: unknown, label: string): string {
  const result = text(value, label);
  if (result.length > 253 || !HOSTNAME.test(result)) throw new Error(`Invalid ${label}: ${result}`);
  return result;
}

function ubcUrl(value: unknown, label: string): string {
  const source = text(value, label);
  let url: URL;
  try {
    url = new URL(source);
  } catch {
    throw new Error(`Invalid ${label}: ${source}`);
  }
  if (
    url.protocol !== "https:" ||
    (url.hostname !== "ubc.ca" && !url.hostname.endsWith(".ubc.ca")) ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    url.href !== source
  ) {
    throw new Error(`Invalid ${label}: ${source}`);
  }
  return source;
}

function count(value: unknown, label: string, minimum: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) {
    throw new Error(`${label} must be an integer of at least ${minimum}`);
  }
  return value;
}

function documentId(host: string, sourceUrl: string): string {
  return `documents:${host}:${sha256(`${host}\n${sourceUrl}`).slice(0, 24)}`;
}

function parseSourceRecords(value: unknown): HostDocument["source_records"] {
  return array(value, "source_records").map((entry) => {
    const reference = record(entry, "source_records entry");
    const path = text(reference.path, "source_records.path");
    if (!SOURCE_RECORD_PATH.test(path) || path.split("/").includes("..")) {
      throw new Error("source_records.path must stay relative to the data root");
    }
    const id = reference.id;
    if (id !== null && typeof id !== "string" && !(typeof id === "number" && Number.isSafeInteger(id))) {
      throw new Error("source_records.id must be a string, integer or null");
    }
    return { path, id };
  });
}

function parseLinks(value: unknown): HostDocument["links"] {
  return array(value, "links").map((entry) => {
    const link = record(entry, "links entry");
    const destination = text(link.url, "links.url");
    let parsed: URL;
    try {
      parsed = new URL(destination);
    } catch {
      throw new Error("Unsafe document link destination");
    }
    if (!["http:", "https:", "mailto:", "tel:"].includes(parsed.protocol) || parsed.username || parsed.password) {
      throw new Error("Unsafe document link destination");
    }
    return { text: text(link.text, "links.text"), url: destination };
  });
}

function parseAlternateUrls(value: unknown, sourceUrl: string): string[] {
  const urls = array(value, "alternate_urls").map((entry) => ubcUrl(entry, "alternate URL"));
  if (new Set(urls).size !== urls.length) throw new Error("Duplicate alternate URL");
  if (urls.includes(sourceUrl)) throw new Error("Source URL cannot also be an alternate URL");
  return urls;
}

function parseRow(raw: unknown, host: string): Omit<HostDocument, "content_markdown"> {
  const row = record(raw, "document row");
  if (text(row.host, "host") !== host) throw new Error(`Article host mismatch: ${host}`);
  const source_url = ubcUrl(row.source_url, "source_url");
  const id = text(row.id, "id");
  if (id !== documentId(host, source_url)) throw new Error(`Document id does not match host and URL: ${id}`);
  const title = nonEmpty(row.title, "title");
  const content_sha256 = text(row.content_sha256, "content_sha256");
  if (!/^[a-f0-9]{64}$/.test(content_sha256)) throw new Error(`Invalid content SHA256: ${id}`);
  const markdown_id = text(row.markdown_id, "markdown_id");
  if (!MARKDOWN_ID.test(markdown_id) || markdown_id !== `${sha256(id)}.md`) {
    throw new Error(`Document markdown_id mismatch: ${id}`);
  }
  const campus =
    row.campus === null ? null : row.campus === "vancouver" || row.campus === "okanagan" ? row.campus : null;
  if (campus === null && row.campus !== null) throw new Error(`Invalid campus: ${id}`);
  const source_modified_at =
    row.source_modified_at === null ? null : publisherTimestamp(row.source_modified_at, "source_modified_at");
  const retrieved_at = timestamp(row.retrieved_at, "retrieved_at");
  return {
    id,
    host,
    source_url,
    title,
    content_sha256,
    markdown_id,
    campus,
    source_modified_at,
    retrieved_at,
    source_records: parseSourceRecords(row.source_records),
    links: parseLinks(row.links),
    warnings: array(row.warnings, "warnings").map((entry) => text(entry, "warnings entry")),
    alternate_urls: parseAlternateUrls(row.alternate_urls, source_url),
  };
}

interface HostIndexEntry {
  host: string;
  articles: number;
}

async function readIndex(store: DataReader): Promise<HostIndexEntry[]> {
  const index = record(await store.getJson("documents-index.json"), "documents-index.json");
  if (index.format !== "documents-index-v1") throw new Error("Unsupported documents index format");
  const hosts = new Set<string>();
  return array(index.hosts, "documents-index.json hosts").map((raw) => {
    const entry = record(raw, "documents index host");
    const host = hostname(entry.host, "document host");
    if (hosts.has(host)) throw new Error(`Duplicate document host: ${host}`);
    hosts.add(host);
    if (
      entry.folder !== `documents/${host}` ||
      entry.articles_path !== `documents/${host}/articles.json` ||
      entry.markdown_path !== `documents/${host}/markdown`
    ) {
      throw new Error(`Invalid document paths for ${host}`);
    }
    return { host, articles: count(entry.articles, `${host} article count`, 0) };
  });
}

async function readArticleRows(store: DataReader, host: string, expectedCount: number): Promise<unknown[]> {
  const key = `documents/${host}/articles.json`;
  const value = await store.getJson(key);
  let rows: unknown[];
  if (Array.isArray(value)) {
    rows = value;
  } else {
    const pointer = record(value, key);
    const parts = count(pointer.parts, `${key} parts`, 1);
    const items = count(pointer.items, `${key} items`, 0);
    const chunks = array(pointer.chunks, `${key} chunks`);
    if (chunks.length !== parts) throw new Error(`Document pointer chunk count mismatch: ${key}`);
    rows = [];
    for (let index = 0; index < chunks.length; index++) {
      const name = text(chunks[index], `${key} chunk name`);
      const expectedName = `articles.${String(index + 1).padStart(3, "0")}.json`;
      const expectedPath = `documents/${host}/${expectedName}`;
      if (name !== expectedName && name !== expectedPath) throw new Error(`Unexpected document chunk: ${name}`);
      const chunkKey = name === expectedName ? expectedPath : name;
      const chunk = record(await store.getJson(chunkKey), chunkKey);
      if (chunk.part !== index + 1 || chunk.parts !== parts) {
        throw new Error(`Document chunk part mismatch: ${chunkKey}`);
      }
      rows.push(...array(chunk.items, `${chunkKey} items`));
    }
    if (rows.length !== items) throw new Error(`Document pointer item count mismatch: ${key}`);
  }
  if (rows.length !== expectedCount) throw new Error(`Document count mismatch: ${key}`);
  return rows;
}

/** Reads every host folder listed by the root index and validates each row and Markdown body. */
export async function* readHostDocuments(store: DataReader): AsyncGenerator<HostDocument> {
  const ids = new Set<string>();
  for (const host of await readIndex(store)) {
    const rows = await readArticleRows(store, host.host, host.articles);
    for (const raw of rows) {
      const row = parseRow(raw, host.host);
      if (ids.has(row.id)) throw new Error(`Duplicate document ID: ${row.id}`);
      const markdownKey = `documents/${host.host}/markdown/${row.markdown_id}`;
      let content: string;
      try {
        content = await store.getText(markdownKey);
      } catch (cause) {
        throw new Error(`Missing document Markdown: ${markdownKey}`, { cause });
      }
      if (!content.trim()) throw new Error(`Empty document Markdown: ${row.id}`);
      if (sha256(`${row.title}\n${content}`) !== row.content_sha256) {
        throw new Error(`Document content hash mismatch: ${row.id}`);
      }
      ids.add(row.id);
      yield { ...row, content_markdown: content };
    }
  }
}
