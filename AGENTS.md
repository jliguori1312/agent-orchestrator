# AGENTS.md — agent-orchestrator

Context for agents working on this repository. This repo is the **reusable,
repo-agnostic orchestration toolkit** (scripts, SOPs, role prompts, templates,
and systemd deploy units); target-repo policy lives in each target repo's
`.github/agent.yml` and `scripts/agent/protected-paths.txt`.

## Architecture (ADR-0007)

Paseo is the runtime (workspaces, worktrees, providers, live model switching,
PR subscriptions, multi-host UI). This repo provides:

- **Track 1 — Autonomous Backlog Runner** (`tracks/autonomous/`, `scripts/`,
  `deploy/systemd/`): scheduled triage proposals + bounded `Todo` &
  `agent/eligible` Draft PRs on an isolated LXC using two narrow GitHub Apps
  (`triage` and `worker`). Protected paths are a **hard prohibition**.
- **Track 2 — Supervised Epic Orchestrator** (`tracks/supervised/`): human-led
  multi-slice epics with dynamic model discovery, session reuse within roles,
  and dual adversarial review on sensitive paths.

## Hard Conventions

- **Repo- and model-agnostic:** Never hardcode target repository names, org
  slugs, GitHub App names/IDs, or model/provider IDs in `scripts/`, `tracks/`,
  or `templates/`. All instance bindings live in gitignored `config/host.json`
  or the target repo's `.github/agent.yml`.
- **Zero runtime npm dependencies in `scripts/`:** All operational scripts use
  standard host tooling (`bash`, `jq`, `gh`, `git`, `openssl`, `curl`, `node`,
  `paseo`) with `set -euo pipefail`.
- **No secrets in git:** Private keys live in `/etc/agent-orchestrator/` loaded
  via systemd `LoadCredential=`. Tests generate ephemeral RSA keys in temp dirs
  at runtime (gitleaks runs in CI).
- **TypeScript tests:** Node 24, Vitest, strict TS, no semicolons, descriptive
  identifiers (`id-length >= 2`).

## Commands

```bash
pnpm typecheck   # tsc --noEmit
pnpm lint        # bash -n on all scripts + eslint
pnpm test        # vitest run (executes real bash scripts against fixtures)
```

## Related Docs

- [Governance framework](docs/agent-assisted-development-pipeline.md)
- [ADR log](docs/adr/) — see [ADR-0007](docs/adr/0007-adopt-paseo-two-track-toolkit.md)
- [LXC systemd runbook](deploy/systemd/README.md)
