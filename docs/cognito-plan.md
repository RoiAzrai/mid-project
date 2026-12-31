# Cognito login: plan

Login moves from the dev login to AWS Cognito. This plan was derived from the code and
`docs/build-plan.md` ("M1 approved decisions", "M4.1 contracts", M8). It has no other source.

**Dates.** PRs 1 to 6 are merged by 10.1.2027 with Cognito switched off. The server stays on
`AUTH_MODE=dev` until after 17.1.2027. PR 7 is the switch and is merged only after that.

## Approved decisions

- A therapist's identity is the `custom:therapist_id` claim, not `sub`.
- Authenticator-app (TOTP) MFA, required for therapists.
- Our own Hebrew screens (no Cognito hosted pages).
- No self sign-up.
- Users cannot write `custom:patient_id` or `custom:therapist_id`.
- Activation after 17.1.2027.

In dev mode a therapist's identity is still `sub` (`docs/build-plan.md`, "M1 approved decisions").

## Open decisions

| # | Decision | Needed before |
|---|---|---|
| A | **MFA for therapists only.** Cognito sets "MFA required" for a whole user pool, not for one group. With "optional", our screens can force therapists to set it up, but Cognito still gives a token for the password alone to anyone who calls it directly, and our servers would accept it. Choices: require MFA for everyone (patients too); or keep "optional" and add a server-side check that refuses such a therapist token (its design is part of PR 3). Recommended: require it for everyone, it is one pool setting. AWS also notes that a new user can get tokens at the very first sign-in even when MFA is required ([Adding MFA](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-settings-mfa.html), read 31.12.2026): check on the real pool, with an admin-created therapist, before PR 7. | PR 3 and PR 6 |
| B | **Names in the token.** The frontend refuses a session with no `name`, shows a patient the therapist's name (`custom:therapist_name`) and shows the previous login time (`custom:previous_login_at`). The first two can be user attributes. Cognito cannot produce the third without a Lambda. Recommended: two attributes, and drop the previous login time in Cognito mode. Custom attributes cannot be renamed or removed once the pool exists. | PR 2 and PR 6 |
| C | **TOTP setup screen.** A QR code needs a new package. Recommended: show the setup key as text. | PR 3 |
| D | **`APP_ENV=production` at activation.** It also refuses `LANGFUSE_LOG_CONTENT=true` (on today) and requires `DEV_JWT_SECRET` and `DEV_USERS_FILE` to be unset. Recommended: switch `AUTH_MODE` only, and move to `production` in a later change, so rollback stays small. | PR 7 |

## The PRs

### 1. Services: therapist identity from the claim

