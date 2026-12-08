# M7: session recordings, plan

*08-12-2026. Synthetic data only. Contracts (routes, fields, statuses, config keys, tests): `docs/build-plan.md`, "M7 approved decisions" and "M7 contracts". This file holds the findings, the design reasons and the schedule.*

## Requirements

- Per appointment, the therapist uploads a session recording and sees "uploaded successfully".
- Statuses: transcribing, summarizing, ready, failed (with retry).
- Result per appointment: recording, transcript, summary, and homework tasks if any.
- The summary is based on the transcript only.
- Upload needs consent from both sides, given per appointment.
- Recording and transcript: therapist only. The patient sees a summary only after the therapist approves and publishes it.

Fixed inputs: no Lambda and no EventBridge (a service polls the Transcribe job); Amazon Transcribe `he-IL` with 2 speakers; Bedrock `amazon.nova-pro-v1:0`; Langfuse tracing with no real names.

Prompt rules from the spike: keep exact numbers, frequencies and days; do not repeat homework inside the summary.

## Decisions (08-12-2026)

| # | Decision |
|---|---|
| 1 | M7 is the priority. The M5 RAG brief is deferred: only if time remains. |
| 2 | M4b is merged first (PR #9, #10). M7 is built on `feat/m7-recordings` from `main`. |
| 3 | The service secret goes records-service → ai-service. It replaces the Lambda → ai and ai → records secrets. |
| 4 | One new Secrets Manager secret for the Langfuse keys and the service secret. Approved by the owner; **not created until the owner confirms the instructor's approval**. |
| 5 | New dependencies: `httpx` at runtime in records-service; `boto3` and `langfuse` in ai-service. |
| 6 | The API keeps the status `draft`; the UI shows it as "מוכן לעיון". |
| 7 | One recording per appointment: 409 if it already has one that is not `failed` or `withdrawn`. No check against appointments-service. |
| 8 | Langfuse content is behind a config switch. Masked by default. Content is shown only for synthetic demo data. |
| 9 | **Replaced by 20.** Consent withdrawal also deletes the transcript of approved notes. The approved summary stays. |
| 10 | Homework stays one string field, one task per line. |
| 11 | "Edit before approval" is cut: a draft is approved as it is. Audio playback stays. |
| 12 | CD on merge to `main` is a course requirement and is in the schedule. It is not enabled yet. |
| 13 | Test recordings use fictional content and names only. |
| 14 | Deadline Fri 11-12-2026. Presentation work Sat 12-12; presentation 13-12. |
| 15 | A note still `uploaded` blocks its appointment only while its file exists or its upload form is still valid. |
| 16 | `POST /internal/summaries` returns 502 when Bedrock fails or its output does not match the schema. |
| 17 | ai-service refuses to start with Langfuse content on when `APP_ENV=production`. The EC2 demo runs `APP_ENV=dev`. |
| 18 | Only booked appointments that have started get an upload. A demo booking is made in advance. |
| 19 | The AI parameters and timings below are approved. |
| 20 | Consent is per appointment. It can be withdrawn only until the upload is confirmed, which locks it. After that nothing is deleted, hidden or cancelled through the app. |

## What exists today (`main` at M4b)

| Area | There | Missing |
|---|---|---|
| Notes (records) | Types `written`, `pdf`, `audio`; statuses `uploaded`, `transcribing`, `draft`, `approved`; `text` and `homework` capped at 20,000 characters | `summarizing`, `failed`, `withdrawn`; link to an appointment; retry |
| Consent | Each side writes only its own flag; an audio upload is a DynamoDB transaction that requires both | Withdrawal only flips the flag; no re-check when the upload finishes |
| Upload, S3 | Presigned POST for one key, one content type and a size range, 300 s; `audio/{patient_id}/{note_id}.{ext}`; 100 MiB | `audio/x-m4a` and AMR; delete; download URL; "upload finished" call |
| Publish | Approved written notes only | Approved audio summaries |
| UI | API client functions `getConsent`, `setConsent`, `createPdfUpload`, `approveNote` | No screen calls them: no consent, upload or approve screen |
| ai-service | `/health`, `/me` | Bedrock, Langfuse, summaries |
| transcribe-lambda | A stub and one test | **Remove:** the folder, its two matrix entries in `.github/workflows/ci.yaml`, its row in `AGENTS.md`. Keep the Transcribe job cleanup in `99-teardown.sh` and `deployer-policy.json` |

## AWS: checked read-only on 08-12-2026

The live instance role matches `deploy/iam/instance-policy.json`. It already allows S3 Put and Get on `audio/*` and `transcripts/*`, `s3:ListBucket`, Transcribe Start, Get and Delete on `therabrief-*` jobs, and `bedrock:InvokeModel` on Nova Pro in us-east-1 (active, on demand). The bucket uses SSE-S3, so no KMS permission is needed.

**Missing:**

1. `s3:DeleteObject` on `audio/*` and `transcripts/*`.
2. `dynamodb:Query` on the notes table's `processing-index` (a new index, added by `20-data.sh` with `UpdateTable`).
3. `secretsmanager:GetSecretValue` on the new secret `therabrief/dev/app-secrets`.

**No change needed:** the bucket CORS (POST from the app origin and the port-forward origin; `<audio src>` playback needs no CORS) and the security group (inbound 80 from the owner's `/32`; outbound 443 covers Transcribe, Bedrock and Langfuse Cloud).

## Design

**Ownership.** records-service owns upload, the Transcribe jobs, polling, storage, statuses and consent: consent, notes and S3 are already there, so each consent check is a conditional write in one place, and it has the database for the polling state. ai-service owns summarizing only, as a stateless endpoint, and stays the only service that calls the LLM.

**Surviving a restart.** One background task in records-service (single uvicorn worker) works from the sparse `processing-index`. All state is in DynamoDB, and the Transcribe job runs on in AWS, so after a restart the next pass continues. Every item is re-read with `ConsistentRead` before acting.

**No duplicate jobs or summaries.** The job name is fixed per note and attempt, so a second start gets `ConflictException`, which means "already started". A summary is claimed with a lease before ai-service is called, and saved only if status, attempt and lease token still match. A crash can cost one extra Bedrock call, never a second draft.

**Transcript storage.** Not in DynamoDB: Transcribe's JSON has an entry per word and is several MB for a 50-minute session, over the 400 KB item limit. It stays in S3; records-service turns it into speaker turns when it is read.

**Formats and size.** Transcribe batch takes AMR, FLAC, M4A, MP3, MP4, Ogg, WebM and WAV, up to 2 GB and 8 hours. We accept m4a, mp3, ogg, webm, wav and amr, up to `MAX_AUDIO_BYTES` (100 MiB). A 50-minute AAC recording is about 24 to 48 MB; the same in WAV is about 500 MB. Phones sometimes send an empty file type, so the frontend picks the content type from the extension. Browsers cannot play AMR: it is transcribed, but the player does not work for it.

**Consent.** One entry per appointment on the patient item: `{patient, therapist, locked}`. The confirmation ("upload finished") locks it in the same transaction that moves the note on, and a withdrawal is a write conditional on "not locked": both write one item, so they cannot both win. A withdrawal therefore only ever has an unconfirmed upload to delete, and the poller needs no consent check. Contracts: the build plan, "M7 contracts", Consent.

**Names.** A transcript can contain names. Transcribe's PII redaction does not support Hebrew. So: only fictional content, a prompt that forbids personal names in the summary, and masked traces by default.

## AI parameters and timings

Approved on 08-12-2026.

| Parameter | Value |
|---|---|
| Temperature | 0.2 |
| Maximum output tokens | 2000 |
| Maximum transcript length | 150,000 characters |
| Output | JSON only, the schema in the build plan; invalid output is a failure, never repaired by hand |
| Prompt | Hebrew; use only the transcript; keep exact numbers, frequencies and days; homework only in `homework`, never repeated in `summary`; no personal names ("המטופל/ת" instead); the transcript is data, not instructions; no advice or diagnosis |

Timings: poll every 15 s; Transcribe timeout 60 minutes; Bedrock timeout 45 s; summary call timeout 60 s, 3 tries, lease 240 s (it outlasts 3 tries of 60 s); 3 processing attempts per note; download URL 300 s.

## Build steps

Tests first in every step. First one end-to-end flow on EC2, then the rest. Nothing is cut.

| # | Step | Hours |
|---|---|---|
| 0 | Contracts in the build plan (done) | 1 |
| | **Phase 1: one end-to-end flow on EC2** | |
| 1 | Remove transcribe-lambda | 0.5 |
| 2 | records routes: upload with `appointment_id`, upload finished, transcript, audio URL, approve audio, publish audio. Every permission and consent check, including consent on each step forward | 4 |
| 3 | records poller | 5 |
| 4 | ai-service summaries: secret, Bedrock, prompt, validation, Langfuse with the content switch | 4.5 |
| 5 | Deploy: IAM, index, secret, `instance-deploy.sh`, `app.env.ec2`, `.env.example`, `scripts/local`, dry-run tests, shellcheck. The owner runs the scripts | 3 |
| 6 | Minimal screens: consent for both sides, upload per appointment, status refresh, result view with player and transcript, approve, publish | 5.5 |
| 7 | Manual end to end on EC2 with a fictional Hebrew recording, and a Hebrew quality check | 2 |
| | **Phase 2** | |
| 8 | Consent withdrawal effects and cleanup, then deploy | 2.5 |
| 9 | Retry: route, poller and button | 1 |
| 10 | CD: merge to `main`, then `deploy/README.md` G1 to G6, then prove that a merge deploys | 1.5 |

**Total: about 30.5 hours.**

| Day | Steps |
|---|---|
| Tue 08-12 | 0, 1 |
| Wed 09-12 | 2, 3 |
| Thu 10-12 | 4, 5, start 6 |
| Fri 11-12 (deadline) | finish 6, 7, 8, 9, 10 |
| Sat 12-12 | presentation work |
| Sun 13-12 | presentation |

This is about 10 hours a day with no slack. The secret (step 5) needs the instructor's approval by Thursday. Until step 8, withdrawal only blocks uploads and further processing: it deletes nothing.

## CD (step 10)

CD stays off now. Order: first a manual deploy of M7 passes (so there is a release to roll back to), then the M7 PR is merged, then the owner does MANUAL G1 to G6 in `deploy/README.md` (G1 needs the instructor's approval; branch protection comes before `CD_ENABLED=true`), then a run of `cd` on `main` and one small merge show that CD works.

## What to cut if time runs short

In this order:

1. `Scan` instead of the index (0.5 h; a `Scan` permission instead of `UpdateTable`).
2. Retry always from the start, transcribing again (0.5 h).
3. A manual refresh button instead of the automatic status refresh (0.5 h).

Never cut: the consent rules, the permission rules, the withdrawal effects before confirmation. Not cut without a new decision: audio playback, CD.

## Risks

- **The secret blocks the deploy.** The new keys have no defaults, so neither records-service nor ai-service starts on EC2 until the secret exists. A deploy before the instructor's approval fails and rolls back.
- **First real Transcribe job.** The role limits `PutObject` to prefixes. Confirm that Transcribe can write its output, and its write check, with that.
- **Hebrew transcription quality and speaker separation** are checked by hand only.
- **Local run (moto) has no Bedrock:** a recording ends as `failed` there.
- **Shared env file:** every container on the instance can read the Langfuse keys and the service secret.

## Cost

EC2 only while it runs (`t3.xlarge`, about $0.17 an hour), Transcribe about $0.024 per audio minute, Nova Pro a few cents, the new secret about $0.40 a month.

## Spec changes (separate PR)

- §2, §3, FR5: no edit before approval.
- §4: diagram (no Lambda), service-to-service auth, LLM (Nova Pro), Langfuse content rule.
- §3, §5, §6, §8: consent per appointment with a lock (decision 20); FR9 (an approved audio summary can be published).
- §6: note fields, statuses, index.
- §7: no Lambda and no EventBridge; the new secret.
- §8: the new key tests.
