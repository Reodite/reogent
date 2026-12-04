"use client";

import { useApi } from "@/src/components/providers";
import { RetryState } from "@/src/components/ui/feedback";
import { Heading } from "@/src/components/ui/heading";
import type { PulseHistory as PulseHistoryData } from "@/src/lib/api-types";
import { useReducedMotion } from "motion/react";
import { useCallback, useEffect, useState } from "react";
import { PulseCardsLoading, ShadowCard } from "./question-card";

/** Read-only list of public active and locked rounds with their tallies. */
export function PulseHistory() {
  const api = useApi();
  const reduce = useReducedMotion();
  const [rounds, setRounds] = useState<PulseHistoryData["rounds"] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fetchHistory = useCallback(async () => {
    setError(null);
    try {
      setRounds((await api.getPulseHistory()).rounds);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load public rounds");
    }
  }, [api]);

  useEffect(() => {
    void fetchHistory();
  }, [fetchHistory]);

  const loading = !rounds && !error;

  return (
    <section aria-labelledby="pulse-history-heading" className="flex flex-col gap-3">
      <header className="flex flex-col gap-1">
        <Heading as="h2" size="section" id="pulse-history-heading">
          Public round history
        </Heading>
        {rounds?.length === 0 ? <p className="ui-content-enter text-muted text-sm">No public rounds yet.</p> : null}
      </header>
      {loading ? <PulseCardsLoading label="Loading public rounds" /> : null}
      {error ? (
        <RetryState message={error} onRetry={() => void fetchHistory()} compact className="ui-notice-enter py-4" />
      ) : null}
      {rounds?.map((round) => (
        <div key={round.id} className="flex flex-col gap-3">
          <Heading as="h3" size="label" tone="muted" className="tracking-[0.05em] uppercase">
            {round.status === "active" ? "Active · " : ""}
            {round.title ??
              new Date(round.published_at).toLocaleDateString(undefined, {
                month: "short",
                day: "numeric",
                year: "numeric",
              })}
          </Heading>
          {round.questions.map((q) => (
            <ShadowCard
              key={q.id}
              reduce={!!reduce}
              active={round.status === "active"}
              card={{
                id: q.id,
                text: q.text,
                myAgree: q.my_agree ?? undefined,
                agreeCount: q.agree_count,
                disagreeCount: q.disagree_count,
              }}
            />
          ))}
        </div>
      ))}
    </section>
  );
}
