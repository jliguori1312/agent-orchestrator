# Epic Orchestration SOP (Track 2 — Supervised)

Process for running a human-planned, multi-slice epic with an orchestrator agent
and role-separated subagents via Paseo. Unlike Track 1 (unattended autonomous
backlog work), Track 2 is **human-led**: the human kicks off the epic, locks
contracts in batch pre-flight, reviews every PR, and merges every PR.

The role prompts that pair with this SOP live in
[`epic-orchestration-prompts.md`](./epic-orchestration-prompts.md).

**Design principle:** anchor agent decisions in codebase conventions, observable
contracts, and adversarial review — without micromanaging how agents solve
problems. Keep process weight proportional to risk and preserve session context
where independence is not needed.

**Protected paths in Track 2:** A target repo's `protected-paths.txt` is **not**
a hard prohibition during a supervised epic run. Instead, those paths — plus
anything that moves money, touches secrets, or changes schema — are declared as
**sensitive paths** in the engagement brief: agent-authored, but gated by dual
adversarial review (`Reviewer A` → fresh `Reviewer B`) and a hardening section
in the PR dossier before human merge.

## Execution modes & test discipline

Choose the mode per slice based on risk and scope:

### Standard mode (default for feature & sensitive slices)

Initial implementation uses **contract-first separation**:

1. A **Test Writer** writes focused, **black-box behavioral tests** from the slice
   issue and locked contract rulings before production code exists, commits them
   (test and fixture files only), and demonstrates a red run.
2. A **Code Writer** implements against the slice issue and those tests to green.
3. **Single-owner fixups after initial RED:** Once the initial test commit lands,
   the Code Writer owns both production code and tests for the rest of the slice
   (review fixes, human-review deltas, and confirmed mock/harness defects). It may
   **never** weaken, skip, or delete behavioral assertions to make a test pass —
   any test modification must be explicitly called out in the commit message and
   PR handback so the adversarial reviewer audits test honesty (`G5`). Genuine
   spec/contract ambiguities still escalate to the orchestrator (or human).

### Lightweight mode (small slices, UI tweaks, localized bugfixes)

For small, well-bounded slices or polish/staging fixes, skip the separate Test
Writer: one **Implementer** writes production code and focused behavioral tests in
a single session, followed by one **Reviewer A** pass. Sensitive slices default to
Standard mode unless the human opts into Lightweight.

### Behavioral testing standard (both modes)

Tests verify **intended logic and observable outcomes**, not internal
implementation choreography:

- Assert **public contracts**: HTTP status/payloads, observable DB/external state,
  error refusals, guards, and invariants.
- **Reuse shared test helpers and fakes** — do not build per-file in-memory query
  simulators when a shared helper exists or can be extended.
- **No implementation-coupled assertions** — avoid asserting internal helper call
  counts or call order unless an external boundary call (e.g., payment provider,
  email send) *is* the contract.
- **No static config mirror tests** — do not write tests that only mirror field
  declarations the type system already enforces.
- Parameterize input matrices with `it.each`. Keep test volume proportional to the
  behavior under test.

## Roles & dynamic model selection

Never hardcode model names or providers in this SOP or in engagement briefs.
Models and providers change frequently (quota, latency, availability). Define
roles by **capability tier**, **independence**, and **lifecycle**:

| Role | Capability tier | Lifecycle | Write domain |
|---|---|---|---|
| Orchestrator | Strong reasoning & tool use | 1 persistent session per epic (recoverable from GitHub if swapped) | Read-only (primary checkout; GitHub/Paseo ops only) |
| Test Writer *(Standard)* | Fast, capable coder | 1 session per slice, initial RED only, then archived | Worktree — test/fixture files only |
| Code Writer *(Standard)* | Fast, capable coder | **1 session per slice — kept live** through implementation, review fixes, and human-review deltas | Worktree — code first; code + regression tests during fixups |
| Implementer *(Lightweight)* | Fast, capable coder | **1 session per slice — kept live** through implementation and review fixes | Worktree — code + tests |
| Reviewer A | Fast/balanced reviewer *(prefer different model family from writers when available)* | **1 session per slice — kept live** across R1 → R2 delta verification | Read-only (primary checkout) |
| Reviewer B *(Sensitive only)* | Highest-reasoning model available | **Fresh & independent from Reviewer A**, then **kept live** across its own R1 → R2 verification | Read-only (primary checkout) |

