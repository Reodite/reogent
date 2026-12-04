import { randomUUID } from "node:crypto";
import type { InferSchemaType } from "mongoose";
import { connectDatabase } from "../db";
import {
  Counter,
  PulseDraft as PulseDraftModel,
  PulseQuestion,
  PulseRound as PulseRoundModel,
  PulseVote,
} from "../db/models";
import { PulseAdminError } from "./errors";
import { publishDraftRound } from "./store";
import { MAX_PULSE_QUESTIONS } from "./validation";

export { PulseAdminError } from "./errors";

type PulseDraftDocument = InferSchemaType<typeof PulseDraftModel.schema> & { _id: string };
type PulseRoundDocument = InferSchemaType<typeof PulseRoundModel.schema> & { _id: number };
export type PulseRoundStatus = "active" | "locked" | "unpublished";

export type PulseDraftInput = { title: string | null; questions: string[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validatePulseDraft(raw: unknown): PulseDraftInput {
  if (!isRecord(raw)) throw new PulseAdminError("validation", "Body must be an object", ["body"]);
  const errors: string[] = [];
  for (const key of Object.keys(raw)) {
    if (key !== "title" && key !== "questions") errors.push(`${key} is not allowed`);
  }
  let title: string | null = null;
  if (raw.title !== undefined && raw.title !== null) {
    if (typeof raw.title !== "string") errors.push("title must be a string or null");
    else title = raw.title.trim() || null;
  }
  if (!Array.isArray(raw.questions)) {
    errors.push("questions must be an array");
  } else {
    if (raw.questions.length > MAX_PULSE_QUESTIONS)
      errors.push(`questions must contain no more than ${MAX_PULSE_QUESTIONS} items`);
    raw.questions.forEach((question, index) => {
      if (typeof question !== "string") errors.push(`questions[${index}] must be a string`);
      else if (question.length > 4096) errors.push(`questions[${index}] exceeds the draft storage limit`);
    });
  }
  if (errors.length) throw new PulseAdminError("validation", "Invalid Pulse draft", errors);
  return { title, questions: raw.questions as string[] };
}

function revisionFilter(revision: number) {
  return revision === 0 ? { $or: [{ revision: 0 }, { revision: { $exists: false } }] } : { revision };
}

function toDraft(document: PulseDraftDocument) {
  return {
    id: document._id,
    title: document.title ?? null,
    questions: document.questions ?? [],
    status: document.status as "draft" | "published",
    revision: document.revision ?? 0,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
    publishedAt: document.publishedAt ?? null,
    publishedRoundId: document.publishedRoundId ?? null,
  };
}

function toRound(document: PulseRoundDocument) {
  return {
    id: document._id,
    draftId: document.draftId ?? null,
    title: document.title ?? null,
    status: document.status as PulseRoundStatus,
    revision: document.revision ?? 0,
    publishedAt: document.publishedAt,
    lockedAt: document.lockedAt ?? null,
    unpublishedAt: document.unpublishedAt ?? null,
  };
}

export async function listPulseDrafts() {
  await connectDatabase();
  const documents = await PulseDraftModel.find({}).sort({ status: 1, updatedAt: -1, _id: 1 }).lean();
  return documents.map((document) => toDraft(document as PulseDraftDocument));
}

export async function createPulseDraft(input: PulseDraftInput) {
  await connectDatabase();
  const document = await PulseDraftModel.create({
    _id: randomUUID(),
    ...input,
    status: "draft",
    revision: 0,
    publishedAt: null,
    publishedRoundId: null,
  });
  return toDraft(document.toObject() as PulseDraftDocument);
}

export async function updatePulseDraft(draftId: string, expectedRevision: number, input: PulseDraftInput) {
  await connectDatabase();
  const document = await PulseDraftModel.findOneAndUpdate(
    { _id: draftId, status: "draft", ...revisionFilter(expectedRevision) },
    { $set: { ...input, revision: expectedRevision + 1, updatedAt: new Date() } },
    { returnDocument: "after", runValidators: true },
  ).lean();
  if (document) return toDraft(document as PulseDraftDocument);
  if (!(await PulseDraftModel.exists({ _id: draftId })))
    throw new PulseAdminError("not_found", "Pulse draft not found");
  throw new PulseAdminError("conflict", "Pulse draft changed or has already been published");
}

export async function deletePulseDraft(draftId: string, expectedRevision: number) {
  await connectDatabase();
  const deleted = await PulseDraftModel.findOneAndDelete({
    _id: draftId,
    status: "draft",
    ...revisionFilter(expectedRevision),
  }).lean();
  if (deleted) return toDraft(deleted as PulseDraftDocument);
  if (!(await PulseDraftModel.exists({ _id: draftId })))
    throw new PulseAdminError("not_found", "Pulse draft not found");
  throw new PulseAdminError("conflict", "Pulse draft changed or has already been published");
}

export async function listPulseRounds() {
  await connectDatabase();
  const documents = await PulseRoundModel.find({}).sort({ publishedAt: -1, _id: -1 }).lean();
  return documents.map((document) => toRound(document as PulseRoundDocument));
}

export async function publishPulseDraft(draftId: string, expectedRevision: number) {
  return publishDraftRound(draftId, expectedRevision);
}

export async function transitionPulseRound(
  roundId: number,
  expectedRevision: number,
  action: "unpublish" | "republish",
) {
  await connectDatabase();
  const session = await PulseRoundModel.startSession();
  try {
    let updatedRound: PulseRoundDocument | null = null;
    await session.withTransaction(async () => {
      updatedRound = null;
      const now = new Date();
      const from: PulseRoundStatus[] = action === "unpublish" ? ["active", "locked"] : ["unpublished"];
      const set: {
        status: PulseRoundStatus;
        unpublishedAt: Date | null;
        lockedAt?: Date | null;
        revision: number;
      } =
        action === "unpublish"
          ? { status: "unpublished", unpublishedAt: now, revision: expectedRevision + 1 }
          : { status: "active", unpublishedAt: null, lockedAt: null, revision: expectedRevision + 1 };
      const counter = await Counter.findOneAndUpdate(
        { _id: "pulse-round" },
        [{ $set: { value: { $add: [{ $ifNull: ["$value", 0] }, 1] } } }],
        { upsert: true, returnDocument: "after", updatePipeline: true, session },
      ).lean();
      if (!counter) throw new Error("Could not coordinate Pulse round transition");
      const document = await PulseRoundModel.findOneAndUpdate(
        { _id: roundId, status: { $in: from }, ...revisionFilter(expectedRevision) },
        { $set: set },
        { returnDocument: "after", runValidators: true, session },
      ).lean();
      if (document) {
        updatedRound = document as PulseRoundDocument;
        return;
      }
      if (!(await PulseRoundModel.exists({ _id: roundId }).session(session)))
        throw new PulseAdminError("not_found", "Pulse round not found");
      throw new PulseAdminError("conflict", `Pulse round changed or cannot be ${action}d from its current state`);
    });
    if (!updatedRound) throw new Error("Could not transition Pulse round");
    return toRound(updatedRound);
  } finally {
    await session.endSession();
  }
}

export async function deletePulseRound(roundId: number, expectedRevision: number) {
  await connectDatabase();
  for (let attempt = 0; attempt < 3; attempt++) {
    const session = await PulseRoundModel.startSession();
    let deleted: PulseRoundDocument | null = null;
    try {
      await session.withTransaction(async () => {
        deleted = null;
        const found = await PulseRoundModel.findOne({
          _id: roundId,
          status: "unpublished",
          ...revisionFilter(expectedRevision),
        })
          .session(session)
          .lean();
        if (!found) {
          if (!(await PulseRoundModel.exists({ _id: roundId }).session(session))) {
            throw new PulseAdminError("not_found", "Pulse round not found");
          }
          throw new PulseAdminError("conflict", "Pulse round changed or must be unpublished before deletion");
        }
        const questionIds = await PulseQuestion.find({ roundId }).distinct("_id").session(session);
        const removed = await PulseRoundModel.deleteOne(
          { _id: roundId, status: "unpublished", ...revisionFilter(expectedRevision) },
          { session },
        );
        if (!removed.deletedCount) throw new PulseAdminError("conflict", "Pulse round changed during deletion");
        await PulseQuestion.deleteMany({ roundId }, { session });
        await PulseVote.deleteMany({ questionId: { $in: questionIds } }, { session });
        if (found.draftId) {
          const linkedDraft = await PulseDraftModel.deleteOne(
            { _id: found.draftId, status: "published", publishedRoundId: roundId },
            { session },
          );
          if (!linkedDraft.deletedCount)
            throw new PulseAdminError("conflict", "Linked Pulse draft changed during deletion");
        }
        deleted = found as PulseRoundDocument;
      });
      if (!deleted) throw new Error("Could not delete Pulse round");
      return toRound(deleted);
    } catch (error) {
      if (error instanceof PulseAdminError || !isTransientTransactionError(error) || attempt === 2) throw error;
    } finally {
      await session.endSession();
    }
    await waitForTransactionRetry(attempt);
  }
  throw new Error("Could not delete Pulse round");
}

function isTransientTransactionError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const mongoError = error as { code?: number; hasErrorLabel?: (label: string) => boolean };
  return mongoError.code === 112 || mongoError.hasErrorLabel?.("TransientTransactionError") === true;
}

function waitForTransactionRetry(attempt: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 10 * (attempt + 1)));
}
