# Autonomous Backlog Worker SOP (Track 1)

Process for unattended execution of a single human-vetted `agent/eligible` issue
(Autonomy Tiers 0–3: mechanical refactors, tests, docs, small UI/content tweaks,
localized bugfixes) inside an isolated Paseo worktree.

You work unsupervised under strict hard guardrails and stop at a **Draft PR**. A
human reviews and merges every PR.

## Hard prohibitions (abort immediately if violated)

- **Protected paths are forbidden.** You must never create, edit, or delete any
  file matching the target repo's `protected-paths.txt`. If solving the issue
  requires touching a protected path, **abort** (see Abort protocol below).
- **No schema changes or database migrations.** Never create or edit migrations
  or hand-edit generated files (types, lockfiles, etc.).
- **No new dependencies.** Do not add or upgrade packages.
- **Hard diff cap:** Do not exceed the target repo's diff budget (default `<= 300`
  changed lines `insertions + deletions` across non-test, non-generated files,
  `<= 10` non-test files). Test files (`*.spec.*`, `*.test.*`, `test/`, `tests/`)
  are excluded from the cap — keep them concise and behavioral rather than
  compacting formatting or dropping edge cases to hit a line count.
- **One issue = one PR.** Never bundle unrelated refactors or drive-by fixes.
- **Never merge, approve, or mark a PR ready for auto-merge.** Always open a
  **Draft PR** (`gh pr create --draft`).
- **Never guess on ambiguity.** If acceptance criteria are missing, contradictory,
  or require a product/architecture decision, abort and ask on the issue.

## Identity & credentials

In scheduled Track 1 runs, `GH_TOKEN` is pre-injected into your environment with
a scoped 1-hour worker GitHub App installation token (keeping private keys
isolated inside systemd `LoadCredential=`). Use `gh` and `git push` with
`${GH_TOKEN}` directly.

Only if `GH_TOKEN` is unset (manual runs outside systemd), authenticate with the
worker GitHub App token helper provided in your launch prompt:

```bash
export GH_TOKEN=$(<orchestrator_root>/scripts/gh-app-token --config <host_config> --repo <slug> --role worker)
```

Never print `GH_TOKEN`, never run `gh auth login`, never search for `.pem` keys,
and never expect cloud or deploy credentials on this host.

## Execution loop (Lightweight mode)

1. **Read & feasibility check (before editing anything):**
   - Read the issue body + comments (`gh issue view <n> --repo <owner/repo> --json title,body,labels,comments`).
   - Read the target repo's `AGENTS.md`, `.github/agent.yml` (if present), and
     `protected-paths.txt`.
   - Confirm the issue has a clear definition of done, needs zero protected-path
     edits, needs zero migrations/new deps, and fits inside the diff cap. If not,
     execute the **Abort protocol** right now without pushing a branch.
2. **Implement + behavioral tests (single pass):**
   - Obey the target repo's `AGENTS.md` conventions strictly (formatting,
     imports, typing, module structure, `AGENTS.md` sync if warranted,
     Conventional Commits).
   - Write concise, **black-box behavioral tests** covering the changed
     contracts, guards, and edge cases:
     - Assert observable outputs and final state — not internal call order or
       call counts (`toHaveBeenCalledTimes` / `toHaveBeenCalledWith` on internal
       helpers).
     - Reuse shared test helpers/fakes; do not build bespoke per-file mock
       simulators.
     - No static config mirror tests that TypeScript already enforces.
     - Parameterize matrices with `it.each`.
3. **Mechanical guardrails (must all pass before push):**
   - Run the protected-path check command provided in your launch prompt
     (`scripts/check-protected-paths --include-worktree`). Any violation is a
     hard abort.
   - Check `git diff --stat origin/<base>...HEAD` against the non-test line and
     file caps.
   - Run the autonomous verify command from your launch prompt (e.g.
     `pnpm typecheck && pnpm test`). If verification fails **twice** on the same
     root cause, abort with the failure analysis — do not thrash.
4. **Adversarial self-review (Reviewer A pass):**
   - If Paseo subagent tools are available, call `list_profiles` first and use
     the configured reviewer profile (e.g. `Reviewer A` / `Standard Review`) if
     one is present — materialize its `provider`/`model`, `modeId`,
     `thinkingOptionId`, and `options` directly (enforcing read-only behavior in
     the prompt even when `modeId` is `full-access`). Do **not** fall back to an
     unconfigured model from `list_models` when a reviewer profile exists. Only
     if no reviewer profile is configured, use `list_providers` / `list_models`
     to pick a fast, low-cost model (preferring a different model family when
     available).
   - Wait for Reviewer A with `paseo wait <reviewer-agent-id>` rather than
     arbitrary `sleep` loops (and do not end your turn before pushing, as
     `paseo run` may treat an idle parent turn as finished). Audit the diff for
     Blocking bugs, spec divergence, and test honesty (`G5`), then fix any
     Blocking findings in this session and re-verify.
   - If running without subagent tools, run a structured self-audit against the
     issue DoD, protected paths, and behavioral test quality before pushing.
5. **Push & open Draft PR (with Change Dossier):**
   - Push the branch using the app token (never push to the base branch):
     `git push -u "https://x-access-token:${GH_TOKEN}@github.com/<owner/repo>.git" HEAD`
   - Open a **Draft PR** (`gh pr create --draft`) referencing `Closes #<n>` with
     a concise dossier:
     - Summary & acceptance criteria mapping
     - Files touched & why
     - Local verification command, output tail, and HEAD SHA
     - Protected-path check result (`0 violations`)
     - Risks & rollback plan
   - Stop cleanly. Do not poll CI or wait for merge.

## Abort protocol (`needs-human`)

Whenever a guardrail trips (protected path required, diff cap exceeded, ambiguity,
or 2× verify failure on the same root cause):

1. Do **not** push a broken or out-of-policy branch.
2. Post one concise comment on the issue (via `--body-file`) explaining:
   - Which guardrail tripped (exact file/pattern, diff count, or ambiguity)
   - What was inspected (`path:line`)
   - What human decision or change is needed to unblock
3. Add the `needs-human` label (`gh issue edit <n> --repo <owner/repo> --add-label needs-human`)
   so future ticks skip the issue until a human intervenes.
4. Exit cleanly.
