# Agent benchmark

Runs the same 54 questions through the original chat harness (v1) and the new one (v2), scores both and prints a side-by-side table.

The benchmark calls both harnesses directly, so `AGENT_V2` doesn't matter here; it only switches the app's chat.

## 1. Set up

You need Node 24 or later, Docker, and an API key for the model you want to test.

```sh
git checkout claude/agent-benchmark   # PR #42, which includes the v2 harness from PR #41
git submodule update --init           # the UBC data in ubc-unified-data
npm install
cp .env.example .env                  # skip if you already have a .env
```

In `.env`, set:

- `LLM_API_TYPE`: `openai`, `anthropic` or `google`.
- `LLM_API_KEY`: the key for that provider.
- `LLM_MODEL`: the model to test. Leave it empty for the provider's default.
- `LLM_BASE_URL`: only for a custom endpoint. Delete the example value if you use a hosted provider.
- `MEILI_MASTER_KEY`: any long random string, for example from `openssl rand -hex 32`.
- `MEILI_URL`: `http://localhost:7700`.

MongoDB isn't used by the benchmark.

## 2. Load the search data

Start Meilisearch and index the UBC data. You only need to do this once, and again after the data changes.

```sh
docker compose up -d meilisearch
npm run validate:documents
npm run ingest
```

Then check that the questions still match the data. This makes no model calls:

```sh
npm run bench -- --check
```

It should print `Gold checks: 15 ok, 0 stale`. If every check is stale with "Request ... has failed", Meilisearch isn't running.

## 3. Run it

Try a couple of questions first:

```sh
npm run bench -- --only course-prereqs,profile-edit
```

Then run everything on both harnesses:

```sh
npm run bench
```

Options:

| Flag                     | What it does                                               | Default                     |
| ------------------------ | ---------------------------------------------------------- | --------------------------- |
| `--harness v1\|v2\|both` | Which harness to run                                       | `both`                      |
| `--runs N`               | Times to run each question. 3 smooths out model randomness | `1`                         |
| `--only id,id`           | Run only these question ids, from `questions.json`         | all                         |
| `--concurrency N`        | Questions run at the same time                             | `2`                         |
| `--now ISO`              | The date the agent thinks it is                            | `2026-12-05T12:00:00-08:00` |
| `--check`                | Only check the questions against the data                  | off                         |

To compare models, run the benchmark again with a different `LLM_MODEL`.

## Cost and time

Every question is a real conversation with the model: usually 2 to 7 model calls, with 10 multi-turn questions taking more. A full run is 54 questions per harness, so 108 conversations with `--harness both`, and that times `--runs`.

v1 sends far more context per call than v2, because its prompt and tool list are much bigger. In a small test run it averaged about 75,000 input tokens a question, against about 9,000 for v2. So a full v1 run can be around 4 million input tokens and a v2 run around 0.5 million. Check the `input tok` column after a small `--only` run to estimate the cost for your model.

## Reading the results

Each finished question prints `PASS` or `FAIL` with its tool turns, tool calls and time, then a summary table with one row per harness:

| Column                    | Meaning                                                                                                                           |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `correct`                 | Share of questions fully right: all facts found, the right card shown, the expected tool calls made, valid citations and no error |
| `facts`                   | Share of expected facts found in the answers                                                                                      |
| `cards`                   | For questions that expect a card (map, route, schedule), how often the right one was shown                                        |
| `cites when answering`    | How often an answer had at least one citation                                                                                     |
| `valid citations`         | How often every `[N]` in the answer pointed to a real source                                                                      |
| `tool turns`              | Average model steps that made lookups per question. Lookups asked for at the same time count as one turn                          |
| `tool calls`              | Average lookups per question                                                                                                      |
| `calls per turn`          | Lookups per tool turn. Above 1 means the model runs lookups in parallel                                                           |
| `input tok`, `output tok` | Average tokens per question                                                                                                       |
| `first text s`            | Median seconds until the first word of the answer                                                                                 |
| `total s`                 | Median seconds per question                                                                                                       |
| `errors`                  | Questions that ended in an error                                                                                                  |

Below the table, "Questions where v1 and v2 differ" lists each question that passed on one harness and failed on the other.

The full answers, with the model, the date used and the data commit, are saved in `bench-results/<time>.json`. That folder isn't committed.

The `events-week` question depends on a live events feed, so only its card is scored. The 7 `profile` questions use the test student in `students.json`: a second-year Computer Science (BSc) student with a saved plan. v1 can't read the plan, so it's expected to do worse on those.
