// Pump.fun 6h sprint bot: probe-small, strict-proof pyramid rider with staged harvest.
//
// Idea (measured on the kit dev window before writing this file):
//  - Most coins peak ~1.24x and dump; a few run 2-14x. The money is in the tail.
//  - Early crowd is the tell: coins with >=3 buys in their first 3 slots peak 1.8x
//    (median) and 41% reach 2x; coins with 0 early buys never move at all.
//  - The 1%-of-reserve size cap means early buys are tiny, but a runner's cap grows
//    with its reserve, so size must be added INTO strength, in stages, while the
//    tape still confirms (fresh inflow, new highs).
//  - Two exit regimes. An unproven probe is a cheap lottery ticket: bank a quick
//    pop (+8%), cut a small loss (-6%), never nurse it past 15 slots. Only a coin
//    that proves itself (6 distinct buyers, 2 SOL net inflow) AND is up 30% gets
//    size, and then it is ridden with staged harvests and a trailing stop.
//
// The harness speaks agent-fun/replay/v2: it sends a hello line, then one batch
// per slot, and this bot answers each batch with its orders. Every batch, order
// and slot here follows that wire exactly.
//
// Deterministic by construction: no clock, no randomness, iteration only over
// insertion-ordered maps fed by the batch stream.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Probe: buy this much SOL on first proof of life (capped by the 1% reserve cap). */
  probeSol: number;
  /** Probe only within this many slots of the CreateEvent. */
  probeMaxAge: number;
  /** Probe needs this many buy trades since creation. */
  probeMinBuys: number;
  /** Probe needs this many distinct buyers since creation. */
  probeMinBuyers: number;
  /** Probe needs this much net SOL inflow (buys minus sells) since creation. */
  probeMinInflow: number;
  /** Probe needs price at least this far above the create price (fraction). */
  probeMinUp: number;
  /** Probe needs price no more than this far above the create price (skip mooned coins). */
  probeMaxUp: number;
  /** Probe only while real SOL reserve is at most this (skip late bloomers). */
  probeMaxRq: number;
  /** Smallest buy worth sending. */
  minBuySol: number;
  /** Slippage on buys in bps; sells always go out wide open. */
  buySlipBps: number;
  /** Probe-phase (unproven) exits: sell all at +probeTp, -probeSl, or after probeMaxHold slots. */
  probeTp: number;
  probeSl: number;
  probeMaxHold: number;
  /** First pyramid add needs this many distinct buyers ever (crowd proof). */
  proofBuyers: number;
  /** First pyramid add needs this much net SOL inflow ever (crowd proof). */
  proofInflow: number;
  /** Add size per pyramid step (SOL). */
  addSol: number;
  /** Add only once price is this far above the last buy's decision price. */
  addStep: number;
  /** Add only while the position is up at least this much vs its cost. */
  addIfUp: number;
  /** Add only while net SOL over the add window is at least this. */
  addNetSol: number;
  /** Lookback (slots) for the add inflow check. */
  addWindow: number;
  /** Most adds after the probe. */
  maxAdds: number;
  /** Most SOL at cost in one coin (probe + adds). */
  maxStake: number;
  /** First harvest: when value reaches cost * (1 + tp1), sell frac1 of the tokens. */
  tp1: number;
  frac1: number;
  /** Second harvest: when value reaches cost * (1 + tp2), sell frac2 of the tokens. */
  tp2: number;
  frac2: number;
  /** Hard stop: sell everything when value falls below cost * (1 - stopLoss). */
  stopLoss: number;
  /** Trailing stop: sell everything when value falls below peak * (1 - trail). */
  trail: number;
  /** Trailing stop arms once value reached cost * (1 + trailArm). */
  trailArm: number;
  /** Stall cut: sell everything when no new value high for this many slots. */
  stallSlots: number;
  /** Stall cut only applies while value is below cost * (1 + stallUp). */
  stallUp: number;
  /** Hard time limit (slots) on a position. */
  maxHold: number;
  /** Most rider positions open at once (cap is 5 total). */
  maxMain: number;
  /** Most SOL at cost across all positions at once. */
  maxExposureSol: number;
  /** Slots to wait after an exit before the same coin may be probed again. */
  cooldown: number;
}

