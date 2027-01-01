# Deploy (M4.3, M4.4): AWS setup scripts and CD

> **Do not run 10-50 before course instructor approval.** They create resources in the course AWS account, and some of them cost money from the moment they exist (marked 💰).

Plain AWS CLI scripts for one EC2 instance in **us-east-1** running Docker Compose, and a GitHub Actions CD workflow (`.github/workflows/cd.yaml`). Contracts: `docs/build-plan.md` ("M4.1 contracts"). Approved plans: `docs/m4.3-plan.md`, `docs/m4.4-plan.md`.

Every script:

- reads its settings from `deploy/deploy.env` (gitignored, see M6 below)
- stops unless `aws sts get-caller-identity` returns `EXPECTED_ACCOUNT_ID` **and** an ARN ending in `EXPECTED_USER_ARN_SUFFIX` (`:user/roi`), and the region is `us-east-1`. Root is always refused
- is safe to re-run: it finds existing resources by name or tag and doesn't create them again
- tags what it creates with `Project=therabrief` and `Name=<name>`
- is a **dry run unless `DRY_RUN=0`**: with `DRY_RUN` unset (or `=1`) changes are printed, not made. EC2 changes are also sent with `--dry-run`, which checks your permission and creates nothing. Read-only lookups still run. Every real run below says `DRY_RUN=0`.

## Manual steps (before any script)

