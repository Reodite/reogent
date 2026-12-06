import type { Citation } from "./citations/citation";
import type { StudentProfile, StudentType, ThemeMode } from "./profile";
import { parseWith, schema, type Schema } from "./schema";
import type { ActivityBlock } from "./types";

const MIN_PLAN_YEARS = 3;
const MAX_PLAN_YEARS = 6;

const text = schema.string();
const boundedText = (max: number) => schema.string({ max });
const optionalText = (max: number) => schema.optional(boundedText(max));
const nonBlankText = (max: number) =>
  schema.refine(schema.string({ min: 1, max }), (value) => value.trim().length > 0, "a non-empty string");
const jsonObject = schema.jsonObject({ maxDepth: 12, maxEntries: 5_000 });

const profileSchema = schema.object({
  preferred_name: optionalText(64),
  program: optionalText(120),
  year: schema.optional(schema.number({ integer: true, min: 1, max: 10 })),
  student_type: schema.optional(schema.literal<StudentType>("domestic", "international")),
  theme: schema.optional(schema.literal<ThemeMode>("light", "dark")),
  onboarding_completed: schema.optional(schema.boolean()),
});

export const studentProfileSchema: Schema<StudentProfile> = profileSchema;

const plannedBlockSchema = schema.object({
  id: schema.string({ min: 1, max: 128 }),
  code: schema.string({ min: 1, max: 64 }),
});
const termSchema = schema.object({
  season: schema.literal("w1", "w2", "s1", "s2"),
  kind: schema.literal("study", "coop"),
  blocks: schema.array(plannedBlockSchema, { max: 500 }),
  code: optionalText(64),
});
const yearSchema = schema.object({
  id: schema.string({ min: 1, max: 128 }),
  label: schema.string({ min: 1, max: 80 }),
  terms: schema.refine(
    schema.array(termSchema, { min: 2, max: 4 }),
    (terms) => {
      const seasons = terms.map(({ season }) => season);
      return seasons.includes("w1") && seasons.includes("w2") && new Set(seasons).size === seasons.length;
    },
    "unique seasons including w1 and w2",
  ),
});

export const degreePlanSchema = schema.object({
  schemaVersion: schema.literal(2),
  years: schema.array(yearSchema, { min: MIN_PLAN_YEARS, max: MAX_PLAN_YEARS }),
  faculty: schema.nullable(boundedText(160)),
  major: schema.nullable(boundedText(160)),
  minor: schema.nullable(boundedText(160)),
  coop: schema.boolean(),
  sidebarCollapsed: schema.boolean(),
  lookupQuery: schema.string({ max: 256 }),
  ignoredBlocks: schema.array(schema.string({ min: 1, max: 128 }), { max: 3000 }),
  checkedRequirements: schema.array(schema.string({ min: 1, max: 256 }), { max: 3000 }),
});

const savedScheduleEntrySchema = schema.object(
  {
    code: nonBlankText(32),
    section: nonBlankText(16),
    term: nonBlankText(100),
  },
  { unknownKeys: "strip" },
);

export const savedScheduleSchema = schema.object(
  {
    entries: schema.array(savedScheduleEntrySchema, { max: 100 }),
    activeTerm: schema.optional(schema.string({ max: 100 })),
  },
  { unknownKeys: "strip" },
);

const daySchema = schema.literal("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun");
const optionalScheduleText = schema.optional(text);
const meetingSchema = schema.refine(
  schema.object({
    days: schema.array(daySchema, { min: 1, max: 7 }),
    startMin: schema.number({ integer: true, min: 0, max: 1439 }),
    endMin: schema.number({ integer: true, min: 1, max: 1440 }),
    campus: optionalScheduleText,
    buildingName: optionalScheduleText,
    buildingCode: optionalScheduleText,
    floor: optionalScheduleText,
    room: optionalScheduleText,
    raw: text,
  }),
  (value) => value.startMin < value.endMin,
  "startMin to be less than endMin",
);

const sharedSectionSchema = schema.object({
  id: schema.string({ min: 1, max: 256 }),
  courseCode: schema.string({ min: 1, max: 64 }),
  title: schema.string({ max: 256 }),
  component: schema.string({ min: 1, max: 64 }),
  instructors: schema.array(schema.string({ max: 128 }), { max: 50 }),
  termStart: schema.optional(schema.string({ max: 10 })),
  termEnd: schema.optional(schema.string({ max: 10 })),
  meetings: schema.array(meetingSchema, { max: 50 }),
});

const sharedScheduleSchema = schema.object({
  sections: schema.array(sharedSectionSchema, { max: 500 }),
  sourceFileName: optionalText(256),
  importedAt: schema.string({ min: 1, max: 64 }),
});

