# TheraBrief: spec

*Draft v2, 01-12-2026. Synthetic data only. Items marked (assumption) are to be validated.*

## 1. Business

- **User:** an independent psychologist (about 25 sessions a week, assumption) and the patients they treat. Focus: post "Swords of Iron" mental-health care (soldiers, wounded, PTSD).
- **Problem:** between sessions the therapist has minutes to recall a patient's history, and scheduling is manual. Demand is high: the State Comptroller (Feb 2025) reports an average wait of about 6.5 months for HMO mental-health care and a 3-6 month "window of opportunity" to prevent chronic post-trauma. Therapist time is the bottleneck.
- **Value (assumption, to validate with therapist interviews):** saving 3-10 minutes per session is 75-250 minutes a week, i.e. 1.5-5 extra sessions.
- **Alternatives:** SimplePractice and TherapyNotes sell AI as a $35-40 per clinician per month add-on and target the US. Pre-session summaries already exist there, so we do not claim novelty. Our edge: Hebrew first, a source for every sentence, a patient-side scheduling agent with safety triage, Israeli data residency as the production target.

## 2. The solution

| Does | Does NOT |
|---|---|
| Pre-session brief for the therapist, every sentence with a source (RAG) | Give mental-health advice or diagnosis |
| Recording upload (both sides consented) → transcript → draft summary the therapist edits and approves | Answer patient messages that are not about scheduling (forwarded to the therapist) |
| Patient books or cancels in slots the therapist published, through a chat with an AI agent | Choose a slot for the patient (the patient always picks) |
| Therapist publishes selected written notes and approved summaries to the patient | Payments, multi-therapist clinics, real WhatsApp/SMS, in-app recording |

**Scope for 2 weeks:** MVP = login with 2 roles, patient profile, notes, brief (RAG), booking (form + agent), recording pipeline, therapist alerts, CI/CD. Bonus (only if time remains): MCP server, SNS/SQS/EventBridge Scheduler.

## 3. User flow

**Therapist:** log in → today's schedule and alerts → open patient → profile + brief (each sentence links to its source note) → after the session add a note, PDF or recording → recording is transcribed → draft summary → edit and approve → optionally publish to the patient.

**Patient:** log in → chat: "which days suit you?" → agent lists published free slots → patient picks → agent asks "confirm?" → booked only after the patient confirms. The patient sees only published written notes and summaries and can withdraw recording consent (effects in FR4).

**Safety rules (enforced before any tool call):**
1. A first node classifies each message: *scheduling / distress / other*.
2. *distress* → no AI reply; emergency lines (ERAN 1201) are shown and an alert is saved for the therapist.
3. *other* → forwarded to the therapist as an alert.
4. If classification or saving the alert fails → the emergency lines are still shown and no AI reply is sent.
5. The conversation is capped at exactly 6 turns, then handed over to the therapist.

## 4. Service architecture

```mermaid
flowchart LR
  FE[frontend] -->|HTTP| AP[appointments-service]
  FE -->|HTTP| RC[records-service]
  FE -->|HTTP| AI[ai-service]
  AI -->|HTTP| AP
  AI -->|"HTTP: user token; secret on /internal only"| RC
  LAM[transcribe-lambda] -->|HTTPS + service secret| AI
  RC -->|manages files, issues presigned URLs| S3[(S3)]
  AI -->|presigned GET, PDF only| S3
  MCP[mcp-server bonus] -->|HTTP| AP
  MCP -->|HTTP| RC
  MCP -->|HTTP| AI
```

| Service | Responsibility | Owns |
|---|---|---|
| `frontend` | Therapist and patient views, by role | none |
| `appointments-service` | Free slots, booking, cancel, no double booking | DynamoDB `Appointments` |
| `records-service` | Profiles, notes, files, consent, publish flag, therapist alerts. The only service that manages S3 files | DynamoDB `Patients`, `Notes`, `Alerts`; S3 files |
| `ai-service` | Brief (RAG), transcript → draft summary, scheduling agent (LangGraph). The only service that calls the LLM | Chroma vector store; Langfuse traces |
| `mcp-server` (bonus) | Read-only tools for Claude Desktop: `patients_not_seen(weeks)`, `todays_appointments()`, `get_brief(patient_id)`. Therapist token, same permission checks. Demo runs locally | none |

