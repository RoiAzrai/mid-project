# TheraBrief: build plan

Part 2 is due 12-12-2026; review on 15-12-2026. Solo. Synthetic data only.

`docs/spec.md` is the source of truth, except where an approved decision below changes it.
The spec itself is updated in a separate PR.

## Approved decisions

| # | Decision |
|---|---|
| 1 | Run on EC2 with Docker Compose. |
| 2 | AWS setup with scripts plus `deploy/README.md`. No CDK or Terraform. |
| 3 | RAG indexing: when a brief is requested, ai-service pulls notes from records-service and indexes only new or changed ones. Never index unapproved AI drafts. Remove deleted notes from the index. Check the ~30 s brief target. |
| 4 | Therapist alerts (distress or forwarded messages): new `Alerts` table owned by records-service, shown on the therapist screen. |
| 5 | If distress classification or saving an alert fails: still show the emergency lines and send no AI reply. |
| 6 | Agent conversation state: in memory (single worker). Turn cap: exactly 6. |
| 7 | **Replaced by M7 decision 3.** Service-to-service auth: separate secrets for Lambda → ai-service and ai-service → records-service, each valid only for the endpoint it needs. Missing or wrong secret = 401. Secrets go to AWS Secrets Manager. The Lambda calls EC2 over HTTPS only. |
| 8 | PDF text is extracted in ai-service, using a short-lived presigned download URL from records-service. Only records-service manages S3 files. |
| 9 | **Replaced by M7 decision 16.** Recording consent is per appointment and can be withdrawn only until the upload is confirmed. (Details: "M7 contracts", Consent.) |
| 10 | Test coverage gate: 85%, plus a named test for every safety and permission rule. |
| 11 | UI: Hebrew, right-to-left. |
| 12 | CI must run on every pull request. No path filter that can leave a PR unchecked. |
| 13 | The dev login/signing key must make the app refuse to start in production. While the M4 EC2 deploy uses dev login, app access is limited to the owner's IP only. |

## M1 approved decisions

- Login tokens are Cognito ID tokens (`token_use` = `id`). A patient's ids come from the `custom:patient_id` and `custom:therapist_id` claims; a therapist's id is `sub`.
- `APP_ENV` and `AUTH_MODE` are required, with no default.
- Full Cognito verification (RS256, JWKS) is built and tested in M1, with a local key and no network.
- The M4 EC2 deploy runs with `APP_ENV=dev`, limited to the owner's IP. Production is first used in M8, with Cognito.
- M8 requirements: the app client must not have write access to `custom:patient_id` or `custom:therapist_id`; self sign-up is disabled; all claim names are checked on a real token.
- M8 requirements added in M4: Cognito login in the frontend (replaces the dev login and the dev-token deploy check); HTTPS and a domain, needed for the Cognito login (M7 has no Lambda).
- Open, not yet decided:
  - (f) M8: an unknown kid no longer triggers a JWKS refetch, so a newly rotated Cognito key may get 401 for up to 300 s (the JWKS cache lifespan). Revisit with real Cognito.
