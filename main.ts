// BTC scalp race: core-and-satellite momentum bot for cbBTC/USDC 1-minute bars.
//
// Strategy (designed from the dev window's own statistics, 1,440 bars):
//   - The 1-minute tape is mostly noise with a slow upward drift (+290 bps over the
//     dev window) and a small positive lag-1 autocorrelation (+0.11) of 1-minute
//     returns. Every attempt to exit and re-enter a large position on 1-minute
//     signals churns: the noise swings (~20-30 bps over 20-40 bars) exceed any
//     trend exit, so each round trip pays its ~15-40 bps of fees, slippage and
//     pool impact for nothing. The only durable edge is being long through the
//     drift, so the core position is bought once and never sold before the end.
//   - Core: buy $600 of CBBTC on the first tradeable batch and hold it to the
//     final flatten. It captures the drift and needs no exit rule.
//   - Satellite: the remaining ~$400 is traded in $100 slices on 1-bar momentum
//     impulses, which is what generates the trade count the guardrails need.
//     Buy one slice when the last 1-minute close-to-close return exceeds +6 bps;
//     sell ~$102 worth when it falls below -6 bps. Small slices keep each
//     fill's constant-product price impact near ~1.4 bps, so a round trip costs
//     about 15 bps instead of the ~40 bps a full-size round trip pays.
//   - A hard brake liquidates the satellite (never the core) if the whole
//     position is 150 bps or more under its cost.
//   - Deterministic: no clock, no environment, no randomness; client ids come
//     from counters and every amount is integer math (BigInt), with one float
//     ratio (the 1-bar return) computed the same way on every run.

import { runBars, type BarsState, type Batch, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
// $600 core, $100 satellite slices, at most $400 of satellite deployed.
const CORE_NOTIONAL = 600_000_000n;
const SLICE_NOTIONAL = 100_000_000n;
const MAX_SAT_VALUE = 400_000_000n;
// Sell about $102 of satellite per signal: a floored integer quantity still
// clears the $100 minimum-notional rule for a sell that does not empty the
// position, even after the fill's own price move.
const SELL_TARGET = 102_000_000n;
// 1-bar close-to-close return thresholds, in basis points.
const BUY_IMPULSE_BPS = 6;
const SELL_IMPULSE_BPS = -6;
// Satellite brake: whole position 150 bps under its cost.
const STOP_BPS = 150;
const MAX_SLIPPAGE_BPS = 100;

let prevClose: bigint | null = null;
let coreOrdered = false;
let coreQty = 0n;
let satQty = 0n;
let lastSatBuyBar = -99;
let coreSeq = 0;
let satBuySeq = 0;
let satSellSeq = 0;

/** Quantity of the symbol worth `value` micro-USDC at `price` (integer, floored). */
function qtyForValue(value: bigint, price: bigint): bigint {
  // value = qty * price / 10^7  (price_scale 5, qty_scale 8, quote_scale 6)
  return (value * 10_000_000n) / price;
}

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    // Fold the fills of the orders decided on the previous batch into the
    // core/satellite split (client ids carry the tag).
    for (const fill of batch.fills) {
      if (fill.status !== 'filled' || fill.symbol !== SYMBOL) {
        if (fill.status === 'rejected' && fill.client_id.startsWith('core-')) coreOrdered = false;
        continue;
      }
      const q = BigInt(fill.qty);
      if (fill.side === 'buy' && fill.client_id.startsWith('core-')) coreQty += q;
      else if (fill.side === 'buy' && fill.client_id.startsWith('sat-b')) {
        satQty += q;
        // The fill arrives in this batch, so this batch's seq IS the fill
        // bar's seq. (fill.fill_bar is a millisecond timestamp, not a seq;
        // using it here blocked every later satellite buy.)
        lastSatBuyBar = batch.seq;
      } else if (fill.side === 'sell' && fill.client_id.startsWith('sat-s')) satQty -= q;
    }

    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const close = BigInt(bar.c);

    // 1-bar close-to-close return in basis points (null on the first bar).
    let retBps: number | null = null;
    if (prevClose !== null && prevClose > 0n) {
      retBps = ((Number(close) - Number(prevClose)) / Number(prevClose)) * 10_000;
    }
    prevClose = close;

    if (state.warmingUp) return [];

    const orders: (BuyInput | SellInput)[] = [];
    const cash = state.cash;

    // Core: buy $600 once, on the first tradeable batch, and hold it.
    if (!coreOrdered && coreQty === 0n && cash >= CORE_NOTIONAL) {
      coreSeq += 1;
      orders.push({
        side: 'buy',
        symbol: SYMBOL,
        notional_quote_units: CORE_NOTIONAL,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
        client_id: `core-${coreSeq}`,
      });
      coreOrdered = true;
    }

    // Satellite, only on a fresh 1-bar impulse.
    if (retBps === null || satQty < 0n) return orders;
    const satValue = state.value(SYMBOL, satQty);
    const held = state.positions.get(SYMBOL);

    // Hard brake: whole position 150 bps under its cost -> liquidate satellite.
    if (held !== undefined && satQty > 0n && satValue >= SLICE_NOTIONAL) {
      const value = state.value(SYMBOL, held.qty);
      if (value * 10_000n <= held.cost * (10_000n - BigInt(STOP_BPS))) {
        satSellSeq += 1;
        orders.push({
          side: 'sell',
          symbol: SYMBOL,
          qty: satQty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
          client_id: `sat-s${satSellSeq}`,
        });
        return orders;
      }
    }

    if (satQty > 0n && retBps < SELL_IMPULSE_BPS) {
      // A sell must be worth at least $100 at the latest close unless it
      // empties the position; a sub-$100 satellite remnant waits for the
      // price to recover instead of being rejected.
      if (satValue < SLICE_NOTIONAL) return orders;
      if (satValue < SELL_TARGET) {
        satSellSeq += 1;
        orders.push({
          side: 'sell',
          symbol: SYMBOL,
          qty: satQty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
          client_id: `sat-s${satSellSeq}`,
        });
        return orders;
      }
      const qty = qtyForValue(SELL_TARGET, close);
      if (qty > 0n && qty <= satQty) {
        satSellSeq += 1;
        orders.push({
          side: 'sell',
          symbol: SYMBOL,
          qty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
          client_id: `sat-s${satSellSeq}`,
        });
      }
      return orders;
    }

    if (
      retBps > BUY_IMPULSE_BPS &&
      satValue < MAX_SAT_VALUE &&
      cash >= SLICE_NOTIONAL &&
      batch.seq - lastSatBuyBar >= 1
    ) {
      satBuySeq += 1;
      orders.push({
        side: 'buy',
        symbol: SYMBOL,
        notional_quote_units: SLICE_NOTIONAL,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
        client_id: `sat-b${satBuySeq}`,
      });
    }
    return orders;
  },
});
