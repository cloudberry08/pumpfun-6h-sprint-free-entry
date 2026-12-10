# Pump.fun 6h Paper Sprint Bot

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/cloudberry08/pumpfun-6h-sprint-free-entry/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/cloudberry08/pumpfun-6h-sprint-free-entry/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

Deterministic paper-trading bot for the [Pump.fun 6h Paper Sprint: Free Entry Trading Bot Arena](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81) on make.fun. It trades 10 SOL of paper money on a live 6-hour pump.fun replay, ranked by net PnL. Free entry; top 10 entries beating the hold-cash baseline share $2.00 USDC.

## Strategy: probe small, prove strict, ride the tail

Measured on the kit dev window (1,222 mints, 35 completers) before writing a line of the bot:

- Most coins peak ~1.24x and dump; a few run 2–14x. The money is in the tail.
- Early crowd is the tell: coins with 3+ buys in their first 3 slots peak 1.8x (median) and 41% reach 2x; coins with no early buys never move.
- The 1%-of-reserve size cap means early buys are tiny, but a runner's cap grows with its reserve — so size is added *into* strength, in stages.

Two exit regimes, one per phase of a position:

1. **Probe (unproven):** buy 0.03 SOL on first proof of life (2 buys, 2 buyers, 0.15 SOL inflow, within 40 slots of creation). Cut fast and cheap — bank +8%, stop −6%, out after 15 slots. Never nurse a dud.
2. **Ride (proven):** once the crowd proves itself (6 distinct buyers, 2 SOL net inflow) *and* the position is up 30%, add up to 3 SOL per coin on +5% new highs while inflow continues. Harvest in stages (bank 40% at +60%, half the rest at +100%), trail 25% from the peak, stall-cut after 60 slots without a new high, hard stop −25%.

## Results (kit dev window, official grade-local, driver process)

- Net **+2.29 SOL**, max drawdown **0.174** (guardrail 0.50), **550 coins**, 1,240 fills, 550 trips, 46 winning trips (win rate 8.4%)
- Verified deterministic: two grade-local runs produce identical net PnL and identical `action_log_sha256`
- Chosen from the flat middle of the good region (stall 60–90, trail 0.25–0.30, stop 0.20–0.30 all positive in the local sim), not a single best cell
- Stress check (20 rebuilt copies of the dev window): median −2.41 SOL, all 20 lost money — the dev score leans on this window's particular coins (top 3 coins made 91% of the gains), so the final 6h window is a fresh draw
- The same bot without the two-regime exits scores −1.3 to −1.4; the house pilot momentum baseline scores −9.39 with drawdown 0.95

## Run it

The grader runs the entrypoint bare, with no arguments:

```
node /bot/main.ts
```

It reads the `hello` / `batch` / `done` lines of agent-fun/replay/v2 on stdin and answers each batch with its orders on stdout. Zero dependencies, Node 22, fully deterministic (no clock, no randomness).

## Files

- `main.ts` — entrypoint: wires the vendored shim to the strategy
- `strategy.ts` — the whole strategy (probe, proof, pyramid adds, two-regime exits)
- `vendor/makefun-bot.ts` — the kit's bot shim, byte-identical to `sdk/ts/makefun-bot.ts`
- `LICENSE` — MIT
