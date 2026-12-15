# Changelog

All notable changes to this project are documented here.
Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions: [Semantic Versioning](https://semver.org/).

## [2.1.1] — pending publish

### Fixed
- **Session spend could double-bill a replaced sample.** The incremental
  `getSessionSpend` path merged a cached prefix spend with a freshly folded
  tail; a same-`(turn, step)` replacement pair straddling the boundary (an
  `assistant/attempt` stream sample plus the `assistant/message` that replaces
  it) then counted both, overstating the session by up to the pair's first
  sample. The cache now continues the fold STATE across reads
  (`SessionSpendCache`), which also carries the latest request model across
  the boundary so a tail `assistant/attempt` prices at its own route.
- A malformed `beijingDayRangeOfKey` input no longer silently resolves to a
  rolled-over neighbouring day (`2026-02-31`, years 0–99); it reads as
  unparseable.
- `formatTokens` renders `0` for a non-finite counter instead of `NaNK`.
- The client specs no longer fail on `window.localStorage`: the jsdom setup
  installs an in-memory Storage stand-in when the environment has none.

### Changed
- `SessionTurnSpendFolder` folds a Turn's events as they arrive instead of
  buffering the whole Turn to fold at `turn/end` (identical results; a
  never-closing Turn no longer accumulates every event in memory).
- A scan that hits the today-events hard cap leaves the truncated session out
  of the aggregate and ranking instead of reporting its partial fold
  (`llm-billing: today's events exceeded …` still warns).
- Session titles are cached per log length, so a scan no longer re-walks every
  live session's full log every 60 seconds to re-read a title that cannot have
  changed.
- The once-per-model "no pricing row" diagnostic goes through `ctx.logger`
  (injectable via `setUnpricedReporter`) instead of `console.warn`.
- Usage samples with a NaN or negative token counter are ignored as malformed
  instead of poisoning spend totals.
- A failure of the credentials seam is wrapped as `LlmError` (`TRANSPORT`)
  like every other lookup failure.
- The badge's balance poll no longer starts on a page that mounts hidden.
- Stale in-flight reads can no longer overwrite newer results (fetch-order
  guards) in the badge and the spend pill.

### Added
- `engines.dsh: ">=0.2.2-rc.5"` on all three packages: dsh's plugin
  compatibility gate (0.3.0+) decides on this range alone, so future dsh
  upgrades no longer require a plugin release to pass the preflight.
- `SessionSpendCache` (exported) plus regression tests pinning the
  read-boundary equality at every cut.

## [2.1.0] — 2026-12-15

### Changed
- Compatible with dsh 0.3.0-rc.2: `@deepseek-ai/dsh*` peer ranges widened to
  `^0.2.2-rc.5 || ^0.3.0-rc.2` (0.3.0 runs a plugin compatibility preflight
  that denies rows whose peers do not cover the runtime).
- `assertUsableApiKey` implemented locally (`dsh-llm` dropped its export in
  0.3.0-rc.2); the diagnostic text is unchanged.
- `SessionLineage.origin` widened for the 0.3.0 `SessionOrigin` union.

## [2.0.0] — 2026-12-08

### Added
- Billing bundle `@rayadesu/dsh-billing` over `dsh-llm-billing` (host Remote)
  and `dsh-client-ui-billing` (header badge, per-turn cost, composer pill):
  per-event peak/off-peak pricing with rate revisions, Beijing-day today
  spend with per-session ranking and subagent roll-up, turn costs, and the
  balance-series day consumption.
