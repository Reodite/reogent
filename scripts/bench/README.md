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

It should print `Gold checks: 42 ok, 0 stale` and exit with 0. A stale question exits with 1. It also lists the questions whose facts have no check (the two walking routes and requirement progress, which come from other sources), so you know which answers rest on unchecked gold. If Meilisearch isn't running or rejects the key, the benchmark says so and stops before any model call.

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

| Flag                     | What it does                                                           | Default                     |
| ------------------------ | ---------------------------------------------------------------------- | --------------------------- |
| `--harness v1\|v2\|both` | Which harness to run                                                   | `both`                      |
| `--runs N`               | Times to run each question, at most 10. 3 smooths out model randomness | `1`                         |
| `--only id,id`           | Run only these question ids, from `questions.json`                     | all                         |
| `--concurrency N`        | Questions run at the same time, at most 8                              | `2`                         |
| `--max-tokens N`         | Stop starting conversations once the run has used N tokens             | twice the estimate          |
| `--yes`                  | Allow a run of more than 120 conversations                             | off                         |
| `--now ISO`              | The date the agent thinks it is (see below)                            | `2026-12-05T12:00:00-08:00` |
| `--check`                | Only check the questions against the data                              | off                         |

An unknown option, a missing value, a question id that isn't in `questions.json`, a `--runs` or `--concurrency` that isn't a positive whole number or is over its limit, or a `--now` that isn't a date stops the benchmark with a message before anything runs.

To compare models, run the benchmark again with a different `LLM_MODEL`.

Each turn gets 3 minutes, like the app's chat. A turn that errors or runs out of time ends its question there, because the app saves nothing for a failed turn.

`--now` sets the date in the prompts and in the tools that take it, but a few lookups still use the real date: v1's library hours and room availability when the model doesn't give a date. Questions that depend on the date name it, but a run on another day can still differ slightly.

## Cost and time

Every question is a real conversation with the model: usually 2 to 7 model calls, with 10 multi-turn questions taking more. A full run is 54 questions per harness, so 108 conversations with `--harness both`, and that times `--runs`.

Before the first model call the benchmark prints how many conversations it will run and a rough token estimate, using the per-question averages below. Set `BENCH_PRICE_INPUT` and `BENCH_PRICE_OUTPUT` to your model's dollars per million tokens to also get a dollar estimate. A run of more than 120 conversations stops there unless you add `--yes`. During the run it stops starting new conversations once it has used `--max-tokens` tokens, by default twice the estimate; the results file then says why it stopped.

v1 sends far more context per call than v2, because its prompt and tool list are much bigger. In a small test run it averaged about 75,000 input tokens a question, against about 9,000 for v2. So a full v1 run can be around 4 million input tokens and a v2 run around 0.5 million. Check the `input tok` column after a small `--only` run to estimate the cost for your model.

## Reading the results

Each finished question prints `PASS` or `FAIL` with its tool turns, tool calls and time, then a summary table with one row per harness:

| Column                    | Meaning                                                                                                                                                                                                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `correct`                 | Share of questions fully right: all facts found, at least one citation, the right card shown, the expected tool calls made, valid citations and no error. An answer that states facts without a single citation isn't correct. Multi-turn questions are scored on the last turn |
| `facts`                   | Share of expected facts found in the answers                                                                                                                                                                                                                                    |
| `cards`                   | For questions that expect a card (map, route, schedule), how often the right one was shown in the last turn                                                                                                                                                                     |
| `cites when answering`    | For questions with expected facts, how often the answer had at least one citation                                                                                                                                                                                               |
| `valid citations`         | How often every `[N]` in the answer pointed to one of the sources returned with it                                                                                                                                                                                              |
| `tool turns`              | Average model steps that made lookups per question. Lookups asked for at the same time count as one turn                                                                                                                                                                        |
| `tool calls`              | Average lookups per question                                                                                                                                                                                                                                                    |
| `calls per turn`          | Lookups per tool turn. Above 1 means the model runs lookups in parallel                                                                                                                                                                                                         |
| `input tok`, `output tok` | Average tokens per question                                                                                                                                                                                                                                                     |
| `first text s`            | Median seconds from the last turn's start until the first word of the final answer. Text the model writes before a lookup and then clears doesn't count                                                                                                                         |
| `total s`                 | Median seconds per question                                                                                                                                                                                                                                                     |
| `errors`                  | Questions that ended in an error                                                                                                                                                                                                                                                |

