# TheraBrief

A pre-session brief for therapists in which every sentence points to its source note, plus consented session recordings that become draft summaries. Hebrew, right to left, synthetic data only.

- **Sourced brief.** The therapist gets a short brief built from the patient's approved notes and the clinic handbook. A sentence with no valid source is dropped by code.
- **Recording to summary.** Both sides consent per appointment, the recording is transcribed, and a draft summary and homework wait for approval.
- **Togepy, the assistant.** It answers questions about today's and the week's appointments, the next patient and clinic procedures. It is read-only.
- **Booking by form.** Patients book and cancel published slots and read the notes the therapist published.
- **Clinic procedures.** The therapist uploads md, txt or PDF files that the brief and Togepy can cite.

## How it fits together

```mermaid
flowchart LR
  B["Browser"] -->|"HTTP, session cookie"| FE["frontend :3000"]
  B -->|"presigned POST and GET"| S3[("S3")]
  FE -->|"HTTP, user token"| RC["records :8002"]
  FE -->|"HTTP, user token"| AP["appointments :8001"]
  FE -->|"HTTP, therapist token"| AI["ai :8003"]
  AI -->|"HTTP, forwarded token"| RC
  AI -->|"HTTP, forwarded token"| AP
  RC -->|"HTTP, service secret"| AI
  RC --> DB[("DynamoDB: 3 tables")]
  AP --> DB
  RC --> S3
  RC -->|"start and poll jobs"| TR["Transcribe"]
  AI -->|"Converse, InvokeModel"| BR["Bedrock"]
  AI -->|"traces"| LF["Langfuse Cloud"]
```

Four containers on one EC2 instance run with Docker Compose. There is no vector database (the RAG index is in ai-service memory), no Lambda and no scheduler (the session reminder is a frontend poll).

## One patient cycle

```mermaid
sequenceDiagram
  actor T as Therapist
  actor P as Patient
  participant FE as frontend
  participant RC as records
  participant AI as ai
  participant S3 as S3
  participant TR as Transcribe
  T->>FE: create brief
  FE->>AI: POST brief
  AI->>RC: read approved notes
  AI-->>FE: sentences with sources
  P->>FE: book slot, give consent
  T->>FE: give consent, upload recording
  FE-->>S3: browser posts file
  FE->>RC: confirm upload, consent locks
  loop every 15 s
    RC->>TR: start or poll job
  end
  RC->>AI: transcript to summary
  AI-->>RC: draft summary and homework
  T->>FE: approve and publish
  P->>FE: reads published summary
  T->>FE: next session, create brief
  FE->>AI: POST brief
  AI-->>FE: new brief cites the summary
```

## AI layer

Two LangGraph graphs in ai-service. Bedrock Nova Pro writes, Titan Embed V2 embeds, and the index lives in memory (cosine similarity, 800-character chunks).

```mermaid
flowchart LR
  subgraph BG["Brief graph"]
    sync["sync notes"] --> rec["read records"]
    rec --> hb["search handbook"]
    hb --> wr["write"]
    wr --> ck["check sources and numbers"]
    ck -->|"problems, retry once"| wr
    ck --> sv["save"]
    rec -->|"no approved notes, no model call"| sv
  end
```

```mermaid
flowchart LR
  subgraph TG["Togepy graph"]
    md["model"] -->|"tool calls, max 3 rounds"| tl["tools"]
    tl --> md
    md --> nc["check numbers"]
    nc -->|"unknown number, rewrite once"| md
  end
  tl -.- T5["5 read-only tools: today, next, week, patient brief, handbook"]
```

**No source, no sentence.**
- Each sentence must cite a note or handbook section that was given in this run. Code drops any sentence with a missing, unknown or wrong source, or a number the source does not contain.
- The three newest notes must be cited. After one retry only the sentences that pass are saved.
- With no approved notes the answer is "not enough information" and the model is never called.

## From commit to production

```mermaid
flowchart LR
  PR["Pull request"] --> CI["CI: tests, coverage 85, audits, build, deploy dry run"]
  CI --> M["Merge to main"]
  M --> G{"gate: CD_ENABLED"}
  G --> CI2["CI again"]
  CI2 --> D["deploy: OIDC role, main only"]
  D --> SSM["SSM Run Command"]
  SSM --> I["instance builds images, compose up, deploy check"]
  I -->|"fails"| RB["automatic rollback to last good sha"]
  MAN["Manual rollback: run cd with a sha"] --> G
```

## Tech stack