// Settings chosen on the dev window with the kit's local sim, preferring the
// flat middle of the good region over its single best cell (stall 60 / trail
// 0.25 / stop 0.25 scores +1.77; its neighbours at stall 60-90, trail 0.25-0.30,
// stop 0.20-0.30 all score +1.2 to +1.8).
export const DEFAULT_PARAMS: Params = {
  probeSol: 0.03,
  probeMaxAge: 40,
  probeMinBuys: 2,
  probeMinBuyers: 2,
  probeMinInflow: 0.15,
  probeMinUp: 0.0,
  probeMaxUp: 0.6,
  probeMaxRq: 30,
  minBuySol: 0.01,
  buySlipBps: 2000,
  probeTp: 0.08,
  probeSl: 0.06,
  probeMaxHold: 15,
  proofBuyers: 6,
  proofInflow: 2.0,
  addSol: 0.2,
  addStep: 0.05,
  addIfUp: 0.3,
  addNetSol: 0,
  addWindow: 10,
  maxAdds: 50,
  maxStake: 3.0,
  tp1: 0.6,
  frac1: 0.4,
  tp2: 1.0,
  frac2: 0.5,
  stopLoss: 0.25,
  trail: 0.25,
  trailArm: 0.05,
  stallSlots: 60,
  stallUp: 0.05,
  maxHold: 2000,
  maxMain: 5,
  maxExposureSol: 8,
  cooldown: 150,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

interface Tape {
  created: number | null;
  createPrice: number;
  buys: number;
  buyers: Set<string>;
  netInflow: number;
  lastExit: number;
  probed: boolean;
}

interface Held {
  opened: number;
  invested: number;
  peakValue: number;
  lastHighSlot: number;
  lastAddPrice: number;
  adds: number;
  harvested1: boolean;
  harvested2: boolean;
  exiting: boolean;
  filled: boolean;
  /** Switched from probe (fast scalp exits) to ride (patient exits) once proven. */
  proved: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, createPrice: 0, buys: 0, buyers: new Set(), netInflow: 0, lastExit: -1e12, probed: false };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Net recorded SOL (buys minus sells) over the last `w` slots for one tape. */
  const flow = (trades: { slot: number; buy: boolean; sol: number }[], now: number, w: number): number => {
    let net = 0;
    for (let i = trades.length - 1; i >= 0; i--) {
      const tr = trades[i]!;
      if (tr.slot <= now - w) break;
      net += tr.buy ? tr.sol : -tr.sol;
    }
    return net;
  };

  // Per-coin recent trades, kept short (only the add window matters plus a little).
  const recent = new Map<Pubkey, { slot: number; buy: boolean; sol: number }[]>();
  const keep = Math.max(p.addWindow, 40) + 5;

  const priceOf = (state: BotState, batch: Batch, mint: Pubkey): number => {
    const mk = batch.marks.find((m) => m.mint === mint);
    const curve = state.curves.get(mint);
    const vq = mk ? Number(mk.virtual_quote_reserves) : curve ? Number(curve.virtual_quote_reserves) : 0;
    const vt = mk ? Number(mk.virtual_token_reserves) : curve ? Number(curve.virtual_token_reserves) : 0;
    return vt > 0 ? vq / vt : 0;
  };

  /** Close value of a whole position in SOL, curve + tx fees deducted. */
  const closeValue = (state: BotState, batch: Batch, mint: Pubkey): number => {
    const pos = state.positions.get(mint);
    if (pos === undefined) return 0;
    const mk = batch.marks.find((m) => m.mint === mint);
    const curve = state.curves.get(mint);
    const vq = mk ? Number(mk.virtual_quote_reserves) : curve ? Number(curve.virtual_quote_reserves) : 0;
    const vt = mk ? Number(mk.virtual_token_reserves) : curve ? Number(curve.virtual_token_reserves) : 0;
    const tokens = Number(pos.token_amount);
    if (vt <= 0 || tokens <= 0) return 0;
    const tx = Number(state.txFeeLamports()) / LAMPORTS;
    return ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Fold this batch's events into the tapes.
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.createPrice = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          if (e.is_buy) {
            t.buys++;
            t.buyers.add(e.user);
            t.netInflow += sol;
          } else {
            t.netInflow -= sol;
          }
          let arr = recent.get(e.mint);
          if (arr === undefined) {
            arr = [];
            recent.set(e.mint, arr);
          }
          arr.push({ slot: e.slot, buy: e.is_buy, sol });
        }
      }
      // Trim recent-trade lists.
      for (const [mint, arr] of recent) {
        let cut = 0;
        while (cut < arr.length && arr[cut]!.slot <= now - keep) cut++;
        if (cut > 0) arr.splice(0, cut);
        if (arr.length === 0) recent.delete(mint);
      }

      const pendingByMint = new Map<Pubkey, { buy: boolean; sell: boolean }>();
      for (const po of state.pending.values()) {
        const m = pendingByMint.get(po.order.mint) ?? { buy: false, sell: false };
        if (po.order.side === 'buy') m.buy = true;
        else m.sell = true;
        pendingByMint.set(po.order.mint, m);
      }

      // --- Exits and harvests first. ---
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            if (h.filled) tapeOf(mint).lastExit = now;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const value = closeValue(state, batch, mint);
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (cost <= 0) continue;
        if (value > h.peakValue) {
          h.peakValue = value;
          h.lastHighSlot = now;
        }
        const pend = pendingByMint.get(mint);
        if (pend?.sell) continue; // a sell is already in flight; wait for it.
        if (orders.length >= cap) break;
        const ratio = value / cost;
        // Probe phase: the coin has not proven itself yet. Cut fast and cheap:
        // bank a quick pop, stop a small loss, never nurse a dud. Once the
        // crowd proves it (or adds began), switch to patient ride exits.
        const t = tapeOf(mint);
        if (!h.proved && (h.adds > 0 || (t.buyers.size >= p.proofBuyers && t.netInflow >= p.proofInflow))) {
          h.proved = true;
          h.peakValue = value;
          h.lastHighSlot = now;
        }
        if (!h.proved) {
          let exit = false;
          if (ratio >= 1 + p.probeTp) exit = true;
          if (ratio <= 1 - p.probeSl) exit = true;
          if (now - h.opened > p.probeMaxHold) exit = true;
          if (!exit) continue;
          h.exiting = true;
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
          continue;
        }
        // Staged harvest: bank a fraction at each milestone, once each.
        // After a partial sale the trailing stop must measure from the
        // remaining position's value, not the pre-sale peak, or it fires
        // on the next batch and dumps the whole ride.
        if (!h.harvested1 && ratio >= 1 + p.tp1) {
          h.harvested1 = true;
          const tokens = BigInt(Math.floor(Number(pos.token_amount) * p.frac1));
          if (tokens > 0n) orders.push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: 10_000 });
          h.peakValue = value * (1 - p.frac1);
          h.lastHighSlot = now;
          continue;
        }
        if (!h.harvested2 && ratio >= 1 + p.tp2) {
          h.harvested2 = true;
          const tokens = BigInt(Math.floor(Number(pos.token_amount) * p.frac2));
          if (tokens > 0n) orders.push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: 10_000 });
          h.peakValue = value * (1 - p.frac2);
          h.lastHighSlot = now;
          continue;
        }
        // Full exits.
        let exit = false;
        if (ratio <= 1 - p.stopLoss) exit = true;
        if (!exit && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) exit = true;
        if (!exit && now - h.lastHighSlot > p.stallSlots && ratio < 1 + p.stallUp) exit = true;
        if (!exit && now - h.opened > p.maxHold) exit = true;
        if (!exit) continue;
        h.exiting = true;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // --- Entries (probes) and pyramid adds. ---
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let exposure = 0;
      for (const [mint, h] of held) exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);

      // Coins touched by this batch, in event order.
      const seen = new Set<Pubkey>();
      for (const e of batch.events) seen.add(e.mint);
      for (const mint of seen) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const pend = pendingByMint.get(mint);
        if (pend !== undefined) continue; // something in flight here already
        const t = tapes.get(mint);
        if (t === undefined || t.created === null) continue;
        const age = now - t.created;
        const h = held.get(mint);
        const price = priceOf(state, batch, mint);
        if (price <= 0) continue;
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (h === undefined) {
          // Probe: small, early, only on first proof of life.
          if (slotsLeft <= 0) continue;
          if (t.probed || age > p.probeMaxAge) continue;
          if (now - t.lastExit < p.cooldown) continue;
          if (t.buys < p.probeMinBuys || t.buyers.size < p.probeMinBuyers) continue;
          if (t.netInflow < p.probeMinInflow) continue;
          const up = price / t.createPrice - 1;
          if (up < p.probeMinUp || up > p.probeMaxUp) continue;
          if (rqSol > p.probeMaxRq) continue;
          const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
          let amount = Math.min(capSol, p.probeSol, p.maxExposureSol - exposure);
          if (amount > free - tx) amount = free - tx;
          if (amount < p.minBuySol) continue;
          const lamports = BigInt(Math.floor(amount * LAMPORTS));
          orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
          free -= amount + tx;
          exposure += amount;
          t.probed = true;
          held.set(mint, { opened: now, invested: amount, peakValue: 0, lastHighSlot: now, lastAddPrice: price, adds: 0, harvested1: false, harvested2: false, exiting: false, filled: false, proved: false });
          slotsLeft--;
        } else {
          // Pyramid add: only into strength, only while the tape still confirms.
          // The FIRST add needs strict proof (crowd buyers + inflow): size is
          // only built on a coin that has proven it can attract a crowd.
          if (h.exiting || !h.filled) continue;
          if (h.adds >= p.maxAdds || h.invested >= p.maxStake - p.minBuySol) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          const cost = Number(pos.cost_lamports) / LAMPORTS;
          if (cost <= 0) continue;
          const value = closeValue(state, batch, mint);
          if (value < cost * (1 + p.addIfUp)) continue;
          if (h.adds === 0 && (t.buyers.size < p.proofBuyers || t.netInflow < p.proofInflow)) continue;
          if (price < h.lastAddPrice * (1 + p.addStep)) continue;
          const arr = recent.get(mint) ?? [];
          if (flow(arr, now, p.addWindow) < p.addNetSol) continue;
          const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
          let amount = Math.min(capSol, p.addSol, p.maxStake - h.invested, p.maxExposureSol - exposure);
          if (amount > free - tx) amount = free - tx;
          if (amount < p.minBuySol) continue;
          const lamports = BigInt(Math.floor(amount * LAMPORTS));
          orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
          free -= amount + tx;
          exposure += amount;
          h.invested += amount;
          h.adds++;
          h.lastAddPrice = price;
        }
      }
      return orders;
    },
  };
}
