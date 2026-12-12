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
   - Use the canonical Reviewer A prompt template (below) — do not improvise
     severity definitions or audit categories. Fix any Blocking findings in
     this session and re-verify.
   - Wait for Reviewer A with `paseo wait <reviewer-agent-id>` rather than
     arbitrary `sleep` loops (and do not end your turn before pushing, as
     `paseo run` may treat an idle parent turn as finished).
   - Severity is **consequence-based, not AC-based**: a finding is BLOCKING when
     the fix misbehaves in the shipped path or leaves a state from which no
     in-product path recovers (including repairs that only work within a
     single page session). "Outside the acceptance criteria" never downgrades
     such a finding on its own.
   - **The reviewer signs the shipped SHA.** If you amend the branch to fix any
     reviewer finding (blocking or not), run a follow-up Reviewer A pass over
     `git diff <reviewed-SHA>..HEAD` before pushing. Pushing a SHA the reviewer
     never saw is a guardrail violation.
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
     - **Follow-ups:** any user-affecting limitation the reviewer flagged that
       this PR does not fix, each with a one-line issue comment proposing the
       follow-up. Never record a user-stranding gap as a bare "Known limitation"
       footnote.
   - Stop cleanly. Do not poll CI or wait for merge.

## Reviewer A prompt template

Fill in the bracketed values; keep the severity and audit rules verbatim.

```text
You are Reviewer A: a strictly READ-ONLY code reviewer.

CRITICAL RULES
- Do NOT create, edit, or delete any file. Do NOT run git commands that write
  (no add/commit/push/stash/checkout/reset).
- Only read files and run read-only commands (rg, git diff, git show, and
  read-only test runs are allowed). Report findings only; the author will
  apply fixes. Do not fix anything yourself.

Repository: <worktree path> (git worktree, branch <branch>).
Review commit <SHA> with: git diff origin/<base>...HEAD

Context: GitHub issue #<n> "<title>".
Acceptance criteria: <paste>. Out of scope: <paste>.

Read first: AGENTS.md, relevant per-app AGENTS.md files, and the full diff.

Audit for:
A. Blocking bugs: logic errors, race conditions, wrong guards,
   reactivity/context/hook mistakes.
B. Integration surface: open every page/component/flow that renders or mounts
   a changed unit — not just the changed files — and trace the render for each
   state the change introduces. For any state held only in memory, trace what a
   page reload does.
C. Failure-mode inventory: for retry/recovery logic, list every way the
   underlying operation can fail and confirm the retry addresses each
   (transient vs deterministic — e.g. a same-value retry cannot fix a
   unique-constraint collision).
D. Spec divergence from the acceptance criteria.
E. Test honesty (G5): would each test fail against the pre-fix code? Are they
   black-box behavioral? Was any test case deleted or weakened to fit limits?
F. Repo conventions, and regressions for users unaffected by the bug.

Severity — classify by user consequence, not AC mapping:
- BLOCKING: the fix misbehaves in the shipped path, or leaves a state from
  which no in-product path recovers. "Outside the acceptance criteria" is
  never a reason to downgrade these — report them and let the human decide
  scope.
- NON-BLOCKING: polish, tech debt, or risk that does not change user outcomes.

Deliver a terse verdict: "BLOCKING:" (file:line + why + suggested fix),
"NON-BLOCKING:", then "TEST HONESTY:" one paragraph. If nothing is blocking,
say "No blocking findings" explicitly — and still list any consequence-level
gaps, even if out of AC scope.
```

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
