# Pulse rounds

Pulse is the swipe-voting feed at `/pulse`. Signed-in students vote agree (swipe right) or disagree (swipe left) on statement cards. One vote per user per question, first vote wins, and tallies stay hidden until the voter has answered. Questions ship in rounds: publishing a new round locks the current one and freezes its results permanently. Locked rounds stay visible under "Previous rounds" below the feed, tallies included, whether or not the viewer voted. The goal is subjective campus data that scraping, UBC APIs, and Reddit cannot provide.

## Publish a round

The admin API accepts this payload shape:

```json
{
  "title": "Round 2 (October)",
  "questions": ["The AMS Nest is the best place to study on campus", "Another statement voted agree or disagree"]
}
```

The API requires an authenticated account with the admin role bit set in the
MongoDB `User.role` field. Ordinary accounts have role `0`; admins have bit `1`
set. The client cannot grant itself a role. The API checks the current database
role on every request, so changing the role takes effect without waiting for a
session token to expire.

The server validates the complete payload before publishing:

- `questions`: non-empty array of non-empty strings, each at most 280 characters, no case-insensitive duplicates.
- Up to 64 questions and at most 32 KiB per request.
- `title`: optional string or null. The server trims it and stores an empty title as null.
- Unknown fields are rejected.

Publish with `POST /api/admin/pulse/rounds` using the normal session cookie and
`X-Reodite-User` header. The response contains the new round ID, title, publish
timestamp, and the ID of the round it locked.

## CLI fallback

The CLI remains available for trusted operators and uses the same validation
service as the API. Provide the application's MongoDB configuration, then run:

```bash
MONGODB_URI='mongodb://<user>:<password>@localhost:27017/reodite?authSource=reodite&replicaSet=rs0' \
  npm run pulse:publish -- data/pulse/round-2.json
```

For local Compose MongoDB, configure `MONGODB_APP_USERNAME` and
`MONGODB_APP_PASSWORD` as described in the root README instead of setting
`MONGODB_URI`.

The script prints a result like:

```
Locked round 3. Published round 4 ("Round 2 (October)") with 12 questions.
```

## Operational notes

- Grant admin bit `1` only through a trusted server-side operation. The project does not yet provide an admin role-management screen or command.
- Run the CLI from a trusted repo checkout with Node 24 and installed dependencies. The production image is a standalone build without the script's tooling.
- Commit each seed file here before publishing. Locked tallies live in the database; git keeps the history of what was asked.
- Publishing is one transaction: it locks the active round and inserts the new round and questions. A failed transaction leaves the previous round active. Voters see new cards on their next feed load; no app restart is needed.
- There is no undo. If a bad round ships, publish a corrected round; the mistaken round stays locked with the votes it collected.

## Writing questions

Every card is a single statement answered agree or disagree, so phrase each one as a claim someone can push back on. Flavors that work:

| Flavor           | Example                                                  |
| ---------------- | -------------------------------------------------------- |
| Best-of opinion  | "The AMS Nest is the best place to study on campus"      |
| Worth-it trade-off | "An 8am lecture is worth taking for the right professor" |
| Trend over time  | "The bus loop lines are worse this year than last year"  |
| Value judgment   | "Tuition is fair value for the education UBC provides"   |
| Head-to-head     | "Koerner Library beats Irving K. Barber for exam season" |

Keep statements concrete and one-sided. "X is good" splits cleanly; "X is better than Y for Z" collects sharper data. Avoid double-barreled claims ("cheap and quiet") because a disagree vote cannot say which half failed.

## Where the data lives

MongoDB models are defined in `src/server/db/models.ts`; startup indexes and
role defaults are applied in `src/server/db/migrate.ts`. Server logic lives in
`src/server/pulse/store.ts` and shared publishing validation lives in
`src/server/pulse/publishing.ts`.

| Mongoose model  | Contents                                                         |
| --------------- | ---------------------------------------------------------------- |
| `PulseRound`    | Active/locked status, title, publish and lock times              |
| `PulseQuestion` | Statement text, owning round, seed order                         |
| `PulseVote`     | One row per user per question: `agree` boolean plus a timestamp |
| `User`          | Account identity and the server-managed numeric role bitfield    |

Results for a locked round can be queried through `/api/pulse/history`; the
route returns final tallies and preserves each question's original order.
