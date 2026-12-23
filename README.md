# QUANTPRO — CoinUp Strategy Families (mobile-first)

React + TypeScript + Vite single-page app. Dark, phone-width (max 480px), fluid at 360px/390px.
**Data mode: historical sample only.** No live feed, no API keys, no fake ticks. Paper trading is local simulation.

## Run
```
npm install
npm run dev        # dev server (host 0.0.0.0:5173)
npm run typecheck  # tsc --noEmit
npm run build      # typecheck + production build to dist/
```

## Audit (start state)
Found: `CoinUp_Million_Strategies.md` (research + GPT handover §12), companion HTML, `uploads/CoinUp_Research_Summary.pdf`, 5 raw CoinUp exports, reference images, `_work/` data/scripts (families_final.json, bars cache, events).
Missing (created here): any app code/package.json, live exchange API access (sandbox geo-blocked anyway), major-pair bars in cache (downloaded BTC/ETH/SOL/XRP/DOGE/BNB 1h from Binance Vision for Market tab; the 59 backtest symbols are alert-driven microcaps).

## Source → feature mapping
| Source | Feature |
|---|---|
| families_final.json (18 families, funded metrics, curves) | Strategies tab cards/badges/equity/monthly |
| Binance Vision 1h bars (exported sample) | Market list, Chart detail (1H/4H/1D aggregation, EMA50) |
| Family rules applied to sample alerts/bars (export_app_data.py) | Signals tab (252 historical closed signals with outcomes) |
| Paper store (localStorage `quantpro.paper.v1`) | Portfolio paper positions/P&L/stats, More settings |

## Tabs
Market (sample coins + computed regime) · Signals (historical signals + Paper trade) · Strategies (18 families) · Portfolio (paper account) · More (settings, provenance, limitations). Chart opens as detail screen with back button from Market/Signals.

## Status (verified this session)
- `npm run typecheck`: PASS. `npm run build`: PASS (dist ~168 KB JS gzip 53 KB + data JSON ~920 KB).
- Dev server serves `/`, `/data/strategies.json`, `/data/signals.json`, `/data/market.json` (HTTP 200 verified).
- Paper persistence: versioned schema v1 in localStorage; separate from historical backtest data.
- **Unresolved/blockers:** (1) No live exchange feed — UI labels everything Historical/Paper; live wiring needs API keys + a non-geo-blocked host. (2) No headless browser in sandbox, so 360/390px visual screenshot QA could not be captured; layout is fluid single-column ≤480px with a ≤380px breakpoint — verify visually on device. (3) Paper prices use sample last-close (static), so open-position P&L does not tick.

## Honest limitations
Backtest ROIs at 25× compounding are simulations (13 May–15 Dec 2026, 59 symbols), not live results. See MD §11–12 for caveats and rebuild recipe.

## Redesign update (2026-12-21) — reference-fidelity pass

UI rebuilt to match the supplied six-screen QUANTPRO reference (near-black OLED,
charcoal cards, blue active pills/nav, green/red terminal accents, ascending-bars
wordmark, fixed 5-tab bottom nav with safe-area insets). Reference numbers are
mockups only — every figure in the app still comes from the exported real data.

- **Market**: exchange selector + search, BTC/ETH tiles, computed regime/breadth/
  volatility stats, qualified-signal count (7d), stacked Top Opportunities with
  entry/SL/TP/score, full coin list with sparklines.
- **Signals**: All/LONG/SHORT pills (SHORT shows 0 with an explanatory note —
  all 18 families are LONG-biased), filter bottom-sheet (family, exit reason,
  min ML probability — persisted), score rings, overflow menu (view/paper/copy),
  Paper Trade buttons.
- **Strategies**: Qualified/All/Research/Backtest tabs; real registry stats;
  activation switches (persisted); per-family equity charts and TRAIN/POST/ALL +
  monthly breakdowns; in-app verification run (recomputes monthly totals vs ALL).
- **Portfolio**: Paper/Live segmented selector (Live explains it is not connected
  and leaves the paper account untouched), equity/realized/unrealized/available,
  period filter (ALL/1D/1W/1M), open positions with sparkline + close, closed list.
- **More**: accordion settings — exchange/source note, universe filter, signal
  filters, scoring weights (drive the 0–100 score rings), risk settings,
  notification preferences, appearance (dark/light, persisted), data management
  (export/reset).
- **Chart detail**: real 1h candles aggregated to 1H/4H/1D (1m–15m shown disabled:
  sample is 1h), EMA 50 + VWAP + volume + Entry/SL/TP level toggles, profit/risk
  zones, watchlist star (persisted), Signal Details with confluence + score,
  Indicators/Tools panels, Paper Trade CTA.
- **Data fix**: 11 additional symbols (BTW, BULLA, EVAA, GUA, HEI, IDOL, JCT,
  SKYAI, SYN, US, VELVET) downloaded from Binance Vision so all 252 signals have
  matching 720-bar series — market.json now holds 29 symbols, all ending
  2026-12-16T23:00Z. Previously 213/252 signals pointed at symbols with no bars.
- **Light theme**: secondary light palette fixed after QA caught inherited-color
  and SVG-fill defects (`.phone` now sets `color:var(--txt)`; score-ring numbers
  use `var(--txt)`).

### Verification (headless Chrome, this pass)

- `npm run typecheck` and `npm run build` pass (JS 192KB / gzip 60KB).
- Dev server: `/`, `strategies.json`, `signals.json`, `market.json` all HTTP 200.
- Screenshots at 390px and 360px for all five tabs + chart detail (dark and
  light): stored in `qa/` — no horizontal overflow, no console errors.
- Interactions exercised: tab navigation, chart open/back, filter sheet,
  overflow menu, indicator toggles (ECMAScript render), strategy activation
  toggle (18→17, persisted), backtest verification (18/18 consistent), paper
  trade from chart → position appears in Portfolio with modeled costs,
  theme persistence across reload.

## Live futures market data (2026-12-21)

Primary source: **Binance USDⓈ-M perpetuals**, with **Bybit Linear** and
**OKX SWAP** adapters. All three are public market-data APIs — no API keys,
no order placement, nothing secret in the frontend bundle. Spot endpoints are
never used; only perpetual contracts are eligible.

### Architecture (`src/market/`)

- `types.ts` — normalized records (Instrument incl. tickSize/lotSize/minQty/
  minNotional/contractSize, Ticker24, Funding, OI), each preserving venue,
  native symbol, marketType=PERPETUAL and exchange UTC timestamps.
- `adapters.ts` — one adapter per venue implementing discovery, all-ticker
  scan, klines, funding, open interest and WebSocket specs per official docs
  (Binance: developers.binance.com USDⓈ-M market-data REST/WS;
  Bybit v5: bybit-exchange.github.io/docs/v5; OKX v5: okx.com/docs-v5).
  Per-venue rate limiter (bounded concurrency + min interval), exponential
  backoff honouring Retry-After, fail-fast on geo-blocks (HTTP 451/403-country).
- `service.ts` — probe (all venues) → discovery with explicit eligibility
  (perpetual + trading status; everything else reported as excluded with a
  reason) → progressive full-universe ticker scan committing in chunks with
  live coverage (eligible/tickers/failed) → funding/OI enrichment → REST poll
  every 20s for the whole universe + WebSocket streaming for the top-40
  USDT perpetuals and any open chart symbol. Staleness judged by local
  receipt time (robust to exchange clock skew); stale/missing prices block
  dependent paper trades with an explicit message. Last-known snapshot is
  cached in localStorage (`quantpro.market.v1`) and always shown with its age.
- `store.tsx` — React binding; prefs live in `quantpro.ui.v1` (`market` field).

### Transports & failover

Order per venue: custom proxy origin (if set) → Vite dev/preview proxy
(`/x/binance`, `/x/bybit`, `/x/okx`, see `vite.config.ts`) → direct browser
→ exchange. The transport that actually answered is recorded in the health
panel. Venue failover is never silent: the header pill always names the
active source (`OKX SWAP · LIVE`, `VENUE UNAVAILABLE`, …), and outages show
the venue's own error with buttons to switch explicitly or use the sample.

### Verified connectivity (from the build sandbox, 2026-12-21)