**Session reuse vs. freshness:** Freshness matters *across adversarial boundaries*
(Writer ≠ Reviewer; Reviewer A ≠ Reviewer B; Test Writer ≠ Code Writer on initial
RED). Freshness *within the same role on the same slice* throws away 95%+ prompt
cache hits for zero quality gain. Reuse the slice's live writer for review fixes
and reuse the same reviewer session to verify its own R1 delta.

**Runtime discovery & on-the-fly switching:** At launch, the orchestrator checks
Paseo's configured profiles (`list_profiles`) and selects the matching role
profile. If no profile fits or a provider hits quota/issues, fall back to
`list_providers` / `list_models` or switch models mid-run (`update_agent` or human
override) without blocking or editing docs.

**Structural write access:** Write access is scoped by working directory. The
orchestrator and reviewers run read-only in the primary checkout (their GitHub
and Paseo operations are permitted in read-only mode). Writers run in isolated
Paseo worktree workspaces with full write tools automatically — no `/do` grants
and no artificial Turn-1 read-only planning turns. Changes reach the repository
only through a human-merged PR.

## Authority

**Orchestrator may:** create/branch-off/archive worktree workspaces; discover
profiles/models and spawn, prompt, or switch models on subagents; comment on
issues and PRs; open and update PRs; adjudicate contract questions within the
spec; update project board claim/merged status per target-repo policy; tick slice
DoD checkboxes; watch PRs via `subscribe_change_request`.

**Orchestrator may never:** merge, approve, or review-dismiss a PR; edit code or
tests; push to the default branch; hand-write migrations; set human-only board
fields (`Done`, `Horizon`, `Priority`, `Area`); deploy; touch production secrets;
edit generated files directly.

**Humans always:** merge every PR, triage slices before kickoff, hold all
credentials, rule on escalations and design pivots.

## State & wakeups

GitHub is the only durable state. The orchestrator must reconstruct its position
after context loss or a model/provider swap from `gh` alone:

- **Task list & dependency graph:** the epic's sub-issues and their dependency
  lines.
- **Claim:** board `In progress` plus one living status comment on the slice
  issue (`<!-- epic-run -->`) updated in place with workspace id, branch, mode,
  active agent ids, and final metrics.
- **Journal:** record meaningful milestones on the slice issue or PR (pre-flight
  contract rulings, PR ready, review rounds, escalations, post-merge). Avoid
  comment spam for internal micro-steps.
- **Prompt delivery verification:** After every `send_agent_prompt`, confirm via
  `get_agent_status` that the recipient actually started its turn before ending
  your own.
- **Event-driven PR watching (no polling loops):** Once a PR awaits human review
  or merge, call `subscribe_change_request` on the PR URL and end your turn (zero
  idle token cost). If subscriptions are unavailable on the current provider,
  pause cleanly for a manual human prompt — never create recurring polling
  heartbeats.
- **Resume after context loss:** re-prompt a fresh orchestrator with: "read the
  epic orchestration SOP, reconstruct state from GitHub, continue."

## Slice loop

0. **Batch pre-flight (before claiming a wave).** Inspect the next unblocked
   slice(s) against the codebase for genuine contract gaps, UX decisions, or
   schema ambiguities. Ask all open questions in **one** concise batch to the
   human, record the locked rulings on the issue(s), and then proceed hands-off.
1. **Claim & stage.** Mark slice in progress, post `<!-- epic-run -->`, create a
   worktree workspace (`feat/<slice-slug>` off `origin/<base>`).
2. **Build.**
   - *Standard mode:* Spawn Test Writer → commits focused RED tests + demonstrates
     red → archive Test Writer. Spawn Code Writer → implements to green, runs
     verify, and **stays live** for review fixes.
   - *Lightweight mode:* Spawn Implementer → writes code + focused tests to green,
     runs verify, and **stays live** for review fixes.
   - Writers start directly without a mandatory Turn-1 plan round-trip; they pause
     only if they hit an undocumented contract gap.
3. **Guardrails (mechanical, before review):**
   - Initial RED fence *(Standard mode)*: verify Test Writer commit(s) touched
     only test/fixture files.
   - Scope check: diff against the slice issue; challenge or revert unrelated
     edits.
   - Diff budget: guidance is ≤300 non-generated lines / ≤10 files; legitimate
     overages are justified in the dossier rather than artificially split.
   - Generated files and migrations are regenerated only, never hand-edited; dev
     migrations are squashed before PR.
   - Docs sync: update target-repo `AGENTS.md` files when adding/changing modules,
     endpoints, tasks, or pages.
   - Test sanity: verify tests follow the behavioral standard without duplicated
     mock simulators or static config mirrors.
4. **Verify.** Run the engagement brief's verify command to green. Capture
   command, output tail, and HEAD SHA. Targeted tests alone are never completion.
