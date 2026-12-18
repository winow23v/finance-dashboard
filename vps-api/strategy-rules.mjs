// Buy and sell rules of a strategy run, as pure functions of what is known on one confirmed close. The backtest uses them
// today; a paper-trading runner would call the same functions on a live close, so a rule is written once. No I/O, no clock,
// no order or account code: these functions only answer "buy?" and "sell, and why?".

/**
 * Whether a flat run should buy at the next open. `metBefore` is null when the day before could not be judged yet
 * (too little history), which never counts as "newly met".
 */
export function entryDecision({ metNow, metBefore, entryMode }) {
  return metNow && (entryMode === 'met' || (metBefore !== null && !metBefore))
}

/**
 * Why a held position should be sold at the next open, or null. Priority when several hold on the same close:
 * stop loss, take profit, signal released, holding days. `move` is close / entry price - 1; `held` counts sessions since entry.
 */
export function exitDecision({ move, held, metNow, exitOnRelease, stop, take, maxHold }) {
  if (stop !== null && move <= -stop / 100) return 'stop'
  if (take !== null && move >= take / 100) return 'take'
  if (exitOnRelease && !metNow) return 'release'
  if (maxHold !== null && held >= maxHold) return 'hold-days'
  return null
}