const avatarImagePrefix = "data:image/jpeg;base64,";
const base64PayloadPattern = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=|[A-Za-z0-9+/]{4})$/;
const avatarSchema = schema.refine(
  schema.object({
    kind: schema.literal("emoji", "initials", "image"),
    emoji: optionalText(16),
    initials: optionalText(4),
    color: schema.string({ pattern: /^#[0-9a-f]{6}$/i }),
    imageDataUrl: schema.optional(schema.string({ min: 1, max: 16_384, pattern: /^data:image\/jpeg;base64,/ })),
  }),
  (avatar) => {
    if (avatar.kind === "emoji") return !!avatar.emoji?.trim() && avatar.initials === undefined && !avatar.imageDataUrl;
    if (avatar.kind === "initials")
      return !!avatar.initials?.trim() && avatar.emoji === undefined && !avatar.imageDataUrl;
    const imagePayload = avatar.imageDataUrl?.slice(avatarImagePrefix.length);
    return !!imagePayload?.trim() && base64PayloadPattern.test(imagePayload) && avatar.emoji === undefined;
  },
  "fields required by its kind and no fields from other kinds",
);

export const sharerPersonDataSchema = schema.object({
  handle: schema.string({ min: 1, max: 64 }),
  avatar: avatarSchema,
  schedule: schema.nullable(sharedScheduleSchema),
});

const citationDetailSchema = schema.object({
  subject: optionalText(512),
  number: optionalText(128),
  date: optionalText(64),
  category: optionalText(128),
  original_id: optionalText(512),
  subcategory: optionalText(128),
  source_id: optionalText(512),
  hostname: optionalText(256),
  document_category: optionalText(128),
  content_sha256: optionalText(64),
  retrieved_at: optionalText(64),
  source_modified_at: optionalText(64),
  source_context_required: schema.optional(schema.boolean()),
});

export const citationSchema = schema.object({
  index: schema.number({ integer: true, min: 1 }),
  label: schema.string({ max: 1024 }),
  kind: schema.string({ min: 1, max: 64 }),
  used: schema.boolean(),
  source_url: optionalText(2048),
  tool: schema.string({ min: 1, max: 128 }),
  detail: schema.optional(citationDetailSchema),
});

/** The most activity blocks stored with one answer. */
export const MAX_ACTIVITY_BLOCKS = 200;
/** Stored activity and citations of one answer, as JSON, stay within this many bytes. */
export const MAX_MESSAGE_METADATA_BYTES = 262_144;
const MAX_ACTIVITY_TEXT = 32_000;

export const activityBlockSchema = schema.object({
  type: schema.literal("thinking", "tool_call"),
  content: schema.string({ max: MAX_ACTIVITY_TEXT }),
  input: schema.optional(jsonObject),
  result: schema.optional(schema.jsonValue({ maxDepth: 16, maxEntries: 10_000 })),
});

export const activityBlockListSchema = schema.array(activityBlockSchema, { max: MAX_ACTIVITY_BLOCKS });
export const citationListSchema = schema.array(citationSchema, { max: 200 });

/** Stands in for a tool result removed to save space, in stored activity and in what the
 * agent sends the model. */
export const CLEARED_TOOL_RESULT = { cleared: "Older result removed to save space. Search again if needed." };

export function isClearedToolResult(value: unknown): boolean {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === 1 &&
    (value as { cleared?: unknown }).cleared === CLEARED_TOOL_RESULT.cleared
  );
}

const jsonBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/** Makes one block storable: long text is cut, then a result or input the schema rejects is
 * removed. Undefined when even that isn't enough. */
function fitBlock(block: ActivityBlock): ActivityBlock | undefined {
  let fitted =
    block.content.length > MAX_ACTIVITY_TEXT ? { ...block, content: block.content.slice(0, MAX_ACTIVITY_TEXT) } : block;
  if (parseWith(activityBlockSchema, fitted).ok) return fitted;
  if (fitted.result !== undefined) {
    fitted = { ...fitted, result: CLEARED_TOOL_RESULT };
    if (parseWith(activityBlockSchema, fitted).ok) return fitted;
  }
  const { input: _input, ...withoutInput } = fitted;
  return parseWith(activityBlockSchema, withoutInput).ok ? withoutInput : undefined;
}

/** Shrinks a turn's activity to what one stored answer can hold, so a long turn is saved
 * rather than lost. Thinking goes first (it is never replayed), then tool results are
 * cleared oldest first so the newest keep theirs, and only then are the oldest blocks
 * dropped. Returns new blocks; the input is left as it was. */
export function fitActivity(activity: ActivityBlock[], citations?: Citation[] | null): ActivityBlock[] {
  const blocks = activity.flatMap((block) => fitBlock(block) ?? []);
  // Each block also costs the comma that separates it from the next.
  const size = (block: ActivityBlock) => jsonBytes(block) + 1;
  let total = jsonBytes({ activity: [], citations: citations ?? null }) + blocks.reduce((n, b) => n + size(b), 0);
  const over = () => blocks.length > MAX_ACTIVITY_BLOCKS || total > MAX_MESSAGE_METADATA_BYTES;

  for (let i = 0; i < blocks.length && over();) {
    if (blocks[i].type === "thinking") total -= size(blocks.splice(i, 1)[0]);
    else i++;
  }
  for (let i = 0; i < blocks.length && total > MAX_MESSAGE_METADATA_BYTES; i++) {
    const block = blocks[i];
    if (block.result === undefined || isClearedToolResult(block.result)) continue;
    const cleared = { ...block, result: CLEARED_TOOL_RESULT };
    const saved = size(block) - size(cleared);
    if (saved <= 0) continue;
    blocks[i] = cleared;
    total -= saved;
  }
  while (blocks.length > 0 && over()) total -= size(blocks.shift() as ActivityBlock);
  return blocks;
}

export type SavedSchedule = ReturnType<typeof savedScheduleSchema.parse>;
export type DegreePlan = ReturnType<typeof degreePlanSchema.parse>;
export type SharerPersonData = ReturnType<typeof sharerPersonDataSchema.parse>;