**Service-to-service auth:** when a user starts the action, ai-service forwards the user's token to records-service. Lambda → ai-service uses its own secret. ai-service → records-service uses a separate secret only for `/internal` endpoints that write with no user (for example saving a draft). Each secret is accepted only on the endpoint(s) that caller needs. A missing or wrong secret returns 401 Unauthorized (client error). Secrets are kept in AWS Secrets Manager.

**AI components**
- **Brief (fixed pipeline, not an agent):** when a brief is requested, ai-service pulls the patient's notes from records-service and indexes only new or changed ones. Deleted notes are removed from the index; unapproved AI drafts are never indexed. PDF text is extracted in ai-service via a short-lived presigned download URL from records-service. Notes are chunked, embedded and stored with `patient_id`, date, source. Every search is filtered by `patient_id`, with a minimum-similarity threshold; below it the brief says "not enough information". NFR4 is checked with indexing included. Embedding: Titan Text Embeddings V2 (switch to Cohere Multilingual if the Hebrew test is weak). Vector store: Chroma.
- **Scheduling agent (LangGraph):** tools `get_available_days`, `get_free_slots(day)`, `book_appointment`, `cancel`. `patient_id` comes from the login token, never from the LLM. It can only offer published slots. Conversation state is kept in memory between messages (single worker).
- **LLM:** Bedrock, a Sonnet-class model, model ID in an environment variable. Compared with Nova Pro on a few synthetic Hebrew sessions before locking.
- **Langfuse:** every ai-service run is traced (prompt, response, latency, cost, retrieved chunk IDs). No real names in traces. Dev and demo: Langfuse Cloud with synthetic data. Production: self-hosted in our AWS account.

## 5. FR and NFR

| ID | Functional requirement |
|---|---|
| FR1 | Login with two roles: therapist, patient |
| FR2 | Therapist manages patients and their profile |
| FR3 | Therapist adds a written note, a PDF, or a recording |
| FR4 | The patient grants only the patient side of recording consent; the therapist sets only the therapist side. Audio upload is rejected unless both sides consented. On consent withdrawal: block new uploads, stop in-progress processing, delete audio files and unapproved drafts; approved summaries stay |
| FR5 | Recording → transcript → draft summary; the therapist edits and approves |
| FR6 | Brief per patient, each sentence with a source |
| FR7 | Therapist publishes free slots a week ahead |
| FR8 | Patient books and cancels through the agent or a form; no double booking |
| FR9 | Therapist publishes an approved written note or summary to the patient. PDF and audio files are never published |
| FR10 | Therapist sees alerts (distress, forwarded messages) on their screen |

| ID | Non-functional requirement |
|---|---|
| NFR1 | Permissions enforced in the backend: 401 Unauthorized (not logged in, or missing/wrong service secret), 403 Forbidden (not allowed) |
| NFR2 | Search is always filtered by patient; patient A's query never returns patient B's data |
| NFR3 | Files encrypted at rest (S3, DynamoDB); secrets in AWS Secrets Manager |
| NFR4 | Brief ready in about 30 seconds (target) |
| NFR5 | Synthetic data only; no real names in traces or logs |
| NFR6 | Every AI run is traced in Langfuse |
| NFR7 | Notes are private by default; the patient sees only published ones |
| NFR8 | The app refuses to start in production with the dev login/signing key |
| NFR9 | UI in Hebrew, right-to-left |

## 6. Data model (DynamoDB)

