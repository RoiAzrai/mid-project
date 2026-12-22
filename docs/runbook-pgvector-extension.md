# Runbook: create the `vector` extension by hand, and repair a half-finished first start (NOT RUN, nothing here has been executed)

Status: a runbook for a later stage (decision 56). Do not run it until the owner approves; production still runs
`RAG_STORE=memory` with no `db` container.

Rules for every step below: never delete or recreate the volume `pgdata` to "start clean" (`down -v`, `volume rm`,
`volume remove` and `volume prune` are forbidden under `deploy/`), never put a password on a command line, never
paste a password, a `DATABASE_URL` or a psql error that shows them into a log or a chat.

## When to use it

The init script (`deploy/postgres/initdb/10-role-and-extension.sh`) runs only when the data volume `pgdata` is
**empty**. Use this runbook when:

- the volume already had data when the script was added, so the script was skipped and ai fails at startup with
  `VectorStoreError` (the migration cannot create `vector`: the image does not trust it, so only a superuser may,
  decision 55(h)); or
- the first start stopped halfway (see "Partial init" below).

## Open psql as the superuser (on the instance, as root, `db` container running)

Run every command from `/opt/therabrief`, where the deploy keeps `docker-compose.yml` and its `.env` (with
`RAG_STORE=postgres` that `.env` holds `COMPOSE_PROFILES=rag-db`, `DB_ENV_FILE=/etc/therabrief/db.env` and
`AI_DB_ENV_FILE=/etc/therabrief/ai-db.env`, decision 57). The db container's names and passwords come from
`/etc/therabrief/db.env`, and ai's `DATABASE_URL` and `RAG_HASH_KEY` from `/etc/therabrief/ai-db.env`; `instance-deploy.sh`
writes both from the db secret `therabrief/dev/db-secrets` (`deploy/26-db-secret.sh`). Never open or print either file.

The password is not typed: the container's local socket trusts its own user, and the names come from its environment.

```
docker compose --profile rag-db exec db sh -c 'psql -U "$POSTGRES_USER" -d "$AI_DB_NAME"'
```

If this says the database does not exist, connect to `postgres` instead:
`docker compose --profile rag-db exec db sh -c 'psql -U "$POSTGRES_USER" -d postgres'`.

## Steps

1. Check what exists, in psql: `\du` (roles), `\l` (databases and owners), then `\c <the app database>` and `\dx`
   (extensions). The app role must be listed in `\du` without "Superuser", and own the app database in `\l`.
2. Extension only (the usual case): in the app database run `CREATE EXTENSION IF NOT EXISTS vector;` then `\dx` and
   check that `vector` is listed. Quit with `\q`.
3. If the role or the database is missing too, create them with the same SQL as the init script, as the
   superuser, with the real names and password taken from the container environment (not typed):
   `deploy/postgres/initdb/10-role-and-extension.sh` has the exact statements (`CREATE ROLE … LOGIN NOSUPERUSER …`,
   `CREATE DATABASE … OWNER …`, `REVOKE ALL ON DATABASE … FROM PUBLIC`, then `CREATE EXTENSION` inside the database).
   The simplest safe way is to run the script itself, once, from inside the container:
   `docker compose --profile rag-db exec db bash /docker-entrypoint-initdb.d/10-role-and-extension.sh`.
   It stops at the first error and prints no password. It is not idempotent: it fails, harmlessly, on a role or a
   database that already exists; then create only the missing pieces by hand as in the script.
4. Restart ai: `docker compose restart ai`.
5. Check readiness from inside the network (no token, fixed body, no secret):
   `docker compose exec -T ai python -c "import urllib.request as u; print(u.urlopen('http://127.0.0.1:8003/ready', timeout=5).read().decode())"`
   Expected: `{"status":"ok","store":"postgres"}`. A 503 (`urllib` raises an HTTP error) means the store is still
   unreachable: check `docker compose logs --tail 50 ai` (it logs the error type only) and go back to step 1.
   The deploy check asks the same `/ready` (from the records container, decision 57): until it answers 200, every
   deploy fails and rolls back.

## Partial init

Symptom: `db` is running (the data directory exists, so the image will never run the init scripts again), but ai
cannot migrate, or the healthcheck keeps failing because the app database does not exist. Cause: the first start
stopped after creating some pieces (for example the database exists but not the extension, or the role exists but
not the database), and `restart: unless-stopped` started it again on the half-made volume.

Detect: open psql as above (use `-d postgres` if the app database is missing) and compare with the init script:

| Look at | Expected | If not |
| --- | --- | --- |
| `\du` | the app role, without "Superuser" | create the role (step 3) |
| `\l` | the app database, owner = the app role | create the database (step 3) |
| `\dx` inside the app database | `vector` | `CREATE EXTENSION IF NOT EXISTS vector;` (step 2) |

Repair only the missing piece, by hand, as the superuser. Do not delete the volume: it may already hold vectors that
cost Bedrock calls to rebuild, and a script that removes volumes is a defect in this project. If a piece exists but is
wrong (for example the database has the wrong owner), fix it with `ALTER DATABASE … OWNER TO …` and ask the owner
before anything else. Then run steps 4 and 5.

## Never

- Make the app role a superuser to avoid these steps.
- Change `AI_DB_PASSWORD` or `POSTGRES_PASSWORD` in the db secret `therabrief/dev/db-secrets` by hand, or delete and
  re-create it while the volume has data: Postgres keeps the passwords it was first given on its volume, so a new
  value locks ai out. `deploy/26-db-secret.sh` refuses a secret that exists, so it never replaces them.
- Print the password, the `DATABASE_URL` or a psql error that shows them.
- Remove the volume, the container's data directory or the `pgdata` mount.
