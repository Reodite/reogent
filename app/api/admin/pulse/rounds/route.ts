import { hasAdminRole, requireUser } from "@/src/server/auth";
import { MAX_PULSE_PUBLISH_BYTES, publishPulseRound, validatePulseRound } from "@/src/server/pulse/publishing";
import { json, readJsonObject, serverError } from "../../../http";

export async function POST(request: Request): Promise<Response> {
  try {
    const user = await requireUser(request);
    if (user instanceof Response) return user;
    if (!(await hasAdminRole(user.sub))) return json({ error: "Pulse publishing permission required" }, 403);

    const parsed = await readJsonObject(request, MAX_PULSE_PUBLISH_BYTES);
    if (parsed instanceof Response) return parsed;
    const validated = validatePulseRound(parsed.body);
    if (!validated.ok) return json({ error: "Invalid Pulse round", fields: validated.errors }, 400);

    const published = await publishPulseRound(validated.value);
    return json(
      {
        round: {
          id: published.roundId,
          title: validated.value.title,
          published_at: published.publishedAt,
        },
        locked_round_id: published.lockedRoundId,
      },
      201,
    );
  } catch (error) {
    return serverError(error);
  }
}
