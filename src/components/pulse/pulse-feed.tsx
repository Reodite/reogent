"use client";

import { useApi } from "@/src/components/providers";
import { RetryState } from "@/src/components/ui/feedback";
import { Heading } from "@/src/components/ui/heading";
import { announce } from "@/src/components/ui/live-region";
import { WorkspaceCanvas, WorkspacePage } from "@/src/components/ui/workspace";
import { ApiError } from "@/src/lib/api-types";
import { useCallback, useEffect, useState } from "react";
import { PulseHistory } from "./pulse-history";
import { PulseCardsLoading, PulseQuestionCard, type PulseCardData } from "./question-card";

interface FeedData {
  rounds: { id: number; title: string | null }[];
  questions: (PulseCardData & { roundId: number; roundTitle: string | null })[];
}

/**
 * The Pulse page body: fetches active rounds and orchestrates votes.
 * A vote flips the card to a pending shadow immediately, then reconciles with
 * the stored vote and tallies from the server; a failure reverts the card.
 */
export function PulseFeed() {
  const api = useApi();
  const [feed, setFeed] = useState<FeedData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fetchFeed = useCallback(async () => {
    setError(null);
    setFeed(null);
    try {
      const data = await api.getPulseFeed();
      setFeed({
        rounds: data.rounds.map((round) => ({ id: round.id, title: round.title })),
        questions: data.questions.map((q) => ({
          id: q.id,
          text: q.text,
          roundId: q.round_id,
          roundTitle: q.round_title,
          myAgree: q.my_agree,
          agreeCount: q.agree_count,
          disagreeCount: q.disagree_count,
        })),
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load questions");
    }
  }, [api]);

  useEffect(() => {
    void fetchFeed();
  }, [fetchFeed]);

  const patchQuestion = useCallback((questionId: number, patch: Partial<PulseCardData>) => {
    setFeed(
      (cur) =>
        cur && {
          ...cur,
          questions: cur.questions.map((q) => (q.id === questionId ? { ...q, ...patch } : q)),
        },
    );
  }, []);

  const handleVote = useCallback(
    async (questionId: number, agree: boolean) => {
      patchQuestion(questionId, { myAgree: agree, pending: true, error: undefined });
      try {
        const result = await api.votePulse(questionId, agree);
        patchQuestion(questionId, {
          myAgree: result.agree,
          agreeCount: result.agree_count,
          disagreeCount: result.disagree_count,
          pending: false,
        });
        const total = result.agree_count + result.disagree_count;
        const pct = total > 0 ? Math.round((100 * result.agree_count) / total) : 0;
        announce(`Vote recorded. ${pct} percent agree.`);
      } catch (e) {
        const message =
          e instanceof ApiError && e.status === 409 ? "Voting has closed for this question" : "Vote failed. Try again.";
        patchQuestion(questionId, { myAgree: undefined, pending: false, error: message });
        announce(message);
      }
    },
    [api, patchQuestion],
  );

  const loading = !feed && !error;
  const empty = feed && (feed.rounds.length === 0 || feed.questions.length === 0);
  const groups = feed ? feed.rounds.map((round) => ({ round, questions: [] as FeedData["questions"] })) : [];
  const groupsById = new Map(groups.map((group) => [group.round.id, group]));
  for (const question of feed?.questions ?? []) groupsById.get(question.roundId)?.questions.push(question);
  const description =
    feed?.rounds.length === 1
      ? (feed.rounds[0]?.title ?? "Vote on the questions UBC students are discussing now.")
      : feed && feed.rounds.length > 1
        ? `Vote on questions from ${feed.rounds.length} active rounds.`
        : "Vote on the questions UBC students are discussing now.";

  return (
    <WorkspacePage
      composition="single"
      title="Pulse"
      description={description}
      keepDescriptionOnPhones={feed?.rounds.length === 1 && !!feed.rounds[0]?.title}
    >
      <WorkspaceCanvas padding="md">
        <div className="mx-auto flex w-full max-w-xl flex-col gap-6">
          <div className="flex flex-col gap-3">
            {loading ? <PulseCardsLoading label="Loading questions…" /> : null}
            {error ? (
              <RetryState
                title="Pulse unavailable"
                message={error}
                onRetry={() => void fetchFeed()}
                className="ui-notice-enter py-8"
              />
            ) : null}
            {empty ? (
              <p className="ui-content-enter text-muted py-8 text-center text-sm">
                No active questions right now. Check back soon.
              </p>
            ) : null}
            {feed && !empty ? (
              <>
                <p className="text-muted text-sm">
                  Swipe right to agree, left to disagree. Results show once you vote.
                </p>
                {groups.map(({ round, questions }) => (
                  <section key={round.id} aria-labelledby={`pulse-round-${round.id}`} className="flex flex-col gap-3">
                    <Heading as="h2" size="label" tone="muted" id={`pulse-round-${round.id}`}>
                      {round.title ? `${round.title} · Round ${round.id}` : `Round ${round.id}`}
                    </Heading>
                    {questions.map((question) => (
                      <PulseQuestionCard
                        key={question.id}
                        card={question}
                        onVote={(agree) => void handleVote(question.id, agree)}
                      />
                    ))}
                  </section>
                ))}
              </>
            ) : null}
          </div>
          <PulseHistory />
        </div>
      </WorkspaceCanvas>
    </WorkspacePage>
  );
}
