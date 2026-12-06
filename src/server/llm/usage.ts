import type { ConverseStreamEvent } from "./types";

type UsageEvent = Extract<ConverseStreamEvent, { type: "usage" }>;
type UsageCounts = Omit<UsageEvent, "type">;
const FIELDS = ["totalTokens", "inputTokens", "outputTokens", "cachedTokens"] as const;

/** Turns a provider's running totals into usage events for only what hasn't been reported
 * yet, so usage can be reported as it arrives (and still counts when a stream is aborted)
 * without counting any token twice. */
export class UsageReporter {
  private reported: Record<(typeof FIELDS)[number], number> = {
    totalTokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
  };

  /** Takes the totals so far for this request; returns the unreported part, if any. */
  report(totals: UsageCounts): UsageEvent | undefined {
    const event: UsageEvent = { type: "usage", totalTokens: 0 };
    let changed = false;
    for (const field of FIELDS) {
      const value = totals[field];
      if (value === undefined) continue;
      const delta = Math.max(0, value - this.reported[field]);
      this.reported[field] += delta;
      event[field] = delta;
      if (delta > 0) changed = true;
    }
    return changed ? event : undefined;
  }
}