| Layer | Technology |
|---|---|
| Backend | Python 3.12, uv, FastAPI, boto3, LangGraph, Langfuse |
| Frontend | Next.js 16, React 19, zod, CSS Modules (logical properties) |
| AI | Bedrock `us.anthropic.claude-sonnet-5-5` (Claude Sonnet 5.5) and `amazon.titan-embed-text-v2:0`, Amazon Transcribe `he-IL` |
| Data | DynamoDB (3 tables), S3, Secrets Manager |
| Run | EC2, Docker Compose, SSM |
| CI/CD | GitHub Actions, OIDC to AWS |
| Tests | pytest, moto, vitest, bash dry runs |

## Key numbers

| What | Count |
|---|---|
| Containers | 4 (3 FastAPI, 1 Next.js) |
| Python HTTP routes | 44 (9 + 28 + 7) |
| Frontend pages | 13 |
| Tests | 3,467 (222 + 662 + 1,088 Python, 1,495 frontend) |
| Python coverage | 97.89% to 99.64% (gate 85%) |
| Deploy script checks | 389 |
| Workflows | 2 (`ci`, `cd`) |
| LangGraph graphs / Togepy tools | 2 / 5 |
| Bedrock models | 2 |

## Run locally (no AWS)

Needs Node 22 with npm 10, uv and Docker. Full steps: [scripts/local/README.md](scripts/local/README.md).

```bash
cd services/frontend && npm ci && cd ../..   # once
scripts/local/make-env.sh                    # once: writes the four .env files
scripts/local/moto.sh start && scripts/local/setup.sh
. scripts/local/env.sh && cd services/records-service && uv run uvicorn main:app --port 8002
. scripts/local/env.sh && cd services/appointments-service && uv run uvicorn main:app --port 8001
cd services/frontend && npm run seed:local && npm run dev
. scripts/local/env.sh && cd services/ai-service && uv run uvicorn main:app --port 8003   # optional
```

Run each server line in its own terminal from the repo root, then open http://localhost:3000. Demo logins are written to a gitignored file by the seed script. There is no Bedrock locally, so a brief ends with an error message there.

### Configuration (names only, each project has a `.env.example`)

| Project | Settings |
|---|---|
| All services | `APP_ENV`, `AUTH_MODE`, `AUTH_ISSUER`, `AUTH_AUDIENCE`, `DEV_JWT_SECRET` |
| appointments | `AWS_REGION`, `APPOINTMENTS_TABLE`, `APPOINTMENTS_PATIENT_INDEX` |
| records | `PATIENTS_TABLE`, `NOTES_TABLE`, `FILES_BUCKET`, `AI_URL`, `SUMMARY_SERVICE_SECRET`, `HANDBOOK_SERVICE_SECRET` |
| ai | `BEDROCK_CHAT_MODEL_ID`, `BEDROCK_EMBEDDING_MODEL_ID`, `RECORDS_URL`, `APPOINTMENTS_URL`, `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_LOG_CONTENT` |
| frontend | `RECORDS_URL`, `APPOINTMENTS_URL`, `AI_URL`, `COOKIE_SECURE`, `DEV_USERS_FILE` |

## Tests

| Suite | Command |
|---|---|
| Each Python service | `uv run pytest` in the service folder (coverage gate 85%) |
| Frontend | `npm test` in `services/frontend` (also `npm run typecheck`) |
| Deploy scripts | `bash deploy/tests/test_dry_run.sh` |

Tests never call AWS, an LLM or any external API.

## Security and privacy

- Two roles, `therapist` and `patient`. Every service checks the token and the owner (401, 403, 409), and ids come only from the token.
- Recording consent is per appointment and needed from both sides. Withdrawing it before the upload is confirmed deletes the recording.
- Synthetic data only. Logs and traces carry no patient text by default, and the browser never gets a token or a service URL.
- Least privilege: one instance role with named tables, prefixes and models. GitHub deploys through an OIDC role trusted for `main` only.
- Some data leaves AWS. Dictation audio goes to the browser's speech service, and traces go to Langfuse Cloud (the demo sends content).

## Known limitations and future work

- Dev login over plain HTTP for one allowed IP. A Cognito token mode is built and tested but not deployed; HTTPS is not set up.
- The RAG index is in memory and rebuilt after a restart.
- One instance and one worker per service. All containers share one instance role.
- No browser end-to-end test. Hebrew quality is checked by hand.
- The brief time target (about 30 s) has no recorded measurement.
- The wipe-script tests are not run in CI.
- Not built: MCP server, SNS/SQS reminders, a patient scheduling agent.

## More

- [docs/PROJECT-OVERVIEW.md](docs/PROJECT-OVERVIEW.md): full technical details with sources.
- [docs/spec.md](docs/spec.md) and [docs/build-plan.md](docs/build-plan.md): the spec and the approved decisions. Where they differ, the build plan wins.
- [deploy/README.md](deploy/README.md): AWS setup, deploy and rollback.
