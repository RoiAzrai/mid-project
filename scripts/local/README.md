# Run TheraBrief locally (no AWS)

The frontend, records-service, appointments-service and ai-service run on your machine. moto stands in for DynamoDB and S3, in Docker, on `127.0.0.1` only. Nothing here talks to AWS: `env.sh` sets fake keys and tells boto3 and the AWS CLI not to read `~/.aws`. Synthetic data only.

| Piece | Where |
|---|---|
| moto (fake DynamoDB and S3) | http://localhost:5000 |
| appointments-service | http://localhost:8001 |
| records-service | http://localhost:8002 |
| ai-service | http://localhost:8003 |
| frontend | **http://localhost:3000** |

ai-service is needed only for the pre-session brief button. There is no Bedrock here, so creating a brief ends with the screen's error message (ai-service answers 502). A real brief needs the EC2 demo.

## Once

1. **Node 22 with npm 10.** The Debian `node`/`npm` in WSL won't work: npm 9.2 crashes, and that build can't run the TypeScript the seed script imports.
   ```bash
   curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
   exec $SHELL
   nvm install 22 && nvm alias default 22
   node -v      # v22.x
   npm -v       # 10.x
   which node   # ~/.nvm/versions/node/v22.../bin/node
   cd services/frontend && npm ci
   ```
2. **Local `.env` files**, from the repo root:
   ```bash
   scripts/local/make-env.sh
   ```
   This writes `services/records-service/.env`, `services/appointments-service/.env`, `services/ai-service/.env` and `services/frontend/.env` with one new random `DEV_JWT_SECRET` (mode 600, gitignored). It refuses to overwrite: if any of the four exists, it writes nothing.

   Made your `.env` files before M5? Move all of them aside and run it again. Or keep them, add `AI_URL=http://localhost:8003` to `services/frontend/.env`, and write `services/ai-service/.env` yourself: the same `APP_ENV`, `AUTH_*` and `DEV_JWT_SECRET` lines as the others, plus `RECORDS_URL=http://localhost:8002`, `APPOINTMENTS_URL=http://localhost:8001` and `BEDROCK_EMBEDDING_MODEL_ID=amazon.titan-embed-text-v2:0` and `RAG_STORE=memory` (required since decision 52; without it ai-service does not start). Don't set `AWS_REGION` there: without it ai-service can't call a model.

   Made your `.env` files before M4.5 step 2a? Add `DEV_USERS_FILE=.dev-users.json` to `services/frontend/.env` (the frontend refuses to start in dev without it).

## Every time

From the repo root, in five terminals (the fifth only for the brief):

```bash
# 1: fake AWS, then tables and bucket (moto keeps data in memory: a restart starts empty)
scripts/local/moto.sh start
scripts/local/setup.sh

# 2: records-service
. scripts/local/env.sh && cd services/records-service && uv run uvicorn main:app --port 8002

# 3: appointments-service
. scripts/local/env.sh && cd services/appointments-service && uv run uvicorn main:app --port 8001

# 4: frontend, plus demo data the first time after moto starts
cd services/frontend && npm run seed:local && npm run dev

# 5: ai-service (optional; always with env.sh, so it can never use your real AWS keys)
. scripts/local/env.sh && cd services/ai-service && uv run uvicorn main:app --port 8003
```

Open **http://localhost:3000** (WSL2 forwards localhost to the Windows browser).

There is one login screen for everyone. Type a username and password from `services/frontend/.demo-credentials.txt`: `therapist-demo` opens the therapist's screens, a `p-…` username opens that patient's screens. Logout is "יציאה" at the top.

`npm run seed:local`:
- creates, for `therapist-demo`, 3 synthetic patients, 2 notes (1 published; not with `--reset`) and 6 slots over the next 3 days, one booked by the first patient (only if the therapist has no patients yet);
- with `--reset`, also creates published hourly slots for the next 14 days (Sunday to Thursday, 08:00 to 16:00; every 10th left unpublished) for the booking screen, and skips any slot that already exists;
- with `--reset`, also gives every patient who has no notes 3 demo summaries (2 published, one of them with homework, and 1 private) for "הסיכומים שלי";
- with `--reset`, also books a few slots in what is left of this week (one then withdrawn) and adds one PDF note record with no file;
- creates a login for the therapist and for every patient. Usernames and passwords are kept in `services/frontend/.demo-credentials.txt` (mode 600, gitignored); the terminal shows only that path, never a password. The users file `services/frontend/.dev-users.json` holds only scrypt hashes.

Passwords stay the same between runs: one already in `.demo-credentials.txt` is reused if it has 12 characters or more. `npm run seed:local -- --reset` only adds demo data and never changes passwords. To get new passwords, delete `.demo-credentials.txt` and run the seed again. `npm run seed:local -- <therapist id>` works for another therapist. It refuses to run unless the settings are dev and the service URLs are localhost.

moto keeps data in memory: after `moto.sh stop` the patients are gone, but the two login files stay. Run `npm run seed:local` again: it creates new patients and links the same usernames and passwords to them. Delete `.dev-users.json` and `.demo-credentials.txt` for a clean start.

5 wrong passwords lock that username for 15 minutes. Restart `npm run dev` to clear the lock.

Stop: Ctrl+C in terminals 2-5, then `scripts/local/moto.sh stop`.

## Without nvm (Docker)

The frontend commands also run in the official image, with the same files:

```bash
cd services/frontend
docker run --rm -it --network host -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD":/app -w /app node:22-slim npm run seed:local
docker run --rm -it --network host -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD":/app -w /app node:22-slim npm run dev
```

## Why the endpoint is a shell variable

`AWS_ENDPOINT_URL` is read by boto3 (1.28 and later) for both DynamoDB and S3. The services' settings ignore it as a process variable, but refuse it as a `.env` key (unknown keys stop startup). So it lives in `env.sh` and never in a service `.env`, and the services need no code change for local runs.

## Known limits

- PDF upload through the browser to moto isn't verified yet (M4.5 step 3, optional). It's proven against real S3 in M4.6/M4.7.
- `docker compose up` isn't the local path: inside Compose, the upload URL would point at a container name the browser can't reach.
