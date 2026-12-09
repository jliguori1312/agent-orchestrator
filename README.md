# agent-orchestrator

A repo-agnostic, **Paseo-native** toolkit for running coding agents across two
distinct tracks — **human-merged always, zero hardcoded repo names or models**.

See [ADR-0007](docs/adr/0007-adopt-paseo-two-track-toolkit.md) for the transition
from the earlier custom TypeScript daemon to Paseo + thin shell glue.

## Two Tracks

| Dimension | Track 1: Autonomous Backlog Runner | Track 2: Supervised Epic Orchestrator |
|---|---|---|
| **Work** | Inbox triage proposals + bounded `Todo` & `agent/eligible` Draft PRs (Tiers 0–3) | Human-planned multi-slice epics & cross-cutting features |
| **Trigger** | Systemd timers on an isolated LXC (zero-token bash pre-check → `paseo run`) | Human kickoff (`begin` + Batch Pre-Flight) |
| **GitHub Identity** | Two narrow GitHub Apps (`triage` read-only code + `worker` branch/PR write) | Supervised worktree session |
| **Protected Paths** | **Hard prohibition** (checked pre-push & optionally in CI) | **Sensitive, not forbidden** (dual review A → B + hardening dossier) |
| **Docs** | [`tracks/autonomous/`](tracks/autonomous/) | [`tracks/supervised/`](tracks/supervised/) |

## Repository Layout

```text
config/host.example.json             # Copy to gitignored config/host.json on the LXC
scripts/
  gh-app-token                       # Mints & caches 1h GitHub App installation tokens
  queue-triage                       # $0 pre-check for untriaged Inbox issues (skips fresh body hashes)
  queue-worker                       # $0 pre-check enforcing open-PR WIP cap + Todo/agent/eligible filter
  check-protected-paths              # Mechanical glob check against target repo's protected-paths.txt
  run-triage-tick                    # systemd entrypoint: queue-triage → paseo run → archive workspace
  run-worker-tick                    # systemd entrypoint: queue-worker → sync-worker-clone → paseo run → archive worktree
  sync-triage-clone                  # Refreshes read-only reference clone as a separate owner user
  sync-worker-clone                  # Seeds or fetches latest origin/<base> for the worker base clone
tracks/
  autonomous/triage-AGENTS.md        # Triage context file (rooted outside target clone)
  autonomous/worker-sop.md           # Unattended worker SOP (Lightweight mode, hard caps, abort-to-needs-human)
  supervised/epic-orchestration-sop.md
  supervised/epic-orchestration-prompts.md
templates/
  target-repo-agent.yml              # Copy into any target repo as .github/agent.yml
  ci-bot-protected-paths.yml         # Copy into any target repo to enforce protected paths on bot PRs in CI
deploy/systemd/                      # Templated systemd units (@<repo-slug>) + LXC runbook
docs/                                # Governance framework + ADR log (0001–0007)
test/                                # Vitest end-to-end tests for scripts/
```

## Quick Start (Onboarding Any Target Repo)

1. **In the target repo:**
   - Copy `templates/target-repo-agent.yml` → `.github/agent.yml` and fill in
     board enums, verify commands, and diff caps.
   - Maintain `scripts/agent/protected-paths.txt`.
   - *(Optional)* Copy `templates/ci-bot-protected-paths.yml` →
     `.github/workflows/agent-protected-paths.yml` and set repository variable
     `AGENT_WORKER_BOT_LOGIN` to your worker app's `<slug>[bot]`.
   - Ensure branch protection requires human review and Production environments
     have required human reviewers.
2. **Create two narrow GitHub Apps** (installed on selected repos only, never in
   a ruleset bypass list):
   - **Triage app:** `Issues: write`, `Contents: read`, `Metadata: read`,
     `Organization Projects: read`.
   - **Worker app:** `Contents: write`, `Pull requests: write`, `Issues: write`,
     `Metadata: read`, `Organization Projects: read` (never `Workflows`,
     `Actions: write`, or `Administration`).
3. **On the isolated LXC:**
   - Copy `config/host.example.json` → `config/host.json` (gitignored) and store
     app private keys in `/etc/agent-orchestrator/*.pem` (`root:root`, `0600`).
   - Follow [deploy/systemd/README.md](deploy/systemd/README.md) to install and
     dry-run `agent-repo-sync@<slug>`, `agent-triage@<slug>`, and
     `agent-worker@<slug>`.
4. **Register the LXC in Paseo** so both tracks share one UI:
   ```bash
   paseo --host localhost:6768 host add <lxc-vpn-ip>:6768 --label autonomous
   ```

## Local Verification

```bash
pnpm install --frozen-lockfile
pnpm typecheck && pnpm lint && pnpm test
```