- **Goal:** in Cognito mode a therapist's `therapist_id` is `custom:therapist_id`; missing or empty is 403. Dev mode and patient tokens do not change.
- **Files:** the three `auth.py`, `records-service/clinic.py` (a clinic file's uploader is the therapist id, not `sub`), tests in the three services, this file.
- **Risk:** low. Dev mode takes the same value as before.
- **Tests:** claim used; missing, empty or non-string claim is 403; two therapists cannot see each other's data; dev mode unchanged.
- **You approve:** the commit and the merge.

### 2. Frontend: read a Cognito ID token

- **Goal:** the Next server accepts an RS256 ID token checked against the pool's keys (`node:crypto`, cached keys), and takes a therapist's id from `custom:therapist_id`.
- **Files:** `lib/tokens.ts`, `lib/config.ts`, `lib/session.ts`, `proxy.ts`, their tests, `.env.example`.
- **Where `sub` is the therapist today:** `lib/tokens.ts` `verifyToken` (the one to change); `signToken` in the same file writes `sub` = therapist id, which stays for dev. Layouts, actions, the assistant, medical sources and `/session` read `session.therapistId`, so they follow. `verifyToken` becomes asynchronous if keys are fetched, which touches its callers (`proxy.ts`, `app/session/route.ts`, `app/therapist/reminder-actions.ts`).
- **Risk:** medium. It is the frontend's only check of a session.
- **Tests:** local key and fake key endpoint; wrong signature, issuer, audience, `token_use` and expiry; missing claim; the dev tokens still pass in dev mode.
- **You approve:** decision B, the new setting names, commit and merge.

### 3. Frontend: Cognito sign-in screens

- **Goal:** `authenticate()` calls `InitiateAuth` (`USER_PASSWORD_AUTH`, plain `fetch`). Hebrew screens for a new password, TOTP setup and TOTP code.
- **Files:** `lib/login.ts`, a new Cognito module under `lib/`, `app/login/`, tests.
- **Risk:** high. A multi-step flow with secrets in transit; the challenge session must not reach logs.
- **Tests:** fake `fetch` for every challenge and error; fixed Hebrew messages; no password, code, token or Cognito error text in logs or pages; a therapist gets no session without MFA.
- **You approve:** decisions A and C, the screen texts, commit and merge.

### 4. records-service: patient logins

- **Goal:** in Cognito mode, adding a patient also creates the Cognito user (`AdminCreateUser`, message suppressed), in group `patient`, with both custom ids set by the server, and saves `login_username` on the patient record. A temporary password is returned once.
- **Files:** `records-service/patients.py`, `db.py`, `config.py`, tests, `.env.example`.
- **Risk:** high. The server writes identities; a half-finished create (record without user) needs a defined outcome.
- **Tests:** fake Cognito client (`botocore.stub`, no new package); ids come from the therapist's token, never from the request; failure paths; dev mode unchanged; the password is never logged.
- **You approve:** the API contract change and the data key (proposed before the code), commit and merge.

### 5. Frontend: patient logins and unlock

- **Goal:** in Cognito mode the create and list screens use records-service instead of the users file, and `lib/config.ts` stops refusing `AUTH_MODE=cognito`.
- **Files:** `app/therapist/patients/`, `lib/api/`, `lib/config.ts`, tests.
- **Risk:** medium. After this PR the switch is possible, but still off.
- **Tests:** both modes; the production guard's named tests; no users-file read in Cognito mode.
- **You approve:** commit and merge.

### 6. Deploy: user pool, IAM, first therapist

- **Goal:** scripts that create the pool and app client (no self sign-up, no write access to the two custom ids, TOTP on, the two groups), allow records-service the Cognito admin actions it uses, and create a therapist user. The deploy check gets a Cognito variant: today it mints a dev token (`instance-deploy.sh`), which is refused in Cognito mode.
- **Files:** a new `deploy/` script, a therapist script, `deploy/iam/`, `instance-deploy.sh`, `deploy/tests/`, `deploy/README.md`.
- **Risk:** high. Pool settings such as custom attributes cannot be changed later.
- **Tests:** dry-run tests and shellcheck; the dry run shows the attribute and MFA settings. No AWS in CI.
- **You approve:** commit and merge; and, separately, the real run (below).

### 7. Activation (after 17.1.2027)

- **Goal:** `deploy/app.env.ec2` gets `AUTH_MODE=cognito`, the pool's issuer and the app client id (public values, but no account id may enter the repo).
- **Before merge:** the pool exists, the therapist is created with `custom:therapist_id` equal to today's id (so no data moves), existing patients have users with today's `custom:patient_id`, and the claim names are checked on a real token.
- **Files:** `deploy/app.env.ec2`, `deploy/README.md` (runbook and checklist).
- **Risk:** high. Everyone signs in again; a wrong setting locks everyone out.
- **Tests:** deploy check in Cognito mode, then by hand: therapist with MFA, one patient, one refused login.
- **You approve:** decision D, the date, the merge (with CD on, a merge to `main` deploys).

**Rollback for PR 7.**

1. Revert the activation commit and merge (or run the `cd` workflow with the last dev-mode SHA). The release's own `app.env.ec2` brings back `AUTH_MODE=dev` and the dev issuer and audience.
2. Check the deploy check passes and the therapist can sign in with the dev login.
3. Keep, until Cognito has run well: the `users` volume with the dev users file and the dev secret. Do not delete the user pool.
4. Data needs no change: it is keyed by the same therapist and patient ids in both modes.
5. A patient added while Cognito was on has no dev login and needs one.

A failed deploy check already rolls back by itself to the previous release.

## Building together

| Round | PRs | Why |
|---|---|---|
| 1 | 1 | Done on its own. |
| 2 | 2 + 3 | Same frontend login code. Inert while config refuses `cognito`. |
| 3 | 4 + 5 | One contract between records-service and the screens. |
| 4 | 6 | Review the AWS settings on their own. |
| 5 | 7 | Alone, after 17.1. |

## AWS resources and cost

Only PR 6's script creates resources, and only when you run it with `DRY_RUN=0`: one user pool, one
app client, two groups, and an IAM policy change on the existing instance role. Merging it creates
nothing.

Expected cost: **0 USD a month**. The Essentials plan (the default for a new pool) has a free tier of
10,000 monthly active users
([pricing](https://aws.amazon.com/cognito/pricing/), read 31.12.2026); this demo has a handful.
Authenticator-app MFA sends no SMS and no email, and users are created with messages suppressed.

## Known limit to recheck at activation

The services do not refetch the key set for an unknown key id, so after Cognito rotates a key a new
token can get 401 for up to 300 seconds (build plan, open item (f)).
