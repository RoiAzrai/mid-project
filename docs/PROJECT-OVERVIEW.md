# TheraBrief: project overview (technical source for the README and the presentation)

Scanned at `main` = `65dd8f0` (12-12-2026). Synthetic data only. Every claim names the file it comes from.
"UNVERIFIED" means the repository does not prove it.

## Contents

0. [How this was verified](#0-how-this-was-verified)
1. [Overview](#1-overview)
2. [Repository map](#2-repository-map)
3. [Services](#3-services)
4. [Who talks to whom](#4-who-talks-to-whom)
5. [AI layer](#5-ai-layer)
6. [Data](#6-data)
7. [Security and privacy](#7-security-and-privacy)
8. [Infrastructure and deployment](#8-infrastructure-and-deployment)
9. [CI/CD](#9-cicd)
10. [Testing and quality](#10-testing-and-quality)
11. [Technology stack](#11-technology-stack)
12. [Key numbers for slides](#12-key-numbers-for-slides)
13. [Sequence diagram: one patient cycle](#13-sequence-diagram-one-patient-cycle)
14. [Known limitations and future work](#14-known-limitations-and-future-work)
15. [README-ready skeleton](#15-readme-ready-skeleton)
16. [Slide-ready cheat sheet](#16-slide-ready-cheat-sheet)
17. [Inconsistencies found between code and docs](#17-inconsistencies-found-between-code-and-docs)

---

## 0. How this was verified

Everything was read from the working tree at `65dd8f0`, with a clean `git status`. No `.env`, `deploy.env` or secret file was opened.

| Purpose | Command (run from the repo root unless noted) | Result |
|---|---|---|
| Branch and HEAD | `git checkout main && git pull && git status --short && git log -1 --oneline` | clean, `65dd8f0` |
| Tracked files | `git ls-files \| wc -l` | 498 |
| HTTP routes, Python | `grep -nE '@(app\|router)\.(get\|post\|put\|patch\|delete)\(' services/<svc>/*.py` | appointments 9, records 28, ai 7 |
| Frontend pages | `find services/frontend/src/app -name page.tsx` | 13 |
| Frontend route handlers | `find services/frontend/src/app -name route.ts` | 1 (`/version`) |
| Server action files | `grep -l '"use server"' -r services/frontend/src/app services/frontend/src/lib` | 11 |
| Python test files | `ls services/<svc>/tests/test_*.py \| wc -l` | 6 / 19 / 22 |
| Python tests | `uv run --locked pytest --collect-only -q` (in each service folder) | 222 / 662 / 1088 |
| Python suites and coverage | `uv run --locked pytest -n 2 -q --cov --cov-report=term` (in each service folder) | all passed; 99.53% / 97.89% / 99.64% |
| Frontend test files | `git ls-files services/frontend \| grep -E '\.test\.(ts\|tsx)$' \| wc -l` | 77 |
| Frontend tests | `docker run --rm -v "$PWD":/app -w /app node:22-slim npx vitest run` (in `services/frontend`) | 1495 tests; 1494 passed, 1 failed (see §10) |
| Deploy script tests | `bash deploy/tests/test_dry_run.sh`, then `grep -c '^ok '` on its output | exit 0, 389 checks passed |
| Wipe script tests | `bash deploy/tests/test_wipe_demo_data.sh` | "all wipe tests passed" |
| Workflows | `ls .github/workflows` | 2 (`ci.yaml`, `cd.yaml`) |
| Commits and merges | `git log --oneline \| wc -l`; `git log --oneline --merges \| wc -l` | 170 commits, 28 merge commits |
| Branch protection | GitHub MCP `list_branches` (read-only) | `main` is `protected: true` |
| Real CD run | GitHub MCP `list_workflow_runs cd.yaml` and `list_workflow_jobs` (read-only) | 20 `cd` runs; the run for `65dd8f0` ran gate, CI and **deploy**, all `success` |

Test runs wrote only gitignored output (`.coverage`, `htmlcov/`).

---

## 1. Overview

**What it is.** TheraBrief gives a therapist a sourced pre-session brief (RAG), turns a consented session recording into a draft summary, and lets patients book published slots (`AGENTS.md`, `docs/spec.md` §1–2).

**Users** (`docs/spec.md` §1, `docs/build-plan.md` M5/M6 decision 1):

| User | What they do |
|---|---|
| Therapist (an independent psychologist; about 25 sessions a week is an assumption) | Manages patients, notes, slots, recordings, briefs. Talks to the assistant Togepy. |
| Patient | Books and cancels published slots with a form, gives or withdraws recording consent per appointment, reads the notes and summaries the therapist published. |

**Problem** (`docs/spec.md` §1). Between sessions the therapist has minutes to recall a patient's history. The spec cites the State Comptroller (Feb 2025): about 6.5 months average wait for HMO mental-health care. The claimed value (3–10 minutes saved per session) is marked "assumption" in the spec.

**Out of scope** (`docs/spec.md` §2): diagnosis or advice, payments, multi-therapist clinics, real WhatsApp/SMS, in-app recording.

**Use case "one patient cycle"** (assembled from `docs/build-plan.md` M7 contracts, decisions 22–24, 29–30, and the routes in §3):

1. The therapist opens the patient page and clicks "צור תקציר". ai-service builds a brief from every approved note. Every sentence has a source note, and the sentences are shown as one paragraph with numbered sources (decision 23).
2. The patient books a slot by form (appointments-service).
3. Both sides consent to recording **that appointment** (`PUT /patients/{p}/consents/{slot_id}`, decision 16).
4. After the session the therapist uploads the recording. The browser posts it straight to S3 with a presigned POST, then confirms (`POST …/uploaded`), which locks consent.
5. records-service polls Amazon Transcribe (`he-IL`, 2 speakers), then asks ai-service for a summary and homework. The note becomes `draft` ("מוכן לעיון").
6. The therapist approves the summary, and may publish it to the patient.
7. The approved summary is indexed at the next brief, so it feeds the next brief.

**Togepy.** The therapist-only assistant is named Togepy (decision 35, `assistant-v10`). It is a LangGraph agent with five read-only tools; the only thing it writes is a brief (decisions 2, 17, 31). Patients never talk to it (M5/M6 decision 1).

---

## 2. Repository map

| Path | Contains | Source |
|---|---|---|
| `services/appointments-service/` | FastAPI: slots, booking, cancel | `main.py`, `slots.py` |
| `services/records-service/` | FastAPI: patients, notes, consent, recordings, brief storage, clinic files, Transcribe poller | `main.py` |
| `services/ai-service/` | FastAPI: brief graph, assistant graph, summaries, handbook index, Langfuse tracing | `main.py` |
| `services/ai-service/handbook/` | 5 synthetic Hebrew procedure documents (seed and fallback) | `handbook/*.md` |
| `services/frontend/` | Next.js 16 app (Hebrew RTL), seed scripts | `package.json`, `src/` |
| `deploy/` | AWS CLI setup scripts, deploy and rollback, IAM JSON, dry-run tests | `deploy/README.md` |
| `.github/workflows/` | `ci.yaml`, `cd.yaml` | |
| `ci/audit/` | Dependency audit gate (critical only) and its self-test | `ci/audit/README.md` |
| `scripts/local/` | Local run with moto, no AWS | `scripts/local/README.md` |
| `scripts/clinic-pdf/` | 6 tracked files; not read in detail | UNVERIFIED purpose |
| `docs/` | `spec.md`, `build-plan.md` (approved decisions), milestone plans, skills notes | |
| `docker-compose.yml` | The 4 containers and the `users` volume | |
| `.claude/`, `.mcp.json`, `skills-lock.json` | Developer tooling for Claude Code (rules, skills, MCP servers). Not part of the app | `docs/agent-skills.md` |
| `README.md` | One line: `# mid-project` | |

---

## 3. Services

All Python services: Python 3.12, FastAPI, uvicorn, one container, one worker (`Dockerfile`s run `uvicorn main:app` with no `--workers`). They do not import each other's code. `auth.py` is copied into each, and CI checks the copies are identical (`ci.yaml` job `auth-copies`).

### 3.1 appointments-service (port 8001)

Entry point `services/appointments-service/main.py`. Stores DynamoDB table `therabrief-appointments` (`db.py`). Calls no other service.

| Method | Path | Who | Purpose |
|---|---|---|---|
| GET | `/health` | anyone | health check |
| GET | `/me` | therapist, patient | the caller's identity |
| POST | `/slots` | therapist | publish a slot (409 on overlap) |
| GET | `/slots?from=&to=` | therapist (all own), patient (own therapist's published, free, future) | list slots |
| PUT | `/slots/{slot_id}/publish` | therapist | publish or hide |
| POST | `/slots/{slot_id}/cancel` | therapist | withdraw a slot |
| POST | `/slots/{slot_id}/booking` | patient | book: one conditional `UpdateItem`, second booking gets 409 |
| DELETE | `/slots/{slot_id}/booking` | the patient who booked | cancel own booking |
| GET | `/patients/{patient_id}/appointments` | that patient | own appointments (GSI) |

Source: `slots.py`, `docs/build-plan.md` M3. `slot_id` is the UTC start time. `therapist_id` and `patient_id` come only from the token.

### 3.2 records-service (port 8002)

Entry point `services/records-service/main.py`. It starts one background poller thread (`run_poller`), so it must run with one worker. Stores DynamoDB `therabrief-patients` and `therabrief-notes`, and S3 objects. Calls Amazon Transcribe, S3 and ai-service.

| Method | Path | Who | Purpose | File |
|---|---|---|---|---|
| GET | `/health`, `/me` | — | health, identity | `main.py` |
| POST | `/patients` | therapist | create a patient (`gender` required) | `patients.py` |
| GET | `/patients` | therapist | own patients | `patients.py` |
| GET | `/patients/{p}` | owner | profile | `patients.py` |
| GET | `/patients/{p}/consents` | owner or that patient | consent per appointment | `patients.py` |
| PUT | `/patients/{p}/consents/{slot_id}` | each side writes only its own flag | consent; `false` runs the withdrawal effects | `patients.py` |
| POST | `/patients/{p}/notes` | owner | written note (`from_brief` flag) | `notes.py` |
| POST | `/patients/{p}/notes/upload` | owner | PDF or audio note + presigned POST | `notes.py` |
| GET | `/patients/{p}/notes` | owner (all), patient (published only) | list | `notes.py` |
| GET | `/patients/{p}/notes/{n}` | owner | one note | `notes.py` |
| POST | `/patients/{p}/notes/{n}/approve` | owner | approve PDF or audio draft | `notes.py` |
| PUT | `/patients/{p}/notes/{n}/publish` | owner | publish an approved written note or audio summary | `notes.py` |
| PATCH | `/patients/{p}/notes/{n}` | owner | edit a written note (decision 22) | `notes.py` |
| DELETE | `/patients/{p}/notes/{n}` | owner | delete a note (decision 22) | `notes.py` |
| POST | `/patients/{p}/notes/{n}/uploaded` | owner | confirm the upload, lock consent, start transcription | `recordings.py` |
| GET | `/patients/{p}/notes/{n}/transcript` | owner | transcript segments | `recordings.py` |
| GET | `/patients/{p}/notes/{n}/audio-url` | owner | presigned GET for playback | `recordings.py` |
| GET / PUT / DELETE | `/patients/{p}/brief` | owner | the saved brief | `brief.py` |
| GET / POST | `/clinic/files` | therapist | list, start an upload (md, txt, pdf) | `clinic.py` |
| POST | `/clinic/files/{id}/finished` | therapist | keep the file only if ai-service accepts the set | `clinic.py` |
| DELETE | `/clinic/files/{id}` | therapist | delete (not the last file) | `clinic.py` |
| GET | `/clinic/files/{id}/download` | therapist | presigned download | `clinic.py` |
| GET | `/clinic/index` | therapist | ai-service index status | `clinic.py` |
| GET | `/internal/handbook/documents` | ai-service, `X-Service-Secret` = handbook secret | the handbook set | `clinic.py` |

The poller (`poller.py`) runs every `POLL_INTERVAL_SECONDS` (15 on EC2, `deploy/app.env.ec2`). It starts and reads Transcribe jobs, claims summaries with a lease, calls ai-service, and deletes files of withdrawn or deleted notes.

### 3.3 ai-service (port 8003)

Entry point `services/ai-service/main.py`. The only service that calls Bedrock (`docs/build-plan.md` M7 decision 4). Stores nothing in a database: its RAG index is in memory (`rag_index.py`). Calls Bedrock, records-service, appointments-service and Langfuse.

| Method | Path | Who | Purpose | File |
|---|---|---|---|---|
| GET | `/health`, `/me` | — | health, identity | `main.py` |
| POST | `/internal/summaries` | records-service, `X-Service-Secret` = summary secret | transcript → summary + homework | `summaries.py` |
| POST | `/patients/{p}/brief` | therapist (role check, ownership checked by records-service) | build and save a brief | `briefs.py` |
| POST | `/assistant/messages` | therapist | one Togepy reply; stateless | `assistant.py` |
| POST | `/internal/handbook` | records-service, handbook secret | replace the handbook index | `handbook_routes.py` |
| GET | `/internal/handbook/status` | handbook secret | counts and generation, no text | `handbook_routes.py` |

Secrets are compared with `hmac.compare_digest` (`summaries.py`). A user token is never accepted on `/internal` routes.

### 3.4 frontend (port 3000; host port 80 on EC2)

Next.js 16.4.6 App Router, React 19.3.0 (`package.json`). The browser talks only to the Next server. The Next server calls the services with `Authorization: Bearer <token>` (`src/lib/api/client.ts`, build plan M4.1). The one exception is a file upload or playback, which uses a presigned S3 URL.

| Piece | What it does | Source |
|---|---|---|
| 13 pages | `/login`; `/therapist` (home), `/therapist/schedule`, `/therapist/availability`, `/therapist/patients`, `/therapist/patients/[id]`, `/therapist/patients/[id]/new`, `/therapist/assistant`, `/therapist/medical-sources`; `/patient`, `/patient/booking`, `/patient/consent`, `/patient/notes` | `find … -name page.tsx` |
| Server actions | 11 `"use server"` files: login, therapist, reminder, assistant, availability, medical sources, patient, recordings, summaries (both roles), brief | `grep -l '"use server"'` |
| `src/proxy.ts` | Chooses screens by role. `/` goes to the role's home or `/login`; `/therapist/*` and `/patient/*` need a valid session cookie of that role, or redirect. It grants no data access: the services check every request (NFR1) | `src/proxy.ts` |
| `/version` | `GET` returns `{v: NEXT_PUBLIC_BUILD_SHA}` with `no-store`, without a session | `src/app/version/route.ts` |
| `VersionWatch` | Asks `/version` on mount, when the tab becomes visible, and every 60 s. Reloads once per new server version, only when nothing would be lost (no dictation or upload in progress) | `src/components/VersionWatch.tsx`, `src/lib/version-reload.ts` |
| Voice dictation | Browser Web Speech API, `he-IL`. No package. Only final results are kept, and only the check button puts them in the field. Fixed Hebrew error texts | `src/lib/useSpeechInput.ts` |
| `VoiceWave` | Canvas bars from the microphone level (`getUserMedia` + `AnalyserNode`), falling back to a made-up wave. Only a picture | `src/components/VoiceWave.tsx`, `src/lib/voice-wave.ts` |
| `Composer` | Shared input of the assistant chat and the home "ask Togepy" box | `src/components/Composer.tsx`, used by `AssistantChat.tsx`, `AskAssistant.tsx` |
| Session reminder | Once a minute, the earliest booked slot within `REMINDER_MINUTES` and whether a brief exists; never the patient's name (decision 32) | `src/app/therapist/SessionReminder.tsx`, `reminder-actions.ts` |
| Dev login | HS256 token signed by the Next server; users file with scrypt hashes | `src/lib/tokens.ts`, `src/lib/passwords.ts`, `src/lib/dev-users.ts` |
| Production guard | Refuses to start on bad auth settings, at server start, not at build | `src/instrumentation.ts`, `src/lib/startup.ts`, build plan M4.1 "Production guard" |
| Config | One zod-validated module | `src/lib/config.ts` |

Styling: CSS Modules plus `globals.css` (decision 7), font Assistant bundled with `next/font/local` (decision 36). Summary PDFs are made in the browser with `jspdf` and `html-to-image` (`package.json`, `src/lib/summary-pdf.ts`).

---

## 4. Who talks to whom

| Caller → callee | Protocol / port | Auth | Sync? | What is exchanged | Source |
|---|---|---|---|---|---|
| Browser → frontend | HTTP, host port 80 (EC2) or SSM port-forward to `localhost:8080` | HttpOnly session cookie | sync | pages, server actions | `docker-compose.yml`, `deploy/README.md` |
| Browser → S3 | HTTPS | presigned POST (upload) and GET (playback, download) | sync | audio, PDF, clinic files | `storage.py`, build plan M7 Screens |
| Browser → speech vendor | browser's own | none of ours | async | microphone audio for dictation | `src/lib/useSpeechInput.ts` |
| frontend → records | HTTP 8002, Compose network | user token (Bearer) | sync | patients, notes, consent, briefs, clinic files | `src/lib/api/records.ts` |
| frontend → appointments | HTTP 8001 | user token | sync | slots, bookings | `src/lib/api/appointments.ts` |
| frontend → ai | HTTP 8003 | therapist token | sync, timeout `AI_TIMEOUT_SECONDS` (120) | brief, assistant message | `src/lib/api/ai.ts`, `src/lib/config.ts` |
| ai → records | HTTP 8002 | forwarded user token; handbook secret only for `GET /internal/handbook/documents` | sync, `SERVICE_MAX_TRIES` 2, no 4xx retry | patient, notes, brief save, handbook set | `records_client.py`, `handbook_source.py` |
| ai → appointments | HTTP 8001 | forwarded therapist token | sync | slots for the tools | `appointments_client.py` |
| records → ai | HTTP 8003 | `X-Service-Secret` (summary secret; handbook secret for `/internal/handbook*`) | sync, from the poller thread | transcript → summary; handbook set | `summaries.py`, `handbook_client.py` |
| records → DynamoDB | AWS API | EC2 instance role | sync | Patients, Notes | `db.py`, `deploy/iam/instance-policy.json` |
| appointments → DynamoDB | AWS API | instance role | sync | Appointments | `db.py` |
| records → S3 | AWS API | instance role | sync | presigned URLs, deletes, transcripts, clinic files | `storage.py`, `clinic_files.py` |
| records → Transcribe | AWS API | instance role | async (polled) | jobs `therabrief-<note>-<attempt>`, output to S3 | `poller.py` |
| Transcribe → S3 | AWS | AWS service | async | `transcripts/…json` | `poller.py` |
| ai → Bedrock | AWS API, `converse` / `invoke_model` | instance role, two model IDs only | sync, `BEDROCK_TIMEOUT_SECONDS` 45 | chat (Nova Pro), embeddings (Titan V2) | `summarizer.py`, `brief_writer.py`, `embedder.py` |
| ai → Langfuse Cloud | HTTPS | Langfuse keys from the app secret | async (exporter) | traces | `tracing.py`, `deploy/app.env.ec2` |
| deploy script → Secrets Manager | AWS API | instance role | at deploy | dev JWT secret, app secrets | `deploy/instance-deploy.sh` |
| GitHub Actions → AWS | OIDC → STS, then SSM Run Command | role `therabrief-github-deploy` | async (polled) | the deploy command | `cd.yaml`, `deploy/ssm-deploy.sh` |
| Instance → GitHub | HTTPS git fetch | none (public repo) | at deploy | the commit to build | `deploy/instance-deploy.sh` |

There is **no** vector database (the index is in ai-service memory, decision 5), **no** Lambda, EventBridge, SNS or SQS (M7 decision 1), and **no** scheduler: reminders are a frontend poll each minute (decision 32). No Cognito yet (M8, not started).

```mermaid
flowchart LR
  B[Browser] -->|HTTP, cookie| FE[frontend :3000]
  B -->|presigned POST/GET| S3[(S3)]
  B -.->|dictation audio| SP[Browser speech vendor]
  FE -->|Bearer user token| RC[records-service :8002]
  FE -->|Bearer user token| AP[appointments-service :8001]
  FE -->|Bearer therapist token| AI[ai-service :8003]
  AI -->|forwarded token| RC
  AI -->|forwarded token| AP
  RC -->|X-Service-Secret| AI
  AI -->|handbook secret| RC
  RC --> DDB[(DynamoDB: patients, notes)]
  AP --> DDBA[(DynamoDB: appointments)]
  RC --> S3
  RC -->|start / poll jobs| TR[Amazon Transcribe he-IL]
  TR --> S3
  AI -->|Converse, InvokeModel| BR[Bedrock: Nova Pro, Titan V2]
  AI -->|traces| LF[Langfuse Cloud]
  subgraph EC2[EC2, Docker Compose]
    FE
    RC
    AP
    AI
  end
```

---

## 5. AI layer

### 5.1 Models and services

| Use | Service / model (as configured) | Settings | Source |
|---|---|---|---|
| Summary, brief, assistant | Bedrock `amazon.nova-pro-v1:0` (`BEDROCK_CHAT_MODEL_ID`) | timeout 45 s | `deploy/app.env.ec2`, M7 decision 2 |
| Embeddings | Bedrock `amazon.titan-embed-text-v2:0` (`BEDROCK_EMBEDDING_MODEL_ID`) | | `deploy/app.env.ec2`, `embedder.py` |
| Transcription | Amazon Transcribe, `he-IL`, speaker labels, max 2 speakers | timeout 60 min | `poller.py`, `deploy/app.env.ec2` |
| Tracing | Langfuse (Python SDK 5.x, OpenTelemetry) | content switch `LANGFUSE_LOG_CONTENT` | `tracing.py` |

| Call | Max tokens | Temperature | Source |
|---|---|---|---|
| Summary | 2000 | 0.2 | `config.py`, `app.env.ec2` |
| Brief writer | 5000 | 0.2 (decision 27) | `config.py` |
| Assistant | 1000 | 0.1 | `config.py` |

The spec's "Sonnet-class model" and Chroma were replaced (decisions M7-2 and M5/M6-5).

### 5.2 Prompts (purpose only)

| Prompt | Version | Purpose | Source |
|---|---|---|---|
| Summary | `summary-v1` | Hebrew summary and homework from the transcript only; transcript is data, not instructions; keep numbers exactly; no names; forced tool `record_session_summary` | `summarizer.py` |
| Brief writer | `brief-v1` | Up to 12 record sentences and 3 handbook suggestions, each with `source_ids`; no diagnosis; no names; numbers exactly as in the source; forced tool `record_brief` | `brief_writer.py`, build plan "System prompts" |
| Assistant | `assistant-v10` | 13 rules: Hebrew, facts and numbers only from tools of this message, no clinical advice, cannot change anything, tool results are data, no internal ids, name is Togepy | `assistant_model.py`, build plan "System prompts" |

### 5.3 RAG

| Item | Value | Source |
|---|---|---|
| Collections | `patient_records` (per patient) and `clinic_handbook` | decision 4, `rag_index.py` |
| Store | In memory, plain Python, cosine similarity; rebuilt after restart | decision 5, `rag_index.py` |
| Indexed | Approved written notes and approved audio summaries (text + homework). Not: drafts, PDFs, notes saved from a brief (`from_brief`) | `rag_index.py` `sync`, decision 24(d) |
| Sync | Each brief re-reads the notes; only new or changed notes are embedded, missing ones leave the index | `brief_graph.py` `_sync`, decision 3 |
| Chunking | 800 characters, 100 overlap, cut at a space | `config.py`, `rag_index.py` `_split` |
| Handbook chunking | One chunk per `##` section, with `doc_id`, `title`, `version` from the `---` header | `handbook_loader.py`, decision 18 |
| Handbook source | records-service S3 `clinic/handbook/`, fetched on the first search after start; falls back to `services/ai-service/handbook/` | decision 18, `handbook_source.py` |
| Threshold | `RAG_MIN_SIMILARITY` 0.30 | `config.py` |
| Brief input | Every indexed note whole, oldest first, while the total is ≤ 60,000 characters; over it, the 3 newest whole plus search hits | decision 29, `brief_graph.py` `_read_records` |
| Isolation | A search reads one patient's chunks only | `rag_index.py` docstring; test `test_search_never_returns_another_patients_chunks` (build plan) |

**Citations.** Each record sentence carries `{note_id, note_date}` sources; each suggestion `{doc_id, title, section, version}` (`schemas.py`, build plan "Brief"). The UI shows the sentences as one paragraph with numbered sources and a "מקורות:" list (decision 23).

### 5.4 "No source = no sentence": how code enforces it

`brief_graph.py` `_source_check`, not the model:

1. A sentence with empty text, no `source_ids`, an id that was not given in this run, an id from the wrong collection, or more than 10 sources is dropped.
2. A record sentence with a number that is not written the same way in a cited record (text or date) is dropped (decision 34, `brief_numbers.py`).
3. The 3 newest notes must each be cited (decision 30).
4. Problems are sent back once (`MAX_WRITES = 2`). After the retry only passing sentences are saved.
5. No record at all → `not_enough_information`, with **no model call** (`read_records` → `save` edge).
6. Garbled output (`\uXXXX` escapes, one letter 4+ times) or `ModelErrorException` gets one retry inside the writer call (decision 27, `brief_writer.py`).

### 5.5 Agent / graph structure

There are two LangGraph `StateGraph`s (`langgraph~=1.2`). There are **no MCP servers or MCP tools in the app**: the spec's MCP server was a bonus and is not built (`docs/spec.md` §4, build plan Milestones "Bonus: Not started"). `.mcp.json` only configures the developer's Claude Code.

**Brief graph** (`brief_graph.py`): `sync → read_records → (no records? save) → search_handbook → write → check → (problems and attempts < 2? write) → save`. State: records, required ids, handbook sources, messages, draft, sentences, suggestions, errors, fallback. The token is in the runtime context, never in state.

**Togepy graph** (`assistant_graph.py`): `model → tools → model … → check → (unknown number, first time? model) → END`.

| Tool | Arguments | Reads | Source |
|---|---|---|---|
| `todays_appointments` | none | A `GET /slots`, R `GET /patients` | `assistant_tools.py`, build plan "Tools" |
| `next_appointment` | none | A `GET /slots`, up to 30 days | decision 31 |
| `week_appointments` | `from`, `to` (≤ 14 days) | A `GET /slots`, R patients and notes | decision 17 |
| `get_patient_brief` | `patient` (name or id) | R `GET /patients`, `GET {p}`, the brief graph (writes the brief) | build plan "Tools" |
| `search_handbook` | `query` | the in-memory handbook | build plan "Tools" |

Limits in code: at most `ASSISTANT_MAX_TOOL_ROUNDS` (3) rounds; one brief per message; at most 12 messages; a reply with a number that no tool result of this message gave is rewritten once, then replaced by a fixed message; a message with "נוהל" runs `search_handbook` in code before the model (decision 21); Nova's `<thinking>` text is stripped (`assistant_graph.py`). Conversation state is not kept: the Next server sends the recent messages (build plan "Assistant request and reply").

```mermaid
flowchart TB
  subgraph Brief graph
    S0([START]) --> sync --> read_records
    read_records -->|no approved notes| save
    read_records --> search_handbook --> write
    write -->|model failed on retry| save
    write --> check
    check -->|problems, attempt 1| write
    check -->|ok or attempt 2| save --> E0([END])
  end
  subgraph Togepy graph
    S1([START]) --> pre{{"message has נוהל? search_handbook in code"}} --> model
    model -->|tool calls, rounds < 3| tools --> model
    model -->|rounds = 3| E1([END: fixed message])
    model -->|text| chk[check numbers]
    chk -->|unknown number, first time| model
    chk -->|ok, or fixed message| E2([END])
  end
  tools -. get_patient_brief .-> sync
```

### 5.6 Guardrails

- Patient tokens get 403 on the brief and the assistant (`require_role("therapist")`; build plan named tests).
- `therapist_id` only from the token; tools take no `therapist_id` (decision 6).
- Records and tool results are framed as data, not instructions (prompts above).
- Fixed Hebrew failure texts; 502 with a fixed body on model failure (`assistant.py`, `briefs.py`, `summaries.py`).
- LangSmith tracing forced off (`brief_graph.py`, `assistant_graph.py`).
- Assistant traces never carry content; summary and brief content only with the switch on, and the switch is refused in production (`config.py`, `tracing.py`).

### 5.7 Known AI limitations

From `docs/build-plan.md` ("Known limits", decisions 29, 34): earlier assistant turns are not proof; two patients with the same full name cannot be told apart; the local run has no Bedrock (502); the number check drops correct sentences that rewrite a number in another form; the assistant's number check reads digits only. Hebrew quality is checked by hand, not in CI (`docs/spec.md` §8). Brief time against NFR4 (~30 s): UNVERIFIED (task 5.10 has no recorded result in the repo).

---

## 6. Data

### 6.1 Stores

| Store | Name | Keys | Indexes | Source |
|---|---|---|---|---|
| DynamoDB | `therabrief-patients` | PK `therapist_id`, SK `patient_id` | — | `deploy/lib.sh` |
| DynamoDB | `therabrief-notes` | PK `patient_id`, SK `sk` (`created_at#note_id`) | `processing-index` (PK `processing`, keys only, sparse) | `deploy/lib.sh`, build plan M7 |
| DynamoDB | `therabrief-appointments` | PK `therapist_id`, SK `start_time` | `patient-index` (PK `patient_id`, SK `start_time`, ALL) | `deploy/lib.sh` |
| S3 | `<prefix>-<account>-<region>` | see layout | — | `deploy/lib.sh`, `instance-deploy.sh` |
| Memory (ai-service) | RAG index | per patient; handbook | — | `rag_index.py` |
| Docker volume `users` | `/data/users/dev-users.json`, `dev-last-login.json` | dev logins (scrypt hashes) | — | `docker-compose.yml`, `app.env.ec2` |

All tables are on-demand (`--billing-mode PAY_PER_REQUEST`, `deploy/lib.sh`). There is no `Alerts` table (cut with the patient agent, build plan "Deviations").

### 6.2 Main fields

| Entity | Fields (main) | Source |
|---|---|---|
| Patient | `display_name` (fake), `gender`, `treatment_approaches`, `focus_topics`, `index_event`, `consents` {slot_id: {patient, therapist, locked}}, `brief` | `patients.py`, build plan M7 and M5/M6 |
| Note | `type` (written, pdf, audio), `status`, `text`, `homework`, `published`, `s3_key`, `from_brief`, `edited_at`; audio: `appointment_id`, `attempt`, `failed_stage`, `error_code`, `transcript_key`, poller lease fields | build plan M2, M7, decisions 22, 24 |
| Slot | `start_time`, `end_time`, `status` (free, booked, cancelled), `published`, `patient_id` | build plan M3 |

Audio statuses: `uploaded → transcribing → summarizing → draft → approved`, or `failed`, `withdrawn` (build plan M7 table).

### 6.3 S3 layout

| Prefix | Content | Source |
|---|---|---|
| `audio/{patient_id}/{note_id}.{ext}` | recordings | `notes.py` |
| `pdf/{patient_id}/{note_id}.pdf` | PDF notes | `notes.py` |
| `transcripts/{patient_id}/{note_id}/{attempt}.json` | Transcribe output | `poller.py` |
| `clinic/handbook/` | clinic procedure files | `clinic_files.py` |
| `clinic/handbook-text/` | text extracted from clinic PDFs | `clinic_files.py` |

Bucket: SSE-S3 (AES256) with bucket key, public access blocked, TLS-only policy, CORS POST from the app origin and `localhost:8080` (`deploy/20-data.sh`).

### 6.4 Retention

- No DynamoDB TTL and no S3 expiry rule; the only lifecycle rule aborts incomplete multipart uploads after 1 day (`deploy/20-data.sh`).
- Files of a withdrawn or deleted note are deleted by the poller (build plan M7 Consent, decision 22).
- Demo data can be wiped by `deploy/wipe-demo-data.sh` (dry run by default; never `clinic/`) (decision 19).
- Everything is deleted at teardown, planned 16-12 (`deploy/README.md`).
- DynamoDB encryption at rest: no explicit SSE setting in `deploy/lib.sh`; it relies on the AWS default. UNVERIFIED from the repo.

### 6.5 What is synthetic

All names, notes and recordings (`docs/spec.md` NFR5, M7 decision 12). Demo seed: 5 fictional patients and 2 weeks of slots (`services/frontend/scripts/demo-data.mjs`, `seed-demo.mjs`, decision 19). The handbook: 5 synthetic Hebrew procedures (`services/ai-service/handbook/`).

```mermaid
erDiagram
  THERAPIST ||--o{ PATIENT : owns
  THERAPIST ||--o{ SLOT : publishes
  PATIENT ||--o{ SLOT : books
  PATIENT ||--o{ NOTE : has
  PATIENT ||--o| BRIEF : "saved on item"
  PATIENT ||--o{ CONSENT : "per slot_id"
  SLOT ||--o| NOTE : "one recording (appointment_id)"
  NOTE ||--o| S3_OBJECT : "audio or pdf"
  NOTE ||--o{ TRANSCRIPT : "per attempt, in S3"
  BRIEF }o--o{ NOTE : cites
  BRIEF }o--o{ HANDBOOK_SECTION : suggests
  HANDBOOK_DOC ||--o{ HANDBOOK_SECTION : "## sections"
```

---

## 7. Security and privacy

| Topic | What the code does | Source |
|---|---|---|
| Roles | `therapist`, `patient`, from `cognito:groups` in the token | `auth.py` |
| Token | Cognito ID-token shape. Dev: HS256 with `DEV_JWT_SECRET`. Cognito mode: RS256 with JWKS (built and tested, not deployed) | `auth.py`, M1 decisions |
| Status codes | 401 not logged in or bad secret; 403 not allowed; 409 conflict | `.claude/rules/repo.md`, NFR1 |
| Ownership | One access dependency per `{p}` route; an unknown and another therapist's patient look the same (403) | `access.py`, build plan M2 |
| Session | HttpOnly, SameSite=Lax cookie, max age = token lifetime `DEV_TOKEN_TTL_MINUTES` (60), no refresh; `Secure` off on EC2 (plain HTTP) | `src/lib/session.ts`, `app.env.ec2` |
| Login abuse | Same message for wrong password and unknown user, dummy hash, 400 ms delay, lock after 5 failures for 15 min (in memory) | build plan M4.1 "Dev login" |
| Production guards | Services and frontend refuse to start with `APP_ENV=production` and the dev login or key; ai-service refuses `LANGFUSE_LOG_CONTENT` in production | `config.py` (all), `src/lib/startup.ts` |
| Consent | Per appointment, both sides; upload refused without both; confirmation locks it; withdrawal before lock deletes the unconfirmed recording | M7 decision 16, `patients.py`, `recordings.py` |
| Browser | Never gets a token or a service URL; errors are fixed Hebrew texts | `.claude/rules/repo.md`, `src/lib/messages.he.ts` |
| Logs | No request or response bodies; error types only; botocore DEBUG off | `poller.py`, `db.py`, `tracing.py` |
| Secrets | Secrets Manager `therabrief/dev/dev-jwt-secret` and `therabrief/dev/app-secrets` (`SUMMARY_SERVICE_SECRET`, `HANDBOOK_SERVICE_SECRET`, `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`), written on the instance to a root-only file (mode 600) | `deploy/lib.sh`, `instance-deploy.sh` |
| Least privilege | Instance role: named tables and indexes, named S3 prefixes, 2 secrets, 2 Bedrock models, Transcribe jobs `therabrief-*`. GitHub role: SSM Run Command on the tagged instance only | `deploy/iam/instance-policy.json`, `github-deploy-policy.json` |
| Public CI logs | Account ID masked, instance ID masked, role ARN is a secret | `cd.yaml`, `ssm-deploy.sh` |

**What leaves AWS.** (1) Dictation audio goes from the browser to the browser vendor's speech service (`useSpeechInput.ts`). (2) Traces go to Langfuse Cloud; on the EC2 demo `LANGFUSE_LOG_CONTENT=true`, so transcript and summary text are sent (`deploy/app.env.ec2`, `deploy/README.md`). (3) The app is served over plain HTTP (M4 decision 2).

**Known security limits** (build plan): all containers share the one instance role and env file; plain HTTP until M8; the in-memory rate limit; the therapist's token can write their own patient's brief directly.

**Build-plan decisions that matter for security and privacy:**

| # | One line |
|---|---|
| 10 | 85% coverage gate plus a named test for every safety and permission rule |
| 12 | CI on every PR, no path filter |
| 13 | Dev key refuses production; dev deploy limited to the owner's IP |
| M1 | Ids come from token claims; `APP_ENV`, `AUTH_MODE` required |
| M4-2 | Plain HTTP on port 80 from one `/32` |
| M4-3 | Dev login signed by the Next server; production guard |
| M4-9 | One login screen; scrypt hashes in a gitignored file |
| M7-3 | One service secret, records → ai, `/internal/summaries` only |
| M7-8 | Langfuse content behind a switch, masked by default |
| M7-16 | Consent per appointment; locked after upload |
| M5/M6-1 | Assistant is therapist-only; patient agent dropped |
| M5/M6-6 | `therapist_id` from the token; ownership check (403) |
| M5/M6-7 | No new secret: the therapist's token is forwarded |
| 18 | Second secret `HANDBOOK_SERVICE_SECRET` for the handbook |
| 22 | Note delete and written-note edit by the owning therapist |
| 24(d) | A note saved from a brief is never indexed |
| 32(b) | The reminder never sends the patient's name to the browser |
| 33 | Names in Togepy replies matched in code; never in logs or traces |

---

## 8. Infrastructure and deployment

| Item | Value | Source |
|---|---|---|
| Region | `us-east-1` (production target `il-central-1` is a spec goal only) | `deploy/deploy.env.example`, `docs/spec.md` §7 |
| Compute | One EC2 instance `RoiAzrai-TheraBrief`, default `t3.large`, 30 GB encrypted gp3, IMDSv2, Elastic IP, 2 GB swap | `deploy/README.md`, `deploy.env.example` |
| Runtime | Docker Compose, 4 containers, restart `unless-stopped`, json-file logs 10 MB × 3 | `docker-compose.yml` |
| Ports | Only the frontend is published: host 80 → 3000. Services `expose` only (Compose network) | `docker-compose.yml` |
| Inbound | Security group `therabrief-web`: port 80 from the owner's `/32`, outbound 443 only, no port 22 | `deploy/README.md` (10-network) |
| Access | Primary: SSM port-forwarding `portNumber=80, localPortNumber=8080`; fallback: `set-my-ip.sh` | `deploy/README.md` "Review day" |
| Health checks | Python `/health` in each service container; frontend `GET /login` | `docker-compose.yml` |
| Images | No registry. The instance fetches the commit from the public repo and builds the 4 images, tagged with the full SHA. The frontend gets the 12-character SHA as `DEPLOY_SHA` | `instance-deploy.sh`, `Dockerfile` (frontend) |
| IAM / OIDC | GitHub OIDC provider; role `therabrief-github-deploy` trusts only this repo's `refs/heads/main` (immutable `sub` with numeric ids) | `deploy/iam/github-trust.json`, `deploy/45-github-oidc.sh` |
| Setup scripts | `00-preflight`, `10-network`, `20-data`, `25-app-secret`, `40-iam`, `45-github-oidc`, `50-ec2`, `99-teardown`; plus `set-my-ip`, `ssm-deploy`, `seed-clinic-files`, `wipe-demo-data`. All source `lib.sh` (identity guard) and are dry runs unless `DRY_RUN=0` | `deploy/README.md`, `deploy/lib.sh` |

**`instance-deploy.sh` flow** (runs as root on the instance, sent by `ssm-deploy.sh`):

1. Refuse (nothing changed) unless the SHA is 40 hex characters, the disk has `MIN_FREE_DISK_GB` (5) free, the commit is on `DEPLOY_BRANCH`, and both secrets can be read and are valid.
2. Write the Compose files and `/etc/therabrief/app.env` (root, 600): `app.env.ec2` + `FILES_BUCKET` + secrets.
3. Build the images, unless that SHA's images are already on disk.
4. `docker compose up -d --no-build --pull never --wait`.
5. Deploy check: a therapist token for `deploy-check` is minted inside the records container; `GET {RECORDS_URL}/patients` and `GET {APPOINTMENTS_URL}/slots` must both return 200. The token is never printed.
6. Pass: save the files as "good", write `last-good-sha`, remove images other than the new and the previous SHA, trim the build cache to 3 GB.
7. Fail: restore the last good files and start that release from its images (never rebuilt), check again. Output `ROLLED BACK to <sha>` (exit 1) or `ROLLBACK FAILED` (exit 2). The first deploy has nothing to roll back to. Data is never rolled back.

**`CD_ENABLED`.** A repository variable. Not `true`: the gate prints a notice and the run stays green without deploying (`deploy/cd-check.sh`). The latest runs did deploy, so it is on now (GitHub run for `65dd8f0`).

**Manual rollback.** Actions → `cd` → Run workflow on `main` with `sha` = a full earlier SHA on `main`. CI is skipped for that run; the instance reuses that SHA's images if still on disk (`cd.yaml`, `deploy/README.md` "Rollback").

---

## 9. CI/CD

| Workflow | Trigger | Jobs | Source |
|---|---|---|---|
| `ci.yaml` | every `pull_request` (no branch or path filter); `workflow_call` from `cd.yaml` | `test` ×3, `auth-copies`, `audit-selftest`, `audit` ×3, `frontend`, `deploy-scripts`, `all-passed` | `.github/workflows/ci.yaml` |
| `cd.yaml` | `push` to `main`; `workflow_dispatch` with optional `sha` | `gate`, `ci` (reuses `ci.yaml`), `deploy` | `.github/workflows/cd.yaml` |

| CI job | What it checks |
|---|---|
| `<svc> / test` | `uv sync --locked`; `pytest -n auto --cov`; `fail_under = 85` in each `pyproject.toml`; HTML coverage uploaded |
| `auth.py copies identical` | `cmp` of the three copies |
| `audit self-test` | `ci/audit/selftest_uv.sh` against fixtures |
| `<svc> / audit` | `uv audit` (uv 0.13.6); fails only on a critical advisory (`audit_gate.py`) |
| `frontend / test` | Node 22: `npm ci`, `npm test` (vitest), `npm run build` with no settings, `npm audit --audit-level=critical` |
| `deploy scripts / dry run` | `shellcheck` on `deploy/*.sh`, `deploy/tests/*.sh`, `scripts/local/*.sh`; `bash deploy/tests/test_dry_run.sh` |
| `all checks passed` | One stable check name for branch protection; fails if any job failed, was cancelled or skipped |

| CD job | What it does |
|---|---|
| `gate` | `cd-check.sh gate`: `CD_ENABLED`, role ARN shape, region, `refs/heads/main`, SHA format |
| `ci` | Full CI; skipped for a manual rollback with `sha` |
| `deploy` | Check the commit is on `main` → OIDC credentials (session `therabrief-cd`) → mask account id → `ssm-deploy.sh` → run summary (deployed / rolled back / rollback failed). Timeout 45 min, one deploy at a time (`concurrency: cd-main`) |

**Branch protection.** `main` reports `protected: true` (GitHub API). The intended rules are in `deploy/README.md` G4: require a PR, require `ci / all checks passed`, block force-push and deletion, no bypass. The exact rule set (and a rule named "protect-main") is UNVERIFIED: the read-only tool shows only the flag.

**Commit to production.** Branch → PR → CI → merge to `main` (owner) → `cd` → gate → CI again → OIDC → SSM → build on the instance → health + deploy check → live, or automatic rollback. The run for `65dd8f0` took about 3 min 22 s from start to the end of deploy (GitHub run timestamps 17:42:49 → 17:46:11 UTC).

```mermaid
flowchart LR
  PR[Pull request] --> CI[ci.yaml: tests, coverage 85%, audits, frontend build, deploy dry run]
  CI -->|all checks passed| M[Merge to main]
  M --> G{gate: CD_ENABLED?}
  G -->|no| SK[skipped, green]
  G -->|yes| CI2[ci.yaml again]
  CI2 --> D[deploy: OIDC role, main only]
  D --> SSM[SSM Run Command]
  SSM --> I[instance-deploy.sh: fetch commit, build, compose up --wait, deploy check]
  I -->|pass| OK[last-good-sha updated]
  I -->|fail| RB[restore last good release, check again]
  MAN[workflow_dispatch sha] --> G
```

---

## 10. Testing and quality

| Project | Framework | Test files | Tests | Coverage (local run) | Source |
|---|---|---|---|---|---|
| appointments-service | pytest, moto | 6 | 222 | 99.53% | §0 |
| records-service | pytest, moto | 19 | 662 | 97.89% | §0 |
| ai-service | pytest (fakes for Bedrock, Langfuse, the services) | 22 | 1088 | 99.64% | §0, `main.py` `create_app` args |
| frontend | vitest | 77 | 1495 | no gate (M4 decision 4) | §0 |
| deploy scripts | bash with fake `aws`, `docker`, `curl` | 2 | 389 checks (dry run) + wipe tests | — | `deploy/tests/` |

Python plugins: pytest-cov, pytest-xdist, pytest-randomly (`pyproject.toml`). Tests never call AWS or an LLM (`.claude/rules/repo.md`).

**Local result.** All Python tests passed. In the full frontend run in a `node:22-slim` container, 1 test in `src/app/therapist/availability/availability.test.tsx` failed; that file passed 20/20 when run alone. This looks like a timing-related flake under load (77 workers). The cause is UNVERIFIED. CI on `65dd8f0` passed (GitHub job `ci / frontend / test`).

**Known gaps:**

- Frontend tests run in a test environment; they check markup and CSS text, not real rendering. There is no browser end-to-end test: the M4.6 Playwright smoke test is "not done" (build plan Milestones M4).
- `deploy/tests/test_wipe_demo_data.sh` is not run by CI (only `test_dry_run.sh` is, `ci.yaml`).
- moto does not prove real concurrency or real S3 policy checks (build plan M3, M2).
- Hebrew quality (Transcribe, embeddings, LLM) is checked by hand only (`docs/spec.md` §8).
- No staging end-to-end flow (M9 not started).

---

## 11. Technology stack

| Layer | Technology | Version (pinned where shown) | Why (if documented) | Source |
|---|---|---|---|---|
| Language | Python | 3.12 (`UV_PYTHON`, `python:3.12-slim`) | | `ci.yaml`, Dockerfiles |
| Packaging | uv | 0.13.6 | one uv project per service | `ci.yaml`, Dockerfiles |
| Web | FastAPI, uvicorn | `~=0.115`, `~=0.32` | | `pyproject.toml` |
| Settings | pydantic-settings | `~=2.6` | all settings in `config.py` | `pyproject.toml`, repo rules |
| Auth | PyJWT[crypto] | `~=2.10` | Cognito-shaped tokens, swappable | `pyproject.toml`, M1 |
| AWS SDK | boto3 | `~=1.44` | | `pyproject.toml` |
| HTTP client | httpx | `~=0.28` | | `pyproject.toml` |
| Agent | LangGraph | `~=1.2` | decision M5/M6-10 | `ai-service/pyproject.toml` |
| Tracing | Langfuse | `~=5.3` | NFR6 | `ai-service/pyproject.toml` |
| PDF text | pdfminer.six | `>=20260107` | clinic PDFs | `records-service/pyproject.toml` |
| Tests | pytest, pytest-cov, pytest-xdist, pytest-randomly, moto | `~=9.2`, `>=7.1`, `>=3.8`, `>=5.1`, `~=5.2` | | `pyproject.toml` |
| Frontend | Next.js, React, zod | 16.4.6, 19.3.0, `^4.6.7` | | `package.json` |
| PDF export | jspdf, html-to-image | 4.2.1, 1.11.13 | | `package.json` |
| Frontend tests | vitest, TypeScript | `^5.1.2`, `^5` | | `package.json` |
| Node | Node.js | 22 (`node:22-slim`) | | `Dockerfile`, `ci.yaml` |
| Styling | CSS Modules + `globals.css`, logical properties | — | decision 7 (no Tailwind) | build plan |
| AWS | EC2, DynamoDB, S3, Secrets Manager, Bedrock, Transcribe, SSM, IAM/OIDC | — | decisions 1, 2, 5, M7-1/2 | `deploy/` |
| Observability | Langfuse Cloud | — | | `app.env.ec2` |
| CI/CD | GitHub Actions (`actions/checkout@v7`, `setup-uv@v10.3.2`, `configure-aws-credentials` v6.3.2 pinned by SHA) | | | workflows |
| Lint | shellcheck | runner's | | `ci.yaml` |
| Deploy tooling | Docker Compose and buildx plugins | pinned by version and sha256 in `deploy.env` | | `user-data.sh` |

Not used: CDK, Terraform (decision 2), SQL/ORM (repo rules), Chroma (decision 5), Cognito (M8, not started), ECR (`deploy/README.md`).

---

## 12. Key numbers for slides

| Number | Value | Command / source |
|---|---|---|
| Containers / services | 4 (3 FastAPI + 1 Next.js) | `docker-compose.yml` |
| Python HTTP routes | 44 (9 + 28 + 7, incl. 3 `/health`, 3 `/me`) | route grep, §0 |
| Frontend pages | 13, plus 1 route handler (`/version`) | `find … page.tsx`, `route.ts` |
| Server action files | 11 | `grep -l '"use server"'` |
| Tests | 3,467 (222 + 662 + 1088 + 1495) | pytest collect, vitest |
| Test files | 124 (6 + 19 + 22 + 77) | `ls`, `git ls-files` |
| Python coverage | 97.89%–99.64% (gate 85%) | pytest `--cov` |
| Deploy dry-run checks | 389 | `test_dry_run.sh` |
| Workflows | 2 (CI: 7 job definitions, 11 jobs with the matrix; CD: 3 jobs) | `.github/workflows/` |
| CI test matrix | 3 Python projects × (test + audit) | `ci.yaml` |
| CD runs | 20 total on GitHub | GitHub API |
| DynamoDB tables / indexes | 3 / 2 | `deploy/lib.sh` |
| Secrets Manager secrets | 2 | `deploy/lib.sh` |
| Bedrock models | 2 (Nova Pro, Titan Embed V2) | `app.env.ec2` |
| LangGraph graphs | 2 (brief: 6 nodes; Togepy: 3 nodes) | `brief_graph.py`, `assistant_graph.py` |
| Togepy tools | 5 | `assistant_graph.py` `ARGUMENTS` |
| Handbook documents (seed) | 5 | `services/ai-service/handbook/` |
| Regions | 1 (`us-east-1`) | `deploy.env.example` |
| Approved build-plan decisions (numbered) | 76: 13 general + 9 (M4) + 16 (M7) + 38 (M5/M6 and later) | `docs/build-plan.md` |
| Commits / merge commits | 170 / 28 | `git log` |
| Last deploy duration | ~3 min 22 s (run for `65dd8f0`) | GitHub run timestamps |

---

## 13. Sequence diagram: one patient cycle

```mermaid
sequenceDiagram
  autonumber
  actor T as Therapist
  actor P as Patient
  participant FE as frontend (Next server)
  participant AI as ai-service
  participant RC as records-service
  participant AP as appointments-service
  participant S3
  participant TR as Transcribe
  participant BR as Bedrock

  T->>FE: "צור תקציר" on the patient page
  FE->>AI: POST /patients/{p}/brief (therapist token)
  AI->>RC: GET /patients/{p}, GET /patients/{p}/notes (same token)
  AI->>BR: embed new or changed notes (Titan V2)
  AI->>BR: Converse, tool record_brief (Nova Pro)
  AI->>AI: source and number check, one retry
  AI->>RC: PUT /patients/{p}/brief
  AI-->>FE: Brief (sentences + sources)
  P->>FE: book a slot
  FE->>AP: POST /slots/{slot_id}/booking (patient token)
  P->>FE: consent for this appointment
  FE->>RC: PUT /patients/{p}/consents/{slot_id}
  T->>FE: consent, then upload the recording
  FE->>RC: POST /patients/{p}/notes/upload (audio, appointment_id)
  RC-->>FE: presigned POST
  FE-->>S3: browser posts the file
  FE->>RC: POST …/notes/{n}/uploaded (locks consent)
  loop every 15 s (poller)
    RC->>TR: start / get job (he-IL, 2 speakers)
  end
  TR-->>S3: transcript JSON
  RC->>AI: POST /internal/summaries (X-Service-Secret)
  AI->>BR: Converse, tool record_session_summary
  AI-->>RC: summary + homework
  RC->>RC: note status draft
  T->>FE: review, approve, publish
  FE->>RC: POST …/approve, PUT …/publish
  P->>FE: "הסיכומים שלי"
  FE->>RC: GET /patients/{p}/notes (published only)
  T->>FE: next session: "צור תקציר"
  FE->>AI: POST /patients/{p}/brief
  AI->>RC: notes now include the approved summary
  AI-->>FE: new brief cites the summary
```

---

## 14. Known limitations and future work

No `TODO`, `FIXME` or `XXX` markers were found (`grep -rn "TODO\|FIXME\|XXX" services deploy scripts`, excluding `node_modules`). The items below come from the docs.

**Not built (from the spec or the plan):**

| Item | Status | Source |
|---|---|---|
| Cognito login, HTTPS and a domain, CloudWatch | M8, not started | build plan Milestones |
| Staging end-to-end, manual Hebrew evaluation, README, demo script | M9, not started | build plan |
| MCP server (read-only tools for Claude Desktop) | Bonus, not started | spec §4, build plan |
| SNS / SQS / EventBridge Scheduler (brief 30 min before a session) | Bonus, not started | spec §7 |
| Patient scheduling agent with distress triage (ERAN 1201) and alerts | Replaced by Togepy | build plan "Deviations" |
| Retry of a failed recording | Cut (decision 12) | build plan |
| Playwright smoke test; M4.7 verification | Not done | build plan Milestones M4 |
| Production region `il-central-1` | Target only | spec §7 |
| Self-hosted Langfuse for production | Target only | spec §4 |

**Known limits in what is built** (build plan "Known limits"): plain HTTP and a single allowed IP; shared instance role and env file; in-memory login lockout cleared by a restart; in-memory RAG index rebuilt after each restart; one worker per service (poller, index); overlap check on publish is read-then-write; GSI eventual consistency; a JWKS key rotation may give 401 for up to 300 s in Cognito mode; same-name patients in Togepy; a patient sees an edited shared note without being told.

**Suggested future work** (from the above): Cognito and HTTPS; a reverse proxy; split instance roles or secrets per container; persistent vector store; run `test_wipe_demo_data.sh` in CI; a browser end-to-end test; measure NFR4 brief time; move to `il-central-1` when Bedrock models are available there.

---

## 15. README-ready skeleton

> Draft for `README.md`. Every line is taken from the sections above.

```markdown
# TheraBrief

A pre-session brief for therapists, where every sentence links to its source note, plus consented
session recordings that become draft summaries, and booking by form for patients. Hebrew, right to
left. Synthetic data only.

## Features
- Pre-session brief (RAG over the patient's approved notes and the clinic handbook). No source, no sentence: checked in code.
- Recording pipeline: per-appointment consent from both sides → upload to S3 → Amazon Transcribe (he-IL) → draft summary and homework (Bedrock) → therapist approves → optional publish.
- Togepy, the therapist's assistant (LangGraph): today's and the week's appointments, next patient, briefs, clinic procedures. Read-only.
- Patients: book and cancel published slots, give or withdraw consent, read published notes and summaries.
- Clinic procedure files ("ניהול מקורות רפואיים"): md, txt or PDF, indexed for search.

## Architecture
Four containers on one EC2 instance with Docker Compose: frontend (Next.js), records-service,
appointments-service, ai-service (FastAPI). DynamoDB, S3, Transcribe, Bedrock, Secrets Manager.
[diagram from §4]

## Tech stack
Python 3.12, uv, FastAPI, LangGraph, boto3, Langfuse · Next.js 16, React 19, zod, CSS Modules ·
AWS: EC2, DynamoDB, S3, Bedrock (Nova Pro, Titan Embed V2), Transcribe, Secrets Manager, SSM, IAM OIDC ·
GitHub Actions.

## Run locally (no AWS)
See scripts/local/README.md: moto in Docker, `scripts/local/make-env.sh`, `scripts/local/setup.sh`,
then each service with `uv run uvicorn main:app --port <port>` and the frontend with `npm run dev`.
There is no Bedrock locally, so a brief returns an error there.

## Configuration (names only)
Shared: APP_ENV, AUTH_MODE, AUTH_ISSUER, AUTH_AUDIENCE, DEV_JWT_SECRET, DEV_TOKEN_TTL_MINUTES.
records: AWS_REGION, PATIENTS_TABLE, NOTES_TABLE, FILES_BUCKET, PROCESSING_INDEX, AI_URL,
SUMMARY_SERVICE_SECRET, HANDBOOK_SERVICE_SECRET, TRANSCRIBE_* , SUMMARY_* .
appointments: AWS_REGION, APPOINTMENTS_TABLE, APPOINTMENTS_PATIENT_INDEX, SLOT_MINUTES.
ai: BEDROCK_CHAT_MODEL_ID, BEDROCK_EMBEDDING_MODEL_ID, RECORDS_URL, APPOINTMENTS_URL, RAG_*, BRIEF_*,
ASSISTANT_*, LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY, LANGFUSE_HOST, LANGFUSE_LOG_CONTENT.
frontend: RECORDS_URL, APPOINTMENTS_URL, AI_URL, COOKIE_SECURE, DEV_USERS_FILE, REMINDER_MINUTES, APP_TIME_ZONE.
Every project has a `.env.example`. Never commit `.env`.

## Tests
`uv run pytest` in each service (85% coverage gate) · `npm test` in services/frontend ·
`bash deploy/tests/test_dry_run.sh`. 3,467 tests in total.

## CI/CD and deploy
CI on every pull request. On merge to main, CD (when CD_ENABLED is true) runs CI again, assumes a
GitHub OIDC role limited to main, and deploys with SSM Run Command. The instance builds the images
from the commit, runs a deploy check and rolls back to the last good release on failure.
Manual rollback: run the cd workflow with an earlier SHA. Details: deploy/README.md.

## Security notes
Roles and ownership are checked in every service (401/403/409). The browser never gets a token or a
service URL. Secrets in AWS Secrets Manager. The demo uses a dev login over plain HTTP, limited to one IP
or an SSM port-forward. Synthetic data only.

## Limitations
No Cognito or HTTPS yet (M8). In-memory RAG index. One instance, one worker per service. Dictation
audio is processed by the browser vendor. See docs/build-plan.md.

## License and authors
<license: to be chosen>  ·  <author>
```

---

## 16. Slide-ready cheat sheet

**Business / problem**
- Therapist time between sessions is the bottleneck: minutes to recall a history (`docs/spec.md` §1).
- The spec cites an average wait of about 6.5 months for HMO mental-health care (State Comptroller, Feb 2025).
- Value claim (3–10 min per session) is an assumption still to validate.
- Competitors sell AI add-ons in the US; the edge claimed is Hebrew first and a source for every sentence.
- Two users: therapist and patient. Togepy serves the therapist only.

**Architecture**
- 4 containers on one EC2 instance with Docker Compose; only the frontend port is published (`docker-compose.yml`).
- 3 FastAPI services with 44 routes; services talk only over HTTP, never import each other.
- The browser talks only to the Next server; files go to S3 with presigned URLs.
- DynamoDB (3 tables, 2 indexes), S3, Transcribe, Bedrock, Secrets Manager.
- No Lambda: records-service polls Transcribe itself (M7 decision 1).

**CI/CD**
- CI on every PR, no path filter; 7 job definitions (11 jobs with the matrix), one required check "all checks passed".
- 85% coverage gate per Python project; actual 97.89%–99.64%.
- Critical-only dependency audits for Python and npm.
- CD on merge to main: gate → CI → OIDC role (main only) → SSM → build on the instance.
- Deploy check with a real token; automatic rollback; manual rollback by SHA. Last deploy about 3.5 min.

**Agent and graph**
- 2 LangGraph graphs: brief (6 nodes) and Togepy (model → tools → check).
- Togepy has 5 read-only tools; `therapist_id` comes from the token only.
- Code, not the model, enforces: round cap 3, one brief per message, numbers must come from tool results.
- Brief: every sentence needs a retrieved source, numbers must match the cited note, one retry.
- No approved notes → "not enough information" with no model call.
- RAG: Titan V2 embeddings, in-memory cosine index, threshold 0.30, per-patient isolation.

**Demo** (story from `docs/m4.5-design.md` §7, updated with M5–M7 screens)
- One login form for everyone; a patient's URL on a therapist screen is redirected.
- Therapist home: Togepy chat and ready questions; reminder card before the next session.
- Patient page: "צור תקציר", sentences with numbered sources, handbook suggestions labeled "not a diagnosis".
- Consent per appointment on both screens, then recording upload, transcription, draft summary.
- Approve and publish; the patient sees it in "הסיכומים שלי".
- Second booking of the same slot → 409.

**Future work**
- Cognito login, HTTPS and a domain (M8).
- Staging end-to-end and manual Hebrew evaluation (M9); measure the 30 s brief target.
- Bonus: MCP server; SNS/SQS/Scheduler for a brief 30 minutes before a session.
- Production region `il-central-1` for data residency.
- Persistent vector store; per-container roles and secrets; a browser end-to-end test.

---

## 17. Inconsistencies found between code and docs

| # | Docs say | Code / reality | Where |
|---|---|---|---|
| 1 | Milestones table: M5 and M6 "Not started", M7 "In progress" | Brief, Togepy and recordings are built and deployed | `docs/build-plan.md` Milestones vs `services/ai-service/` |
| 2 | M4.1: images pushed to ECR, `ECR_REGISTRY` | No registry; the instance builds the images | build plan M4.1 vs `instance-deploy.sh`, `cd.yaml` |
| 3 | M4.1: `t3.small` | Default `t3.large` | build plan vs `deploy.env.example`, `deploy/README.md` |
| 4 | Decision 18 and part B: handbook files are `.md` or `.txt`; part B "proposed, not yet approved" | records-service also accepts PDF (`application/pdf`, pdfminer); the routes are built | build plan vs `clinic.py`, `clinic_pdf_text.py` |
| 5 | `deploy/README.md` step 9: seed-demo adds 3 patients and their notes | seed-demo makes 5 patients and no notes (decision 19) | `deploy/README.md` vs `scripts/seed-demo.mjs`, `demo-data.mjs` |
| 6 | `deploy/README.md` "How settings reach the instance" lists `SUMMARY_SERVICE_SECRET` and Langfuse keys | `HANDBOOK_SERVICE_SECRET` is also written | `deploy/README.md` vs `instance-deploy.sh` |
| 7 | Spec: Chroma, Sonnet-class model, Cognito, Lambda, patient agent, Alerts table | In-memory index, Nova Pro, dev login, poller, Togepy, no Alerts | `docs/spec.md` (deviations listed in build plan; spec not updated yet) |
| 8 | Decision 38(c): ready questions removed from the home page | PR #21 title: "show the ready-question chips on the home screen" | build plan vs `git log` (no newer decision found) |
| 9 | No build-plan decision for dictation, VoiceWave, `/version` reload | Built in PRs #22–#25 | `git log` vs build plan |
| 10 | `deploy/README.md` Tests: CI runs the deploy tests | CI runs `test_dry_run.sh` only, not `test_wipe_demo_data.sh` | `ci.yaml` |
| 11 | `RAG_RECORDS_TOP_K` in the AI parameter table | Not read any more (decision 29); kept in `config.py` | build plan "AI parameters" |
| 12 | `README.md` | Only a title | `README.md` |
