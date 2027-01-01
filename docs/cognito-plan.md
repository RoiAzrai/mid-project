# Cognito login: plan

Login moves from the dev login to AWS Cognito. This plan was derived from the code and
`docs/build-plan.md` ("M1 approved decisions", "M4.1 contracts", M8). It has no other source.

**Dates.** PRs 1 to 6 were merged with Cognito switched off. PR 7 is the switch. It was planned for after
17.1.2027; on 1.1.2027 Roi decided to activate as soon as the checks before its merge pass.

## Approved decisions

- A therapist's identity is the `custom:therapist_id` claim, not `sub`.
- Authenticator-app (TOTP) MFA, required for everyone, patients too (decision A).
- Our own Hebrew screens (no Cognito hosted pages).
- No self sign-up.
- Users cannot write `custom:patient_id` or `custom:therapist_id`.
- Activation as soon as PR 7 is ready (changed by Roi on 1.1.2027; it was "after 17.1.2027").

In dev mode a therapist's identity is still `sub` (`docs/build-plan.md`, "M1 approved decisions").

### Decisions A to D (approved by Roi, 31.12.2026)

| # | Decision |
|---|---|
| A | **MFA with an authenticator app is required for everyone**, patients too: one setting of the user pool. Our server also refuses tokens that arrive without an authenticator step. |
| B | **Names** come from the `name` and `custom:therapist_name` attributes. There is no previous login time in Cognito mode, so the home screens do not show that line. |
| C | **The setup screen** shows a QR code, an `otpauth://` link ("פתיחה באפליקציה") for people who sign in on their phone, and the key as text to copy. The QR code is drawn on the Next server with the package `uqr` (MIT, no dependencies) and sent to no other service. |
| D | **At activation only `AUTH_MODE` changes** (with the issuer and the client id that belong to it). `APP_ENV=production` comes in a later change. |

### Decisions E to I (approved by Roi, 31.12.2026)

| # | Decision |
|---|---|
| E | **"איפוס כניסה" per patient, for the therapist:** a new temporary password, and the authenticator app is disconnected, so the patient connects one again. |
| F | **A sign-in lasts 4 hours:** the lifetime of the ID token, set on the app client in PR 6. |
| G | **No email addresses are collected now.** Self-service reset by email is a separate PR after the activation. |
| H | **PR 6 also includes an admin script that resets a therapist's own login** (forgotten password or lost phone). |
| I | **Adding a patient in the app exists in Cognito mode only:** a small form (name and gender) on the patients page. No such screen existed before; in dev mode patients still come from the seed scripts. |

### Decisions J to P (approved by Roi, 1.1.2027, for PR 6)

| # | Decision |
|---|---|
| J | **records-service gets credentials of its own:** a separate IAM user `therabrief-records-cognito` with one inline policy and one access key. The policy allows only the six actions below, only on this pool, and only from the server's fixed address (`aws:SourceIp`, the Elastic IP). The role that all containers share gets no Cognito permission. |
| K | **The key is not in Secrets Manager**, because the shared role could read it there. It is pasted at a hidden prompt, with Session Manager logging off, into `/etc/therabrief/records-cognito.env` on the server (root, mode 600). Compose gives that file to `records` only, and the service uses the key for Cognito calls only. Scripts verify that the shared role cannot run a command on the server (the way to the file) or make keys. |
| L | **The pool** `therabrief-users`: deletion protection; MFA `ON`, authenticator app only; no self sign-up; username only (no email or alias, case ignored); recovery by an admin only; passwords of 8 characters or more with a capital, a small letter, a digit and a symbol; a temporary password lasts 7 days. The therapist and patient ids are immutable. Groups `therapist` and `patient`. |
| M | **MFA comes before any user:** AWS cannot create a pool with authenticator-app MFA, so the script creates the pool, sets MFA, reads it back and stops unless it is `ON`. The app client, without which nobody can sign in, is made after that. |
| N | **The app client:** no secret, no token refresh, ID token 4 hours, 15 minutes per sign-in step, hides whether a user exists. It can write `locale` only (an empty list would mean "all standard attributes") and read `name` and the three custom attributes. |
| O | **Patients get their logins after the switch,** with the button that exists in the app. No script creates them. |
| P | **A throwaway pool** (`therabrief-users-test-<name>`) can be made, tested and deleted with the same scripts. No script touches a pool of another project. |