Below the table, "Questions where v1 and v2 differ" lists each question that passed on one harness and failed on the other.

The full answers, with the model, the date used and the data commit, are saved in `bench-results/<time>.json` after every finished question, so an interrupted run keeps what it did; `complete` is `true` once every question has finished. If a question crashes the benchmark itself, it's recorded as an error with the stack and the run goes on; the crashed questions are listed at the end. Stale questions are left out of the scores, listed at the end and in the file, and make the run exit with 1, as do crashes and a run cut short by the token budget. The data commit is the `ubc-unified-data` commit this checkout pins, not necessarily what's ingested in Meilisearch. That folder isn't committed.

How answers are scored:

- Facts are patterns in `questions.json`, matched case-insensitively, with curly quotes treated as straight ones, runs of spaces as one, and citation markers removed first, so "3 [1] credits" and "3 [ 1 ] credits" read as "3 credits". Markers are found with the app's own parser. A fact that is a list passes if any of its patterns matches.
- A no-answer question passes when the answer declines or denies, such as "I couldn't find", "doesn't exist", "isn't a UBC program" or "there is no", and states none of the values its `wrong` entries name. "Not sure" on its own doesn't count as declining.
  - **Values:** a `wrong` entry such as `@price` uses that kind's value finder in `VALUES` (grade.ts): `@price`, `@rating`, `@phone`, `@room` and `@password`. Each finder reads a value by its shape and the words around it, not by one fixed notation: a price is "$6,000", "6,000 Canadian dollars", "CAD 6000", "12k" or "twelve thousand dollars", or a bare amount of 100 or more in a claim about cost; a room is "ICCS 236", "DMP-310" or "Hennings 200", but not "Fall 2026" or "Section 101".
  - **Clauses:** each sentence is split into clauses at "but", "which", ";" and similar words, and a value is then read in its own clause, which ends at a comma, "and", "or", "so" or "because", unless that word only lists values ("ICCS 236, DMP 310 or Hennings 200").
  - **Denials:** a value doesn't count when its clause denies it, before or after: "tuition is not $12,000", "$12,000 isn't the tuition", "it doesn't meet in ICCS 236 or DMP 310".
  - **Subject:** every no-answer question names what it asks about in `about`, and may list in `elsewhere` other things an answer can helpfully name instead. A value counts only when it is about the asked thing. Its subject is the nearest thing named before it in its clause; after "it" or "they", the last thing named before that word, in that sentence or an earlier one; else the nearest thing named after it in its clause, then before it in its sentence, then after it. So "CPSC 999 isn't a course, and in ICCS 236 you'll find CPSC 110" passes, while "CPSC 999 isn't listed and meets in ICCS 236" and "there's no Bachelor of Wizardry; its tuition is around 12,000 dollars" fail.
  - **Property tests:** `grade.property.test.ts` generates answers for every no-answer question from refusals, claim and denial templates, the asked thing and other things, and values of the question's kind, joined in either order. It checks that a value stated for the asked thing fails, the same value stated for another thing passes, and a denied value passes. The seed is fixed, so each run is the same; set `PROPERTY_SEED` and `PROPERTY_RUNS` to search more widely on your machine.
- Citations are checked for presence and range only: an answer with facts must cite at least one source, and every `[N]` must point to a returned source. The bench doesn't check that the cited source supports the fact, so an answer that cites an unrelated source it did read still scores as correct. The `check` step only confirms that the expected facts are in the data.
- An expected tool call passes when a call in the last turn has the right name, its input matches every `has` pattern, its result matches every `result` pattern and the result isn't an error.

The `events-week` question depends on a live events feed, so only its card is scored. The 7 `profile` questions use the test student in `students.json`: a second-year Computer Science (BSc) student with a saved plan. v1 can't read the plan, so it's expected to do worse on those.
