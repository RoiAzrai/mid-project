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
| M6 | `cp deploy/deploy.env.example deploy/deploy.env`, then fill in `EXPECTED_ACCOUNT_ID`, `COMPOSE_VERSION` and `COMPOSE_SHA256` | Never commit `deploy.env` (it's in `.gitignore`) |

The CLI identity is the existing IAM user `roi`, with access keys in the default profile. `deploy/iam/deployer-policy.json` is a least-privilege reference policy for that user (customer-managed policy `therabrief-deployer`). Attaching it is up to the course instructor; the scripts don't depend on it.

## Run order

| Order | Command | What it does | Cost |
|---|---|---|---|
| 0 | `deploy/00-preflight.sh` | Read-only: AWS CLI v2, session-manager-plugin, Docker, identity, region, default VPC | free |
| 1 | `deploy/10-network.sh <your IP>` | Security group `therabrief-web` (port 80 from your `/32`, outbound 443 only, no port 22) and Elastic IP `therabrief-eip` | 💰 EIP |
| 2 | `deploy/20-data.sh` | 3 DynamoDB tables, S3 bucket (encryption, public access block, TLS-only, CORS), secret `therabrief/dev/dev-jwt-secret` (created once, never printed) | 💰 secret; tables and bucket cost pennies |
| 4 | `deploy/40-iam.sh` | Instance role `therabrief-ec2`, inline policy `iam/instance-policy.json`, SSM core policy, instance profile | free |
| 4b | `deploy/45-github-oidc.sh` | GitHub OIDC provider (reused if the account already has one) and role `therabrief-github-deploy`: trust `iam/github-trust.json` (this repo's `main` only), inline policy `iam/github-deploy-policy.json` (SSM Run Command on the `therabrief` instance, nothing else). **Ask the instructor first** whether OIDC is allowed | free |
| 5 | `deploy/50-ec2.sh` | Instance `therabrief-app` (`t3.small`, 20 GB encrypted gp3, IMDSv2, `user-data.sh`), attaches the EIP. Never launches a second one | 💰 instance and disk |
| any time | `deploy/set-my-ip.sh [IP]` | Port 80 open to this IP only. No IP: detects yours and asks | free |
| any time | `deploy/ssm-deploy.sh <SHA>` | Deploys that SHA through SSM Run Command, then runs the deploy check. On failure the instance goes back to the last release that passed | free |
| last | `deploy/99-teardown.sh` | Deletes everything. **Dry run unless** `DRY_RUN=0` **and** `--yes <account-id>` | stops the costs |

## First deploy

1. Do the manual steps, then run `deploy/00-preflight.sh`.
2. Dry run steps 1-5 and read the output:
   ```bash
   DRY_RUN=1 deploy/10-network.sh <your IP>
   DRY_RUN=1 deploy/20-data.sh
   DRY_RUN=1 deploy/40-iam.sh
   DRY_RUN=1 deploy/45-github-oidc.sh
   DRY_RUN=1 deploy/50-ec2.sh
   ```
   In a dry run on an empty account, later steps can't see what earlier steps would have created. They use `*-DRYRUN` placeholder ids and only print those commands.
3. **After instructor approval**, run them for real in the same order, each with `DRY_RUN=0` (for example `DRY_RUN=0 deploy/10-network.sh <your IP>`). Wait about 15 seconds between `40-iam.sh` and `50-ec2.sh`, because a new instance profile takes a moment to reach EC2.
4. Wait until the instance is `Online` in SSM, then until first boot is done:
   ```bash
   aws ssm describe-instance-information --query 'InstanceInformationList[].[InstanceId,PingStatus]' --output text
   aws ssm start-session --target <instance-id>     # then: sudo cloud-init status --wait   (must say: done)
   ```
5. `DRY_RUN=0 deploy/ssm-deploy.sh <full SHA>`. The instance fetches that commit from GitHub (it must be on `DEPLOY_BRANCH` there, so push it first) and builds the images itself.
6. From home, open `http://<EIP>/login`.

`<instance-id>`:
```bash
aws ec2 describe-instances --filters Name=tag:Name,Values=therabrief-app Name=instance-state-name,Values=running \
  --query 'Reservations[].Instances[].InstanceId' --output text
```

## CD (M4.4)

On every push to `main` (and by hand), `.github/workflows/cd.yaml`:

1. **gate**: `deploy/cd-check.sh gate`. If the repository variable `CD_ENABLED` is not `true`, the run is skipped with a notice and stays green. If it is `true` but the secret or the region is missing, the run fails.
2. **ci**: the full `ci.yaml`, as a reusable workflow.
3. **deploy**: checks the commit is on `main`, assumes `therabrief-github-deploy` through OIDC (session `therabrief-cd`, which is what `deploy/deploy.ci.env` expects), writes `deploy.env` to `$RUNNER_TEMP`, then runs `deploy/ssm-deploy.sh <SHA>`: the instance fetches that commit from the public repository and builds the images itself (the workflow builds and pushes nothing). The run summary says: deployed, rolled back, or rollback failed.

The logs are public. The role ARN is a secret, the account ID is masked before anything runs, and `ssm-deploy.sh` masks the instance ID. Only the region is a plain variable.

### Rollback

- **Automatic, on the instance.** After a release passes the deploy check, `instance-deploy.sh` records its SHA in `/opt/therabrief/last-good-sha` and keeps its files (`/opt/therabrief/good/`, `/etc/therabrief/app.env.good`). If a new release fails (pull, start or deploy check), those files are restored, the old release is started and checked again, and the deploy still fails (`ROLLED BACK to <sha>`). If that fails too: `ROLLBACK FAILED`. The first deploy has nothing to roll back to. Data is never rolled back.
- **By hand.** GitHub → Actions → `cd` → Run workflow on `main`, with `sha` = the full SHA of an earlier commit on `main`. Tags already in ECR are reused (ECR keeps the newest 10 per repository; an older one is rebuilt). Local fallback: check out that SHA and run `deploy/ssm-deploy.sh <sha>`.
- Local images other than the current and the previous good SHA are removed after each successful deploy.

### Manual steps for CD

| # | MANUAL | When |
|---|---|---|
| G1 | `DRY_RUN=1 deploy/45-github-oidc.sh`, read it, then run it for real: `DRY_RUN=0 deploy/45-github-oidc.sh` | After instructor approval, after `40-iam.sh` |
| G2 | Repository → Settings → Secrets and variables → Actions → **secret** `AWS_DEPLOY_ROLE_ARN` = output of `aws iam get-role --role-name therabrief-github-deploy --query Role.Arn --output text` | After G1 |
| G3 | **Variable** `AWS_REGION` = `us-east-1` | Any time |
| G4 | **Branch protection on `main`:** require a pull request, require the check `ci / all checks passed`, block force-pushes and deletion, no bypass. The deploy role can run commands as root on the instance, so check this is really on | Before G5 |
| G5 | **Variable** `CD_ENABLED` = `true` | After the first manual deploy passed (so `last-good-sha` exists) |
| G6 | Settings → Actions → General: workflow permissions **read**; fork pull request workflows **require approval** | Any time |
| G7 | No GitHub environment: it would change the OIDC subject the role trusts. If you add one, the trust `sub` must become `repo:RoiAzrai/mid-project:environment:<name>` | — |
| G8 | Teardown day: set `CD_ENABLED` = `false` **before** running the teardown | Wed 16-12 |

## How settings reach the instance

- `/opt/therabrief/docker-compose.yml` and `/opt/therabrief/.env` (`ECR_REGISTRY`, `IMAGE_TAG`, `APP_ENV_FILE`; nothing secret).
- `/etc/therabrief/app.env` (root, mode 600): `deploy/app.env.ec2`, plus `FILES_BUCKET` (built from the instance's own account ID), plus `DEV_JWT_SECRET` (read from Secrets Manager on the instance).
- These files, and `instance-deploy.sh`, travel base64-encoded inside the SSM command, so the instance needs no repository access. SSM stores the command and its output, so neither holds a secret.

## Review day (15-12)

**Primary path: SSM port-forwarding.** It needs no inbound rule and works from any network:

```bash
aws ssm start-session --target <instance-id> \
  --document-name AWS-StartPortForwardingSession \
  --parameters portNumber=80,localPortNumber=8080
```

Then open `http://localhost:8080`. The bucket's CORS already allows this origin.

**Fallback:** `DRY_RUN=0 deploy/set-my-ip.sh` from the laptop on site. On a shared network (campus, café) everyone behind the same public IP can open the dev login and sign in as anyone. That's an accepted M4 limit with synthetic data, but prefer the port-forward there.

## Teardown

On **Wed 16-12**, the day after the review.

**First set the GitHub variable `CD_ENABLED` to `false` (MANUAL G8).** Otherwise every push to `main` fails with "no running instance".

```bash
deploy/99-teardown.sh                                  # dry run: lists what it found and what it would delete
DRY_RUN=0 deploy/99-teardown.sh --yes <account-id>     # deletes
```

It deletes, in this order: the instance (and waits), the EIP and the security group, the instance profile and the role, the GitHub deploy role, the GitHub OIDC provider (only if it is tagged `Project=therabrief`; one that another project created is left in place), the bucket after emptying every object version, the 3 tables, the secret (`--force-delete-without-recovery`, so the name is free again at once) and the transcription jobs named `therabrief-*`. Then it checks that no volume tagged `Project=therabrief` is left. The budget alarm is kept.

**Manual:** the script does not touch ECR (nothing here uses it). Check the ECR console in us-east-1 for repositories left from earlier runs.

## Monthly cost (us-east-1, on-demand, approximate)

| Resource | Running all month | Instance stopped |
|---|---|---|
| EC2 `t3.small` | ~$15.20 | $0 |
| EBS 20 GB gp3 | $1.60 | $1.60 |
| Public IPv4 / EIP ($0.005/h, attached or not) | $3.65 | $3.65 |
| Secrets Manager (1 secret) | $0.40 | $0.40 |
| ECR (~2 to 3 GB) | ~$0.30 | ~$0.30 |
| DynamoDB on-demand, S3, data transfer | < $0.50 | storage only, pennies |
| SSM | $0 | $0 |
| **Total** | **~$21 to $22** | **~$6** |

The plan runs it 24/7 until 15-12. Bedrock and Langfuse (M5) aren't included. After teardown the cost is $0.

## Tests

`bash deploy/tests/test_dry_run.sh` runs every script against a fake `aws` that only logs its arguments. AWS credentials and config are pointed at nothing, so no real AWS call is possible. It also runs `instance-deploy.sh` against a fake Docker in a temp folder (deploy check, rollback, old images), checks `cd-check.sh`, the GitHub IAM policies and `cd.yaml`. CI runs it on every pull request.