| Venue | REST | WebSocket | Discovery result |
|---|---|---|---|
| Binance USDⓈ-M | HTTP 451 restricted-location from sandbox egress | implemented per docs (untestable here) | unavailable state with the exchange's own message |
| Bybit Linear | HTTP 403 country-block (CloudFront) from sandbox | implemented per docs (untestable here) | unavailable state with the exchange's own message |
| OKX SWAP | HTTP 200 direct + via proxy | wss://ws.okx.com:443 round-trip verified | **573 eligible perpetuals, 573/573 tickers, 0 failed** |

Geo-restriction is per-network: from the user's own network Binance/Bybit may
be reachable — the app probes all three at runtime and reports honestly either
way. Historical Binance Vision USDⓈ-M archives remain the bundled sample
source (labelled, never presented as live).

### UI behaviour

- Market: Sample/Live segmented control + venue selector. Live mode shows
  venue pill, BTC/ETH live tiles, regime/breadth/volatility computed over the
  full scanned universe, live BTC funding, coverage + freshness, top-24h-
  turnover cards and the full eligible list (searchable; rendering capped at
  150 rows with an explicit count).
- Chart: venue-native 1H/4H/1D candles (20s refresh + streamed ticks),
  contract specs/funding/OI block, LIVE/STALE pills; SAMPLE FALLBACK banner
  if live klines fail but sample bars exist. Paper trades require a fresh
  live tick in live mode.
- More → Exchange & Data Health: probes, latency, transport, failures,
  excluded contracts, contract specs, cache management.

### Verification performed

- Node test driving the real service (`src/market/service.ts`) against live
  endpoints: probes (451/403/200 as above), OKX discovery+scan 573/573,
  funding/OI/klines spot-checks, stale-detection (aged receipt → not fresh).
- Headless Chrome: live auto-connect via proxy (OKX · LIVE, 573/573), live
  chart, live paper trade → Portfolio with live price source, Binance
  explicit-select → unavailable panel with real 451 message + switch button,
  health panel blocked/healthy rows, reload → reconnects and resumes LIVE.
- `npm run typecheck` + `npm run build` pass.

## Strategy engine (2026-12-21)

Typed, versioned registry + lazy parameter generator + Web Worker evaluator,
built from the documented research (`CoinUp_Million_Strategies.md` §§10–12 and
the `_work` simulation code that produced the published numbers).

### Registry (`src/engine/registry.ts`, data in `registryData.ts`)

All 18 families (Twin, Goldi, Goldi2, Surge, Flow, Fresh, Patient, Slow, Dip5,
B5, B10Dip, Mid, MidDip, Late, CvdDip, Vol, FreshB, EU) are imported with:
deterministic ID (`family@v1·hash` over canonical JSON), exact leg dicts
(from `families_final.py` PAIRS/trig_mask and NEW/trig2 — conf/stage/bucket/
session/delay), ML gate (min-prob ≥ threshold, logistic pipelines described,
features listed), exit spec (hold/stop/trail), risk assumptions ($10k, 25×,
3% margin, 0.5% RT cost, −3.5% liquidation, one-open-per-symbol + 1800s
cooldown), TRAIN/POST periods (split 2026-09-01), sample size, fees/funding
totals, limitations, and required features tagged `alert-stream` vs `bar`.

Status for all 18: **backtested** (research metrics) with
implementationLevel **exit-replay** and `liveTradingEligible: false`.
`researchMetrics` (historical funded sims incl. actual funding) and
`reproducedMetrics` (local exit-replay, funding excluded) are separate fields
and are displayed side-by-side, never blended.

**Incomplete (displayed in-app, per family):** full entry reproduction for all
18 — the CoinUp alert stream (stage/quiet/tier/bucket/session/CVD/taker
features) and the trained Rise/Fall ML coefficients are not bundled, so entries
cannot be recomputed locally. What IS implemented and verified is the causal
exit logic + funded sweep, replayed on the 252 exported signals (14/family,
Dec 2026). No family is relabelled a proven pre-pump predictor: these are
long-biased rebound/continuation rules from a rising, survivor-biased sample.

### Generator + evaluation (`generator.ts`, `evaluate.ts`, `exitSim.ts`, `worker.ts`)

- Grid: families × hold {24,48,72,96} × stop {−4,−3,−2.5,−2%} × trail-act
  {2,3,5}% × trail-dist {1.5,2,3}% × ML-thr {0.40,0.45,0.50,0.55} = 576/family.
  Candidates are decoded from an index on demand (mixed-radix) — the space is
  never materialized; sampling draws distinct indices from a seeded PRNG
  (mulberry32). Deduplication by deterministic candidate ID.
- Exit simulation mirrors `gen_trades` bar-for-bar (entry at bar open,
  same-bar trail activation convention included and documented, priority
  LIQ→TRAIL→STOP→TP, TIME at close of entry+hold), then the funded sweep
  (busy-per-symbol, 3% margin compounding, ×25, LIQ loses margin).
- Web Worker protocol: init/start/pause/resume/cancel with progress per
  batch, checkpoints (localStorage `quantpro.engine.run`) on pause/cancel/
  periodically, exact resume by deterministic skip. Retention is bounded
  (top-200 qualified kept). If Workers are unavailable the same core runs
  chunked on the main thread, labelled as such.
- Optional local compute process (same core, Node):
  `npx tsx quantpro/scripts/run-engine.mts --family Twin --mode sample --seed 42 --limit 500 --out run.json`
- Qualification shown in-app is an **exit-replay screen** (n≥8, win≥50%,
  PF≥1.2, ROI>0 on tiny exported subsets) — explicitly not forward/live
  qualification. The 6,671,808 historical screen is shown as provenance only.

### Import / export

Registry JSON (`quantpro.strategy.registry` v1) exports/downloads from the
Engine tab. Import validates schema+version and safety rules: incomplete
definitions stay disabled; externally claimed `qualified`/`backtested`/
`forward-testing` statuses are demoted to `imported`; `liveTradingEligible`
is always false on import.

### Tests (`scripts/engine-test.mts`, 60 assertions, all passing)

Hand-calculated fixtures for STOP/TRAIL (incl. same-bar)/TIME/LIQ/TP exits and
the funded sweep; causality (post-exit and pre-entry bars cannot change an
exit); deterministic IDs + key-order independence; registry integrity (exact
Goldi2/EU/Dip5/Twin specs); lazy enumeration + dedup + seeded sampling
(reproducible, distinct) including sampling a 11.5M virtual grid in bounded
memory; pause/cancel/resume-skip in the run loop; import demotion rules; and
replay fidelity — the TS exit sim reproduces the recorded exit price+reason
of ≥99% of the 252 real exported signals at registry parameters.

## Signal engine (2026-12-22) — real long/short setup generation

A separate, testable hypothesis layer in `src/signals/` that scans closed
candles for early long/short setups. It does **not** claim predictive edge:
it is an engineered, fully-auditable filter whose thresholds are fixed a
priori and whose every acceptance/rejection is logged with exact reason
codes. The Signals tab now opens on the engine; the CoinUp historical-alert
list remains under "Historical research".

### Pipeline (`engine.ts` — each layer visible on every card)

1. **Trigger** (closed candle only): one of 4 archetypes with independent
   long/short definitions (`strategies.ts` — shorts are never mirrored longs):
   - `pullback-long/short`: EMA50-slope trend context, dip touching the
     EMA20 zone within 5 bars, recovery close back on the trend side.
     Entry is a limit at the zone centre (EMA20); the recovery close is
     confirmation. SL below the swing low/high of the dip; TP1 = prior
     20-bar high/low before the anchor.
   - `ignition-long/short`: close breaks the prior 20-bar high/low on
     ≥1.4× median volume with EMA alignment. SL 0.5 ATR beyond the broken
     level; TP1/TP2 at ±2/±4 ATR.
2. **Market context**: trend regime (EMA20/50), volatility regime
   (ATR vs its 20-bar median), data-gap detection over the lookback.
3. **Feasibility**: median 20-bar turnover ≥ $100k (configurable). Missing
   or insufficient history blocks the symbol — never papered over.
4. **Risk filters (causal only)**: |close−EMA50| ≤ 2.5 ATR; |24h return| ≤
   15%; SL distance within [0.4, 3.5] ATR; entry inside/near zone; geometry
   ordering enforced (SL outside zone, TP beyond entry); RR to TP1 ≥ 1.5.
   Invalid geometry or thin liquidity ⇒ rejected with reason shown.
