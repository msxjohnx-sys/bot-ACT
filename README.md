# ACT

Advanced Discord Management Platform — private, owner-controlled Discord bot and dashboard.

## Architecture

- `apps/bot`: Discord Gateway client and BullMQ worker.
- `apps/api`: private Fastify API, Discord OAuth2 owner login, session checks, and guild allowlist management.
- `apps/dashboard`: Next.js owner control room, same-origin API/auth proxy, and Tailwind styling.
- `packages/database`: Prisma schema and PostgreSQL migrations.
- `packages/authorization`: owner-session, guild-allowlist, and audited allowlist mutation rules.
- `packages/contracts`: validated API/job payload schemas.
- `packages/features`: feature registry foundation and configurable guild limits.

There is one configured owner (`ACT_OWNER_DISCORD_ID`), no public registration, and no billing or subscription system. The API verifies the owner session against PostgreSQL on every protected request. Guild authorization is deny-by-default and rechecked when each background job starts. Jobs and allowlist changes use the same PostgreSQL transaction-scoped advisory lock per guild; the worker holds that lock through the job handler. Revocation therefore waits for already-started work to finish, and no queued job can begin after disable/removal commits. External side effects are not retroactively cancellable. Disabled or removed guilds are rejected, logged, and left by the bot; a periodic check also detects revocations when a guild is otherwise idle. Allowlist changes and their audit records are committed together.

## Local development

Requirements: Node.js 22+, npm, PostgreSQL, and Redis.

1. Copy `.env.example` to `.env`. Generate URL-safe database and Redis secrets (for example, `openssl rand -hex 32`), use them for `ACT_DB_PASSWORD` and `ACT_REDIS_PASSWORD`, and update the host `DATABASE_URL`/`REDIS_URL` values to match. Set the owner Discord ID, Discord OAuth application ID/secret, callback URL, and bot token. Configure the Discord OAuth redirect URL to match `DISCORD_REDIRECT_URI`.
2. Install dependencies and generate Prisma Client:

   ```sh
   npm ci
   npm run db:generate
   ```

3. Start local PostgreSQL and Redis:

   ```sh
   docker compose up -d postgres redis
   npm run db:migrate
   ```

4. In separate terminals, start the API, bot, and dashboard:

   ```sh
   npm run dev:api
   npm run dev:bot
   npm run dev:dashboard
   ```

5. Open `http://localhost:3000` and sign in as the configured owner. Add a guild ID **before** inviting the bot to that server; ACT automatically leaves guilds that are not already authorized.

Run automated tests and checks with `npm run lint`, `npm test`, `npm run typecheck`, and `npm run build`. GitHub Actions runs the same checks for feature branch pushes and pull requests to `main`.

## Docker deployment foundation

Create a production `.env` with the HTTPS dashboard origin and OAuth callback plus secrets supplied by the deployment secret manager, then run `docker compose up --build`. Configure the Discord OAuth redirect to `https://<dashboard-host>/auth/discord/callback`. Replace the local database and Redis URLs with strong, URL-encoded credentials and set `ACT_DB_PASSWORD`/`ACT_REDIS_PASSWORD` to their matching values. The migration service completes before the API and bot start. The compose ports bind to loopback; terminate TLS at a trusted reverse proxy and expose only the dashboard. PostgreSQL and Redis are persistent/runtime infrastructure; keep their credentials, backups, network exposure, and retention under deployment control. Do not commit `.env`.

The initial bot requests only the `Guilds` intent. Enable additional intents only alongside a feature that needs them. Health endpoint: `GET /health`. The initial `/ping` interaction handler is a connectivity example; feature command registration is intentionally not part of this foundation.
