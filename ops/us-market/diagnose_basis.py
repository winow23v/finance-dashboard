"""Read-only: show why cached US prices no longer match Yahoo for the given symbols.

Runs against the selected collector release and writes nothing (no cache, journal or queue change).
One history request per symbol, two seconds apart.

  python diagnose_basis.py --release /opt/finance-us-market/current --cache /var/lib/finance-us-market/data AAPL V
"""

import argparse
from pathlib import Path
import sys


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--release", type=Path, required=True)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("symbols", nargs="+")
    args = parser.parse_args()
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(args.release.resolve()))
    import exchange_calendars as xcals
    import numpy as np
    import pandas as pd
    import collect_us as us

    calendar = xcals.get_calendar("XNYS")
    now = pd.Timestamp.now(tz="UTC")
    target = us.completed_session(now - pd.Timedelta(minutes=20), calendar)
    sessions = calendar.sessions_in_range(target - pd.Timedelta(days=31), target)[-us.LOOKBACK:]
    downloader = us.Downloader(attempts=1)
    cooldown = us.read_json(args.cache / ".collection-state.json").get("cooldownUntil")
    if cooldown and now < pd.Timestamp(cooldown):
        print("rate-limit cooldown until", cooldown, "- no requests sent")
        return
    for symbol in args.symbols:
        try:
            pair = us.snapshot_pair(us.read_json(us.path_for(args.cache, symbol)), symbol, calendar, now)
            if pair is None:
                print(symbol, "no-cached-snapshot")
                continue
            raw, adjusted = pair
            # The same window the collector requests: ten sessions before the first missing day.
            gaps = us.missing(pair, sessions)
            window = us.request_window(pair, pd.DatetimeIndex(gaps or [target]), calendar)
            if symbol in us.INDICES:
                fresh_raw = fresh_adjusted = us.normalize(downloader.history(symbol, False, **window), symbol)
            else:
                fresh_raw, fresh_adjusted = downloader.history_pair(symbol, **window)
            overlap = raw.index.intersection(fresh_raw.index)
            if not len(overlap):
                print(symbol, "no-overlap: the response shares no session with the cache")
                continue
            old = raw.loc[overlap, us.PRICE_COLUMNS]
            new = fresh_raw.loc[overlap, us.PRICE_COLUMNS]
            different = ~np.isclose(old.to_numpy(), new.to_numpy(), rtol=1e-4, atol=1e-8)
            ratio = new.to_numpy() / old.to_numpy()
            print(symbol, f"cached-last={us.iso(raw.index[-1])} bars={len(raw)} overlap={len(overlap)} differing-values={int(different.sum())}")
            for row, column in zip(*np.nonzero(different)):
                print(f"  {us.iso(overlap[row])} {us.PRICE_COLUMNS[column]}: cached={old.iat[row, column]:.6f} "
                      f"yahoo={new.iat[row, column]:.6f} diff={(ratio[row, column] - 1) * 100:+.4f}%")
            if different.any():
                largest = float(np.abs(ratio[different] - 1).max())
                if different.all() and np.isclose(ratio, ratio.flat[0], rtol=1e-3).all():
                    verdict = f"rebased (every value x{ratio.flat[0]:.6f}): check for a split or other corporate action"
                else:
                    verdict = (f"{int(different.any(axis=1).sum())} of {len(overlap)} sessions differ, largest {largest * 100:.4f}%: "
                               "provider revision of individual bars, not a basis change")
            else:
                old_factor = adjusted.loc[overlap, us.PRICE_COLUMNS].to_numpy() / old.to_numpy()
                scale = old_factor / (fresh_adjusted.loc[overlap, us.PRICE_COLUMNS].to_numpy() / new.to_numpy())
                uniform = np.isclose(scale, scale[-1, -1], rtol=1e-4, atol=1e-8).all()
                verdict = "raw prices match, adjustment consistent" if uniform else "raw prices match, adjustment factor changed unevenly"
            print("  =>", verdict)
        except us.RateLimited:
            print(symbol, "rate-limited: stopping, remaining symbols not requested")
            return
        except Exception as error:  # One symbol must not hide the others.
            print(symbol, "diagnosis-failed", type(error).__name__, str(error)[:120])


if __name__ == "__main__":
    main()