5. **Scoring** (`SCORING_VERSION = heuristic-v1.0.0`): one capped vote per
   indicator family — trend 25, momentum 25 (RSI zone/direction + MACD,
   mutually-exclusive branches), structure 20 (range break or EMA20
   support-hold/resistance-reject), volumeFlow 20 (volume × signed-volume
   close-location proxy — our own measure, **not** exchange CVD),
   volatility 10. Qualification needs score ≥ 60 **and** conflict points
   < 35 (conflicting families are recorded and shown, never hidden; they
   can veto). The score is a transparent heuristic, **not** a calibrated
   win probability, and is labelled as such everywhere it appears.
   Evidence is frozen at qualification: a QUALIFIED card always shows the
   score that qualified it.

### Lifecycle, dedup, honesty rules

- States: `candidate → qualified → triggered → expired / invalidated →
  closed (TP1/TP2/SL)`. Expiry after 24 bars (1H) / 24 bars (4H); a bar
  opening beyond invalidation invalidates before any fill (gap-through);
  same-bar SL/Tp ordering is SL-first (conservative, documented in code).
  Original qualification timestamp and prices are never rewritten.
- Repeated triggers of one setup merge into a single episode card
  (instrument+direction+timeframe+archetype+anchor); merges increment an
  "episode updates" counter instead of flooding the list.
- **Closed candles by default.** Live mode has an explicit PROVISIONAL
  toggle that evaluates the forming candle intrabar; those cards are
  labelled PROVISIONAL everywhere (list + chart). Sample replay is
  closed-bar only.
- **Truthful empty state:** when nothing qualifies, the UI says so and
  lists the top rejection reasons with counts. There is no daily quota.
- Chart overlays (entry zone band, SL, TP1, TP2, EMA20, EMA50, prior
  20-bar high/low) are individually toggleable on the chart detail page.

### Data sources

- **Historical sample**: chronological replay over the bundled 29-symbol
  1H archive (`public/data/market.json`, Binance Vision), 1H or aggregated
  4H. Auto-runs on open; deterministic.
- **Live futures**: top-40 instruments by 24h turnover from the active
  venue (Market mode must be Live), ≤300 fetched klines/symbol (OKX cap),
  chronological replay per symbol, episodes merged with previously stored
  records (localStorage `quantpro.signals.v1`, bounded). OKX kline volume
  is normalized to base units (volCcy) in the adapter so the turnover gate
  is in USD on every venue. Binance/Bybit remain geo-blocked from the
  build sandbox; where the venue is unreachable the scan reports the error
  and produces nothing rather than substituting another venue's data.

### Verification (`scripts/signal-engine-test.mts`, 37 assertions, all passing)

Hand-built scenario fixtures (pullback qualification + geometry, extension
filter, conflict visibility, independent short ignition, episode dedup,
full lifecycle incl. gap-through invalidation and SL-first close-out,
flat-market zero-signal period, missing/short/gapped data, invalid
geometry, family caps, provisional-vs-closed divergence), indicator
hand-checks (EMA/RSI/ATR), and **causality proof**: signals up to any
cutoff are byte-identical whether replayed over full or truncated history
(no future leakage). Real-data replay over the bundled archive
(20,880 bars): 1,102 candidate episodes, 74 qualified-ever —

| Setup | Qualified | Triggered | TP1 | TP2 | SL | Win % of closed |
|---|---|---|---|---|---|---|
| pullback-long | 11 | 9 | 4 | 0 | 5 | 44.4% (n=9) |
| pullback-short | 29 | 15 | 14 | 1 | 0 | 100% (n=15) |
| ignition-short | 25 | 21 | 8 | 2 | 11 | 47.6% (n=21) |
| ignition-long | 9 | 6 | 0 | 0 | 6 | 0% (n=6) |