| # | Step | Notes |
|---|---|---|
| M2 | **Budget alarm: ask the instructor first.** If allowed: AWS Budgets, monthly cost budget $25, email at 50% and 80% of actual and 100% of forecast | Console. Teardown leaves it in place |
| M5 | Install `session-manager-plugin` in WSL | Needed for SSM sessions and port-forwarding. [Install guide](https://docs.aws.amazon.com/systems-manager/latest/userguide/install-plugin-debian-and-ubuntu.html) |
| M6 | `cp deploy/deploy.env.example deploy/deploy.env`, then fill in `EXPECTED_ACCOUNT_ID`, `COMPOSE_VERSION`, `COMPOSE_SHA256`, `BUILDX_VERSION`, `BUILDX_SHA256` and the Bedrock model IDs ([Bedrock](#bedrock-console-step)) | Never commit `deploy.env` (it's in `.gitignore`) |

The CLI identity is the existing IAM user `roi`, with access keys in the default profile. `deploy/iam/deployer-policy.json` is a least-privilege reference policy for that user (customer-managed policy `therabrief-deployer`). Attaching it is up to the course instructor; the scripts don't depend on it.

## Run order

| Order | Command | What it does | Cost |
|---|---|---|---|
| 0 | `deploy/00-preflight.sh` | Read-only: AWS CLI v2, session-manager-plugin, Docker, identity, region, default VPC | free |
| 1 | `deploy/10-network.sh <your IP>` | Security group `therabrief-web` (port 443 from your `/32`; port 80 from anywhere as its own rule `acme-http-open`, for the certificate and the redirect; outbound 443 only; no port 22) and Elastic IP `therabrief-eip` | 💰 EIP |
| 2 | `deploy/20-data.sh` | 3 DynamoDB tables and the notes index `processing-index` (added to an existing table if missing), S3 bucket (encryption, public access block, TLS-only, CORS), secret `therabrief/dev/dev-jwt-secret` (created once, never printed) | 💰 secret; tables and bucket cost pennies |
| 2b | `deploy/25-app-secret.sh` | Secret `therabrief/dev/app-secrets`: the two Langfuse keys, typed at hidden prompts, and a new random service secret. Needed before a deploy. **Only after the instructor approves it** | 💰 secret |
| 2c | `deploy/26-db-secret.sh` | Secret `therabrief/dev/db-secrets`: `AI_DB_PASSWORD`, `POSTGRES_PASSWORD`, `RAG_HASH_KEY`, random, never printed. Created once: it stops if the secret exists, and never reads one. Needed only before a deploy with `RAG_STORE=postgres` (decision 57). **Only after the instructor approves it** | 💰 secret |
| 4 | `deploy/40-iam.sh` | Instance role `therabrief-ec2`, inline policy `iam/instance-policy.json`, SSM core policy, instance profile. Needs the two Bedrock model IDs in `deploy.env` | free |
| 4b | `deploy/45-github-oidc.sh` | GitHub OIDC provider (reused if the account already has one) and role `therabrief-github-deploy`: trust `iam/github-trust.json` (this repo's `main` only), inline policy `iam/github-deploy-policy.json` (SSM Run Command on the `therabrief` instance, nothing else). **Ask the instructor first** whether OIDC is allowed | free |
| 5 | `deploy/50-ec2.sh` | Instance `RoiAzrai-TheraBrief` (`INSTANCE_TYPE`, default `t3.large`; `VOLUME_GB`, default 30 GB encrypted gp3; IMDSv2; `user-data.sh`), attaches the EIP. Never launches a second one | 💰 instance and disk |
| 6 | `deploy/60-cognito-pool.sh`, `deploy/61-cognito-iam.sh` | The Cognito user pool, and the IAM user and key of records-service. See [Cognito](#cognito) | free |
| any time | `deploy/set-my-ip.sh [IP]` | Port 443 (https) open to this IP only; the open port-80 rule is not touched. No IP: detects yours and asks | free |
| any time | `deploy/ssm-deploy.sh <SHA>` | Deploys that SHA through SSM Run Command, then runs the deploy check. On failure the instance goes back to the last release that passed | free |
| last | `deploy/99-teardown.sh` | Deletes everything. **Dry run unless** `DRY_RUN=0` **and** `--yes <account-id>` | stops the costs |

## First deploy: Tuesday 08-12

Only after the instructor approves. Run from the repo root.

1. **Push first.** The instance builds from GitHub, so the commit to deploy must be on `feat/m4b-ui` there, with CI green on its pull request.
2. **Check your `deploy/deploy.env`** against the example (an older copy lacks the new keys): `INSTANCE_TYPE=t3.large`, `DEPLOY_BRANCH=feat/m4b-ui`, `BEDROCK_CHAT_MODEL_ID`, `BEDROCK_EMBEDDING_MODEL_ID` (and `BEDROCK_PROFILE_REGIONS` for a `us.` profile).
3. **Bedrock:** do the [console step](#bedrock-console-step).
4. `deploy/00-preflight.sh`, then dry run and read the output:
   ```bash
   deploy/10-network.sh <your IP>
   deploy/20-data.sh
   deploy/40-iam.sh
   deploy/50-ec2.sh
   ```
   In a dry run on an empty account, later steps can't see what earlier steps would have created. They use `*-DRYRUN` placeholder ids and only print those commands.
5. Run the same four for real, in that order, each with `DRY_RUN=0`. Wait about 15 seconds between `40-iam.sh` and `50-ec2.sh`, because a new instance profile takes a moment to reach EC2. Skip `45-github-oidc.sh` for now: CD deploys `main` only.
6. Wait until the instance is `Online` in SSM, then until first boot is done:
   ```bash
   aws ssm describe-instance-information --query 'InstanceInformationList[].[InstanceId,PingStatus]' --output text
   aws ssm start-session --target <instance-id>     # then: sudo cloud-init status --wait   (must say: done)
   ```
7. `DRY_RUN=0 deploy/ssm-deploy.sh <full SHA>`. The instance fetches that commit and builds the images itself. A new `t3` instance starts with no CPU credits (`standard` mode), so the first build is slow. If SSM times out, raise `SSM_DEPLOY_TIMEOUT_SECONDS` and run it again.
8. **Create the therapist login.** First, in the console: Systems Manager → Session Manager → Preferences, check that CloudWatch and S3 session logging are **off**, or the password is recorded. Then:
   ```bash
   aws ssm start-session --target <instance-id>
   cd /opt/therabrief && sudo docker compose exec frontend npm run --silent create-therapist
   ```
   The password is shown once, in that session. Run it once: it refuses if the login exists. Never run it through Run Command (it refuses without a terminal).
9. **Create the demo data**, in the same session:
   ```bash
   sudo docker compose exec frontend npm run --silent seed-demo
   ```
   It adds 3 synthetic patients, their notes, 6 slots on the next 3 working days and a login for each patient. Write the passwords down, then close the session. Running it again duplicates nothing: existing logins keep their password (it is not shown again), and slots are added only when there is no future slot. A lost password cannot be recovered: `sudo docker compose exec frontend rm /data/users/dev-users.json` removes **all** logins, then repeat steps 8 and 9.
10. Open `https://therabrief.oz-ai.click/login` from your IP ([HTTPS](#https) first). `http://<EIP>` and `http://therabrief.oz-ai.click` only redirect there.

The logins live on the `users` volume: they survive a deploy and a rollback, and are deleted with the instance.

## Fill the demo therapist around today

After `seed-demo` (step 9), and again whenever the calendar has run empty. On the instance, in an SSM session, with the app running and a release that holds `seed_demo_data.py`:

```bash
cd /opt/therabrief
sudo docker compose exec records /app/.venv/bin/python seed_demo_data.py            # dry run: reads only, shows what it would add
sudo docker compose exec records /app/.venv/bin/python seed_demo_data.py --apply    # keep the ids it prints
```

For `therapist-demo` and the five patients of `seed-demo`, Sunday to Thursday, Israel time:

- today and the next 13 days: every hour from 08:00 to 16:00 is published and booked, except one free slot a day;
- the 14 days before today: up to 4 meetings a day, about 80% of them with an approved Hebrew summary and homework, not published to the patient. No drafts: a draft exists only for a recording, with both consents.

It only adds: an existing slot or note is never changed (a free published slot may be booked), and running it again, also after an error, adds only what is missing. Two limits of a later run: at most 4 meetings a day get a summary, though each day filled ahead has 8, and there are 10 summary texts per patient. So a second fill two weeks later leaves most past meetings without a summary; the output gives the number. A seeded summary that was deleted in the app can come back on the next run. It creates no patient, login, recording or consent, and calls no model. The summaries get their vectors when a brief is next created for that patient (a few embedding calls); a brief saved earlier stays as it was until then.

**Undo.** There is no undo command. In the app: a summary can be deleted, and a future appointment cancelled. A past meeting cannot be removed there. To remove everything, `deploy/wipe-demo-data.sh` from your computer deletes **all** the demo data, not only what this script added; then repeat step 9 (with `-- --start-date <a coming Sunday>`: it refuses a start in the past). That makes new patients with new logins; the old patient logins and the vectors in Postgres stay behind, unused.

## Session recordings (M7) on a running setup

From the repo root on your computer, each first as a dry run and then with `DRY_RUN=0`:

1. `deploy/20-data.sh` adds `processing-index` to the notes table.
2. `deploy/25-app-secret.sh` creates the app secret. Run it in your own terminal: it asks for the Langfuse public and secret key. Running it again replaces the value, including the service secret, so deploy again afterwards.
3. `deploy/40-iam.sh` allows the index query, deleting recordings, transcripts and PDF files, deleting notes from the notes table, and reading the new secret. `BEDROCK_CHAT_MODEL_ID` in `deploy.env` must be the one in `app.env.ec2`.
4. `deploy/ssm-deploy.sh <SHA>`. Without the secret, or with a key missing from it, the deploy stops and changes nothing.

On the EC2 demo `LANGFUSE_LOG_CONTENT` is on: transcript and summary text go to Langfuse Cloud. **Synthetic data only.**

## Pre-session brief (M5) on a running setup

No new resource, secret or script. From the repo root on your computer:

1. Check that `BEDROCK_EMBEDDING_MODEL_ID` in `deploy.env` is `amazon.titan-embed-text-v2:0`, the one in `app.env.ec2`.
2. **Bedrock:** do step 4 of the [console step](#bedrock-console-step) for that model.
3. `deploy/40-iam.sh` (dry run). A `differs from` warning means step 1 is not done. The role already allows the embedding model that was in `deploy.env` at its last real run: if you changed it since, run it again with `DRY_RUN=0`.
4. `deploy/ssm-deploy.sh <SHA>`. The deploy check does not create a brief: create one in the app.

The similarity threshold is `RAG_MIN_SIMILARITY` (default 0.30). To change it on the instance, add the line to `app.env.ec2` and deploy that commit.

## Bedrock console step

Needed before `40-iam.sh`. In the console, region **us-east-1**, with a user allowed to use Bedrock:

1. Amazon Bedrock → Model catalog → open the chat model. There is no "Model access" page any more, but an Anthropic model asks for use case details once per account. Ask the instructor before submitting.
2. Try the model once in the playground with a made-up sentence (this costs a little). For a third-party model the first use may subscribe the account through AWS Marketplace, which the instance role is not allowed to do.
3. Copy the model ID into `BEDROCK_CHAT_MODEL_ID`. If the model is only offered through cross-Region inference, copy the `us.` inference profile ID instead, and its destination regions into `BEDROCK_PROFILE_REGIONS`. `global.` profiles are not supported.
4. Do the same for the embedding model (`BEDROCK_EMBEDDING_MODEL_ID`).

The course account may block some regions, which also blocks a `us.` profile that routes there. The chat model writes the session summaries (M7) and the pre-session brief (M5). The embedding model is used by the brief's search.

`<instance-id>`:
```bash
aws ec2 describe-instances --filters Name=tag:Name,Values=RoiAzrai-TheraBrief Name=instance-state-name,Values=running \
  --query 'Reservations[].Instances[].InstanceId' --output text
```

## CD (M4.4)

On every push to `main` (and by hand), `.github/workflows/cd.yaml`:

1. **gate**: `deploy/cd-check.sh gate`. If the repository variable `CD_ENABLED` is not `true`, the run is skipped with a notice and stays green. If it is `true` but the secret or the region is missing, the run fails.
2. **ci**: the full `ci.yaml`, as a reusable workflow.
3. **deploy**: checks the commit is on `main`, assumes `therabrief-github-deploy` through OIDC (session `therabrief-cd`, which is what `deploy/deploy.ci.env` expects), writes `deploy.env` to `$RUNNER_TEMP`, then runs `deploy/ssm-deploy.sh <SHA>`: the instance fetches that commit from the public repository and builds the images itself (the workflow builds and pushes nothing). The run summary says: deployed, rolled back, or rollback failed.

The logs are public. The role ARN is a secret, the account ID is masked before anything runs, and `ssm-deploy.sh` masks the instance ID. Only the region is a plain variable.

### Rollback

- **Automatic, on the instance.** After a release passes the deploy check, `instance-deploy.sh` records its SHA in `/opt/therabrief/last-good-sha` and keeps its files (`/opt/therabrief/good/`, `/etc/therabrief/app.env.good`). If a new release fails (build, start or deploy check), those files are restored, the old release is started and checked again, and the deploy still fails (`ROLLED BACK to <sha>`). If that fails too: `ROLLBACK FAILED`. The first deploy has nothing to roll back to. Data is never rolled back.
- **By hand.** GitHub → Actions → `cd` → Run workflow on `main`, with `sha` = the full SHA of an earlier commit on `main`. The instance reuses that commit's images if they are still on its disk, and builds them otherwise. Local fallback: check out that SHA and run `deploy/ssm-deploy.sh <sha>`.
- Local images other than the current and the previous good SHA are removed after each successful deploy.

### Manual steps for CD

> **Why the trust `sub` has numbers in it.** GitHub's immutable subject claims put the numeric owner and repo IDs into `sub` (`repo:<owner>@<owner-id>/<repo>@<repo-id>:...`), so a renamed, deleted-and-recreated or transferred repo can't inherit the role. To see the real `sub` after a denied login, open the CloudTrail event `AssumeRoleWithWebIdentity` (`userIdentity.userName`, or `requestParameters`/error message) and copy it exactly.

| # | MANUAL | When |
|---|---|---|
| G1 | `DRY_RUN=1 deploy/45-github-oidc.sh`, read it, then run it for real: `DRY_RUN=0 deploy/45-github-oidc.sh` | After instructor approval, after `40-iam.sh` |
| G2 | Repository → Settings → Secrets and variables → Actions → **secret** `AWS_DEPLOY_ROLE_ARN` = output of `aws iam get-role --role-name therabrief-github-deploy --query Role.Arn --output text` | After G1 |
| G3 | **Variable** `AWS_REGION` = `us-east-1` | Any time |
| G4 | **Branch protection on `main`:** require a pull request, require the check `ci / all checks passed`, block force-pushes and deletion, no bypass. The deploy role can run commands as root on the instance, so check this is really on | Before G5 |
| G5 | **Variable** `CD_ENABLED` = `true` | After the first manual deploy passed (so `last-good-sha` exists) |
| G6 | Settings → Actions → General: workflow permissions **read**; fork pull request workflows **require approval** | Any time |
| G7 | No GitHub environment: it would change the OIDC subject the role trusts. If you add one, the trust `sub` must become `repo:RoiAzrai@117102958/mid-project@1478361317:environment:<name>` | — |
| G8 | Teardown day: set `CD_ENABLED` = `false` **before** running the teardown | Wed 16-12 |

## How settings reach the instance

- `/opt/therabrief/docker-compose.yml` and `/opt/therabrief/.env` (`IMAGE_TAG`, `APP_ENV_FILE`; nothing secret).
- `/etc/therabrief/app.env` (root, mode 600): `deploy/app.env.ec2`, plus `FILES_BUCKET` (built from the instance's own account ID), plus `DEV_JWT_SECRET`, `SUMMARY_SERVICE_SECRET` and the two Langfuse keys (read from the two secrets on the instance). Every container on the instance gets this file.
- Only `instance-deploy.sh` travels base64-encoded inside the SSM command. The instance fetches everything else from the public repository at the deployed commit. SSM stores the command and its output, so neither holds a secret.

## HTTPS

The site is `https://therabrief.oz-ai.click`. The `proxy` container (Caddy, `deploy/caddy/`) is the only published service. It gets a Let's Encrypt certificate by itself (HTTP-01 over port 80) and renews it. The domain and the Let's Encrypt directory are `SITE_DOMAIN` and `ACME_CA` in `deploy/app.env.ec2`. The certificate lives on the volumes `caddy_data` and `caddy_config`, so a deploy or a rollback does not ask for a new one.

`ACME_CA` is the Let's Encrypt production directory. **A staging certificate shows a browser warning ("not private"); it is only for checking the process, not for use.** To try the process without touching the production rate limits, set `ACME_CA=https://acme-staging-v02.api.letsencrypt.org/directory` in `deploy/app.env.ec2` for the experiment, and set it back afterwards.

Recommended order (each script first as a dry run, then with `DRY_RUN=0`):

0. **Before anything else (already done):** the model settings in `deploy.env`, and `DRY_RUN=0 deploy/40-iam.sh`, so the instance role may call the chat model.
1. **CORS, before the merge.** `DRY_RUN=0 deploy/20-data.sh` adds `https://therabrief.oz-ai.click` to the bucket's CORS origins. It is additive: the old origins stay.
2. **Merge.** CD deploys the commit with the proxy. **For a few minutes the site is unreachable for the owner. This is expected and deliberate:** the frontend is no longer published on port 80, and 443 is not open yet. Opening port 80 to the world before the deploy would expose the old frontend and its dev login over plain HTTP.
3. **Security group.** `DRY_RUN=0 deploy/10-network.sh <your IP>`: 443 from your `/32`, port 80 from anywhere as the rule `acme-http-open`, the old port-80 owner rule removed. Later, from a new place: `DRY_RUN=0 deploy/set-my-ip.sh`.
4. **Restart the proxy** so Caddy asks for the certificate at once instead of waiting for its back-off. In an SSM session on the instance:
   ```bash
   cd /opt/therabrief && sudo docker compose restart proxy
   ```
5. **Staging check (optional, done once for this site).** With `ACME_CA` set to the staging directory: `curl -I http://therabrief.oz-ai.click` answers a redirect to https. In a browser, `https://therabrief.oz-ai.click` shows the warning; the certificate issuer says "(STAGING)". `sudo docker compose logs proxy` shows "certificate obtained successfully".
6. **Production (the default).** `ACME_CA=https://acme-v02.api.letsencrypt.org/directory` in `deploy/app.env.ec2`. After a merge (CD deploys) restart the proxy as in step 4. Caddy keeps the staging files on the volume under another CA directory and asks the production CA for a new certificate. Check that the browser shows no warning and the issuer is Let's Encrypt.

If issuance fails (port 80 closed, DNS wrong), Caddy retries with a back-off; fix the cause and restart the proxy once. Let's Encrypt limits repeated failures (5 failed validations per hour per name), so check DNS and the security group before step 4 and do not loop restarts.

**Rollback. Never roll back past the proxy commit while the open port-80 rule (`acme-http-open`) exists.** Going back to an earlier release (one without the proxy) restores its compose file, which publishes the frontend on port 80 again; that port is now open to everyone and the frontend would be reachable over plain HTTP from anywhere with the dev login. To avoid it, roll back only to a commit that has the proxy, or close the open port-80 rule first (`aws ec2 revoke-security-group-ingress`, the rule described `acme-http-open`).

## Cognito

Plan and decisions: `docs/cognito-plan.md` (PR 6 and PR 7). The site signs in with Cognito since PR 7 (`AUTH_MODE` in `app.env.ec2`). Every script is a dry run unless `DRY_RUN=0`, and prints no password, key or account id.

| Script | What it does |
|---|---|
| `60-cognito-pool.sh` | The pool `therabrief-users` with the settings in `cognito/*.json`: creates it, turns MFA on, reads it back, and only then makes the app client and the groups. Prints `AUTH_ISSUER` and `AUTH_AUDIENCE` for PR 7 |
| `61-cognito-iam.sh` | The IAM user `therabrief-records-cognito`, its one policy and its one access key, in a file on your computer |
| `cognito-server-key.sh` | **On the server:** puts that key into a root-only file, at hidden prompts |
| `cognito-create-therapist.sh <id> <name>` | A therapist's login. The id can never be changed later |
| `cognito-reset-therapist.sh <id>` | Forgotten password or lost phone |
| `cognito-check.sh` | Reads everything back and fails on any difference, MFA that is not `ON` first of all |
| `cognito-teardown.sh` | Deletes the key, the IAM user and the pool, with every login in it |

**Permissions.** `iam/deployer-cognito-policy.json` is the reference policy for the user who runs these, next to `deployer-policy.json`.

### Set up (before PR 7)

Run each one first as a dry run and read it. PR 6 must be merged and deployed, so that the server has `cognito-server-key.sh`.

1. `DRY_RUN=0 deploy/60-cognito-pool.sh`. If it stops half way, run it again. Keep the two lines it prints at the end.
2. Systems Manager → Session Manager → Preferences: CloudWatch and S3 logging **off**. The next script checks this.
3. `DRY_RUN=0 deploy/61-cognito-iam.sh`. The key is in `~/therabrief-cognito-key.txt`: the id, then the secret. `KEY_FILE` changes the place.
4. Put it on the server, then delete your copy:
   ```bash
   aws ssm start-session --target <instance-id>
   sudo DRY_RUN=0 bash /opt/therabrief/src/deploy/cognito-server-key.sh   # paste each line; nothing is shown
   exit
   shred -u ~/therabrief-cognito-key.txt                                  # on your computer
   ```
5. `DRY_RUN=0 deploy/cognito-create-therapist.sh therapist-demo "<display name>"`. Use today's id, or the therapist's data is not found. You type a temporary password; it lasts 7 days, so do this in the week of the switch.
6. `deploy/cognito-check.sh`. Run it again right before the merge of PR 7, on that branch.

### Back to the dev login

A failed deploy check goes back by itself, but it cannot see that signing in fails. Then, with the server on:

1. GitHub → Actions → `cd` → Run workflow on `main`, with `sha` = `b62a3a9c3e0f1a9a9f2ce1127d5855f425a21d27` (the last release with the dev login).
2. Sign in with the dev login. The old users file is still on the `users` volume.
3. Revert the commit of PR 7 on `main`. Until then the next merge switches Cognito on again.

Keep the user pool and the key file: a dev release uses neither. A therapist who only lost a password or a phone needs `cognito-reset-therapist.sh`, not this.

### After the switch

- **Existing patients:** sign in as the therapist, open each patient and create the login with the button there. Until then the patient cannot sign in.
- **Demo data:** `seed-demo` and `seed_demo_data.py` do not work in Cognito mode: add patients and appointments in the app. `wipe-demo-data.sh` also deletes the patients' logins; the therapist's stays. In dev mode it does not touch Cognito, so after a rollback to the dev login the patients' Cognito logins stay.
- **A lost or leaked key:** `REPLACE_KEY=1 DRY_RUN=0 deploy/61-cognito-iam.sh`, then step 4, then deploy again.
- **A new server address:** the key works from the Elastic IP only. Run `61-cognito-iam.sh` again after the address changes.

### Try it on a throwaway pool

The same scripts, with a pool and an IAM user of their own. The name must be `therabrief-users-test-` and up to 20 small letters and digits:

```bash
export COGNITO_POOL_NAME=therabrief-users-test-a1
deploy/60-cognito-pool.sh                                        # and the others, each with DRY_RUN=0 for real
DRY_RUN=0 deploy/cognito-teardown.sh --yes "$COGNITO_POOL_NAME"
unset COGNITO_POOL_NAME
```

## Review day (15-12)

**SSM port-forwarding is not a way in any more.** It needs no inbound rule, but port 80 is now only the redirect to https (shown only to explain why):

```bash
aws ssm start-session --target <instance-id> \
  --document-name AWS-StartPortForwardingSession \
  --parameters portNumber=80,localPortNumber=8080
```

Then open `http://localhost:8080`: since the proxy (decision 44) it only answers with a redirect to the https address, so this path no longer opens the app. The way in is below.

**Way in on review day:** `DRY_RUN=0 deploy/set-my-ip.sh` from the laptop on site, then `https://therabrief.oz-ai.click`. On a shared network (campus, café) everyone behind the same public IP can open the login screen; signing in needs a password and an authenticator code.

## Teardown

On **Wed 16-12**, the day after the review.

**First set the GitHub variable `CD_ENABLED` to `false` (MANUAL G8).** Otherwise every push to `main` fails with "no running instance".

```bash
deploy/99-teardown.sh                                  # dry run: lists what it found and what it would delete
DRY_RUN=0 deploy/99-teardown.sh --yes <account-id>     # deletes
```

It deletes, in this order: the instance (and waits), the EIP and the security group, the instance profile and the role, the GitHub deploy role, the GitHub OIDC provider (only if it is tagged `Project=therabrief`; one that another project created is left in place), the bucket after emptying every object version, the 3 tables, the 2 secrets (`--force-delete-without-recovery`, so the names are free again at once) and the transcription jobs named `therabrief-*`. It does not delete the Cognito setup: that is `cognito-teardown.sh` ([Cognito](#cognito)). Then it checks that no volume tagged `Project=therabrief` is left. The budget alarm is kept.

**Manual:** the script does not touch ECR (nothing here uses it). Check the ECR console in us-east-1 for repositories left from earlier runs.

## Cost (estimate)

**Estimate only:** us-east-1 on-demand list prices from memory, not checked against the AWS price pages or a bill.

| Resource | 08-12 to 16-12 (about 8 days) | Per month, running | Per month, instance stopped |
|---|---|---|---|
| EC2 `t3.large` (~$0.083/h) | ~$16 | ~$61 | $0 |
| EBS 30 GB gp3 | ~$0.65 | ~$2.40 | ~$2.40 |
| Public IPv4 / EIP ($0.005/h, attached or not) | ~$1 | ~$3.65 | ~$3.65 |
| Secrets Manager (2 secrets) | ~$0.20 | $0.80 | $0.80 |
| DynamoDB on-demand, S3, data transfer | < $0.50 | < $0.50 | pennies |
| **Total** | **~$18** | **~$68** | **~$7** |

Not included: Bedrock (per token), Transcribe (per audio minute) and Langfuse. After teardown the cost is $0.

## Tests

`bash deploy/tests/test_dry_run.sh` runs every script against a fake `aws` that only logs its arguments. AWS credentials and config are pointed at nothing, so no real AWS call is possible. It also runs `instance-deploy.sh` against a fake Docker in a temp folder (deploy check, rollback, old images), checks `cd-check.sh`, the GitHub IAM policies and `cd.yaml`. `test_cognito.sh` does the same for the Cognito scripts, with a made-up pool and IAM user, and `test_wipe_demo_data.sh` for the wipe. CI runs all three on every pull request.