### What PR 2 and PR 3 require of the user pool (PR 6)

- MFA `ON`, with only the authenticator app. This is the real control: an ID token does not show whether a code was used, so with any other value a user could get one with the password alone. `ALLOW_USER_PASSWORD_AUTH` on the app client, **no client secret**, `PreventUserExistenceErrors=ENABLED`.
- Usernames that ignore case, and no sign-in with an email or another alias: wrong passwords are counted per typed name.
- `AuthSessionValidity` 15 minutes. The default is 3 minutes per step, which is short for installing an authenticator app.
- The password policy of `lib/password-rules.ts`: 8 characters, a capital and a small letter, a digit and a symbol.
- `AUTH_ISSUER` in the form `https://cognito-idp.<region>.amazonaws.com/<pool id>`: the sign-in calls go to its host.
- A user needs `name`, `custom:therapist_id`, one group and, for a patient, `custom:patient_id` and `custom:therapist_name`. The frontend refuses an id or a name of spaces only.

### What PR 4 and PR 5 require of the user pool and IAM (PR 6)

- A group named `patient`.
- The app client's ID token lifetime is 4 hours (decision F).
- `TemporaryPasswordValidityDays` is 7 (decision L). After it ends, the therapist uses "איפוס כניסה".
- records-service needs exactly these actions, on the ARN of this one pool (decision J):
  `cognito-idp:AdminCreateUser`, `cognito-idp:AdminAddUserToGroup`, `cognito-idp:AdminGetUser`,
  `cognito-idp:AdminSetUserPassword`, `cognito-idp:AdminDeleteSoftwareToken`, `cognito-idp:AdminUserGlobalSignOut`.
- Whoever holds these permissions can take over any login, a therapist's too. That is why they are not on the instance role that every container shares (decisions J and K).
- IAM cannot limit these to patients: the pool is the smallest resource. The code is what keeps them to the therapist's own patients.

### To check on the real pool before PR 7

- A whole reset (`AdminSetUserPassword`, `AdminDeleteSoftwareToken`, `AdminSetUserPassword`, `AdminUserGlobalSignOut`). AWS lists `UserNotConfirmedException` for `AdminDeleteSoftwareToken` without saying which states cause it, so our code calls it while the user is `CONFIRMED`.
- Whether a reset ends a sign-in that is half way (its session string lives up to 15 minutes).
- After a reset, the next sign-in asks for a new password and then for `MFA_SETUP`.

- AWS says that a user created by an admin who signs in with `InitiateAuth` gets no tokens before `MFA_SETUP` ([TOTP MFA](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-settings-mfa-totp.html), read 31.12.2026).
- The API reference does not say whether a session string still works after a wrong code or a refused password. Our code keeps it. If Cognito ends it, the user is told that the sign-in is no longer active and signs in again.
- The error type of an ended session (`NotAuthorizedException` is assumed) and the text "Password attempts exceeded".
- The size of a real ID token: it must fit one cookie (about 4,096 bytes).

### Security review (31.12.2026)

Decided by Roi and built with PR 2 and 3:

- **The sign-in step stays in server memory.** The browser holds only a random id (256 bits) in a cookie. The username, Cognito's session string and the setup key never leave the server, except the setup key on its own screen. An id works for one stage and one answer at a time, ends after `LOGIN_STEP_MINUTES`, and is deleted on success, restart or lock. At most 1,000 steps are kept, 5 for one user; expired ones go first. A server restart ends unfinished sign-ins, and the user is told to sign in again.
- **The lock counts for the user on the server**, whatever the browser sends, also for attempts sent at the same moment. Wrong codes count under the typed name and under Cognito's own name for the user.
- **`__Host-` cookies in Cognito mode**, for the step and the session: another site under the same parent domain cannot plant them, and a cookie without the prefix is ignored. The dev cookie is unchanged, so nobody is signed out before the activation.

