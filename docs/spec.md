# TheraBrief: spec

*Draft v1, 30-11-2026. Synthetic data only. Items marked (assumption) are to be validated.*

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
| Therapist publishes selected summaries to the patient | Payments, multi-therapist clinics, real WhatsApp/SMS, in-app recording |

**Scope for 2 weeks:** MVP = login with 2 roles, patient profile, notes, brief (RAG), booking (form + agent), recording pipeline, CI/CD. Bonus (only if time remains): MCP server, SNS/SQS/EventBridge Scheduler.

## 3. User flow

**Therapist:** log in → today's schedule → open patient → profile + brief (each sentence links to its source note) → after the session add a note, PDF or recording → recording is transcribed → draft summary → edit and approve → optionally publish to the patient.

**Patient:** log in → chat: "which days suit you?" → agent lists published free slots → patient picks → agent asks "confirm?" → booked only after the patient confirms. The patient sees only published summaries and can withdraw recording consent.

**Safety rules (enforced before any tool call):**
1. A first node classifies each message: *scheduling / distress / other*.
2. *distress* → no AI reply; emergency lines (ERAN) are shown and the therapist is alerted.
3. *other* → forwarded to the therapist.
4. At most about 6 turns, then handover to the therapist.

## 4. Service architecture

```mermaid
flowchart LR
  FE[frontend] -->|HTTP| AP[appointments-service]
  FE -->|HTTP| RC[records-service]
  FE -->|HTTP| AI[ai-service]
  AI -->|HTTP| AP
  AI -->|HTTP| RC
  MCP[mcp-server bonus] -->|HTTP| AP
  MCP -->|HTTP| RC
  MCP -->|HTTP| AI
```

| Service | Responsibility | Owns |
|---|---|---|
| `frontend` | Therapist and patient views, by role | none |
| `appointments-service` | Free slots, booking, cancel, no double booking | DynamoDB `Appointments` |
| `records-service` | Profiles, notes, files, consent, publish flag | DynamoDB `Patients`, `Notes`; S3 files |
| `ai-service` | Brief (RAG), transcript → draft summary, scheduling agent (LangGraph). The only service that calls the LLM | Chroma vector store; Langfuse traces |
| `mcp-server` (bonus) | Read-only tools for Claude Desktop: `patients_not_seen(weeks)`, `todays_appointments()`, `get_brief(patient_id)`. Therapist token, same permission checks. Demo runs locally | none |

**AI components**
- **Brief (fixed pipeline, not an agent):** chunk notes → embed → store with `patient_id`, date, source. Every search is filtered by `patient_id`, with a minimum-similarity threshold. Below it the brief says "not enough information". Embedding: Titan Text Embeddings V2 (switch to Cohere Multilingual if the Hebrew test is weak). Vector store: Chroma.
- **Scheduling agent (LangGraph):** tools `get_available_days`, `get_free_slots(day)`, `book_appointment`, `cancel`. `patient_id` comes from the login token, never from the LLM. It can only offer published slots. Conversation state is kept between messages.
- **LLM:** Bedrock, a Sonnet-class model, model ID in an environment variable. Compared with Nova Pro on a few synthetic Hebrew sessions before locking.
- **Langfuse:** every ai-service run is traced (prompt, response, latency, cost, retrieved chunk IDs). No real names in traces. Dev and demo: Langfuse Cloud with synthetic data. Production: self-hosted in our AWS account.

## 5. FR and NFR

| ID | Functional requirement |
|---|---|
| FR1 | Login with two roles: therapist, patient |
| FR2 | Therapist manages patients and their profile |
| FR3 | Therapist adds a written note, a PDF, or a recording |
| FR4 | Recording upload is rejected unless both sides consented |
| FR5 | Recording → transcript → draft summary; the therapist edits and approves |
| FR6 | Brief per patient, each sentence with a source |
| FR7 | Therapist publishes free slots a week ahead |
| FR8 | Patient books and cancels through the agent or a form; no double booking |
| FR9 | Therapist publishes a summary to the patient |

| ID | Non-functional requirement |
|---|---|
| NFR1 | Permissions enforced in the backend: 401 Unauthorized (not logged in), 403 Forbidden (not allowed) |
| NFR2 | Search is always filtered by patient; patient A's query never returns patient B's data |
| NFR3 | Files encrypted at rest (S3, DynamoDB); secrets in AWS Secrets Manager |
| NFR4 | Brief ready in about 30 seconds (target) |
| NFR5 | Synthetic data only; no real names in traces or logs |
| NFR6 | Every AI run is traced in Langfuse |
| NFR7 | Notes are private by default; the patient sees only published ones |

## 6. Data model (DynamoDB)

| Table | Key | Main fields |
|---|---|---|
| `Patients` | PK `therapist_id`, SK `patient_id` | fake name, treatment_approaches, focus_topics, index_event, consent {patient, therapist} |
| `Appointments` | PK `therapist_id`, SK `start_time`; GSI on `patient_id` | patient_id, status (free, booked, cancelled), published |
| `Notes` | PK `patient_id`, SK `created_at#note_id` | type (written, pdf, audio), text or `s3_key`, status (uploaded, transcribing, ready), homework, published |

Relations: a therapist has many patients; a patient has many appointments and notes. Booking is a conditional write ("only if free"); a conflict returns 409 Conflict. Files live in S3; DynamoDB holds metadata and the S3 key. DynamoDB is chosen for the flexible fields per note type and to learn it.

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
  S3 -->|upload event| LAM[Lambda]
  LAM --> TR[Transcribe]
  TR -->|job done, EventBridge| LAM
  LAM -->|HTTP| AI
  AI --> BR[Bedrock]
  AI --> CH
  AI --> LF[Langfuse]
  EC2 --> CW[CloudWatch]
```

| AWS service | Role |
|---|---|
| EC2, S3 | Runs the services; recordings and PDFs |
| DynamoDB | Three tables (section 6) |
| Cognito | Login, groups `therapist` and `patient` |
| Lambda, Transcribe, EventBridge | Upload → transcription → notify ai-service |
| Bedrock | LLM and embeddings |
| CloudWatch | Logs and alarms |
| Bonus: SNS, SQS, EventBridge Scheduler | Notify the therapist, retry queue, brief 30 minutes before a session |

**CI/CD:** GitHub Actions runs tests on every PR; merge to `main` deploys to EC2. **Region:** build in us-east-1; production target il-central-1 (Tel Aviv) for data residency, subject to Bedrock model availability there.

## 8. Test plan

- **Tools:** pytest; moto for DynamoDB and S3; LLM, Transcribe and Langfuse mocked in CI.
- **Levels:** unit (booking rules, consent gate, chunking), API (each service), a short end-to-end flow on staging.

| Key test | Expected |
|---|---|
| Patient requests another patient's data | 403 Forbidden |
| Two bookings for the same slot | second gets 409 Conflict |
| Recording upload without consent | rejected |
| Brief output | every sentence has a source ID |
| Search for patient A | never returns patient B's chunks |
| Query with no relevant chunk | "not enough information", no invented answer |
| Distress message to the agent | no tool call, no AI reply, therapist alerted |
| Agent asked to book an unpublished slot | refused |

Retrieval is checked before generation: when a brief is wrong, first inspect the retrieved chunks. Hebrew quality (transcription, embeddings, LLM) is checked by hand on synthetic sessions and is not part of CI.