- Closed:
  - (a) Decided in M2: ai-service forwards the user's token for user-started calls. The ai → records secret is used only for `/internal` writes with no user (M7). M7 decision 3 removes that secret.
  - (b) Closed: the note statuses are in the spec (PR #5).
  - (c) Decided in M3: the M6 agent forwards the patient's `Authorization` header unchanged to appointments-service (same issuer and audience, no service secret).
  - (d) Decided in M2: accepted as a known limit (see M2).
  - (e) Done in M2: therapist-owns-patient checks, with tests.

## M2 approved decisions

**Scope.** In: patients, notes (written, PDF, audio upload), consent, publish, presigned upload POST, therapist-owns-patient check. Out: PATCH patient, delete note, patient deletion, note editing, download URLs, pagination, alerts, `/internal` endpoints, any service secret, real AWS calls, file deletion on consent withdrawal, middleware for auth order.

**Endpoints** (`{p}` = `/patients/{patient_id}`). Every route also returns 401, and 503 (JWKS), as in M1. "Owner" is the therapist who owns the patient.

| Route | Who | Success | Errors |
|---|---|---|---|
| `POST /patients` | therapist | 201 | 403, 422 |
| `GET /patients` | therapist, own patients only | 200 | 403 |
| `GET {p}` | owner | 200 | 403 |
| `GET {p}/consent` | owner or that patient | 200 | 403 |
| `PUT {p}/consent` `{consent: bool}` | the patient sets only the patient side, the owner only the therapist side; a side field in the body is rejected | 200 | 403, 422 |
| `POST {p}/notes` (written, created as `approved`) | owner | 201 | 403, 422 |
| `POST {p}/notes/upload` (PDF or audio; returns the note and a presigned POST form) | owner; audio needs both consents | 201 | 403, 409, 422 |
| `GET {p}/notes` | owner sees all; the patient sees only published | 200 | 403 |
| `GET {p}/notes/{note_id}` | owner | 200 | 403, 404 |
| `POST {p}/notes/{note_id}/approve` (PDF only; the S3 file must exist) | owner | 200 | 403, 404, 409 |
| `PUT {p}/notes/{note_id}/publish` `{published: bool}` (only an approved written note; PDF and audio never) | owner | 200 | 403, 404, 409 |

**Data.**

- `Patients`: PK `therapist_id`, SK `patient_id` (server UUID); fake `display_name`, `treatment_approaches`, `focus_topics`, `index_event`, `consent` {patient, therapist, each with `updated_at`}. Consent lives on the patient item.
- `Notes`: PK `patient_id`, SK `created_at#note_id`; type, status, text, homework, `s3_key`, published (default false), `updated_at`. The URL note id is `<timestamp>-<random>`, mapped to the SK.
- Status in M2: written = `approved`; PDF = `uploaded`, then `approved`; audio stays `uploaded` (it cannot be approved or published).
- S3 keys: `audio/{patient_id}/{note_id}.{ext}`, `pdf/{patient_id}/{note_id}.pdf`. The client file name is never used.
- Uploads: presigned POST (exact key, content type, maximum size), TTL 300 s. An audio note is written in a DynamoDB transaction that requires both consents to be true.
- Consent withdrawal in M2 only sets the flag and blocks new audio uploads.

**Access.** One dependency in `access.py`, used by every `{p}` route. Therapist: `GetItem(token.therapist_id, patient_id)` must find the patient. Patient: the path id equals the token's `patient_id`, and the same `GetItem` finds it. Otherwise 403; an unknown and another therapist's patient look the same. Another patient's note id gives 404. `auth.py` is unchanged.

**Known limit.** A malformed or unparsable JSON body is rejected by FastAPI before auth runs. No middleware.

**Deferred.**

- M4: real DynamoDB and S3 through the EC2 role (M2 uses moto in tests only).
- M4 checklist:
  - Create the tables with the `sk` attribute (the `Notes` sort key).
  - The role needs `s3:ListBucket`: without it a missing file returns 500, not 409.
  - Allow the transaction's condition check in IAM.
  - Set bucket CORS.
  - Verify the S3 upload policy (size and content type) against real S3: moto does not prove it.
- M5: delete note (needed for "deleted notes leave the index"). Only approved notes are indexed: a PDF only after it is approved, never while `uploaded`.
- M5: store the file's ETag when a PDF is approved, because an issued upload form stays valid for 300 s and could overwrite the PDF after approval.
- M7: delete files and drafts on consent withdrawal, stop running jobs, re-check consent for a late upload, `/internal` endpoints with the service secret.
- M7 decision: how an approved audio summary is published (it becomes a written note, or the publish rule widens). The M2 rule stays: only approved written notes.
- Known limit: an issued upload form stays valid for 300 s, also after withdrawal (M7 re-check).
- Open, M6: alerts raised from the patient chat need their own auth decision.

## M3 approved decisions

**Scope.** In: publish slots, list slots, book, cancel, the patient's appointments. Out: recurring or bulk publishing, slot editing or deletion, a therapist booking for a patient, pagination, notice periods, notifications, any service secret, `/internal` routes, real AWS calls. `auth.py` is unchanged.

**Endpoints.** `slot_id` is the UTC start time (for example `2026-12-10T07:00:00Z`). `therapist_id` and `patient_id` come only from the token, never from the path, query or body. Every route also returns 401, and 503 (JWKS), as in M1.

| Route | Who | Success | Errors |
|---|---|---|---|
| `POST /slots` `{start_time, published=true}` | therapist | 201 | 403, 409 (exists or overlaps a slot that is not cancelled), 422 (no offset, in the past, seconds not 0, extra field) |
| `GET /slots?from=&to=` | the therapist sees all own slots; the patient sees only their therapist's published, free, future slots | 200 | 403, 422 |
| `PUT /slots/{slot_id}/publish` `{published: bool}` | therapist | 200 | 403, 404, 409 (not free), 422 |
| `POST /slots/{slot_id}/cancel` (withdraw the slot) | therapist | 200 | 403, 404, 409 (already cancelled or started) |
| `POST /slots/{slot_id}/booking` (no body) | patient | 201 | 403, 404 (missing, unpublished or another therapist's), 409 (not free or started) |
| `DELETE /slots/{slot_id}/booking` | the patient who booked | 200 | 403 (another patient's), 404, 409 (not booked or started) |
| `GET /patients/{patient_id}/appointments` | that patient only | 200 | 403 |

A patient receives only `slot_id`, `start_time`, `end_time` (plus `status` on their own appointments). The therapist also sees `status`, `published`, `patient_id`. There is no "available days" route.

**Data and time.**

- `Appointments`: PK `therapist_id`, SK `start_time` (strings). A GSI on `patient_id` (PK) and `start_time` (SK), projection ALL; free slots have no `patient_id`. Attributes: `end_time`, `status` (free, booked, cancelled), `published`, `patient_id`, `created_at`, `updated_at`.
- Input must have an offset; times are stored as UTC `YYYY-MM-DDTHH:MM:SSZ`.
- Every slot is `SLOT_MINUTES` long (default 50). Publishing a time that overlaps a slot that is not cancelled returns 409. A cancelled slot's time may be published again (it overwrites the old item).
- "A week ahead" (FR7) is a UI default only: the server only requires a future time.

**Booking.** One `UpdateItem` on (token `therapist_id`, `slot_id`) with the condition: the item exists, `status` = free, `published` = true, `start_time` > now. It sets `status` = booked and `patient_id` from the token. A second booking, also a repeat by the same patient, gets 409. A patient may hold several bookings. A missing, unpublished or another therapist's slot is 404, indistinguishable.

**Cancel.** A patient cancels their own booking: the slot becomes free again, `patient_id` is removed, and it can be booked again. Cancelling another patient's booking is 403. A therapist cancels an own free or booked slot: `status` = cancelled (a booked patient sees it as cancelled). Nothing changes once a slot has started (409). There is no minimum notice.

**Permissions.** A patient's scope is `custom:therapist_id` from the token (the partition key); a patient token missing either id gets 403 on every route; the appointments path uses `require_patient_access`. Index results are filtered by `therapist_id`. The M6 agent forwards the patient's `Authorization` header unchanged: same issuer and audience, no service secret.

**Known limits.**

- The overlap check is a read and then a write, so two simultaneous publishes of overlapping times could both pass. (Two publishes of the same start time cannot: the write is conditional.)
- The patient's appointment list (GSI) is eventually consistent; booking and cancelling check the base table.
- moto does not prove behavior under real concurrency.
- As in M2, a malformed or unparsable JSON body is rejected by FastAPI before auth runs.
- Republishing a cancelled time overwrites the old item, so a patient whose booking was cancelled by the therapist no longer sees it in their list; there are no notifications in the MVP.

**Deferred.**

- M4 checklist for appointments:
  - Create the table with the keys and the GSI above, on-demand billing.
  - Grant the EC2 role only `GetItem`, `PutItem`, `UpdateItem` and `Query` on the table and `Query` on the index ARN (no `Scan`, no `DeleteItem`).
  - Confirm encryption at rest (NFR3).
  - Set the new `.env` keys, with the same auth issuer and audience as the other services.
  - On real DynamoDB, send two parallel bookings for one slot (one 201, one 409) and check that the GSI catches up after booking and cancelling.

## M4 approved decisions

1. M4 is two PRs: M4a (deploy and CD) and M4b (UI). This overrides "one PR per milestone" for M4 only.
2. The app is served over plain HTTP on port 80, allowed only from the owner's IP (`/32`). HTTPS and a domain are needed in M8: the Cognito login needs HTTPS.
3. The dev login is signed by the Next server with `DEV_JWT_SECRET`. The frontend refuses to start in production, with a named test (NFR8).
4. Frontend quality rule: tests for the server-side logic (including the production guard), and `npm audit` fails on critical only. No 85% coverage gate for the frontend.
5. The DynamoDB tables, the S3 bucket (encryption, CORS) and the Secrets Manager secret move from M8 to M4. M8 only verifies them.
6. Changed on 08-12-2026: M7 (recordings) is back and is the priority. The M5 RAG brief is deferred (only if time remains). Langfuse tracing is required and is delivered in M7. M6 is done only if time permits.

**M4b decisions** (plan: `docs/m4.5-plan.md`).

7. Frontend styling: CSS Modules plus one `globals.css`. No Tailwind or shadcn (this replaces them in the Stack below).
8. Local runs without AWS: moto in server mode, with `AWS_ENDPOINT_URL` as a shell variable (never a service `.env` key). Setup in `scripts/local/`.
9. One login screen (username and password) for every user, with dev users in a file and scrypt hashes; every patient is a login, created with the patient. Design and journeys: `docs/m4.5-design.md`. M4.7 adds `DEV_USERS_FILE` and its volume on EC2.

**Known limits.**

- Plain HTTP: the dev token and the app data cross the network unencrypted. Accepted until M8, with synthetic data and one allowed IP.
- All containers can use the one EC2 instance role, so "only records-service manages S3" is enforced by code, not by IAM.
- A PDF can be uploaded and approved but not opened from the UI (no download URL endpoint).

## M4.1 contracts

### Frontend routes

The browser talks only to the Next server, which calls the services with `Authorization: Bearer <token>`. The one exception is the file upload, which the browser posts straight to S3. R = records-service, A = appointments-service, `{p}` = `/patients/{patient_id}`. The services get no CORS and no code changes. ai-service is deployed but no screen calls it in M4.

| Screen (UI path) | Who | Service endpoints |
|---|---|---|
| Login `/login` | everyone (one form) | none (users file on the Next server, see "Dev login") |
| Schedule `/therapist/schedule` | therapist | A `GET /slots?from=&to=`, `POST /slots`, `PUT /slots/{slot_id}/publish`, `POST /slots/{slot_id}/cancel`; R `GET /patients` (names of booked patients) |
| Patients `/therapist/patients` | therapist | R `GET /patients`, `POST /patients`; creating a patient also creates its login (users file) |
| Profile `/therapist/patients/[id]` | therapist | R `GET {p}`, `GET {p}/consent`, `PUT {p}/consent` |
| Notes `/therapist/patients/[id]/notes` | therapist | R `GET {p}/notes`, `GET {p}/notes/{note_id}`, `POST {p}/notes`, `POST {p}/notes/upload` (PDF only), `POST {p}/notes/{note_id}/approve`, `PUT {p}/notes/{note_id}/publish`; browser: presigned `POST` to S3 |
| Booking `/patient/booking` | patient | A `GET /slots`, `POST /slots/{slot_id}/booking`, `DELETE /slots/{slot_id}/booking`, `GET {p}/appointments` |
| My notes `/patient/notes` | patient | R `GET {p}/notes` (published only) |
| Consent `/patient/consent` | patient | R `GET {p}/consent`, `PUT {p}/consent` |

Needs an endpoint that does not exist (left out of M4):

| Wanted on screen | Missing |
|---|---|
| Open an uploaded PDF (Notes) | download URL |
| Edit a profile (Profile) | `PATCH {p}` |
| Delete or edit a note (Notes) | delete (M5), editing |
| Patient's own name (patient screens) | `GET {p}` is therapist only; the name comes from the session (users file) instead |
| Alerts (Schedule) | alerts (M6) |
| Brief (Profile) | brief (M5) |

- Times are shown and entered in `APP_TIME_ZONE` and sent to the services as ISO 8601 with an offset.
- After booking or cancelling, the UI uses the write's response: the appointment list comes from the GSI and may lag.
- Audio upload and summaries have no M4 screen.

### Dev login

| Item | Contract |
|---|---|
| Algorithm | HS256 with `DEV_JWT_SECRET`, signed on the Next server only |
| Claims, all tokens | `iss` = `AUTH_ISSUER`, `aud` = `AUTH_AUDIENCE`, `sub`, `iat`, `exp`, `token_use` = `id`, `cognito:groups` = one role |
| Login screen | One form, username and password, for every user. The role and the ids come from the user record; there is no role picker (M4b, `docs/m4.5-design.md`) |
| User store | JSON file at `DEV_USERS_FILE` with a fictional `display_name` (required) and scrypt hashes (`node:crypto`, N=16384, r=8, p=1), written only by the Next server and `npm run seed:local`. Gitignored, mode 600, never in git or images. On EC2 a Docker volume (M4.7) |
| Therapist | `sub` = `therapist_id` from the user record; group `therapist` |
| Patient | `sub` = `dev-<patient_id>`; group `patient`; `custom:patient_id`, `custom:therapist_id`, all from the user record |
| Lifetime | `exp` = `iat` + `DEV_TOKEN_TTL_MINUTES` (default 60). No refresh |
| Patient logins | Every patient is a login. Adding a patient creates the record (R `POST /patients`) and a login with a generated username (`p-` plus 6 characters) and a temporary password, shown to the therapist once. The patient list shows usernames, never passwords. A forced password change comes in M8 |
| Failures | A wrong password and an unknown user get the same message; an unknown user is still checked against a dummy hash; each failure waits `LOGIN_FAILURE_DELAY_MS` (400). `LOGIN_MAX_FAILURES` (5) failures lock that username, existing or not, for `LOGIN_LOCK_MINUTES` (15). In memory; a restart clears it |
| Session | Cookie holding the token: `HttpOnly`, `SameSite=Lax`, `Path=/`, max age = token lifetime, `Secure` from `COOKIE_SECURE`. Besides the contract claims it carries `name` (display name), `custom:previous_login_at` (omitted on a first login) and, for a patient, `custom:therapist_name`, set at login on the Next server; never a hash, a password or a secret. A token with no `name` is no session. After login the therapist goes to `/therapist` and the patient to `/patient`. Logout clears it; a 401 from a service returns the user to `/login` |
| Permissions | Enforced by the services (NFR1). The UI reads the role from the token only to choose screens |
| Production guard | At server startup (not at build, not at first request) the frontend refuses to start if `APP_ENV` or `AUTH_MODE` is missing; if `APP_ENV=production` with `AUTH_MODE=dev`; if `APP_ENV=production` with `DEV_JWT_SECRET` or `DEV_USERS_FILE` set; if `AUTH_MODE=dev` with a secret shorter than 32 characters or without `DEV_USERS_FILE`. `AUTH_MODE=cognito` is refused too until M8 builds it |
| Named tests | One for each refusal above |

Only users in the users file can sign in. The dev login is still not production security (plain HTTP, an in-memory rate limit, no forced password change): the `/32` rule stays.

M8 (Cognito) keeps the same form; `authenticate()` switches on `AUTH_MODE`:

| Piece | Dev (M4) | Cognito (M8) |
|---|---|---|
| Credentials check | Users file and scrypt | `InitiateAuth` with `USER_PASSWORD_AUTH`, plain `fetch` to the Cognito endpoint (no signing, no new package) |
| Token in the cookie | HS256, signed by Next | The Cognito ID token; the services already verify RS256 against the user pool's JWKS |
| Proxy | Checks HS256 | Checks RS256 with `node:crypto` and cached keys |
| Role and ids | User record | `cognito:groups`, `custom:patient_id`, `custom:therapist_id` |
| Creating a patient's login | Written to the users file | `AdminCreateUser` (signed AWS call): recommended in records-service, which already has boto3. Contract change in M8 |
| Temporary password | Stays valid | Cognito forces `NEW_PASSWORD_REQUIRED`: M8 adds a "בחירת סיסמה חדשה" screen |
| Usernames in the patient list | Users file | `ListUsers` cannot filter by custom attributes: the patient record should store `login_username` (M8 spec change) |
| Lockout | Our in-memory limiter | Cognito's own lockout (ours may stay) |
| Transport | HTTP and the `/32` rule | HTTPS required |

### Environment variables

`APP_ENV`, `AUTH_MODE`, `AUTH_ISSUER`, `AUTH_AUDIENCE` and `DEV_JWT_SECRET` have the same value in all four containers that use them. The services read them in `config.py`; the frontend reads its variables in one config module, validated with zod. Every key is added to that project's `.env.example`. AWS credentials are never variables: they come from the instance role.

| Variable | records | appointments | ai | frontend | Value on EC2 (default) |
|---|:-:|:-:|:-:|:-:|---|
| `APP_ENV` | ✓ | ✓ | ✓ | ✓ | `dev` (required) |
| `AUTH_MODE` | ✓ | ✓ | ✓ | ✓ | `dev` (required) |
| `AUTH_ISSUER` | ✓ | ✓ | ✓ | ✓ | `therabrief-dev` (required) |
| `AUTH_AUDIENCE` | ✓ | ✓ | ✓ | ✓ | `therabrief-dev` (required) |
| `DEV_JWT_SECRET` | ✓ | ✓ | ✓ | ✓ | secret (required in dev) |
| `DEV_TOKEN_TTL_MINUTES` | ✓ | ✓ | ✓ | ✓ | (60) |
| `AUTH_LEEWAY_SECONDS` | ✓ | ✓ | ✓ | | (30) |
| `AUTH_JWKS_TIMEOUT_SECONDS` | ✓ | ✓ | ✓ | | (5) |
| `AWS_REGION` | ✓ | ✓ | | | `us-east-1` (required) |
| `PATIENTS_TABLE` | ✓ | | | | `therabrief-patients` (required) |
| `NOTES_TABLE` | ✓ | | | | `therabrief-notes` (required) |
| `FILES_BUCKET` | ✓ | | | | set by the AWS script (required) |
| `UPLOAD_URL_TTL_SECONDS` | ✓ | | | | (300) |
| `MAX_PDF_BYTES` | ✓ | | | | (10485760) |
| `MAX_AUDIO_BYTES` | ✓ | | | | (104857600) |
| `APPOINTMENTS_TABLE` | | ✓ | | | `therabrief-appointments` (required) |
| `APPOINTMENTS_PATIENT_INDEX` | | ✓ | | | `patient-index` (required) |
| `SLOT_MINUTES` | | ✓ | | | (50) |
| `RECORDS_URL` | | | | ✓ | `http://records:8002` (required) |
| `APPOINTMENTS_URL` | | | | ✓ | `http://appointments:8001` (required) |
| `SERVICE_TIMEOUT_SECONDS` | | | | ✓ | (10) |
| `COOKIE_SECURE` | | | | ✓ | `false` (required) |
| `DEV_USERS_FILE` | | | | ✓ | path on the users volume (required in dev, M4.7) |
| `LOGIN_MAX_FAILURES`, `LOGIN_LOCK_MINUTES`, `LOGIN_FAILURE_DELAY_MS` | | | | ✓ | (5, 15, 400) |
| `APP_TIME_ZONE` | | | | ✓ | (`Asia/Jerusalem`) |

Deploy settings, not container variables:

| Where | Names |
|---|---|
| GitHub Actions variables | `AWS_REGION`, `CD_ENABLED` (CD runs only when `true`) |
| GitHub Actions secret | `AWS_DEPLOY_ROLE_ARN` (it holds the account ID; the logs are public). The registry and the instance ID are found at runtime (M4.4 decision 2) |
| Compose on the instance | `ECR_REGISTRY`, `IMAGE_TAG` (commit SHA) |

### Deploy

One EC2 instance in us-east-1 (`t3.small` with swap, Elastic IP) running Docker Compose. No reverse proxy in M4. The instance metadata hop limit is 2, so containers can get role credentials.

| Container | Port | Reachable from | Container health check |
|---|---|---|---|
| `frontend` | host 80 → container 3000 | owner's `/32` only | `GET /login` |
| `records` | 8002 | Compose network only | `GET /health` |
| `appointments` | 8001 | Compose network only | `GET /health` |
| `ai` | 8003 | Compose network only | `GET /health` |

| Topic | Contract |
|---|---|
| Inbound | Port 80 from the owner's `/32`. No port 22; shell access through SSM |
| CD | On merge to `main`: run the tests, then GitHub Actions (OIDC role limited to this repo's `main`) builds the images, pushes them to ECR tagged with the full commit SHA, and deploys with SSM Run Command |
| Deploy check | Run on the instance after `docker compose up --wait`: all containers healthy, then with a therapist dev token for the id `deploy-check`, R `GET /patients` and A `GET /slots` both return 200. The token is never printed. `/health` alone does not pass a deploy |
| Rollback | The instance keeps the last SHA that passed. A failed check redeploys it and fails the workflow. A manual workflow run takes any earlier SHA. Data is not rolled back; the first deploy has nothing to roll back to |
| Secrets | `DEV_JWT_SECRET` lives in Secrets Manager. The deploy script on the instance reads it and writes a root-only env file (mode 600) outside the repo. Never in git, images, GitHub, logs or command output |
| AWS setup | Idempotent AWS CLI scripts in `deploy/`, run by the owner, documented in `deploy/README.md` |

Instance role:

| Target | Allowed |
|---|---|
| `Patients` table | `GetItem`, `PutItem`, `UpdateItem`, `Query`, `ConditionCheckItem` |
| `Notes` table | `GetItem`, `PutItem`, `UpdateItem`, `Query` |
| `Appointments` table | `GetItem`, `PutItem`, `UpdateItem`, `Query` |
| `Appointments` patient index | `Query` |
| Bucket objects `audio/*`, `pdf/*` | `s3:PutObject`, `s3:GetObject` |
| Bucket | `s3:ListBucket` |
| Platform | SSM managed instance core, ECR pull, `secretsmanager:GetSecretValue` on the one secret |

### Sub-steps

Checklist items, from the M2 and M3 "M4 checklist":

| Item | Meaning |
|---|---|
| R1 | Create the tables with the `sk` attribute on `Notes` |
| R2 | `s3:ListBucket`: a missing file returns 409, not 500 |
| R3 | The transaction's condition check is allowed in IAM |
| R4 | Bucket CORS |
| R5 | The S3 upload policy (size, content type) holds on real S3 |
| A1 | `Appointments` table with its keys and GSI, on-demand billing |
| A2 | Role limited to `GetItem`, `PutItem`, `UpdateItem`, `Query`, and `Query` on the index |
| A3 | Encryption at rest confirmed (NFR3) |
| A4 | New `.env` keys set, same issuer and audience in all services |
| A5 | Real DynamoDB: parallel bookings give one 201 and one 409; the GSI catches up after booking and cancelling |

| Step | PR | Work | Sets up | Closes (proven) |
|---|---|---|---|---|
| M4.2 | M4a | Dockerfiles, `.dockerignore`, Compose, frontend placeholder with the production guard and its tests, frontend CI job with `npm audit` | | |
| M4.3 | M4a | AWS scripts (tables, bucket with encryption and CORS, secret, ECR, roles, security group, EC2) and first deploy, run by the owner | R2, R3, R4 | R1, A1, A2, A3, A4 |
| M4.4 | M4a | CD workflow, deploy check, rollback; merge M4a | | |
| M4.5 | M4b | Frontend screens and dev login, Hebrew right-to-left, tests first | | |
| M4.6 | M4b | Playwright smoke test: in CI against moto in server mode, and by hand from the owner's machine against EC2 (with a PDF upload) | | R4 |
| M4.7 | M4b | Verification script run on the instance, results in `deploy/README.md`; merge M4b | | R2, R3, R5, A5 |

R5 covers rejection of: too large, empty, wrong content type, changed key, expired form. A2 includes checking that `Scan` and `DeleteItem` are denied.

## M7 approved decisions

Approved on 08-12-2026. Reasons, schedule and risks: `docs/m7-plan.md`.

**Scope.** In: recording upload per appointment, Transcribe, summary and homework, statuses with retry, transcript and audio playback for the therapist, approve, publish, consent screens, consent withdrawal effects, Langfuse tracing, deploy changes, CD. Out: editing a draft before approval, in-app recording, deleting a note, pagination, notifications.

1. No Lambda and no EventBridge. records-service polls the Transcribe job itself. `services/transcribe-lambda` is removed.
2. Amazon Transcribe `he-IL` with 2 speakers. Bedrock `amazon.nova-pro-v1:0`.
3. One service secret, records-service → ai-service (`POST /internal/summaries` only). This replaces decision 7 and the spec's Lambda → ai and ai → records secrets.
4. records-service owns upload, the Transcribe jobs, polling, transcripts, statuses and consent. ai-service only summarizes, and stays the only service that calls the LLM.
5. A draft is approved as it is (no editing). An approved audio summary can be published; the recording and the transcript never are.
6. One recording per appointment. records-service does not check the appointment against appointments-service.
7. Homework is one string, one task per line.
8. Langfuse content is behind a switch and masked by default. Content is shown only for synthetic demo data.
9. **Replaced by decision 16.** Consent withdrawal also deletes the transcripts of approved notes. Approved summaries stay.
10. One new Secrets Manager secret. Approved by the owner; **not created until the owner confirms the instructor's approval**.
11. New dependencies: `httpx` at runtime in records-service; `boto3` and `langfuse` in ai-service.
12. Test recordings use fictional content and names only.
13. CD on merge to `main` is a course requirement. It is the last M7 step and is not enabled before it.
14. Deadline Fri 11-12-2026. Presentation work Sat 12-12; presentation 13-12.
15. AI parameters and timings are approved: values in `docs/m7-plan.md`.
16. Recording consent is per appointment, not per patient. Each side can withdraw until the upload is confirmed; the confirmation locks the appointment. After that nothing is deleted, hidden or cancelled through the app: a deletion request goes to the therapist.

## M7 contracts

### records-service routes

`{p}` = `/patients/{patient_id}`, `{n}` = `{p}/notes/{note_id}`. "Owner" is the therapist who owns the patient. Every route also returns 401, and 503 (JWKS), as in M1. Access is as in M2: a patient, or another therapist, on an owner route gets 403; another patient's note id gets 404.

| Route | Who | Request | Success | Errors |
|---|---|---|---|---|
| `POST {p}/notes/upload` (changed) | owner | `{type, content_type, appointment_id}`. `appointment_id` is required for `audio` and rejected for `pdf` | 201 `{note, upload: {url, fields}}` | 403; 409 (consent to this appointment missing on a side, the appointment already has a recording, or a transaction conflict); 422 |
| `POST {n}/uploaded` (new) | owner | none | 200 `Note`, status `transcribing` (a repeat while `transcribing` returns the note unchanged). Confirms the upload and locks the appointment's consent in one transaction | 403; 404; 409 (not audio, another status, no file in S3, consent to this appointment missing) |
| `GET {n}/transcript` (new) | owner | none | 200 `{note_id, segments: [{speaker: 1 or 2, start_seconds, text}]}` | 403; 404; 409 (not audio, no transcript yet, or deleted) |
| `GET {n}/audio-url` (new) | owner | none | 200 `{url, expires_in_seconds}` (presigned GET) | 403; 404; 409 (not audio, no file, or deleted) |
| `POST {n}/retry` (new) | owner | none | 200 `Note` | 403; 404; 409 (not `failed`, no attempts left, or the appointment has another recording) |
| `POST {n}/approve` (changed) | owner | none | 200 `Note` (a repeat returns it unchanged) | 403; 404; 409 (PDF: no file; audio: not `draft`; written: never) |
| `PUT {n}/publish` (changed) | owner | `{published: bool}` | 200 `Note` | 403; 404; 409 (publishing anything but an approved written note or an approved audio summary); 422 |
| `GET {p}/consents` (replaces `GET {p}/consent`) | owner or that patient | none | 200 `{slot_id: {patient, therapist, locked}}`; an appointment that is not there has no consent | 403 |
| `PUT {p}/consents/{slot_id}` (replaces `PUT {p}/consent`) | the patient writes only `patient`, the owner only `therapist`; a side or `locked` field in the body is rejected | `{consent: bool}` | 200 `{patient, therapist, locked}`; `false` also runs the withdrawal effects | 403; 409 (`false` on a locked appointment, or a transaction conflict); 422 (not a slot id, bad body) |
| `GET {p}/notes`, `GET {n}` | as in M2 | none | `Note` has the new fields; `PatientNote` is unchanged (for audio, `text` is the summary) | as in M2 |

- `appointment_id` is the appointments-service `slot_id` (`YYYY-MM-DDTHH:MM:SSZ`).
- "Already has a recording": an audio note of this patient with the same `appointment_id` that is not `failed` or `withdrawn`. Approved: a note still `uploaded` counts only while its file exists or its upload form is still valid, so an upload that never happened does not block the appointment.
- Audio content types: `audio/mpeg` (mp3), `audio/mp4` and `audio/x-m4a` (m4a), `audio/wav` (wav), `audio/webm` (webm), `audio/ogg` (ogg), `audio/amr` (amr). Size limit `MAX_AUDIO_BYTES`.

### ai-service route

| Route | Who | Request | Success | Errors |
|---|---|---|---|---|
| `POST /internal/summaries` | records-service only, header `X-Service-Secret` | summary request (below) | 200 summary response (below) | 401 (missing or wrong secret; a user token is not accepted); 422 (bad input or transcript too long); 502, approved (Bedrock failed or returned output that does not match the schema) |

### Summary JSON between records-service and ai-service

Both sides reject unknown fields.

Request:

| Field | Type | Rule |
|---|---|---|
| `note_id` | string | for the trace; the only identifier sent |
| `transcript` | array, at least 1 | `{speaker: 1 or 2, text: non-empty string}`; total length at most `SUMMARY_MAX_TRANSCRIPT_CHARS` |

Response:

| Field | Type | Rule |
|---|---|---|
| `summary` | string | 1 to 20,000 characters |
| `homework` | array of strings | 0 to 20 items, each 1 to 500 characters, no line breaks; empty when there is none |

records-service stores `summary` as `text`, and `homework` joined with line breaks (absent when empty). A 422 response from this route does not echo the input. Neither side logs a request or response body.

### Note data, statuses and transitions

New attributes on `Notes` items (audio only):

| Attribute | Meaning | In the therapist's `Note` |
|---|---|---|
| `appointment_id` | the slot | yes |
| `attempt` | starts at 1, +1 on each retry | yes |
| `failed_stage` | `transcription` or `summary` | yes |
| `error_code` | `transcribe_failed`, `transcribe_timeout`, `no_speech`, `summary_failed`, `summary_invalid` | yes (the UI shows a fixed Hebrew message) |
| `files_deleted_at` | when the recording and transcript were deleted | yes |
| `transcript_key` | `transcripts/{patient_id}/{note_id}/{attempt}.json` | no |
| `stage_started_at`, `summary_tries`, `lease_token`, `lease_until` | poller state | no |
| `processing` | `"1"` while the poller has work on the item; absent otherwise | no |
| `cleanup_pending` | files still to be deleted | no |

The transcript itself is only in S3 (a DynamoDB item is at most 400 KB).

On the `Patients` item: `consents`, a map keyed by slot id, each value `{patient, therapist, locked}` (booleans). It replaces `consent` {patient, therapist}; an old `consent` attribute is ignored. No new table or index.

Statuses: `uploaded`, `transcribing`, `summarizing`, `draft` (shown as ready), `approved`, `failed`, `withdrawn`. PDF and written notes keep their M2 statuses.

| From | To | When | Needs both consents to the appointment |
|---|---|---|---|
| (new) | `uploaded` | upload form issued | yes |
| `uploaded` | `transcribing` | `POST {n}/uploaded`: the confirmation, which also sets `locked` | yes |
| `transcribing` | `summarizing` | the job completed; `transcript_key` saved | |
| `transcribing` | `failed` | the job failed, could not be started (4xx), timed out, or found no speech | |
| `summarizing` | `draft` | the summary saved, with matching `attempt` and `lease_token` | |
| `summarizing` | `failed` | ai-service answered 4xx, or `summary_tries` reached `SUMMARY_MAX_TRIES` | |
| `failed` | `transcribing` or `summarizing` | retry, from the stage that failed, below `MAX_PROCESSING_ATTEMPTS` | |
| `draft` | `approved` | therapist approves | |
| `uploaded` | `withdrawn` | consent to that appointment withdrawn | |

No other transition exists. Every transition is a conditional write on the current status; where consent is needed, it is a transaction that also checks (upload form) or locks (confirmation) the appointment's consent on the patient item.

**Index `processing-index`** on `Notes`: partition key `processing` (string), no sort key, projection keys only. Sparse: only items with work. It is eventually consistent, so the poller re-reads each item with `ConsistentRead`.

**Poller** (records-service, one background task, single worker), every `POLL_INTERVAL_SECONDS`:

- `transcribing`: start the job `{TRANSCRIBE_JOB_PREFIX}{note_id}-{attempt}` if it does not exist (`ConflictException` means it was already started); its output goes to `transcript_key`. Then read its state.
- `summarizing`: claim the item with a lease (conditional write), call ai-service, save the draft. A 5xx or timeout is retried within the same claim; a 4xx fails the item at once. `summary_tries` goes up before each call and never passes `SUMMARY_MAX_TRIES`, so after a restart the next claim (once the lease expires) has only the tries that are left.
- The poller never reads consent: it only works on confirmed recordings and on cleanups.
- `cleanup_pending`: see below.

### Consent

Per appointment (decision 16). Either side setting `false`, in this order:

1. The flag is written, on the condition that the appointment is not locked (409 if it is). From here on no upload for it can be issued or confirmed. A confirmation and a withdrawal write the same item, so only one of them wins.
2. The appointment's unconfirmed (`uploaded`) recording becomes `withdrawn` and gets `cleanup_pending` and `processing`. Other appointments and processed recordings are not touched.
3. The poller deletes the audio object. Cleanup is finished (`files_deleted_at` set, keys and `processing` removed) only once the upload form has expired, so a late upload with an old form is deleted too.

After the confirmation nothing is deleted, hidden or cancelled, and approve and publish do not depend on consent. The patient never sees the recording or the transcript. Granting again brings nothing back. Known limit: if records-service stops between steps 1 and 2, the file stays until the withdrawal is sent again (the upload cannot be confirmed while a flag is off).

The poller still deletes the jobs and transcripts of items marked under the earlier per-patient rule.

### Config keys

Names only. Every key goes into `config.py` and the service's `.env.example`; settings with secrets are `SecretStr`.

| Service | Key | Purpose |
|---|---|---|
| records | `AI_URL` | ai-service base URL |
| records, ai | `SUMMARY_SERVICE_SECRET` | the service secret |
| records | `PROCESSING_INDEX` | index name |
| records | `DOWNLOAD_URL_TTL_SECONDS` | audio playback URL lifetime |
| records | `POLL_INTERVAL_SECONDS` | time between poller passes |
| records | `TRANSCRIBE_LANGUAGE_CODE`, `TRANSCRIBE_MAX_SPEAKERS` | job settings |
| records | `TRANSCRIBE_JOB_PREFIX` | must match the IAM resource pattern |
| records | `TRANSCRIBE_TIMEOUT_MINUTES` | a longer job is `failed` |
| records | `SUMMARY_TIMEOUT_SECONDS`, `SUMMARY_MAX_TRIES`, `SUMMARY_LEASE_SECONDS` | the call to ai-service (the lease is longer than all the tries together; startup checks it) |
| records | `MAX_PROCESSING_ATTEMPTS` | first run plus retries |
| ai | `AWS_REGION`, `BEDROCK_CHAT_MODEL_ID`, `BEDROCK_TIMEOUT_SECONDS` | Bedrock |
| ai | `SUMMARY_MAX_TOKENS`, `SUMMARY_TEMPERATURE`, `SUMMARY_MAX_TRANSCRIPT_CHARS` | model call limits |
| ai | `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_HOST` | tracing |
| ai | `LANGFUSE_LOG_CONTENT` | the content switch; unset means masked |

records-service also uses the existing `AWS_REGION`, `FILES_BUCKET`, `UPLOAD_URL_TTL_SECONDS` and `MAX_AUDIO_BYTES`.

**Secret.** `therabrief/dev/app-secrets` holds `SUMMARY_SERVICE_SECRET`, `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY`. `instance-deploy.sh` reads it into the root-only env file, as with `DEV_JWT_SECRET`.

**Instance role, additions:** `s3:DeleteObject` on `audio/*` and `transcripts/*`; `dynamodb:Query` on the `processing-index` ARN; `secretsmanager:GetSecretValue` on the new secret.

### Tracing

One trace per summary: `note_id`, prompt version, model ID, input and output length, homework count, tokens, cost, latency, error type. Transcript and summary text are sent only when `LANGFUSE_LOG_CONTENT` is on. Approved: ai-service refuses to start with it on when `APP_ENV=production` (the EC2 demo runs `APP_ENV=dev`, so the switch works there). A tracing failure never fails the summary. No names, ever, beyond the fictional ones inside synthetic content.

### Screens

| Screen | Who | Adds |
|---|---|---|
| `/therapist/patients/[id]` | therapist | the patient's booked appointments, past and upcoming (from A `GET /slots`, filtered by `patient_id`; no appointments-service change), each with the therapist's consent control and a locked state; an upload once it has started and both consented (approved: only started ones get an upload); status; recording, transcript, summary and homework; approve, publish, retry |
| `/patient/consent` | patient | every booked appointment, past and upcoming (A `GET {p}/appointments`), each with the patient's consent control and a locked state |
| `/patient/notes` | patient | published audio summaries appear as notes |

The browser posts the file straight to S3 and plays it from a presigned URL; it gets no token and no service URL.

Both consent screens show, before anyone consents: "ההסכמה היא לפגישה זו בלבד. אפשר לבטל אותה עד שההקלטה מועלית. אחרי ההעלאה לא ניתן לבטל או למחוק את ההקלטה, התמלול או הסיכום דרך האפליקציה. לבקשת מחיקה יש לפנות למטפל/ת."

### Named tests

Consent, permission and safety rules. Each route also has a test for every status it returns.

| Test | Expected |
|---|---|
| `test_audio_upload_without_consent_is_rejected` and the two one-side tests | 409 |
| `test_consent_for_one_appointment_does_not_cover_another` | 409 |
| `test_therapist_cannot_set_patient_consent`, `test_patient_cannot_set_therapist_consent` | only the caller's flag changes |
| `test_upload_complete_after_withdrawal_is_rejected` | 409 |
| `test_withdrawing_a_locked_appointment_is_rejected` | 409 |
| `test_lock_and_withdrawal_cannot_both_win_*` (both orders) | one 409 |
| `test_approve_and_publish_do_not_depend_on_consent` | 200 |
| `test_patient_cannot_upload_complete_or_retry_a_recording` | 403 |
| `test_patient_cannot_approve_a_recording_summary` | 403 |
| `test_patient_cannot_read_transcript` | 403 |
| `test_patient_cannot_get_audio_url` | 403 |
| `test_other_therapist_cannot_reach_a_recording` | 403 |
| `test_patient_sees_audio_summary_only_when_approved_and_published` | hidden before both |
| `test_patient_note_has_no_transcript_or_file_key` | no such fields |
| `test_unapproved_audio_cannot_be_published` | 409 |
| `test_withdrawal_marks_the_unconfirmed_upload_withdrawn` | by either side |
| `test_withdrawal_leaves_other_appointments_notes_and_patients` | unchanged |
| `test_withdrawal_deletes_only_that_appointments_file` | that object only (moto) |
| `test_late_upload_after_withdrawal_is_deleted` | object gone |
| `test_confirmed_recording_stays_served_after_a_refused_withdrawal` | 409, then 200 |
| `test_confirmed_recording_is_summarized_after_a_refused_withdrawal` | draft saved |
| `test_retry_only_from_failed` | 409 |
| `test_retry_is_capped` | 409 |
| `test_second_recording_for_an_appointment_is_rejected` | 409 |
| `test_restarted_poller_does_not_start_a_second_job` | one job |
| `test_two_summarizers_save_one_draft` | one draft |
| `test_summaries_reject_missing_or_wrong_secret` | 401 |
| `test_summaries_reject_a_user_token` | 401 |
| `test_trace_content_is_masked_by_default` | no transcript or summary text |
| `test_trace_content_switch_refused_in_production` | start fails |
| `test_logs_have_no_transcript_or_summary_text` | none |

## Stack

- `appointments-service`, `records-service`, `ai-service`: Python 3.12, uv (one uv project per service), FastAPI, pydantic-settings `config.py`, pytest, pytest-cov, pytest-xdist, pytest-randomly, httpx. boto3 and moto are added when a milestone needs them. AI libraries are added at M5/M6.
- `transcribe-lambda`: removed in M7 (M7 decision 1).
- `frontend` (M4): Next.js, React, CSS Modules (M4b decision 7), zod; vitest and Playwright. Versions match AgroPilot.
- Services never import each other's code; they talk over HTTP only. A small `auth.py` is copied into each service that needs it. All settings come from `config.py` / `.env`. `.env` is never committed.
- Local ports: appointments 8001, records 8002, ai 8003.

## Milestones

One PR per milestone (M4 has two, see its decisions), tests first. API contracts, data keys and AI parameters (chunk size, threshold, JSON schema, graph nodes, Langfuse fields) are proposed at the start of the milestone that needs them and implemented only after approval.

| ID | Milestone | Key tests | Status |
|---|---|---|---|
| M0 | Scaffold: three FastAPI services with `config.py` and `GET /health`, transcribe-lambda stub, `.gitignore`, CI on every PR (uv sync --locked, pytest with 85% gate, coverage upload, audit gate). | Health test per service; handler stub test. | Done (PR #2, merge 3fb2a14) |
| M1 | Auth with a local dev key, swappable to Cognito by setting. | 401 with no token; 403 for another patient's data and for a patient on a therapist route. | Done (PR #4, merge 6e70a12) |
| M2 | records-service: patients, notes, consent, publish, S3 upload URL. | Consent gate; patient sees only published notes; therapist isolation 403. | Done (PR #6, merge 80d35ee) |
| M3 | appointments-service: publish slots, list, book (conditional write), cancel. | Double booking 409; unpublished slot refused; cancel frees the slot. | Done (PR #7, merge 110d46b) |
| M4 | Two PRs. M4a: minimal EC2 deploy with CD (health checks, rollback), DynamoDB tables, S3 bucket, secret. M4b: frontend skeleton (login, schedule, profile, notes, booking form). | Playwright smoke test; frontend production guard. | Done (PR #9, merge 8e3c547; PR #10, merge f7fde02). Playwright smoke test and M4.7 verification not done |
| M5 | ai-service brief with fake LLM/embedder and ephemeral Chroma, Langfuse tracing (required), plus the brief UI. Early manual Hebrew check on 3 synthetic sessions. | Every sentence has a retrieved source ID; no cross-patient chunks; "not enough information" below threshold. | Deferred: only if time remains (M4 decision 6). Langfuse moves to M7 |
| M6 | Only if time permits. LangGraph scheduling agent, plus patient chat UI and therapist alerts UI. | Distress = no tool call, no AI reply, alert; other = forwarded; unpublished slot refused; no booking without confirmation; handover after 6 turns; `patient_id` only from the token; failure fallback (decision 5). | Not started |
| M7 | Session recordings (no Lambda): upload per appointment, records-service polling Transcribe, summary and homework from ai-service, approve, publish, consent withdrawal, Langfuse, UI, deploy. **Order:** first one end-to-end flow on EC2, then consent withdrawal effects, retry and CD. **Last step, CD:** after a manual deploy passes and the PR is merged, `deploy/README.md` G1 to G6, then prove that a merge to `main` deploys. CD stays off until then. | "M7 contracts", Named tests. | In progress. Priority; due Fri 11-12 |
| M8 | AWS wiring (Cognito, Cognito login in the frontend (replaces the dev login and the dev-token deploy check), HTTPS and a domain (needed for the Cognito login), Bedrock model ID from env, CloudWatch). Verifies the DynamoDB tables, S3 bucket (encryption, CORS) and Secrets Manager secret created in M4. Verified in us-east-1 with a manual checklist. CI never calls AWS. | Manual checklist. | Not started |
| M9 | End-to-end on staging, manual Hebrew evaluation, README, demo script. | E2E flow on staging; manual Hebrew evaluation. | Not started |
| Bonus | Only after M9: MCP server, then SNS/SQS/Scheduler. | | Not started |

## Deviations from docs/spec.md

`docs/spec.md` will be updated once, in its own PR, after M7, when the cuts are final.

| Cut | Spec section | FR / decision | Not delivered | Spec §8 test not delivered |
|---|---|---|---|---|
| M7 (changed) | §2, §3, §5 | FR5 | Editing a draft before approval | none |
| M7 (changed) | §3, §5, §6, §8 | FR4, decision 9 | Consent is per appointment and can be withdrawn only until the upload is confirmed; nothing is deleted after that (M7 decision 16) | "Consent withdrawn: approved summaries kept" is replaced by the lock tests |
| M7 (changed) | §4, §7 | decision 7 | Lambda, EventBridge and their secret: records-service polls, and calls ai-service with its own secret | none |
| M7 (changed) | §4, NFR6 | | Prompt and response are not in traces unless the content switch is on | none |
| M5 deferred | §2, §3, §4, §5 | FR6, NFR2, NFR4, decision 3 | The pre-session brief (RAG) and its UI | Brief output; search for patient A; unapproved draft or deleted note; no relevant chunk |
| M6 | §2, §3 | FR8 (agent), decisions 4–6 | The scheduling agent, its safety rules and the 6-turn cap. Booking by form stays | Distress message to the agent; classification or alert save fails; agent asked to book an unpublished slot |
| M6 | §3, §6 | FR10, decision 4 | Therapist alerts and the `Alerts` table | covered by the distress test above |
| Frontend (M4, not a cut) | §8 | decision 10 | The 85% coverage gate does not apply to the frontend (M4 decision 4). It still applies to the Python projects | The named tests for safety and permission rules stay |
