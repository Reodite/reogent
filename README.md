# Reodite

Reodite helps UBC students find campus information in a chat with an interactive map.

Ask about courses, tuition, events, parking, study spaces, or walking routes between buildings.

## Try Reodite

Open a Reodite deployment and start a conversation. If you do not have access to one, follow the local setup below.

Ask in everyday language. For example:

> How long is the walk from Buchanan to ICICS, and which Computer Science courses have no prerequisites?

Reodite can answer both parts in one conversation. Some answers include a map or another interactive view.

## Run Reodite on your computer

Requirements:

- Node.js 24 or newer
- Docker
- An LLM API key from OpenAI, Anthropic, Google, or an OpenAI-compatible provider

1. Clone the repository:

   ```bash
   git clone https://github.com/Reodite/reogent.git
   cd reogent
   ```

2. Install dependencies and fetch campus data:

   ```bash
   npm install
   git submodule update --init
   ```

3. Create `.env` and configure your LLM provider:

   ```bash
   cp .env.example .env
   ```

   Set `LLM_API_TYPE` and `LLM_API_KEY`. For local development without OAuth, set `AUTH_ENABLED=false`. See the [configuration reference](#configuration-reference) for other settings.

4. Set up a new local MongoDB volume and start the local services:

   ```bash
   npm run setup:mongo
   docker compose up -d
   ```

   `setup:mongo` writes MongoDB credentials to `.env` and stops if the Compose volume already exists. To use external MongoDB instead, set `MONGODB_URI` to a scoped account URI and remove `COMPOSE_PROFILES=local-mongo` from `.env`. See [Run the app in Docker](#run-the-app-in-docker) for existing-volume recovery.

5. Validate and index the campus data:

   ```bash
   npm run validate:documents
   npm run ingest
   ```

6. Start Reodite:

   ```bash
   npm run dev
   ```

7. Open [http://localhost:3000](http://localhost:3000). Reodite creates the required MongoDB indexes at startup.

## Configuration reference

Set values in `.env` and keep the file out of version control.

### Required settings

| Variable               | Required for                   | Value or guidance                                                                       |
| ---------------------- | ------------------------------ | --------------------------------------------------------------------------------------- |
| `LLM_API_TYPE`         | Local and deployed app         | `openai`, `anthropic`, or `google`                                                      |
| `LLM_API_KEY`          | Local and deployed app         | API key for the selected provider                                                       |
| `MEILI_MASTER_KEY`     | Local Compose and ingestion    | Generate with `openssl rand -hex 32`                                                    |
| `MONGO_ROOT_PASSWORD`  | Local Compose MongoDB          | Generate with `openssl rand -hex 32`                                                    |
| `MONGODB_APP_PASSWORD` | Local app with Compose MongoDB | Use a separate password from `MONGO_ROOT_PASSWORD`; Compose passes it to app containers |
| `JWT_SECRET`           | Authenticated deployments      | Generate with `openssl rand -hex 32`; production requires 32 bytes or more              |
| `MEILI_API_KEY`        | Production app search          | Read-only Meilisearch key                                                               |
| `GOOGLE_CLIENT_ID`     | Google OAuth                   | Required when `USE_OAUTH=true`                                                          |
| `GOOGLE_CLIENT_SECRET` | Google OAuth                   | Required when `USE_OAUTH=true`                                                          |
| `APP_URL`              | Google OAuth                   | Public app origin used for the callback URL                                             |

For local development without OAuth, set `AUTH_ENABLED=false`. Production always enforces authentication. For password sign-in, set `USE_OAUTH=false`.

### Optional settings

| Variable                              | Purpose                                                      | Default or guidance                                                       |
| ------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------- |
| `LLM_MODEL`                           | Model name                                                   | Provider default                                                          |
| `LLM_BASE_URL`                        | Custom LLM endpoint                                          | Provider default                                                          |
| `MONGODB_URI`                         | MongoDB connection URI                                       | Leave empty for local Compose; set to a scoped URI for external MongoDB   |
| `MONGO_ROOT_USERNAME`                 | Local Compose MongoDB username                               | `root`                                                                    |
| `MONGODB_PORT`                        | Local MongoDB host port                                      | `27017`                                                                   |
| `MEILI_URL`                           | Meilisearch address                                          | `http://localhost:7700` for host commands such as `npm run ingest`        |
| `MEILISEARCH_PORT`                    | Local Meilisearch host port                                  | `7700`                                                                    |
| `MEILI_ENV`                           | Meilisearch environment                                      | `production`                                                              |
| `MONGODB_MAX_POOL_SIZE`               | MongoDB connections per app process                          | `10`                                                                      |
| `MONGODB_SERVER_SELECTION_TIMEOUT_MS` | MongoDB server-selection timeout                             | `10000` ms                                                                |
| `DATA_PATH`                           | Campus data directory                                        | `./ubc-unified-data/data`                                                 |
| `AUTH_ENABLED`                        | Enable or disable sign-in                                    | `true`; production always enables auth                                    |
| `USE_OAUTH`                           | Choose Google OAuth or password sign-in                      | `true`                                                                    |
| `PORT`                                | App host port in Compose                                     | `3000`                                                                    |
| `TRUSTED_CLIENT_IP_HEADER`            | Proxy header used for client IP rate limits                  | Empty; only set when the proxy overwrites it and blocks direct app access |
| `RATE_LIMIT_PREREQ`                   | Requests per minute for course-index and prerequisite routes | `10`                                                                      |
| `CHAT_MAX_CONCURRENT`                 | Concurrent chat requests per app process                     | `8`                                                                       |
| `CHAT_TIMEOUT_MS`                     | Chat request timeout                                         | `180000` ms                                                               |
| `TITLE_MAX_CONCURRENT`                | Concurrent title-generation requests per app process         | `2`                                                                       |
| `TITLE_TIMEOUT_MS`                    | Title-generation timeout                                     | `15000` ms                                                                |
| `INGEST_BATCH_BYTES`                  | Target size of each Meilisearch ingestion batch              | `8388608` bytes                                                           |
| `INGEST_INFLIGHT_BYTES`               | Document payload kept queued for Meilisearch during ingest   | `268435456` bytes                                                         |
| `INGEST_MAX_REQUEST_BYTES`            | Maximum Meilisearch ingestion request size                   | `100000000` bytes                                                         |
| `MONGODB_APP_USERNAME`                | MongoDB user for the Compose app                             | `reodite_app`; setup creates it with `readWrite` access to `reodite`      |

`NEXT_PUBLIC_REOGENT_VERSION` comes from `package.json`. Next.js sets `NODE_ENV` and `NEXT_RUNTIME`; don’t set these yourself.

## Run the app in Docker

With an empty `MONGODB_URI`, Compose connects app containers to `mongo`; host-run apps use `localhost` and `MONGODB_PORT`. The app uses `MONGODB_APP_USERNAME` with `readWrite` access to `reodite`. Backups use the root account.

One file, `docker-compose.yml`, defines every service. Profiles select what a command starts, so you name a service or a profile instead of listing overlay files:

| Task                                 | Command                 |
| ------------------------------------ | ----------------------- |
| Start MongoDB and Meilisearch        | `docker compose up -d`  |
| Run the development server in Docker | `docker compose up dev` |
| Build and start the production app   | `npm run docker:prod`   |
| Stop every container                 | `npm run docker:down`   |
| Dump the local database              | `npm run backup`        |

`COMPOSE_PROFILES=local-mongo` in `.env` enables the local MongoDB container. Remove that line to use external MongoDB, and set `MONGODB_URI` in the same file. A `.env` without the line starts Meilisearch alone, so add it to run the local MongoDB container.

If your LLM runs outside Docker, set `LLM_BASE_URL` to an address reachable from the app container. Inside the container, `localhost` refers to the container itself.

The app is available at [http://localhost:3000](http://localhost:3000) after startup.

MongoDB creates the root account when it first initializes an empty `mongodata` volume. Existing unauthenticated volumes need a root user created with `mongosh` before you enable auth. Don’t delete the volume; that erases the database.

If an existing MongoDB volume is unhealthy because its root account is missing or its credentials differ from `.env`, stop and recover that volume using the credentials and database state already in it. `npm run setup:mongo` intentionally refuses to initialize an existing volume. Do not remove the volume to make setup proceed.

Meilisearch stores its database in `msdata`; Compose pins the engine version so a floating tag cannot change underneath an existing database. When intentionally upgrading Meilisearch, create a snapshot in a host directory outside `msdata` using the current instance’s master key:

```bash
mkdir -p backups/meilisearch-snapshots
curl -fsS -X POST "http://localhost:${MEILISEARCH_PORT:-7700}/snapshots" \
  -H "Authorization: Bearer $MEILI_MASTER_KEY"
```

The request returns a `taskUid`. Poll `GET /tasks/{taskUid}` with the same authorization header until the task status is `succeeded`, then verify a `.snapshot` file exists in `backups/meilisearch-snapshots`. The upgrade overlay mounts that host directory at `/snapshots` and sets `MEILI_SNAPSHOT_DIR=/snapshots`. Then update the pinned image version and start Meilisearch with the upgrade overlay:

```bash
docker compose -f docker-compose.yml -f docker-compose.meili-upgrade.yml up -d meilisearch
```

Check Meilisearch health and search behavior. The upgrade is not atomic; if it fails, follow the [Meilisearch upgrade recovery guide](https://www.meilisearch.com/docs/resources/migration/updating) using the saved snapshot. After a successful migration, restart with `docker compose up -d meilisearch` so routine startup does not keep requesting an upgrade.

## Deploying

Set these values in `.env` before deployment:

| Variable                   | Required value              | Notes                                                                                |
| -------------------------- | --------------------------- | ------------------------------------------------------------------------------------ |
| `GOOGLE_CLIENT_ID`         | OAuth client ID.            | Required for Google sign-in.                                                         |
| `GOOGLE_CLIENT_SECRET`     | OAuth client secret.        | Required for Google sign-in.                                                         |
| `APP_URL`                  | Public HTTPS origin.        | Register `/api/auth/google/callback` for this origin in Google Cloud Console.        |
| `MEILI_API_KEY`            | Read-only Meilisearch key.  | Create after Meilisearch starts. Production requires this key.                       |
| `TRUSTED_CLIENT_IP_HEADER` | Proxy header name, if used. | Use only if the proxy overwrites it with one client IP and blocks direct app access. |

1. Start MongoDB and Meilisearch. Keep the app stopped.

```bash
docker compose up -d
```

`.env` decides the database: with `COMPOSE_PROFILES=local-mongo` the command starts the local MongoDB container, and with `MONGODB_URI` set and the profile line removed it starts Meilisearch only.

2. Create the read-only `MEILI_API_KEY`. Run this command from a shell where `MEILI_MASTER_KEY` is set:

```bash
curl -s -X POST http://localhost:7700/keys \
  -H "Authorization: Bearer $MEILI_MASTER_KEY" \
  -H "Content-Type: application/json" \
  --data '{"name":"reodite-app","actions":["search","documents.get"],"indexes":["*"],"expiresAt":null}'
```

Add the returned `key` to `.env` as `MEILI_API_KEY`.

3. Set `MEILI_URL` to the host-published Meilisearch address (normally `http://localhost:7700`), then validate and index the campus data:

```bash
npm run validate:documents
npm run ingest
```

4. Read [`SECURITY.md`](SECURITY.md) and configure the HTTPS reverse proxy before exposing the app.

Compose binds app, MongoDB, and Meilisearch to loopback, so run the proxy on the same host. Configure TLS, HSTS, firewall rules, request and concurrency limits, and distributed rate limiting. Without `TRUSTED_CLIENT_IP_HEADER`, anonymous callers share one rate-limit bucket.

5. Build and start the app:

```bash
npm run docker:prod
```

## Backups and maintenance

Run these operator commands from the repository root. `npm run ingest` reads `MEILI_URL`, `MEILI_MASTER_KEY`, and `DATA_PATH` from `.env`.

| Task                        | Command                       | Result                                                                |
| --------------------------- | ----------------------------- | --------------------------------------------------------------------- |
| Update search indexes       | `npm run ingest`              | Reads campus data and indexes new or changed documents.               |
| Report pending index work   | `npm run ingest -- --diff`    | Counts new, changed, unchanged and deleted documents; writes nothing. |
| Force a full snapshot build | `npm run ingest -- --rebuild` | Stages and swaps a complete snapshot for every index.                 |
| Back up local MongoDB       | `npm run backup`              | Writes a compressed archive under `./backups`.                        |

`npm run ingest` compares each live index with its source first. Below the rebuild threshold it sends only new and changed documents to the live index, deletes documents whose source rows disappeared, and leaves unchanged documents untouched. When at least half of a live index changed (`REBUILD_CHANGED_FRACTION` in `src/server/ingest.ts`), the run stages a complete snapshot and swaps it in, which keeps the index atomic while most of its documents are replaced. A missing or empty index always takes that path.

Each index logs one line with the documents it wrote and the time spent reading the source, diffing the live index, and waiting for Meilisearch tasks.

Copy backups off the server. Protect them like the live database because they contain accounts and conversations.

To restore an archive, use `mongorestore` with the Mongo administrator credentials.

Before proposing a change, run:

```bash
npm test
npm run lint
npm run format:check
```

Routes live in `app/`. Shared UI lives in `src/components/`; server logic lives in `src/server/`.

Read [`PRODUCT.md`](PRODUCT.md) for product direction and [`DESIGN.md`](DESIGN.md) for interface guidance. The [`ubc-unified-data`](https://github.com/reodite/ubc-unified-data) submodule contains campus data and collection tools.

## License

Reodite's code is licensed under the GNU Affero General Public License v3.0 only. See [LICENSE](LICENSE). Third-party dependencies, fonts, and data in the `ubc-unified-data` submodule may have separate terms.
