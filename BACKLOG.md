# Backlog

## Deferred (by request)

- [ ] **Landing page + GitHub Pages** — a small marketing/docs site for the tool
      that also hosts `PRIVACY.md` at a public URL (needed for the Web Store
      listing). Kills two birds: marketing + privacy-policy hosting. _Deferred
      2026-07-25; do after the first release._

## Deferred — closed positions

`PortfolioClosedPositionService/GetClosedPositions` (+ `GetClosedPositionsNetProfit`)
loads in the xStation History view, in the top frame, next to the cash
operations the dividend export already reads. `readCashHistory` in `content.js`
is the pattern to follow: open the tab, pick the full date range, page through
the list, check the sum against the net-profit total.

## Refactors (deferred from /simplify — behavior-affecting, not worth the risk pre-1.0)

- **Opaque bucket IDs.** `content.js` uses English display strings (`My
  Transactions`, `Investment Plans`) as the canonical bucket keys that flow
  through storage and CSV exports, so `popup.js` keeps a parallel translation
  table to re-map them for i18n. A cleaner design emits stable IDs (`main`,
  `plans`, `IKE`, `IKZE`) from the data layer and lets the popup own every
  label. Skipped for now: it changes stored keys and export column values.
- **Single method registry.** The set of captured gRPC methods is declared in
  three shapes — `inject.js` `ALLOW`, `mappers.js` `match()`, `content.js`
  `ingest` branches. Deriving all three from one `method → key → mapper` table
  would stop them drifting. Skipped: touches all three files with no user-facing
  win.

## Ideas (not scheduled)

- Auto-snapshot in the background (alarms) to build history without manual clicks
- "What changed since last capture" diff
- Copy-to-clipboard / XLSX export
- Options page (default format, capture dwell time)
- Firefox port (same MV3)
- Benchmark comparison (vs S&P 500 etc.)
