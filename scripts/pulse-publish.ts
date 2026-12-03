// Publishes a Pulse round from a JSON seed file, locking the current round.
// Validates the whole seed before touching the database; exits non-zero on failure.
// Usage: npm run pulse:publish -- data/pulse/round.example.json
import { readFileSync } from "node:fs";
import { closeDatabase } from "../src/server/db";
import { MAX_PULSE_PUBLISH_BYTES, publishPulseRound, validatePulseRound } from "../src/server/pulse/publishing";

function loadSeed(path: string): { title: string | null; questions: string[] } {
  const source = readFileSync(path);
  if (source.byteLength > MAX_PULSE_PUBLISH_BYTES) {
    throw new Error(`Seed exceeds ${MAX_PULSE_PUBLISH_BYTES} bytes`);
  }
  const raw: unknown = JSON.parse(source.toString("utf8"));
  const result = validatePulseRound(raw);
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.value;
}

async function main(): Promise<void> {
  const path = process.argv[2];
  if (!path) {
    console.error("Usage: npm run pulse:publish -- <seed.json>");
    process.exit(1);
  }
  const seed = loadSeed(path);
  const result = await publishPulseRound(seed);
  const locked = result.lockedRoundId === null ? "No previous active round." : `Locked round ${result.lockedRoundId}.`;
  const title = seed.title ? ` ("${seed.title}")` : "";
  console.log(`${locked} Published round ${result.roundId}${title} with ${seed.questions.length} questions.`);
}

main()
  .catch((e) => {
    console.error("Publish failed:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDatabase();
  });
