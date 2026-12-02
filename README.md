# Reodite

Reodite helps UBC students find campus information in a chat with an interactive map.

Ask about courses, tuition, events, parking, study spaces, or walking routes between buildings.

## Try Reodite

Open a Reodite deployment and start a conversation. If you do not have access to one, follow the local setup below.

Ask in everyday language. For example:

> How long is the walk from Buchanan to ICICS, and which Computer Science courses have no prerequisites?

Reodite can answer both parts in one conversation. Some answers include a map or another interactive view.

## Run Reodite on your computer

Requirements: Node.js 24 or newer, Docker, and an LLM provider. Reodite supports OpenAI-compatible services, Anthropic, and Google.

1. Clone the repository:

   ```bash
   git clone https://github.com/Reodite/reogent.git
   cd reogent
   ```

2. Install dependencies and fetch the campus data:

   ```bash
   npm install
   git submodule update --init
   ```

3. Create `.env` from the sample:

   ```bash
   cp .env.example .env
   ```

   The sample file is [`.env.example`](.env.example). For more details, see the [configuration reference](#configuration-reference).

   Run `npm run setup:mongo` to configure local MongoDB. It asks for separate root and app credentials and updates only Mongo settings in `.env`. The command initializes a new Mongo volume; it stops if a local Mongo volume already exists. Keep `.env` private. To use external MongoDB, set `MONGODB_URI` to a scoped account’s connection string and add `docker-compose.external.yml` to the Compose command.

4. Start Meilisearch, then validate and index the campus data:

   ```bash
   docker compose -f docker-compose.yml -f docker-compose.local.yml up -d meilisearch
   npm run validate:documents
   npm run ingest
   ```

5. Start Reodite:

   ```bash
   npm run dev
   ```

6. Open [http://localhost:3000](http://localhost:3000). The server applies the database schema at startup.

## Configuration reference

Set values in `.env` and keep the file out of version control.

### Required settings

| Variable               | Required for                            | Value or guidance                                                                           |
| ---------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------- |
| `LLM_API_TYPE`         | Local and deployed app                  | `openai`, `anthropic`, or `google`                                                          |
| `LLM_API_KEY`          | Local and deployed app                  | API key for the selected provider                                                           |
| `MEILI_MASTER_KEY`     | Local Compose and ingestion             | Generate with `openssl rand -hex 32`                                                        |
| `MONGO_ROOT_PASSWORD`  | Local Compose MongoDB                   | Generate with `openssl rand -hex 32`                                                        |
| `MONGODB_APP_PASSWORD` | Host-run local app with Compose MongoDB | Set to the same value as `MONGO_ROOT_PASSWORD`; Compose sets this inside its app containers |
| `JWT_SECRET`           | Authenticated deployments               | Generate with `openssl rand -hex 32`; production requires 32 bytes or more                  |
| `MEILI_API_KEY`        | Production app search                   | Read-only Meilisearch key                                                                   |
| `GOOGLE_CLIENT_ID`     | Google OAuth                            | Required when `USE_OAUTH=true`                                                              |
| `GOOGLE_CLIENT_SECRET` | Google OAuth                            | Required when `USE_OAUTH=true`                                                              |
| `APP_URL`              | Google OAuth                            | Public app origin used for the callback URL                                                 |

For local development without OAuth, set `AUTH_ENABLED=false`. Production always enforces authentication. For password sign-in, set `USE_OAUTH=false`.

### Optional settings

| Variable                              | Purpose                                                      | Default or guidance                                                         |
| ------------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------- |
| `LLM_MODEL`                           | Model name                                                   | Provider default                                                            |
| `LLM_BASE_URL`                        | Custom LLM endpoint                                          | Provider default                                                            |
| `MONGODB_URI`                         | MongoDB connection URI                                       | Leave empty for local Compose; set to a scoped URI for external MongoDB     |
| `MONGO_ROOT_USERNAME`                 | Local Compose MongoDB username                               | `root`                                                                      |
| `MONGODB_PORT`                        | Local MongoDB host port                                      | `27017`                                                                     |
| `MEILI_URL`                           | Meilisearch address                                          | `http://localhost:7700` for host commands; Compose uses its service address |
| `MEILISEARCH_PORT`                    | Local Meilisearch host port                                  | `7700`                                                                      |
| `MEILI_ENV`                           | Meilisearch environment                                      | `production`                                                                |
| `MONGODB_MAX_POOL_SIZE`               | MongoDB connections per app process                          | `10`                                                                        |
| `MONGODB_SERVER_SELECTION_TIMEOUT_MS` | MongoDB server-selection timeout                             | `10000` ms                                                                  |
| `DATA_PATH`                           | Campus data directory                                        | `./ubc-unified-data/data`                                                   |
| `AUTH_ENABLED`                        | Enable or disable sign-in                                    | `true`; production always enables auth                                      |
| `USE_OAUTH`                           | Choose Google OAuth or password sign-in                      | `true`                                                                      |
| `PORT`                                | App host port in Compose                                     | `3000`                                                                      |
| `TRUSTED_CLIENT_IP_HEADER`            | Proxy header used for client IP rate limits                  | Empty; only set when the proxy overwrites it and blocks direct app access   |
| `RATE_LIMIT_PREREQ`                   | Requests per minute for course-index and prerequisite routes | `10`                                                                        |
| `CHAT_MAX_CONCURRENT`                 | Concurrent chat requests per app process                     | `8`                                                                         |
| `CHAT_TIMEOUT_MS`                     | Chat request timeout                                         | `180000` ms                                                                 |
| `TITLE_MAX_CONCURRENT`                | Concurrent title-generation requests per app process         | `2`                                                                         |
| `TITLE_TIMEOUT_MS`                    | Title-generation timeout                                     | `15000` ms                                                                  |
| `INGEST_BATCH_BYTES`                  | Target size of each Meilisearch ingestion batch              | `8388608` bytes                                                             |
| `INGEST_MAX_REQUEST_BYTES`            | Maximum Meilisearch ingestion request size                   | `100000000` bytes                                                           |
| `MONGODB_APP_USERNAME`                | MongoDB user passed to Compose app and backup services       | Compose derives it from `MONGO_ROOT_USERNAME`                               |

`NEXT_PUBLIC_REOGENT_VERSION` comes from `package.json`. Next.js sets `NODE_ENV` and `NEXT_RUNTIME`; don’t set these yourself.

## Run the app in Docker

Compose connects to its `mongo` service by name when `MONGODB_URI` is empty. The app and backup use the local Mongo root account, so use this setup only for private self-hosting. Set `MONGODB_URI` to a scoped account for shared or external MongoDB; add `-f docker-compose.external.yml` to skip the local Mongo service.

If your LLM runs outside Docker, set `LLM_BASE_URL` to an address reachable from the app container. Inside the container, `localhost` refers to the container itself.

The app is available at [http://localhost:3000](http://localhost:3000) after startup.

MongoDB creates the root account when it first initializes an empty `mongodata` volume. Existing unauthenticated volumes need a root user created with `mongosh` before you enable auth. Don’t delete the volume; that erases the database.

## Deploying

Set these values in `.env` before deployment:

| Variable                   | Required value              | Notes                                                                                |
| -------------------------- | --------------------------- | ------------------------------------------------------------------------------------ |
| `GOOGLE_CLIENT_ID`         | OAuth client ID.            | Required for Google sign-in.                                                         |
| `GOOGLE_CLIENT_SECRET`     | OAuth client secret.        | Required for Google sign-in.                                                         |
| `APP_URL`                  | Public HTTPS origin.        | Register `/api/auth/google/callback` for this origin in Google Cloud Console.        |
| `MEILI_API_KEY`            | Read-only Meilisearch key.  | Create after Meilisearch starts. Production requires this key.                       |
| `TRUSTED_CLIENT_IP_HEADER` | Proxy header name, if used. | Use only if the proxy overwrites it with one client IP and blocks direct app access. |

1. Start MongoDB and Meilisearch. Keep the app stopped. For local Compose MongoDB, add `-f docker-compose.local.yml`. For external MongoDB, use `-f docker-compose.external.yml` and set `MONGODB_URI`.

```bash
docker compose -f docker-compose.yml -f docker-compose.local.yml -f docker-compose.production.yml --profile local-mongo up -d mongo meilisearch
```

2. Create the read-only `MEILI_API_KEY`. Run this command from a shell where `MEILI_MASTER_KEY` is set:

```bash
curl -s -X POST http://localhost:7700/keys \
  -H "Authorization: Bearer $MEILI_MASTER_KEY" \
  -H "Content-Type: application/json" \
  --data '{"name":"reodite-app","actions":["search","documents.get"],"indexes":["*"],"expiresAt":null}'
```

Add the returned `key` to `.env` as `MEILI_API_KEY`.

3. Validate and index the campus data:

```bash
npm run validate:documents
npm run ingest
```

4. Read [`SECURITY.md`](SECURITY.md) and configure the HTTPS reverse proxy before exposing the app.

Compose binds app, MongoDB, and Meilisearch to loopback, so run the proxy on the same host. Configure TLS, HSTS, firewall rules, request and concurrency limits, and distributed rate limiting. Without `TRUSTED_CLIENT_IP_HEADER`, anonymous callers share one rate-limit bucket.

5. Build and start the app:

```bash
docker compose -f docker-compose.yml -f docker-compose.production.yml up -d --build
```

## Backups and maintenance

Use the Compose operations profile for these tasks:

| Task                   | Command                                                                                                                                                 | Result                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Rebuild search indexes | `docker compose -f docker-compose.yml -f docker-compose.production.yml --profile ops run --rm ingest`                                                   | Reads campus data and updates Meilisearch.     |
| Back up MongoDB        | `docker compose -f docker-compose.yml -f docker-compose.local.yml -f docker-compose.production.yml --profile ops --profile local-mongo run --rm backup` | Writes a compressed archive under `./backups`. |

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
