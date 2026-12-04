# ADR-002 — Missing burn-window history and the SEV-1 rule

- Status: accepted (4 Dec 2026, CP1) · Owner: M1 (`joynto7`)

## Context
Every fixture covers five minutes, but the ladder's long windows are 1 h, 6 h, 1 d and 3 d (R1). The statement's
erratum 5 tells us to assume a clean prior: for scenario A that gives a 1 h burn of 11.8x, below tier 1's 14.4x,
even though 14.2% of user requests are failing right now. Severity must come from measured impact and burn,
never from log volume (R3).

## Decision
- A window longer than the data is filled by `burn_ladder.missing_long_window_assumption` in
  `config/platform.yaml`: `clean_prior` (default, per erratum 5) or `sustained`. Every tier shows its coverage
  and the assumption in words; the single-window rate is shown beside it.
- Each tier also reports when it would fire if the observed rate continued ("fires in 66 s if sustained"), or that
  it never can at this rate.
- **SEV-1** when a paging tier fires, or when its short window already exceeds the threshold and it is projected
  to fire within `severity.sev1_projection_window` (15 min). **SEV-2** for user-visible budget burn ≥ 1x, an
  unhealthy canary subset (`canary_unhealthy_error_rate`) or a crash-looping pod (named). **SEV-3** for
  measurable impact within budget (shedding, a few errors).

## Consequences
- A reads honestly as "tier 1 not firing yet, fires in about a minute", and is still SEV-1. Switching the config to
  `sustained` makes tier 1 fire outright; changing the objective to 99% drops A to SEV-2. Both recompute on stored
  data.
- The projection window is a judgement call, so it lives in config, not code.
- Rejected: always assuming `sustained` (contradicts erratum 5); paging from the short window alone (pages on
  blips, which is what the two-window rule exists to prevent).
