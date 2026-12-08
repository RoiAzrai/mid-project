# Agent skills

Project skills live in `.claude/skills/` (hashes in `skills-lock.json`). All of them are **manual-only** (`disable-model-invocation: true`): the agent never loads them on its own, and their descriptions are not in the session. Run one by naming it, for example `/webapp-testing`.

| Skill | When we need it | How to invoke | Status |
| --- | --- | --- | --- |
| `agentic-actions-auditor` | Once, before `CD_ENABLED=true` and the first real deploy. Remove it afterwards. Target: `.github/workflows/cd.yaml` | `/agentic-actions-auditor .github/workflows/cd.yaml` | Installed (project) |
| `next-best-practices` | Steps 2b, 2c, 3 (Next screens) | — | **Not installed.** Upstream removed it as a skill; the content now ships as Next.js bundled docs. Alternative, needs approval: `npx @next/codemod@canary agents-md` |
| `webapp-testing` | M4.6 Playwright smoke test | `/webapp-testing` | Installed (project). Python Playwright; not a dependency of ours, so only use it with approval for a tool install |
| `web-design-guidelines` | End of step 3: accessibility check before the screens PR | `/web-design-guidelines services/frontend/src` | Installed (project) |
| `claude-api` | M5, only if useful for prompt design with Claude on Bedrock. Not required | — | **Not installed.** About 2.7 MB with probe scripts that read `ANTHROPIC_API_KEY` and call the API (costs money). A built-in `claude-api` skill already exists at user level |
| `mcp-builder` | Bonus MCP server, only if time remains after M5 | `/mcp-builder` | Installed (project). Its `evaluation.py` calls the Anthropic API: do not run it without approval |
| AWS Agent Toolkit (plugin) | M5 (Bedrock, Transcribe) or M8. Docs search only, no credentials | `/plugin install aws-core@claude-plugins-official` (source: `aws/agent-toolkit-for-aws`, README, "Claude Code") | **Not installed** |
| `frontend-design` | Screens (steps 2b, 2c, 3) | Plugin, model-invoked | Already installed (user level) |
| `superpowers` | Planning, TDD, debugging, verification | Plugin, model-invoked | Already installed (user level) |

## MCP servers

Project MCP servers are in `.mcp.json`. Each user approves them once with `/mcp`.

| Server | What it can do |
| --- | --- |
| `aws` | **Uses the local AWS credentials and can change resources**, including ones that cost money. Every call requires approval: `mcp__aws` is in `permissions.ask` in `.claude/settings.json` |
| `aws-knowledge` | AWS documentation only. No credentials |
| `github` | Read-only: repository, pull requests and Actions. The token comes from the `GITHUB_PAT` environment variable, never from a file in git |

The `mcp__aws` ask rule **does not cover AWS access through Bash** (the AWS CLI, boto3 scripts, `deploy/`). A Bash allow rule in anyone's own settings can run such a command without a prompt. The rule "nothing that costs money or changes AWS without approval" (`.claude/rules/repo.md`) applies to every path.

## Why the AWS Agent Toolkit waits

Each plugin bundles its own AWS MCP Server configuration. That server can call AWS APIs, and the `mcp__aws` ask rule does not match a plugin's server, so installing it would conflict with the rule above. Install it only at M5 or M8, only for documentation search, with no AWS credentials in the session.

## Notes

- `skills-lock.json` holds the upstream hashes. `npx skills list` shows each skill as "modified (differs from the lock)" because we added the `disable-model-invocation: true` line. That is expected. `npx skills install --force` or `update` would overwrite the file and drop the flag: re-add it afterwards.
- `agentic-actions-auditor` declares `allowed-tools: Read Grep Glob Bash`, which lets it run Bash without a prompt while it is active. Read-only use only; do not run it against remote repositories without approval.
- Unrelated user-level skills (docx, pptx, xlsx, pdf, google-workspace, cv-review, morning, computer-use, browsers, deep-research, import-memory) are blocked for this repo in `.claude/settings.json`.

Authors, upstream URLs, commits and licences of the installed skills: `docs/third-party-skills.md`.
