# ADR-0007: Adopt Paseo as the runtime and split into two orchestration tracks

- **Status:** Accepted
- **Date:** 2026-12-09
- **Deciders:** Repository owner
- **Supersedes:** ADR-0001 (custom TS supervisor), ADR-0002 (D2–D6 custom runtime mechanics)

## Context

`agent-orchestrator` originally set out to build a custom TypeScript daemon
driving `pi --print` sessions, managing git worktrees, parsing labels, and
enforcing per-stage state machines.

In practice, two things happened:

1. **Paseo already solves the hard runtime layer** — multi-host daemon control,
   worktree lifecycle, provider/model discovery and live switching, agent
   supervision, PR event subscriptions (`subscribe_change_request`), and a
   unified UI across local and remote hosts. Maintaining a parallel TypeScript
   agent supervisor duplicates Paseo's core job.
2. **A full-epic trial (`pottery-studio-system` #795) revealed two distinct
   operating regimes** with conflicting rules:
   - **Track 1 — Autonomous backlog runner:** Unsupervised scheduled runs on an
     isolated LXC for inbox triage and bounded `Todo` + `agent/eligible` issues
     (Tiers 0–3). Protected paths are a **hard prohibition**, scope caps are
     strict, and zero cloud/deploy credentials exist on the host.
   - **Track 2 — Supervised epic orchestrator:** Human-led multi-slice feature
     delivery using worktree-scoped write access, batch pre-flight contract
     locks, dynamic model selection, session reuse within roles, and dual
     adversarial review on sensitive paths (where protected paths are
     *sensitive*, not forbidden).

## Decision

We will replace the custom TypeScript daemon in `agent-orchestrator` with a
**repo-agnostic, Paseo-native toolkit** supporting both tracks:

1. **Zero custom agent runtime:** Paseo manages agents, worktrees, providers,
   and UI across both the dev host (Track 2) and the isolated autonomous LXC
   (Track 1, registered via `paseo host add`).
2. **Thin deterministic shell glue (`scripts/`):** Cheap zero-token queue
   pre-checks (`queue-triage`, `queue-worker`), GitHub App JWT/token minting
   (`gh-app-token`), mechanical protected-path enforcement
   (`check-protected-paths`), and systemd tick wrappers (`run-triage-tick`,
   `run-worker-tick`) that only invoke `paseo run` when real work is queued.
3. **Two separate GitHub Apps for Track 1 (airlock against prompt injection):**
   - A read-only-code **triage app** (`Issues: write`, `Contents: read`,
     `Org Projects: read`) handles untrusted `Inbox` issues with proposals only.
   - A scoped **worker app** (`Contents: write`, `Pull requests: write`,
     `Issues: write`, `Org Projects: read`; never `Workflows`, `Actions: write`,
     or `Administration`) handles only human-vetted `Todo` + `agent/eligible`
     issues and opens Draft PRs.
4. **Repo- and model-agnostic configuration:** All repository names, GitHub App
   IDs, board metadata, and Paseo provider/model choices live in host-local
   gitignored `config/host.json` and each target repo's `.github/agent.yml` —
   never hardcoded in scripts or prompts.
5. **Preserve ADR-0003 and ADR-0004:** GitHub App identity (no PAT/user token,
   no ruleset bypass) and hardened systemd system units with `LoadCredential=`
   remain in force.

## Consequences

### Positive

- Eliminates thousands of lines of custom supervisor code in favor of ~350 lines
  of auditable, unit-tested shell scripts and reusable context docs.
- One repository holds the canonical SOPs, prompts, scripts, and deploy
  templates for any target repo.
- Idle cron ticks spend zero LLM tokens because bash pre-checks exit early when
  queues are empty or the open-PR WIP cap is reached.
- Models and providers can be switched on the fly via `config/host.json` or
  Paseo profiles without editing repo docs.

### Negative / trade-offs

- Couples autonomous execution to Paseo's CLI contract (`paseo run`), though
  the queue, token, and protected-path scripts remain standalone.
- Multi-repo onboarding requires maintaining a small `config/host.json` entry
  on the LXC and a `.github/agent.yml` in each target repo.

### Follow-up

- Provision the two GitHub Apps (`triage` and `worker`) on the target org and
  install `config/host.json` + systemd timers on the LXC.
- Add `.github/agent.yml` and the optional bot-scoped
  `.github/workflows/agent-protected-paths.yml` check to target repos.
- Verify Production environments have required human reviewers and `main`
  cannot be self-approved by a bot token.