| Table | Key | Main fields |
|---|---|---|
| `Patients` | PK `therapist_id`, SK `patient_id` | fake name, treatment_approaches, focus_topics, index_event, consent {patient, therapist} |
| `Appointments` | PK `therapist_id`, SK `start_time`; GSI on `patient_id` | patient_id, status (free, booked, cancelled), published |
| `Notes` | PK `patient_id`, SK `created_at#note_id` | type (written, pdf, audio), text or `s3_key`, status (uploaded, transcribing, draft, approved), homework, published |
| `Alerts` | proposed at M6 | type (distress, forwarded); owned by records-service |

Relations: a therapist has many patients; a patient has many appointments and notes. Booking is a conditional write ("only if free"); a conflict returns 409 Conflict. Files live in S3; DynamoDB holds metadata and the S3 key. DynamoDB is chosen for the flexible fields per note type and to learn it.

**Note status:** a written note is created as `approved`. A PDF note goes `uploaded` → `approved` when the therapist approves it (the file must exist). An audio note goes `uploaded` → `transcribing` → `draft` → `approved`.

## 7. Cloud architecture

```mermaid
flowchart TB
  U[Browser] --> EC2
  subgraph EC2[EC2 with Docker Compose]
    FE[frontend]
    AP[appointments]
    RC[records]
    AI[ai-service]
    CH[(Chroma)]
    MCP[mcp-server bonus]
  end
  U --> COG[Cognito]
  AP --> DDB[(DynamoDB)]
  RC --> DDB
  RC --> S3[(S3)]
  AI -->|presigned GET| S3
  S3 -->|upload event| LAM[Lambda]
  LAM --> TR[Transcribe]
  TR -->|job done, EventBridge| LAM
  LAM -->|HTTPS + service secret| AI
  AI --> BR[Bedrock]
  AI --> CH
  AI --> LF[Langfuse]
  EC2 --> CW[CloudWatch]
  EC2 --> SM[Secrets Manager]
```

| AWS service | Role |
|---|---|
| EC2, S3 | Runs the services; recordings and PDFs |
| DynamoDB | Four tables (section 6) |
| Cognito | Login, groups `therapist` and `patient` |
| Lambda, Transcribe, EventBridge | Upload → transcription → notify ai-service |
| Bedrock | LLM and embeddings |
| Secrets Manager | Service-to-service and other secrets |
| CloudWatch | Logs and alarms |
| Bonus: SNS, SQS, EventBridge Scheduler | Notify the therapist, retry queue, brief 30 minutes before a session |

**Deploy:** AWS setup with scripts and `deploy/README.md` (no CDK or Terraform). While the first EC2 deploy uses dev login, app access is limited to the owner's IP (see NFR8). **CI/CD:** GitHub Actions runs tests on every pull request, with no path filter that could leave one unchecked; merge to `main` deploys to EC2. **Region:** build in us-east-1; production target il-central-1 (Tel Aviv) for data residency, subject to Bedrock model availability there.

## 8. Test plan

- **Tools:** pytest; moto for DynamoDB and S3; LLM, Transcribe and Langfuse mocked in CI.
- **Levels:** unit (booking rules, consent gate, chunking), API (each service), a short end-to-end flow on staging.
- **Gate:** 85% coverage, plus a named test for every safety and permission rule.

| Key test | Expected |
|---|---|
| Patient requests another patient's data | 403 Forbidden |
| Service call with missing or wrong secret | 401 Unauthorized |
| Two bookings for the same slot | second gets 409 Conflict |
| Recording upload without consent | rejected |
| Consent withdrawn | FR4 effects; approved summaries kept |
| Brief output | every sentence has a source ID |
| Search for patient A | never returns patient B's chunks |
| Unapproved draft or deleted note | not in the index |
| Query with no relevant chunk | "not enough information", no invented answer |
| Distress message to the agent | no tool call, no AI reply, therapist alerted |
| Classification or alert save fails | emergency lines shown, no AI reply |
| Agent asked to book an unpublished slot | refused |
| Production start with the dev key | app refuses to start |

Retrieval is checked before generation: when a brief is wrong, first inspect the retrieved chunks. Hebrew quality (transcription, embeddings, LLM) is checked by hand on synthetic sessions and is not part of CI.
