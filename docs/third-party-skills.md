# Third-party skills

The skills in `.claude/skills/` are third-party material. Each one stays under its own licence, not the licence of this repository. Upstream hashes are in `skills-lock.json`; how and when we use them is in `docs/agent-skills.md`.

| Skill | Author | Upstream (at commit) | Commit | Licence | Our modification |
| --- | --- | --- | --- | --- | --- |
| `webapp-testing` | Anthropic | [anthropics/skills](https://github.com/anthropics/skills/tree/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/webapp-testing) | `c82f95b` | Apache-2.0, [`LICENSE.txt`](../.claude/skills/webapp-testing/LICENSE.txt) in the skill folder | Added `disable-model-invocation: true` to the SKILL.md frontmatter |
| `mcp-builder` | Anthropic | [anthropics/skills](https://github.com/anthropics/skills/tree/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/mcp-builder) | `c82f95b` | Apache-2.0, [`LICENSE.txt`](../.claude/skills/mcp-builder/LICENSE.txt) in the skill folder | Added `disable-model-invocation: true` to the SKILL.md frontmatter |
| `web-design-guidelines` | Vercel | [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills/tree/5a37a6329fbad3666c3207392a6a7c0110e92efb/skills/web-design-guidelines) | `5a37a63` | MIT per the upstream README (`## License`); upstream has no LICENSE file and no copyright holder or year | Added `disable-model-invocation: true` to the SKILL.md frontmatter |
| `agentic-actions-auditor` | Trail of Bits | [trailofbits/skills](https://github.com/trailofbits/skills/tree/149d7b21f4067765b82e67029730b42d228ef4b4/plugins/agentic-actions-auditor) | `149d7b2` | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), [`LICENSE.txt`](../.claude/skills/agentic-actions-auditor/LICENSE.txt) and [`ATTRIBUTION.md`](../.claude/skills/agentic-actions-auditor/ATTRIBUTION.md) in the skill folder | Added `disable-model-invocation: true` to the SKILL.md frontmatter |
