import { requireUser } from "@/src/server/auth";
import { getActiveFeed } from "@/src/server/pulse/store";
import { json, serverError } from "../http";

export async function GET(request: Request): Promise<Response> {
  try {
    const user = await requireUser(request);
    if (user instanceof Response) return user;
    const feed = await getActiveFeed(user.sub);
    return json({
      rounds: feed.rounds.map((round) => ({
        id: round.id,
        title: round.title,
        published_at: round.publishedAt,
        status: round.status,
      })),
      // Tallies are withheld until the caller votes so results can't anchor the vote.
      questions: feed.questions.map((q) =>
        q.myAgree === null
          ? { id: q.id, text: q.text, round_id: q.roundId, round_title: q.roundTitle }
          : {
              id: q.id,
              text: q.text,
              round_id: q.roundId,
              round_title: q.roundTitle,
              my_agree: q.myAgree,
              agree_count: q.agreeCount,
              disagree_count: q.disagreeCount,
            },
      ),
    });
  } catch (e) {
    return serverError(e);
  }
}
