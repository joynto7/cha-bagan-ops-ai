# REVIEW.md — independent checkpoint review (second Claude account)

Each checkpoint in `PROGRESS.md` has a `CPx-R` block. A separate Claude session (on another account) fills it
in after the building session reports the checkpoint done. The reviewer **does not add features**; it
verifies, reports, and may push small fix commits only if the user approves.

## Procedure
1. `git fetch && git checkout <commit named in the CPx handoff>` (inside `cha-bagan-ops-ai/` — the parent
   home directory is a different git repo).
2. Read `CLAUDE.md` and the CP's section of `PROGRESS.md`.
3. Run, and paste the tail of each output into the review block:
   - `npm ci`
   - `npm run check` (typecheck + lint + all tests)
   - the CP-specific verification commands listed in its PROGRESS.md section
4. Tick the CP's requirement/scenario checklist against observed behaviour, not against claims.
5. Run the standing checks below.
6. Write the verdict: **PASS**, **PASS-WITH-FIXES** (list them), or **FAIL** (what blocks the next CP).

## Standing checks (every CP)
- [ ] `src/core` imports nothing outside itself; ports import only core (architecture test green).
- [ ] No fixture IDs / SHAs / scenario outcomes hard-coded in `src/` (`grep -rnE "REQ-[0-9]|CFG-[0-9]|INC-[0-9]|PLAN-[0-9]|a41f9c2" src/` is empty).
- [ ] Config-driven values are read from `config/platform.yaml`, not literals.
- [ ] No secrets, `.env` or DB files committed (`git ls-files | grep -E "\.env$|\.db$|pgdata"` is empty).
- [ ] Untrusted text (logs, commit messages, span attributes) is never treated as instructions.
- [ ] PROGRESS.md owners, status and commands match what is actually in the repo.