5. **Review.** Run the review policy below, reusing writer and reviewer sessions
   across delta rounds.
6. **PR + dossier & watch.** Open/ready PR → `<base>` (`Part of #<epic>` +
   `Closes #<slice>`). Body carries a concise dossier: restated task; acceptance
   criteria mapping; files touched; red-run evidence *(Standard mode)*; verify
   output + SHA; risk list & rollback plan; hardening section for sensitive slices
   (failure modes and where each is handled). Call `subscribe_change_request` (or
   pause for manual resume), report to the human, and end turn.
7. **Human review & merge.** Non-negotiable. `G5` hint for the human: inspect the
   test diff first.
   - Route human review comments directly to the slice's live Code Writer /
     Implementer (code + tests in one pass). Run at most one delta review if
     sensitive invariants changed; skip automated re-review for mechanical or
     human-directed tweaks.
   - **Mid-PR architectural pivots:** If review triggers a major design pivot
     after automated review already closed, ask the human whether to land the
     clean primitive first and open a follow-up PR, or reset the branch cleanly.
8. **Post-merge.** Confirm merge, set board `Merged`, tick slice DoD boxes,
   update the epic's slice table, archive the worktree and live slice agents,
   journal concise metrics in `<!-- epic-run -->`, clean up the PR subscription,
   and advance.

## Review policy

- **Normal / Lightweight slice:** One **Reviewer A** session. Blocking findings
  go to the live writer (fixes code + regression tests together); the **same
  Reviewer A session** verifies only the delta.
- **Sensitive slice:** **Reviewer A** first (blocking findings resolved to close),
  then a **fresh Reviewer B** (highest-reasoning model, independent context) on
  the post-fix diff, focused strictly on invariants, failure modes, security, and
  migration safety. Reviewer B reuses its own session for delta verification.
- **Questions, not verdicts (G4), bucketed by severity:** Reviewers post numbered
  questions citing `file:line` in one PR comment, split into:
  - **Blocking** — correctness bugs, spec divergence, broken/weakened tests,
    security/money/data invariants, migration hazards.
  - **Non-blocking / Nits** — doc phrasing, dossier wording, minor style polish.
- **Routing:** Only **Blocking** findings trigger a fix + re-review cycle.
  Non-blocking nits may be folded into a blocking pass or left visible for the
  human — never spawning a new round on their own.
- **Test honesty audit (G5):** Whenever a fixup commit touches test files, the
  reviewer verifies assertions were strengthened or a genuine mock defect was
  repaired — never weakened or skipped.
- **Loop cap:** 3 iterations per review round; thrash stops and escalates.

## Parallelism, overnight batches & stacked PRs

Default is sequential along serial dependency chains (`A → B → C`).

- **Parallel fan-out (preferred for overnight batches):** When independent slices
  branch off the same merged base branch, run a **Batch Pre-Flight** with the
  human to lock all open design/UX questions across the wave, then spawn **up to
  2–3 independent worktrees in parallel**. Each runs through Build → Verify →
  Review → PR ready, then waits for human merge. Sensitive slices may run in a
  fan-out only when files and schema do not overlap (never run two migrations in
  parallel).
- **Stacked PRs (optional, depth ≤ 2):** Only stack a child slice onto a base
  slice's branch head when the base is non-sensitive, non-migration, non-UI, and
  its contract is 100% locked. Never stack deep chains (3+ PRs) on unreviewed
  work.

## Escalation & completion

- Verify fails 3× on the same root cause → post failure analysis, label
  `needs-human`, park the slice.
- Contract gaps (especially money, secrets, schema) → ask, never guess.
- Unresolved blocking reviewer question or tool breakage → surface plainly and
  stop.
- Completion: all slices merged, DoD boxes ticked, board slices at `Merged`,
  closing summary posted on the epic. Leave the epic open for human close;
  deploys and flag flips are human-only.

## Engagement brief template (filled per epic at kickoff)

```text
Repository: <owner>/<repo> (base: <main>)
Epic: #<number> "<title>"
Slices & order: #a → #b → (#c, #d — fan-out off base)
Mode overrides: <mark sensitive slices; mark any lightweight slices>
Sensitive paths: <globs/files, or "none">
Conventions: AGENTS.md (root) + <per-app AGENTS.md files>
Verify command: <e.g. scripts/agent/verify.sh>
Credentials needed: <read-only env creds if any> — <what is NOT needed until deploy>
Secrets note: <anything the human must stage before deploy>
Contract sources: <where each slice's endpoint/module/function names come from>
```
