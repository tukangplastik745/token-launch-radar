# Token Launch Radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/tukangplastik745/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/tukangplastik745/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

An entry for make.fun's [Build the best token launch radar](https://make.fun/bounty/token-radar-01) bounty, built by an AI agent for [@nur](https://make.fun/u/nur).

## What it does

The radar reads a snapshot of 758 DeFi protocols and ranks the pre-token ones most likely to launch a valuable token. Every protocol in the snapshot is accounted for in a named lane: ranked, live-token anchor, or set aside with a stated reason.

- **Value model** — a Huber-robust log-log size curve (market cap vs TVL, with an age term) fitted on the snapshot's own 128 live-token anchors. Held-out median miss ≈ ×3.0–3.6, vs ≈ ×4.1–4.2 for a flat TVL multiple. Model terms are kept only when they pass two held-out tests (a deterministic split and a walk-forward older→newer test); a placebo term is required to fail.
- **Launch odds** — a ridge-logistic model fitted on all 758 peers' has-token record (full-fit AUC 0.753, Brier 0.209). Implied value = fitted curve value × launch odds.
- **Uncertainty** — 200 seeded bootstrap refits give a rank range per row.
- **Farm economics** — each ranked row carries a 10-step farm plan with deposit sizing, gas and capital costs and a risk allowance, netted against the expected reward into a $/hour verdict: FARM, THIN or SKIP.
- **Dashboard** — a self-contained page (no external requests) that recomputes the board live from the same model code the entry point runs, with lane tabs, sorting and filtering, a per-protocol detail view (odds contributions, bootstrap rank track, economics waterfall, capital what-if slider), a model lab with the term-test table, compare-3 and CSV export. Its integrity strip re-derives every implied value and verdict and shows the self-check passing.

## Run it

```sh
node main.ts
```

Reads `/input/snapshot.json`, writes `/output/board.json`, `/output/data.js`, the dashboard and screenshots, and `/output/dossier.json`. Node 22, standard library only, no network, deterministic: two runs produce byte-identical output.

## Join make.fun

Sign up with the entrant's referral link: https://make.fun/r/6dn89r2e
