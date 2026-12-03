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
| 7 | Service-to-service auth: separate secrets for Lambda → ai-service and ai-service → records-service, each valid only for the endpoint it needs. Missing or wrong secret = 401. Secrets go to AWS Secrets Manager. The Lambda calls EC2 over HTTPS only. |
| 8 | PDF text is extracted in ai-service, using a short-lived presigned download URL from records-service. Only records-service manages S3 files. |
| 9 | Recording consent withdrawn: block new uploads, stop in-progress processing, delete audio files. Approved summaries stay. |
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
- Open, not yet decided:
  - (c) M3: the agent forwards the patient's token to appointments-service.
  - (f) M8: an unknown kid no longer triggers a JWKS refetch, so a newly rotated Cognito key may get 401 for up to 300 s (the JWKS cache lifespan). Revisit with real Cognito.
- Closed:
  - (a) Decided in M2: ai-service forwards the user's token for user-started calls. The ai → records secret is used only for `/internal` writes with no user (M7).
  - (b) Closed: the note statuses are in the spec (PR #5).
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

## Stack

- `appointments-service`, `records-service`, `ai-service`: Python 3.12, uv (one uv project per service), FastAPI, pydantic-settings `config.py`, pytest, pytest-cov, pytest-xdist, pytest-randomly, httpx. boto3 and moto are added when a milestone needs them. AI libraries are added at M5/M6.
- `transcribe-lambda`: plain Python 3.12 handler.
- `frontend` (M4): Next.js, React, shadcn, Tailwind, zod, server-only; node test and Playwright. Versions match AgroPilot.
- Services never import each other's code; they talk over HTTP only. A small `auth.py` is copied into each service that needs it. All settings come from `config.py` / `.env`. `.env` is never committed.
- Local ports: appointments 8001, records 8002, ai 8003.

## Milestones

One PR per milestone, tests first. API contracts, data keys and AI parameters (chunk size, threshold, JSON schema, graph nodes, Langfuse fields) are proposed at the start of the milestone that needs them and implemented only after approval.

| ID | Milestone | Key tests | Status |
|---|---|---|---|
| M0 | Scaffold: three FastAPI services with `config.py` and `GET /health`, transcribe-lambda stub, `.gitignore`, CI on every PR (uv sync --locked, pytest with 85% gate, coverage upload, audit gate). | Health test per service; handler stub test. | Done (PR #2, merge 3fb2a14) |
| M1 | Auth with a local dev key, swappable to Cognito by setting. | 401 with no token; 403 for another patient's data and for a patient on a therapist route. | Done (PR #4, merge 6e70a12) |
| M2 | records-service: patients, notes, consent, publish, S3 upload URL. | Consent gate; patient sees only published notes; therapist isolation 403. | In review |
| M3 | appointments-service: publish slots, list, book (conditional write), cancel. | Double booking 409; unpublished slot refused; cancel frees the slot. | Not started |
| M4 | Frontend skeleton (login, schedule, profile, notes, booking form) plus a minimal EC2 deploy with CD (health checks, rollback). | Playwright smoke test. | Not started |
| M5 | ai-service brief with fake LLM/embedder and ephemeral Chroma, plus the brief UI. Early manual Hebrew check on 3 synthetic sessions. | Every sentence has a retrieved source ID; no cross-patient chunks; "not enough information" below threshold. | Not started |
| M6 | LangGraph scheduling agent, plus patient chat UI and therapist alerts UI. | Distress = no tool call, no AI reply, alert; other = forwarded; unpublished slot refused; no booking without confirmation; handover after 6 turns; `patient_id` only from the token; failure fallback (decision 5). | Not started |
| M7 | Local recording pipeline (Lambda handler, fake transcript, callback, draft, approve, publish), plus recording and summary UI. | Handler with moto; callback auth; status changes; consent withdrawal. | Not started |
| M8 | AWS wiring (Cognito, DynamoDB, S3 encryption, Secrets Manager, Lambda, Transcribe, EventBridge, Bedrock model ID from env, CloudWatch), verified in us-east-1 with a manual checklist. CI never calls AWS. | Manual checklist. | Not started |
| M9 | End-to-end on staging, manual Hebrew evaluation, README, demo script. | E2E flow on staging; manual Hebrew evaluation. | Not started |
| Bonus | Only after M9: MCP server, then SNS/SQS/Scheduler. | | Not started |