Low findings, open:

- **The list of failed attempts holds 10,000 usernames** and is emptied when full, active locks included. Both logins; it was so before.
- **Parallel guesses in the dev login** are counted after the answer, so many at once pass its lock. Cognito mode does not have this.

## The PRs

### 1. Services: therapist identity from the claim

- **Goal:** in Cognito mode a therapist's `therapist_id` is `custom:therapist_id`; missing or empty is 403. Dev mode and patient tokens do not change.
- **Files:** the three `auth.py`, `records-service/clinic.py` (a clinic file's uploader is the therapist id, not `sub`), tests in the three services, this file.
- **Risk:** low. Dev mode takes the same value as before.
- **Tests:** claim used; missing, empty or non-string claim is 403; two therapists cannot see each other's data; dev mode unchanged.
- **You approve:** the commit and the merge.

### 2. Frontend: read a Cognito ID token

*Built with PR 3 as one PR, switched off: the frontend refuses to start with `AUTH_MODE=cognito` until PR 5.*

- **Goal:** the Next server accepts an RS256 ID token checked against the pool's keys (`node:crypto`, cached keys), and takes a therapist's id from `custom:therapist_id`.
- **Files:** `lib/tokens.ts`, `lib/config.ts`, `lib/session.ts`, `proxy.ts`, their tests, `.env.example`.
- **Where `sub` is the therapist today:** `lib/tokens.ts` `verifyToken` (the one to change); `signToken` in the same file writes `sub` = therapist id, which stays for dev. Layouts, actions, the assistant, medical sources and `/session` read `session.therapistId`, so they follow. `verifyToken` becomes asynchronous if keys are fetched, which touches its callers (`proxy.ts`, `app/session/route.ts`, `app/therapist/reminder-actions.ts`).
- **Risk:** medium. It is the frontend's only check of a session.
- **Tests:** local key and fake key endpoint; wrong signature, issuer, audience, `token_use` and expiry; missing claim; the dev tokens still pass in dev mode.
- **You approve:** the new setting names (`AUTH_JWKS_CACHE_SECONDS`, `LOGIN_STEP_MINUTES`, both optional), commit and merge.

### 3. Frontend: Cognito sign-in screens

- **Goal:** `authenticate()` calls `InitiateAuth` (`USER_PASSWORD_AUTH`, plain `fetch`). Hebrew screens for a new password, TOTP setup and TOTP code.
- **Files:** `lib/login.ts`, a new Cognito module under `lib/`, `app/login/`, tests.
- **Risk:** high. A multi-step flow with secrets in transit; the challenge session must not reach logs.
- **Tests:** fake `fetch` for every challenge and error; fixed Hebrew messages; no password, code, token or Cognito error text in logs or pages; nobody gets a session without MFA.
- **You approve:** the screen texts, commit and merge.

### 4. records-service: patient logins

*Built with PR 5 as one PR, switched off: the routes exist only in Cognito mode.*

- **Goal:** in Cognito mode, adding a patient also creates the Cognito user (`AdminCreateUser`, message suppressed), in group `patient`, with both custom ids set by the server, and saves `login_username` on the patient record. A temporary password is returned once.
- **Files:** `records-service/patients.py`, `db.py`, `config.py`, tests, `.env.example`.
- **Risk:** high. The server writes identities; a half-finished create (record without user) needs a defined outcome.
- **Tests:** fake Cognito client (`botocore.stub`, no new package); ids come from the therapist's token, never from the request; failure paths; dev mode unchanged; the password is never logged.
- **You approve:** the API contract change and the data key (proposed before the code), commit and merge.

### 5. Frontend: patient logins and unlock

*Built with PR 4. The frontend now starts with `AUTH_MODE=cognito` when every required setting is present.*

- **Goal:** in Cognito mode the create and list screens use records-service instead of the users file, and `lib/config.ts` stops refusing `AUTH_MODE=cognito`.
- **Files:** `app/therapist/patients/`, `lib/api/`, `lib/config.ts`, tests.
- **Risk:** medium. After this PR the switch is possible, but still off.
- **Tests:** both modes; the production guard's named tests; no users-file read in Cognito mode.
- **You approve:** commit and merge.

**Contract of PR 4 and PR 5.** records-service, `AUTH_MODE=cognito` only (404 in dev mode), therapist only. No request has a body.
`POST /patients` and the patient's own answer do not change; the screen creates the record first and then the login.

| Route | Success | Errors |
|---|---|---|
| `GET /patients/{id}/login` | 200 `{status, username}`; `status` is `none`, `pending` (the temporary password was not replaced yet) or `active` | 401, 403, 503 |
| `POST /patients/{id}/login` | 201 `{username, temporary_password}` | 401, 403, 409 (there is a login, or another request is changing it), 503 |
| `POST /patients/{id}/login/reset` | 200 `{username, temporary_password}` | 401, 403, 404 (no login), 409 (another request is changing it), 503 |

503 means that Cognito refused or did not answer; the body is a fixed text and the log has only the call and the error code.
403 is also the answer for a therapist's token without a name, because the patient could not sign in without `custom:therapist_name`.

New attributes on the patient item: `login_username`, `login_attempt`, `login_busy_until`, `login_created_at`. Never a password.

- **Creating:** the username is saved first, then the user is created, put in the group, and `login_created_at` is written last. Without `login_created_at` there is no login. A retry uses the saved username; a user of that name is continued only if both its ids are this patient's, and otherwise another name is picked (3 tries).
- **Two requests at once:** creating and resetting take a lease on the login (`login_attempt`, `login_busy_until`: the longest the Cognito calls can take, 48 seconds by default), and the other request gets 409. So a returned password is not replaced by a slower request. A request that fails gives the lease back; one that dies holds it until it ends.
- **Resetting:** first a permanent random password that nobody gets, then the authenticator app is disconnected, then the temporary password, then the sign-out of all devices. If a step fails, the old password is already off, and the reset can be sent again.
- **Setting:** `COGNITO_TIMEOUT_SECONDS` (optional, 3), one try per call. The pool is read from `AUTH_ISSUER`.

Known limit: a reset ends refresh tokens, but **an ID token that is already in a browser works until it expires (up to 4 hours)**. The services check a token without asking Cognito.

### 6. Deploy: user pool, IAM, first therapist

- **Goal:** scripts for the pool, the IAM user and its key, a therapist's login, its reset (decision H), a check and a teardown. All are dry runs by default and print no password, key or account id. How to use them: `deploy/README.md`, "Cognito".
- **Files:** `deploy/60-cognito-pool.sh`, `61-cognito-iam.sh`, `cognito-*.sh`, `deploy/cognito/` (the pool's settings), `deploy/iam/`, `instance-deploy.sh`, `docker-compose.yml`, `wipe-demo-data.sh`, `seed-demo.mjs`, `records-service` (`config.py`, `cognito.py`, `cognito_check.py`, `seed_demo_data.py`), their tests, `deploy/README.md`.
- **New settings of records-service:** `COGNITO_ACCESS_KEY_ID` and `COGNITO_SECRET_ACCESS_KEY`, required with `AUTH_MODE=cognito`. Without them it does not start, so it can never fall back to the shared role.
- **Two checks, because the server may not read the pool's settings:**
  - `cognito-check.sh`, from the owner's computer, **fails unless `MfaConfiguration` is `ON`** (`OPTIONAL` is a failure too) and every other setting, the IAM user, its policy and the shared role are as planned. It is run right before the merge of PR 7.
  - The deploy check on the server has a Cognito variant, with no dev token: the key is in no container but `records`, both services answer 401 without a token, and the key reaches the pool. **It cannot see MFA:** that would need a seventh permission.
- **Demo data in Cognito mode:** `seed-demo` and `seed_demo_data.py` sign their own dev tokens, so they refuse and point to the app. `wipe-demo-data.sh` also deletes the patients' logins (never a therapist's), before their records.
- **Risk:** high. Pool settings such as custom attributes cannot be changed later.
- **Tests:** dry-run tests and shellcheck; the dry run shows the attribute and MFA settings; a named test that a pool with MFA `OFF` or `OPTIONAL` is refused. No AWS in CI.
- **You approve:** commit and merge; and, separately, the real run (below).
- **Before the real run:** the same on a throwaway pool, with the list "To check on the real pool before PR 7".
- **Known limits (security review, 1.1.2027; both low):**
  - `iam/deployer-cognito-policy.json` is not a strict limit. Its holder can tag any user pool in the account as ours, and then change or delete it, and can give the IAM user `therabrief-records-cognito` any permission. The scripts do neither: what keeps them to our pool is their own check of the exact name and the tag.
  - The scripts look for the pool in the first 60 user pools of the account only. With more than 60, ours may not be found, and `60-cognito-pool.sh` could then make a second one.

### 7. Activation

- **Goal:** `deploy/app.env.ec2` gets `AUTH_MODE=cognito`, the pool's issuer and the app client id (public values, but no account id may enter the repo).
- **Before merge:** PR 6 is deployed (in dev mode), the pool exists, the therapist is created with `custom:therapist_id` equal to today's id (so no data moves), the key is on the server (`cognito-server-key.sh`), the claim names are checked on a real token, and `cognito-check.sh` passes, run with this PR's `app.env.ec2`.
- **Right after the switch: the patients' logins (decision O).** The therapist signs in, opens each existing patient and creates the login with the button on the patient's page. The server takes the ids from the record, so the patient's data stays theirs. Until then a patient cannot sign in, and the old dev login no longer works. Each temporary password is shown once and lasts 7 days.
- **Files:** `deploy/app.env.ec2`, `deploy/README.md` (runbook and checklist).
- **Risk:** high. Everyone signs in again; a wrong setting locks everyone out.
- **Tests:** deploy check in Cognito mode, then by hand: therapist with MFA, one patient (login created with the button, first sign-in, a reset), one refused login.
- **You approve:** the date, the merge (with CD on, a merge to `main` deploys).

**Rollback for PR 7.**

1. Run the `cd` workflow with the last dev-mode SHA (the fastest), then revert the activation commit and merge: until `main` is reverted too, the next merge switches Cognito on again. The release's own `app.env.ec2` brings back `AUTH_MODE=dev` and the dev issuer and audience.
2. Check the deploy check passes and the therapist can sign in with the dev login.
3. Keep, until Cognito has run well: the `users` volume with the dev users file and the dev secret. Do not delete the user pool.
4. The key file on the server can stay: a dev release does not give it to any container.
5. Data needs no change: it is keyed by the same therapist and patient ids in both modes.
6. A patient added while Cognito was on has no dev login and needs one.

A failed deploy check already rolls back by itself to the previous release.

## Building together

| Round | PRs | Why |
|---|---|---|
| 1 | 1 | Done on its own. |
| 2 | 2 + 3 | Same frontend login code. Inert while config refuses `cognito`. |
| 3 | 4 + 5 | One contract between records-service and the screens. |
| 4 | 6 | Review the AWS settings on their own. |
| 5 | 7 | Alone. |

## AWS resources and cost

Only PR 6's script creates resources, and only when you run it with `DRY_RUN=0`: one user pool, one
app client, two groups, and one IAM user with an inline policy and an access key. The instance role does not change.
Merging it creates nothing.

Expected cost: **0 USD a month**. The Essentials plan (the default for a new pool) has a free tier of
10,000 monthly active users
([pricing](https://aws.amazon.com/cognito/pricing/), read 31.12.2026); this demo has a handful.
Authenticator-app MFA sends no SMS and no email, and users are created with messages suppressed.

## Known limit to recheck at activation

The services do not refetch the key set for an unknown key id, so after Cognito rotates a key a new
token can get 401 for up to 300 seconds (build plan, open item (f)).
