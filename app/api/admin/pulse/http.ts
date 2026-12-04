import { PulseAdminError } from "@/src/server/pulse/admin";
import { json, serverError } from "../../http";

export function pulseAdminErrorResponse(error: unknown): Response {
  if (error instanceof PulseAdminError) {
    const status = error.code === "validation" ? 400 : error.code === "conflict" ? 409 : 404;
    return json({ error: error.message, ...(error.fields ? { fields: error.fields } : {}) }, status);
  }
  return serverError(error);
}

export function parsePulseRoundId(raw: string): number | Response {
  if (!/^[1-9]\d*$/.test(raw)) {
    return json({ error: "roundId must be a positive integer", fields: ["roundId"] }, 400);
  }
  const roundId = Number(raw);
  if (!Number.isSafeInteger(roundId)) {
    return json({ error: "roundId must be a positive integer", fields: ["roundId"] }, 400);
  }
  return roundId;
}