These are descriptive statistics of one 30-day, 29-symbol window with
a-priori heuristic thresholds — small-n, single-regime, **not** evidence
of live edge (note ignition-long's 0/6 in this window). They are shown in
the UI with the same caveats. Browser-verified (390px, dark+light): engine
list/cards, chart overlays + toggles, history/candidate filters, live OKX
scan, persistence across reload. Paper trading from engine charts is
long-only (the paper portfolio's documented limitation); SHORT signals
are shown in full and blocked with an explanation, never flipped.

### Limitations

- Heuristic thresholds have not been calibrated out-of-sample; treat the
  score as a ranking/audit device, not a probability.
- Sample replay covers one month (Nov–Dec 2026) of mostly small-cap
  perpetuals; live scans re-derive "qualified ever" over ≤300 fetched bars,
  so live counts include fetched-history episodes, not just today.
- 1H/4H bars hide intrabar path risk; same-bar SL-first is a convention,
  not a fill guarantee. No fees/slippage/funding are modeled in signal
  lifecycle outcomes.

## Backtest workspace (Strategies > Backtest) — 2026-12-22

A quantitative testing engine over the four signal archetypes (pullback/ignition × long/short), replacing the old monthly-consistency-only panel (that check is kept as a collapsible section).

- **Pipeline**: phase-1 signal episodes on closed entry-TF candles (`runReplay` with lifecycle off) → chronological portfolio simulation on the finest available bars (1H exits for 4H entries when enabled).
- **Costs (never zero by default)**: taker fee both sides, adverse half-spread on every fill, slippage on market exits, modeled fixed funding at 00/08/16 UTC boundaries. Tick rounding against the trader; lot/min-notional enforcement from specs (venue instruments live; assumed specs for the sample).
- **Exits**: gap-through stops exit at the open; liquidation checked before SL (isolated simplification: distance = 1/leverage − maintenance); SL-first when SL and TP1 share a bar (flagged ⚠amb + counted); TP1-only exit, TP2 shown for reference.
- **Splits**: chronological train/validation/untouched-test. Parameter sensitivity runs on train only; cost stress on train+val; the test window is never optimized on. Lifetime config/test-evaluation counters with a Bonferroni α are displayed.
- **Presets**: Conservative (default: 0.5% risk, 5× cap, max 5 concurrent, ≤100% gross), Balanced (1%, 10×, max 10, ≤200%), and a clearly labelled **Reproduction** preset (3% margin × 25×) mirroring the research sweep settings — explicitly not a safe default.
- **Jobs**: Run All eligible / Run selected, progress, Cancel, Resume (keeps finished strategies), persisted results (`quantpro.backtest.job.v1`), JSON job export + per-view trades CSV. Controls lock only while running, with the reason shown.
- **Outputs**: split metrics (net PnL, return, win rate, PF, expectancy $/R, max DD, trades, exposure, losing streak, fees, funding), MTM/realized equity curves, trade-by-trade audit log with filters, walk-forward folds, sensitivity + cost-stress tables, regime breakdown, strategy correlation, joint portfolio with shared capital, and a reproduction panel that records deltas vs the research numbers instead of forcing matches.
- **Honesty boundaries**: the 18 registry families report INCOMPLETE (ML entry features + coefficients + historical funding are not bundled — exit-replay lives in the Engine tab). Sample results on the bundled 30 days are slightly negative under conservative costs (joint 40 trades, −1.3%, PF 0.93) — reported as-is.
- **Verification**: `scripts/backtest-test.mts` — 52 checks (PnL reconciliation, long/short math, fees, funding accrual/sign, gaps, liquidation cap, sizing modes, lot/min-notional, concurrency/exposure caps, determinism, metrics, real-sample integration). Engine (60) and signal (37) suites still pass.

## Paper portfolio + forward testing (Portfolio tab) — 2026-12-22

Replaces the v1 long-only paper store (`src/store.tsx`, removed). New module `src/paper/` (types / pure engine / React provider / screens). Old `quantpro.paper.v1` data is left untouched and never migrated silently; the v2 account starts empty until explicitly created with a chosen virtual balance.

**Paper account (ledger-driven)**
- Append-only ledger is the single source of truth for cash; isolated margin per position; entry/exit fees and modeled funding (fixed bps/8h, settles at 00/08/16 UTC) are explicit ledger entries. Equity = cash + reserved margin + unrealized (net of estimated exit fees). Liquidation losses capped at margin + fees.
- Entry from signal cards (⚡ Paper Trade, manual market fill at fresh observed price), from charts, from historical signals, or automatically: pending limit orders at the zone edge for newly detected live signals (attempted once, idempotent by episode key — duplicates are rejected even after close).
- Risk gates on every entry (incl. pending fills): account exists, kill switch off, daily loss limit (UTC), cooldown after closes, max open positions, one-per-symbol, gross exposure cap, margin availability, lot/min-notional. Risk % is fixed — it never increases after losses (no martingale). Kill switch blocks entries but does not auto-close; Close-all is a separate confirmed action.
- Live prices require a fresh ticker (stale blocks the trade); sample mode uses stale last closes, always labelled. Pending orders fill on observed zone touch, expire, gap-invalidate, or cancel manually.
- Persistence (`quantpro.paper.v2`) + startup reconciliation (funding catch-up, expiry, stop/TP/liq evaluation at current prices, note shown in UI). Reset requires a confirmation modal summarising what's being deleted; the final figures are archived as a tombstone and stay visible — losses are never silently erased.

**Forward testing**
- Sessions (start/pause/resume/stop, per-archetype or all eligible) capture qualified signals at actual first-detection time — only inside running windows; nothing is retroactively inserted (sample-mode replays therefore capture nothing). Records store strategy version + config fingerprint, intended zone/SL/TP, detection price, observed fill (zone touch on ticker prices), exit, and assumed costs on a fixed $10k notional.
- Per-family forward win rate / PF / expectancy ($ and R) / drawdown / counts / elapsed running time; protocol screen (4–6 weeks, ≥30 closed/family) labelled as screening thresholds, not proof; forward-vs-backtest comparison against the last stored backtest job with heuristic deterioration flags (≥10 closed required).
- Browser-only limits are disclosed in-app: scans every ~60s only while a session runs and the tab is open; closing/sleeping the tab pauses observation.

**Verification**: `scripts/paper-test.mts` — 84 checks (ledger identity, long/short PnL, fees, funding incl. catch-up, gaps, liquidation cap, sizing, margin/lot caps, duplicate prevention, daily limit, cooldown, kill switch, pending fills/expiry/cancel, tombstone reset, persistence round-trip, simultaneous signals, forward windows/fills/exits/stats/flags). Browser QA: empty-state honesty, create → signal-card trade → close, kill-switch block, reload persistence, gated reset with archive; live OKX: session captured 112 signals during a scan and auto-execution placed 4 pending limits.

## More tab — complete settings (2026-12-22)

`src/settings/MoreScreen.tsx` replaces the old stub sections. Every control is wired to live state; disabled controls always show their reason; destructive actions use confirmation sheets (no `confirm()`), and nothing requests notification permission on load.

1. **Exchange settings** — data source (sample/live), primary venue, explicit fallback venue (a fallback is always labelled in a persistent notice on Market/Exchange/Diagnostics — never silent), transport, validated custom proxy origin (saved → immediate re-probe), connection status (venue, status, transport, WS, latency, last-OK, scan age, STALE badge), venue health rows, re-probe / reconnect with disabled reasons, one-tap connect to a healthy alternative when the primary is unavailable.
2. **Market universe** — sample scope (all/majors), quote currency, contract-type switches (USDT vs non-USDT perpetuals; the last enabled type cannot be removed), minimum 24 h turnover, validated include/exclude symbol lists. Filters apply to the Market list and to the live signal scan universe; scan coverage (eligible/tickers/failed/excluded, progress bar, scan time) with rescan actions.
3. **Signal filters** — persisted engine configuration (`scoreThreshold`, `minRrToTp1`, validity window = max signal age, EMA50-distance and 24 h-return extension limits, advanced conflict-veto + median-turnover gates) used by every subsequent scan — verified live: threshold 100 → 0 qualified, defaults → 74. Direction + timeframe are shared with the Signals screens. Historical-research ML-probability floor kept separate (0.50 narrows 252 → 4). **Saved filter sets** (name, save/apply/delete with two-tap delete) bundle all of the above plus universe filters and the correlation cap.
4. **Scoring** — editable engine family weights (trend/momentum/structure/volume flow/volatility, with live share % and an all-zero warning) and research-card weights (prob/win/PF) with a worked live preview; correlation cap (max active signals per symbol+direction, suppressed cards behind an explicit toggle); formula explanation; reset to defaults.
5. **Risk** — same paper settings store as Portfolio: presets (Reproduction requires a second tap), risk %, leverage cap, max positions, gross exposure, daily-loss and max-drawdown limits, pause/resume entries, and an emergency-stop kill switch behind a confirmation sheet. All edits are audited in the paper trail.
6. **Notifications** — in-app alert hub (toasts auto-dismiss after 9 s + session history in this section) for newly qualified/triggered signals, optional sound, optional browser notifications (permission requested only from the toggle; denied/dismissed states are explained with the browser-settings remedy; test buttons for both channels), configurable cooldown and duplicate suppression (pure gating logic in `src/settings/notify.ts`). The section states the browser background limits plainly (no push server, tab must stay open).
7. **Appearance** — Dark/Light/**System** (follows the OS live), Comfortable/Compact density (app-wide CSS), chart defaults (timeframe, EMA/VWAP/volume/levels) that seed newly opened charts and sync back when toggled inside a chart.
8. **Data & backup** — on-device storage inventory by key; versioned exports (`quantpro.settings` v2, `quantpro.backup` v1 incl. paper + forward state, raw paper JSON); strict import validation (`src/settings/backup.ts` — unknown schema/version, wrong types and out-of-range values reject the whole file and change nothing; backup import restores preferences + paper risk settings, never the ledger); clear-cache and reset-preferences confirmation sheets; paper-account reset sheet with account summary, optional backup-download-first, and an acknowledgement gate (the archived tombstone remains in Portfolio).
9. **Diagnostics** — feed health per venue, fallback/stale/offline badges, last market scan + coverage, last signal scan summary, strategy-engine worker status (status/transport/processed/elapsed/checkpoint with working Pause/Resume/Cancel), aggregated errors with sources, retry actions with disabled reasons, app version/build info.

**Persistence**: UI state migrated in place (`quantpro.ui.v1`, schema v2) — v1 theme/weights/universe/market prefs are preserved and deep-sanitized on load (`sanitizeUiState`); invalid stored values fall back to defaults field-by-field. Search across sections, persistent ★ favorites, loading skeletons (initial load, probing, scanning), empty states for search/favorites/saved-filters/alerts/filters, stale badges, and labelled controls throughout. Coverage gaps that remain by design: live order placement stays disabled (no server-side signer in a browser app), and browser notifications cannot fire while the tab is closed.

**Verification**: `scripts/settings-test.mts` — 49 checks (v1→v2 migration, garbage sanitization, universe-filter matching, backup round-trips + rejection cases, alert cooldown/dedupe). Browser QA (390 px, Playwright): 60 + 9 + 18 assertions — every section exercised, settings changed and reloaded for persistence, invalid numeric/proxy/symbol input rejected with revert, import of invalid/wrong-schema/valid files, clear-cache and reset confirmation cancel/confirm paths, kill-switch sheet gating, denied *and* granted notification-permission flows, offline labelling with disabled live retries, live fallback-venue labelling (Binance primary → OKX fallback notice), signal-config effect on a real rescan (100 → 0 qualified; defaults → 74), correlation-cap suppression, chart-default effect. Zero non-venue console errors. Regressions: paper 114, execution 21, backtest 52, engine 60, signals 37 — all passing; typecheck and production build pass.

## Engineering audit (2026-12-22) — defects found, fixed, regression-tested

Full-app audit: static scan of every route/component/store/adapter/worker,
in-browser reproduction of each suspected defect, fixes with regression tests
(`scripts/audit-test.mts`, 35 checks), then typecheck + all suites + production
build + visual QA at 360/390/768/desktop in dark and light.

Fixed defects:
1. **Corrupt persisted state crashed the app** (blank error boundary) in five
   loaders — paper account (`s.pending is not iterable`), live signal records
   (`reading 'venue'` on a null row), backtest job (`job.strategies.some`),
   market cache (`reading 'base'`), engine checkpoint (crash on load).
   All loaders now sanitize structurally (`sanitizePaperState`,
   `sanitizeLiveRecords`, `sanitizeBacktestJob`/`sanitizeCounters`,
   `sanitizeCheckpoint`, row-validated `hydrateCache`): malformed rows are
   dropped, bad numbers fall back to defaults, wholesale-corrupt shapes are
   discarded to an honest empty state. Well-formed state passes through.
2. **Paper freshness used the wrong clock**: compared exchange timestamps to
   local now. Now uses receipt time (`receivedAt`) via `isTickerFresh`, so
   venue clock skew can't mislabel fresh/stale prices.
3. **Market service lifecycle**: `online`/`offline` window listeners were
   anonymous and never removed in `dispose()` (leak on remount); ticker
   polling had no in-flight guard, so slow venues stacked overlapping polls;
   WS `onerror`+`onclose` could double-schedule reconnects. All fixed
   (named handlers removed on dispose, `refreshing` guard, single-down guard).
4. **Research score weights ignored saved settings** on Market opportunity
   cards (hardcoded 5/3/2); now reads `ui.weights` like every other surface
   (verified in-browser: PF-only weights change the rings).
5. **Clearing a numeric field persisted 0** in Portfolio/Backtest number
   fields and Engine seed/limit (`Number('') === 0` — e.g. leverage 0).
   Draft-string commit pattern (as in More) now applied; blank reverts.
6. **360px horizontal overflow**: Market opportunity card (price + score ring)
   and Signals header toggle row overflowed the viewport. Fixed with
   shrinkable flex children/ellipsis (price carries a `title`) and wrapping
   header. Verified clean at 360 on all five tabs.
7. **Desktop/tablet shell stuck at 480px**: widened fluidly to 760px at
   ≥768px (nav tracks shell); sheets/modals stay 480px centered.
8. **Candidate signals**: the disabled paper-entry reason was hover-title
   only; a visible explanation line now renders on candidate cards.

Verified clean (no change needed): no secrets/API keys in client code; no
TODO/dead handlers; spot markets never substituted (perpetual-only venue
filters); indicators and replay are causal (no lookahead); adapter layer has
12s fetch timeouts, bounded concurrency, capped backoff, Retry-After honoured,
geo-block fail-fast; WS reconnect backoff capped with timers cleaned up.

Known limitations (unchanged, honestly labelled in-app): no ESLint config in
repo (strict `tsc` with `noUnused*` is the gate); main bundle ~551 kB triggers
the Vite chunk-size warning (warning only); live trading remains disabled by
design (`DisabledLiveAdapter` → `LIVE_DISABLED_NO_SIGNER`, no signer/server);
registry families are backtest-evidenced, not live-trading eligible; Binance
geo-block (451) in some regions falls back per More → Exchange settings.

Test results (2026-12-22): typecheck PASS; paper 114/114, execution 21/21,
settings 49/49, backtest 52/52, engine 60/60, signal-engine 37/37,
audit 35/35 (368 checks); production build PASS. Browser QA: corrupt-state
recovery (5 cases), clear-field, weights effect, 360/390/768/desktop ×
dark/light overflow scans (all clean), slow-network (4s delay), full API
failure, offline labelling, real-universe long symbols at 360, engine batch
responsiveness (pause/cancel covered by unit tests; worker completes the
10,368-candidate enumeration in ~2s, too fast to race in-browser).

## All-coins market, deep scan, Binance redesign, trading chart (2026-12-22)

- **All coins, small & large**: Market → Live futures now lists the *entire*
  scanned USDT-perpetual universe (573 on OKX at audit time), not a top-N
  slice: default sort by 24h turnover with change/name sorts, incremental
  "Show more coins" (+150/render) instead of the old hard 150 cap. Sample mode
  lists all 29 bundled symbols honestly labelled as the historical sample.
- **Deep scan** (Signals → 🔍 Deep scan): sweeps every archetype (now 10) on
  the latest *closed* bar of each symbol — all bundled symbols in sample mode;
  top-100/250 or all USDT perpetuals by turnover in live mode — with progress,
  cancel, and results ranked qualified-first then score, rendered as full
  signal cards (geometry, gates, paper entry). Same causal engine/gates as the
  live scanner; nothing bypasses qualification.
- **Six new archetypes** (separate long/short definitions, closed-bar causal):
  EMA-cross up/down (fresh EMA20×EMA50 cross + RSI/volume confirmation),
  RSI oversold/overbought reversal (turn after <32/>68 extremes),
  squeeze breakout/breakdown (ATR compression ≤0.75× median resolving through
  prior 20-bar extremes on volume). Wired everywhere automatically: engine,
  replay stats, deep scan, backtest strategy list, forward-test capture.
  Fixture + causality tests in `scripts/signal-engine-test.mts` (49 checks).
- **TradingView-style chart**: crosshair with live OHLCV legend and axis price,
  drag to pan, wheel/pinch/button zoom anchored at cursor, double-click or
  ⟲ reset, keyboard pan/zoom (arrows/+/-/0) when focused, live last-price
  dashed line from the venue ticker (live mode; klines already refresh every
  20s). Zoom/pan window is anchored to the right edge so streaming bars append
  naturally.
- **Binance design system everywhere**: primary yellow updated to #FCD535,
  semantic greens/reds aligned to #0ECB81/#F6465D across chart/cards/badges;
  Portfolio rewritten on the `.bn*` component set (hero equity card with
  curve + Realized/Unrealized/Available strip, risk-control check rows with
  ok/blocked states, LONG/SHORT side chips, key-value detail rows, bottom-sheet
  reset modal with acknowledgement gate) — all prior behaviors preserved
  (kill switch, close-all arm/confirm, pending entries, audit ledger,
  archived resets, forward testing). Minimal modern layout follows the
  reference photo structure (stat tiles, score rings, thumb-nav) with real,
  computed data only.

Verification (2026-12-22): typecheck PASS; paper 114, execution 21, settings
49, backtest 52, engine 60, signal-engine 49, audit 35 — all PASS; production
build PASS. Browser QA: live all-coins (573, show-more, sorts), sample deep
scan (29/29 scanned, 7 triggers), live deep-scan progress + cancel, chart
crosshair/pan/zoom/wheel/reset, new archetypes in backtest + forward lists,
Binance portfolio (open/close position), 360px overflow clean on market,
chart, deep scan and portfolio; light + desktop spot checks clean.

## Auto-populate, background patch updates, auto-trade, evidence cards, performance (2026-12-22)

- **Live signals auto-populate by default:** entering Live mode runs one full
  scan of the top-40-by-turnover universe automatically (per venue|timeframe);
  no manual "Scan" press needed. The scan summary labels itself
  "auto-populated".
- **Background patch updates (real-time):** every 20s (and on tab-return) a
  small rotating batch of 8 symbols is re-checked. Klines come from a new
  TTL cache (`cachedKlines(symbol, tf, limit, maxAgeMs)`, 300/400-bucket keys,
  800-entry eviction), symbols whose last closed bar hasn't rolled are
  skipped entirely, and only new/changed records are merged (`advanceRecord`
  is idempotent — unchanged records keep object identity, so unchanged cards
  don't re-render). The paper engine's 60s refresh uses the same patch path.
  Venue/timeframe changes abort in-flight batches via a generation guard.
- **Auto-trade ready signals:** paper auto-execution now defaults ON
  (`DEFAULT_PAPER_SETTINGS.autoExecute = true`). Ready = qualified (not
  candidate), closed-bar confirmed, non-provisional, unexpired, valid
  geometry; kill-switch, pause, duplicate and no-account guards unchanged.
  Portfolio shows the ON state and the toggle still works. Live order
  placement remains disabled by design (no browser signer).
- **High-score emphasis:** live list sorts by composite score (0–100) first;
  cards scoring ≥70 get a gold highlight border; the top-3 visible signals
  carry `#1/#2/#3 ★` rank pills; a "★ Score ≥70 (n)" filter pill is available.
  Scores remain the versioned heuristic — nothing is inflated.
- **Per-card evidence (before you trade):** every signal card shows
  "🧪 Backtest" (last Backtest job for that setup: n trades, win %, PF,
  return %, fees/funding/slippage included — or an honest "not run yet" /
  "n=0" state) and "◎ Forward test" (closed paper-forward outcomes for that
  setup: n, win %, PF, net $ — or "0 closed forward samples yet"). Pure
  helpers live in `src/signals/evidence.ts`.
- **Performance:** code-split via React.lazy — initial JS 551 kB → 350 kB
  (gzip 167 → 113 kB); screens (86 kB), PortfolioUi (37 kB), BacktestUi
  (39 kB) and MoreScreen (68 kB) load on demand. TTL klines cache avoids
  refetching unchanged series.
- **Verified:** 8 suites = 401 checks PASS (new `perf-test` 21: TTL cache
  bucketing/expiry, auto-trade default, evidence math/honesty); tsc + build
  PASS; browser QA 18/18 (lazy chunks fetched, auto-execution ON by default,
  evidence strips with honest empty states + seeded real numbers, rank pills,
  live auto-populate completing unprompted with 12+ cards, 360px clean after
  pill-row and card-header flex fixes) + 4/4 (light theme, desktop). Venue
  451/403 discovery failures in sandbox geo are handled by transport fallback
  (OKX live verified). Screenshots: `qa/build4-*.png`, `qa/build5-*.png`.

## Apple redesign — native mobile shell (2026-12-22)

Per user direction (minimal scope, dark-first Apple, 4 tabs): the Binance-era
landing-page look is replaced by an Apple/iOS design system mapped from
`DESIGN-apple.md` — dark-first (black canvas, #272729 tiles, Sky Blue
#2997ff), light variant = parchment #f5f5f7 + white cards + Action Blue
#0066cc. Frosted sticky header and tab bar (`saturate(180%) blur(20px)`),
SF/system font stack with tight tracking, pill buttons, 18px cards with
hairlines, no chrome shadows.

- **Shell:** 4 tabs — Market · Signals · Portfolio · More (Strategies tab
  removed). Large-title screen headers, iOS segmented controls everywhere.
- **Signals:** compact cards (score ring, symbol, direction tag, status chip,
  chevron) with a one-line Entry/TP1/RR/expiry summary; tap to expand for
  geometry, evidence chips, backtest + forward evidence strip, context,
  lifecycle and trade actions. Sub-tabs are a segmented control
  (Active/Qualified/Candidates/History with counts). High-score (≥70)
  signals start expanded with the gold highlight border.
- **Portfolio:** real portfolio layout — value hero with return vs start,
  equity curve, Realized/Unrealized/Available stats; quick-controls card
  (auto-execution switch, kill switch, close-all, risk status rows);
  segmented Positions/Orders/History/Forward sub-tabs with compact
  expandable rows; risk & cost settings, audit ledger and danger zone
  collapsed into disclosures. No form walls.
- **Market:** large title, segmented source/sort controls, compact 18px
  tiles and rows, pill search.
- **More:** minimal grouped settings list (Appearance theme segmented,
  alert switches, Export backup, confirmed Reset, About). ~120 lines
  (was 1,323).
- **Removed surfaces (minimal scope):** Deep Scan, Historical research,
  Strategies/Engine/Backtest workspace (`BacktestUi.tsx` deleted;
  `DeepScanView` deleted). Logic modules and stored settings (scoring
  weights, universe filters, signal gates) remain in the store with their
  defaults still applying; the per-card evidence strip still reads the
  last stored backtest job honestly when one exists.
- **Verified:** 8 suites = 401 checks PASS; tsc + build PASS (MoreScreen
  chunk 68 kB → 4 kB; BacktestUi chunk gone); browser QA 24/24 (dark
  default black canvas, 4 tabs, chart open/back, compact collapsed cards
  expanding to evidence, portfolio hero + ON switch + sub-tabs + collapsed
  settings, light theme parchment, 360px/desktop overflow-clean after
  seg/header flex fixes). Screenshots: `qa/apple-*.png`.

## Native feel, auto signals, real Binance trading (2026-12-22)

Follow-up to the Apple redesign, driven by a deep-scan QA pass:

- **Native-app feel**: glassmorphism cards (translucent fill + sheen + backdrop blur)
  over an ambient tinted backdrop; page-push transitions between tabs (`pagein`) and
  expand animations on signal cards; press states throughout. **LONG cards glow green,
  SHORT cards glow red** (border tint + outer backlit shadow + directional gradient);
  hi-score (≥70) cards keep the blue ring *and* the directional glow/border.
- **Speed / no manual scan**: default data mode is now **live** (was sample), so the app
  connects and auto-populates on boot, then patch-updates in the background. Signals
  appear without pressing anything (60 cards in ~8s in QA); the big scan button is now a
  small "↻ Full rescan" affordance. Sample replay is deferred until Signals is first opened.
- **Real Binance USDⓈ-M trading** (`src/live/`, Portfolio → Live):
  bring-your-own-keys config (API key/secret, testnet **default** / mainnet, optional
  "remember on this device"); HMAC-SHA256 signing locally via WebCrypto — no QuantPro
  server. Signed account/positions/open-orders views with 12s refresh; manual order
  ticket (market/limit, leverage, qty, optional TP/SL brackets as reduce-only triggers)
  with a confirmation dialog (mainnet gets an extra red warning); "Trade on Binance"
  button on qualified/triggered live signal cards pre-fills the ticket symbol.
  **Auto-trading** can be armed: qualified, non-provisional live signals first detected
  while armed are entered as zone-edge LIMIT + SL/TP brackets, risk-sized from the paper
  risk settings and rounded to exchange filters. Guards: kill switch blocks entries,
  mainnet auto-trading needs a typed CONFIRM, each signal is attempted at most once
  (persisted), every action/skip/error lands in an audit trail in the panel.
  Friendly Binance error mapping (e.g. -2014 key format, -2015 key/whitelist, -1021 clock).
  Security notes shown in-app: trade permission only, withdrawals OFF, IP whitelist where
  possible, start on testnet; remembered keys live in this browser's localStorage.
  Dev preview proxies `/x/btest` (testnet) and `/x/binance` (mainnet); production builds
  call Binance directly (no proxy). New pure-logic suite: `scripts/live-test.mts` (33 checks).
- **Deep-scan fixes**: 360px overflows fixed on Signals (provisional chip row) and Market
  (live turnover rows: symbol/meta truncation, price/percent never squeezed; tiles clip
  cleanly); LONG/SHORT border now wins over the hi-score blue; stale "paper only / live
  disabled" copy in More → About and elsewhere updated to reflect the real integration.
- **QA (deep1, 25/25 PASS)**: boot-to-title ~1s (dev), live signals auto-populate with no
  scan press, glass + green/red glow verified via computed styles in dark and light,
  card expand, Live panel testnet default, ping latency, bad-key connect surfaces the
  friendly -2014 error from the real testnet (proves the signed pipeline), remembered-key
  persistence across reload, 360px + desktop overflow-clean on all four tabs, zero
  page/console errors (expected sandbox geo-block resource errors excluded).
- **Gate**: paper 114, execution 21, settings 49, backtest 52, engine 60, signal-engine 49,
  audit 35, perf 21, live 33 = **434 PASS**; `tsc --noEmit` clean; production build passes.

## Hundreds of signals, cooldowns removed, bulk background patches (2026-12-22)

- **Scan universe 40 → 200 symbols** (top by 24h turnover): QA scan = 200 symbols,
  79,468 bars, 6,122 candidate episodes, **451 active** signals (LONG 2,964 / SHORT 3,158
  incl. candidates). Persistence cap for terminal records raised 150 → 600.
- **Bulk background updates**: full scans now run 6 workers and **bulk-commit every
  30 symbols** (signals stream in during the scan instead of one end-of-scan render;
  first cards ~9s in QA). Patch cycles process **48 symbols per 20s tick** (was 8) with
  a 4-minute klines cache TTL, so unchanged symbols are skipped cache-only and each patch
  commits once. Patch copy now reads "top-200 by 24h turnover".
- **Display**: the hard 60-card slice is gone — Signals renders in batches of 200 with a
  "Show more signals (N more)" button (reset on filter/search changes).
- **Cooldowns removed everywhere**: notification push cooldown 60s → 0 (alerts immediate,
  stored values ignored); paper-trading after-close cooldownMin 15 → 0 (forced in
  sanitizer so existing accounts are covered; the engine's COOLDOWN path still works if a
  preset ever sets it); research-sweep busyCooldownSec 1800 → 0 (registry + exitSim default).
  Duplicate-episode protection (same signal never double-entered) intentionally remains.
- **QA (deep3, 7/7 PASS)**: streamed bulk commits, top-200 summary, 200→400 reveal,
  Candidates batch renders, 360px overflow-clean with hundreds mounted, zero page errors.
- **Gate**: all 9 suites pass (settings-test A4 updated to cooldownSec === 0), tsc clean,
  production build passes.

## Multi-exchange aggregation, combined coin cards, confluence badges (2026-12-22)

- **All exchanges as aggregators + fallback** (market service): the primary venue still
  drives prices, but instruments/tickers are now aggregated from **every reachable venue**
  (Binance, Bybit, OKX) into `snapshot.venueInstruments/venueTickers`, refreshed on connect
  and every ~2 min of polls. Runtime failover: 3 consecutive failed polls trigger a re-probe
  and another venue automatically becomes the fallback (notice surfaced). Klines are cached
  per-venue (`getKlinesForVenue`, cache cap raised to 2,000 entries).
- **Signals scan aggregates**: universe = union of coins across venues (top-200). Each coin
  is scanned on its best venue at **1H + 4H** and on the best fallback venue at 1H, with
  per-coin venue fallback if klines fail. A fast primary-only scan paints first; once other
  venues' instruments land, an aggregated re-scan merges in automatically.
- **No duplicate coins**: detections are combined per coin+direction into ONE card
  (`mergeConfluence`; winner prefers live status > venue > score). Other detections fold
  into a compact "Also detecting" list in the expanded card. Paper/live auto-trading sees
  the same single record, so a coin can never be entered twice from confluence duplicates.
- **Confluence badges, no timeframe tabs**: the 1H/4H tab switcher and the TF display
  filter are removed from Signals. Cards badge every agreeing exchange (OKX/BINANCE/BYBIT),
  each timeframe detected, and "⇄ N families agree" (distinct strategy families for that
  coin+direction); the expanded body spells out the confluence. Everything stays compact.
- **QA (deep4, 10/11)**: 200 cards rendered, 200/200 unique coin+direction, 200/200 with
  both 1H+4H badges, families badges on all cards, 360px clean, zero page errors. The one
  failure is environmental: this sandbox's egress is geo-blocked by Binance (451) and Bybit
  (403) even via the dev proxies, so only OKX contributed during QA (summary honestly reads
  "primary venue only (other exchanges unreachable)"); on a normal network the same code
  aggregates all three and badges show multi-exchange agreement. perf-test cache-key seeds
  updated for venue-prefixed keys. All 9 suites pass (434 checks), tsc clean, build passes.

## Market/Chase on limit orders + badge-summarized cards (2026-12-22)

- **Live limit orders** (Portfolio → Live → Open orders): entry LIMIT rows now carry
  **Market** (cancel +immediate market replacement for the remaining qty) and **Chase**
  (cancel + re-place at the current Binance mark price, tick-rounded) buttons behind a
  confirmation dialog; bracket/reduce-only orders keep Cancel only. Both actions respect
  the kill switch, preserve reduce-only, audit every outcome (incl. the honest
  "cancelled but replacement FAILED" case), and surface Binance errors verbatim.
- **Paper pending limits** (Portfolio → Orders): same Market/Chase affordances —
  Market fills now at the fresh observed price through the normal risk-checked entry
  path (refused at/past invalidation); Chase re-prices the limit to the current price
  (also refused past invalidation). Both are engine functions with audit entries.
- **Badge-summarized signal cards**: expanded bodies no longer use prose paragraphs —
  score/version/qualified/updates render as chips, outcome as chips, and market context
  (trend, volatility, EMA50 distance, 24h change, median turnover, RR) as a 6-tile stat
  grid; folded sibling detections are one compact line each with TF/venue badges. The
  redundant confluence sentence was removed (header badges carry it). Live/paper order
  rows likewise badge type/qty/price/trigger/status instead of long muted text.
- **QA (deep5, 7/8 + follow-up probe)**: expanded card shows Score chip + 6 stat tiles
  with no prose (the one initial failure was the probe collapsing an auto-opened card);
  paper flow exercised end-to-end — 5 auto pending limits appeared, Chase re-priced one
  (audit message confirmed), Market filled another into a position. Live Market/Chase
  share the already-verified signed cancel/place pipeline but need real keys to exercise
  (same sandbox geo-block caveat as before). 360px clean, zero page errors. All 9 suites
  pass (434 checks), tsc clean, build passes.

## Depth, highlights & interactive charts (Dec 22 polish)

Guided by the `ui-skills` CLI (`npx ui-skills get baseline-ui`, `get beautiful-shadows` —
read-only skill guidance, nothing installed into the app).

- **Depth** — layered neutral shadow scale (`--sh-sm/md/lg`) on cards, hero and pills;
  tabular numerals for all money/price data.
- **Highlights** — the #1-ranked signal card gets a `top-pick` glow so the most important
  thing to look at is obvious at a glance.
- **Candle chart (TradingView-style)** — crosshair w/ OHLCV legend + timestamp, price-axis
  tags, horizontal gridlines, time-axis labels, drag pan, wheel/pinch zoom, double-click
  reset, keyboard nav, EMA/VWAP/level overlays, live last-price line.
- **Interactive equity chart** — scrub across the curve: dashed cursor, point dot, live
  readout (date/time, $ value, % vs range start); gradient fill, gridlines, pulsing live-end
  dot; respects `prefers-reduced-motion`.
- **Portfolio (Binance-pattern layout, Apple colors)** — big equity with hide-balance eye
  toggle, all-time % vs start + computed Today P&L badge, `1D/1W/1M/3M/1Y/ALL` range pills
  driving the interactive equity curve, and 4 quick-action tiles (Signals / Live trade /
  Market / More) stacked in the hero like a real app. Quick actions dispatch `qp:nav` /
  `qp:goto-live` and work in paper and live modes.

## UX laws applied (posters: 5 laws, 20 laws, mobile-nav rules)

Audited the app against the law posters and fixed the violations, measured in-browser:

- **Fitts's Law** — every interactive target is now ≥44 px tall: tab bar 56 px, segmented
  controls, chips, pill buttons (Market/Chase/Cancel), chart zoom/pan/reset, toast dismiss.
  Verified by measuring rendered heights in Playwright (all ≥44, tabs 56).
- **Hick's Law / Tesler's Law / Occam's Razor** — removed dead disabled `1m/5m/15m` chips
  from the chart timeframe row (choices that did nothing); advanced portfolio sections stay
  collapsed in `<details>`; "Closed candles only" is now an info pill, not a fake button
  (Law of Similarity: buttons look like buttons, labels look like labels).
- **Jakob's Law + mobile-nav rules** — bottom tab bar with icon + short label; the current
  tab is now filled blue with a tinted background (not just color); primary actions live in
  the thumb zone.
- **Doherty Threshold** — ≤150 ms ease-out press feedback (scale) added to seg/pill/chip
  buttons alongside the existing `.btn`/`.tab` states; visible focus rings everywhere.
- **Miller's Law (7±2)** — info is chunked: 6 stat tiles max on signal cards, 4 status tabs,
  hero stats in groups of ≤4.
- **Goal-Gradient / Zeigarnik** — the Signals scan now shows a moving progress bar under the
  progress text while it runs.
- **Serial Position / Von Restorff / Peak-End** — top pick first and glowing; toasts confirm
  fills; already in place from prior rounds and kept.
- **Inclusive design** — focus-visible outlines on all new controls; `prefers-reduced-motion`
  disables the scan-bar animation.

## Losses audit, backtest lab, forward test, on-the-fly history, bias cheat sheet

Measured on the bundled sample (29 symbols, 1H bars, 17 Nov – 16 Dec 2026) by replaying
every archetype through the real simulator ($10k, 0.5% risk, fees+spread+slippage+funding):

- 68 qualified signals → 49 trades, **30.6% win rate, −$726**.
- `ignition-long`: 7 trades, **0 wins, −1.56R avg**. `ignition-short`: −0.26R avg.
  Only `pullback-short` was positive (+0.25R). Only 3 of 68 qualified signals score ≥70,
  yet auto-execution previously had **no score floor, no history check and no bias check** —
  it auto-traded every qualified signal, including counter-trend ones. That was the loss machine.

Fixes shipped:

- **Auto-execution gates** (Portfolio → auto-execution card; manual trades unaffected):
  score floor (default 70+, picker 60/70/80), “proven setups only” (skips archetypes with
  negative sample expectancy, n≥10), “trade with market bias”. Every skip is logged with its reason.
- **Backtesting lab** (More → Backtesting lab, or tap a card's Hist badge): strategy/symbol/
  timeframe (1H/4H), capital and risk per trade; real bar-by-bar replay on closed candles,
  simulated exits; return, win rate, profit factor, max drawdown, expectancy, equity curve,
  trade list.
- **Forward test** (lab toggle): headline metrics from the last 40% of history only
  (out-of-sample); train-vs-forward comparison always shown. No lookahead anywhere.
- **History on every signal card, generated on the fly**: replay stats per archetype+direction
  (win%, avg R, n) computed in-browser at load and shown as a colored badge; tap opens the lab
  prefilled with that setup. Small-n setups show their n honestly.
- **Market glance bias cheat sheet** (top of Market): BTC/ETH 4H EMA trend, breadth (% coins up),
  majors' average 24h, funding average → verdict (−100..+100) with a plain stance line.
  Signals screen shows the bias pill + a Bias filter (aligned first); counter-trend cards are
  badged and dimmed; auto-execution skips them while the filter is on.

## Deep-scan reconfiguration (Dec 23): sweep, geometry fixes, new verified strategies

Method: replayed all archetypes on the bundled sample (29 symbols, 1H+4H) at a loose
score-50 pool, swept score floors (65/70), trend-regime filters, distance/return filters,
TP/SL exit scaling (×0.7/×1.25/×1.3), hold length — every variant judged on the train
window AND the untouched forward window. Only configs positive on both were kept.

Findings & changes:
- **Geometry fixes**: ignition/squeeze now require real extension through the level
  (≥0.15/0.10 ATR), a rising/falling EMA50, and wider stops (1.0/0.75 ATR beyond the level
  instead of 0.5/0.25). Ignition-short flipped from −0.26R to **+0.47R (64% wins)**.
- **RR floor**: momentum / rsi-band / vwap-reclaim / ema-cross detectors now guarantee
  TP1 ≥ 1.8R from the stop — `RR_TOO_LOW` was their #1 rejection reason.
- **6 new archetypes** (16 total): MACD momentum continuation, RSI band ride, VWAP reclaim
  (long+short each). Momentum-short verified: **61% wins, +0.37R, n=36 (1H)**.
- **Disabled proven losers** (never signalled or auto-traded): `ignition-long` (0% wins originally),
  `pullback-short`, `momentum-long` — negative on both windows, no variant rescued them.
- **ema-cross / rsi-reversal** still produce ~no qualified signals on the sample
  (EXTENDED_ATR / CONFLICT_VETO gates) — tested, dormant, and auto-blocked as unproven.
- **Auto-execution "proven only" is now strict**: needs score ≥ floor (default 70),
  bias alignment, AND sample history n≥10 with avgR ≥ 0. Today that admits only
  ignition-short and momentum-short setups; everything else is manual-only with honest badges.

Verified shipped-defaults results (sample, $10k, 0.5% risk, costs modeled):
- 1H combined: **+9.0% return, 49.4% win, PF 1.41, MDD 7.6%, +0.22R expectancy** (81 trades);
  forward window: +3.7%, PF 1.37.
- 4H combined: +0.9%, PF 1.11, MDD 4.3%; forward +1.3%, PF 1.24.
- Pooled: 114 trades, 45.6% win, +0.17R. (Baseline before reconfiguration: −7.3%, 30.6% win.)
- Qualified signals on the 1H sample rose 68 → 96 despite disabling 3 archetypes.
Caveat: one-month sample in a falling market (shorts favored); both-split discipline is
applied, but treat per-archetype numbers as estimates, not promises. Tune risk%/concurrency
in the lab to your drawdown tolerance.

## Round 2 deep scan (Dec 23): new indicators, 10 more strategies, 500%-ROI dials

New causal indicators added to the bundle: EMA9, EMA200, ADX(14), Stochastic(14,3),
Bollinger(20,2) with %B and width, ROC(12). Ten new archetypes tested (trend-ride,
bb-walk, donchian-ADX, stoch-turn, engulfing — long+short each), all swept on the
train+forward discipline at a score-50 pool (1H+4H).

Verified winners added to the live engine:
- **bb-walk-short**: +0.76R avg (n=108 pooled @50); @60 1H **+1.13R, 48% win**.
- **trend-ride-short**: +0.31R/+0.35R fwd; @60 1H +0.66R. Long twin has ADX≥20 baked
  (sweep-verified lift) and runs 64% win in the pooled sweep.
- **vwap-reclaim-long**: +0.35R, forward +2.22R (RR-floor revival: pool 2 → 41 entries).
- **donchian-short**: thin but positive both splits; manual-only until history matures.

Disabled after testing (negative or dormant on both windows): bb-walk-long, engulf-long/short,
rsi-band-long/short, stoch-turn-long/short, donchian-long, ema-cross-long/short,
vwap-reclaim-short, squeeze-long/short, rsi-reversal-long/short. **8 enabled archetypes remain.**

Key calibration fix: the 1.8R target floor overshot (engine gate is 1.5R) and diluted
momentum-short (+0.35R → +0.10R); at 1.5R it recovered (+0.13R all, +0.23R forward, 52% win).

Shipped defaults, all archetypes, sample (lab-verified in-app):
- 1H: **+41.2% return, 55.2% win, PF 2.24, MDD 6.9%, +0.62R expectancy** (116 trades);
  forward window +20.3%, 57.4% win, PF 2.59.
- 4H: +2.8%, PF 1.29; forward +3.8%, PF 1.95. Pooled: 154 trades, 53.2% win, +0.51R.
- Lab dials added: **Target scale** (0.7× closer targets → 57.8% win, PF 2.00) and
  **risk presets 0.5/1/2%** — at 2% risk the sample compounds to **+239.7%** (≈4× drawdown too).
- 500% math: at +0.62R/trade expectancy compounding, 500% needs ~1,160 trades at 1% risk
  or ~590 at 2% — i.e. this sample's edge sustained for months, not a month. Drawdown scales
  with risk; 2%+ on 10 concurrent positions can hole the account in a bad regime. Dial, don't double.
Caveats: one-month falling-market sample (shorts favored); 80+ variants were screened —
forward-split discipline reduces but cannot eliminate selection bias. Treat numbers as estimates.

## Strategy performance summary

Win/loss results for every archetype (enabled + disabled), portfolio backtests, ROI dials
and the 500% compounding math live in **`../docs/STRATEGY-PERFORMANCE.md`**.
Reproducible sweep scripts are in `../research/`; QA screenshots in `../qa/`.

## Round 3 — master multi-agent audit, repair & validation (23 Dec 2026)

Full protocol and honesty corrections. See `../docs/DEFECT-REGISTER.md` (12 tracked
findings, incl. root causes of past losses) and `../docs/EXPERIMENT-LOG.md` (permanent
reproducible record, including failed variants).

- **Terminology fixed everywhere:** the lab's second 60/40 window is now labelled
  "Forward window (last 40%)" with an explicit note that it informed selection and is
  **not an untouched holdout** (none exists in the bundled data). Docs (`STRATEGY-PERFORMANCE.md`)
  relabelled to match. The paper-forward session (live-captured outcomes) is a genuine
  forward test and is labelled as such on signal cards.
- **New Strategies tab** (5th bottom tab): all 26 archetypes — auto-admitted (proven gate),
  research/manual-only, and disabled with reasons — with live on-the-fly history badges and
  Backtest / Forward-window lab presets.
- **Defect fixed:** manual close and close-all could fill at a stale live price. New pure
  `manualCloseBlock()` guard in `src/paper/engine.ts` (+ regression tests C1–C5).
- **Lab bug fixed:** Run silently reset Forward→Backtest mode; chosen mode now persists.
- **Independent validation** (`research/walkforward.mts`, fixed shipped engine):
  walk-forward quarters Q1 +0.95R, Q2 −0.31R (sideways regime loses), Q3 +0.65R, Q4 +0.72R;
  regimes: bear +0.74R (n=120), sideways −0.31R (n=34), **bull: no data (n=0)**;
  bootstrap 95% CI pooled expectancyR +0.51 [+0.22, +0.79] — excludes zero, but
  momentum-short and ignition-short CIs include zero (flagged in register D4);
  Monte Carlo (1% risk): final equity p5 $14.8k / p50 $21.3k / p95 $31.2k, shuffle maxDD
  median 7.9% (p95 12.4%); edge survives 2× costs (avgR +0.43, PF 1.80).
- **Verdict: research-ready + paper-ready. NOT live-ready** — no pristine holdout, no
  bull-regime evidence, two admitted strategies lack significance. Keep defaults at 0.5% risk.
- Gate: paper 119, execution 21, settings 49, backtest 52, engine 60, signal-engine 49,
  audit 35, perf 21, live 33 = **439 PASS**; tsc clean; build 393.86 kB / gzip 124.90 kB;
  Playwright deep11 **19/19** (Strategies tab, preset flow, honest labels, 360/390/412px,
  reload persistence, no JS errors). Screenshots: `../qa/deep11/`.
