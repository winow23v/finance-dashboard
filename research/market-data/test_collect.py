import json

import exchange_calendars as xcals
import numpy as np
import pandas as pd
import pytest

from collect import DataError, EmptyData, completed_session, normalize, prepare, publish
from indicators import calculate

CALENDAR = xcals.get_calendar("XNYS")
NOW = pd.Timestamp("2026-10-12T22:00:00Z")


@pytest.fixture(autouse=True)
def no_live_provider(monkeypatch):
    import collect
    import socket

    def blocked(*args, **kwargs):
        pytest.fail("collector tests must not contact a live provider")

    monkeypatch.setattr(collect.yf, "Ticker", blocked)
    monkeypatch.setattr(socket.socket, "connect", blocked)
    monkeypatch.setattr(socket.socket, "connect_ex", blocked)


def bars(length=300):
    days = CALENDAR.sessions_in_range("2025-01-02", "2026-10-12")[-length:]
    close = np.arange(len(days), dtype=float) + 100
    return pd.DataFrame({"Open": close, "High": close + 1, "Low": close - 1,
                         "Close": close, "Volume": 3000}, index=days)


@pytest.mark.parametrize("ticker_first", [False, True])
def test_normalizes_multi_index_sorts_and_drops_trailing_missing_close(ticker_first):
    frame = bars(6)
    frame.loc[frame.index[-1], "Close"] = np.nan
    frame.columns = pd.MultiIndex.from_tuples([(field, "KO") for field in frame.columns])
    if ticker_first:
        frame.columns = frame.columns.swaplevel()
    result = normalize(frame.iloc[::-1], "KO")
    assert result.index.is_monotonic_increasing
    assert len(result) == 5


@pytest.mark.parametrize("field,value,reason", [
    ("Close", np.nan, "missing-close"), ("Volume", np.nan, "missing-volume"),
    ("Low", -1, "invalid-price-or-volume"), ("High", 1, "inconsistent-ohlc"),
])
def test_invalid_observations_are_rejected(field, value, reason):
    frame = bars(6)
    frame.loc[frame.index[1], field] = value
    with pytest.raises(DataError, match=reason):
        normalize(frame, "KO")


def test_empty_and_duplicate_dates_are_rejected():
    with pytest.raises(EmptyData):
        normalize(pd.DataFrame(), "KO")
    frame = bars(6)
    with pytest.raises(DataError, match="duplicate"):
        normalize(pd.concat([frame, frame.iloc[:1]]), "KO")


def test_calendar_uses_completed_session_and_half_days():
    early_close = pd.Timestamp("2026-11-27T19:00:00Z")
    assert completed_session(early_close, CALENDAR) == pd.Timestamp("2026-11-27")
    assert completed_session(early_close - pd.Timedelta(hours=2), CALENDAR) == pd.Timestamp("2026-11-25")


def test_pairs_shares_last_observation_and_rejects_stale_or_missing_sessions():
    raw = normalize(bars(), "KO")
    adjusted = raw.copy()
    adjusted.loc[:, ["Open", "High", "Low", "Close"]] *= 0.90
    _, _, summary = prepare("KO", raw, adjusted, NOW, CALENDAR)
    assert summary["raw"]["close"] != summary["adjusted"]["close"]
    assert summary["raw"]["indicators"]["rsi14"] == 100
    with pytest.raises(DataError, match="raw-adjusted-session-mismatch"):
        prepare("KO", raw, adjusted.iloc[:-1], NOW, CALENDAR)
    with pytest.raises(DataError, match="stale-observation"):
        prepare("KO", raw.iloc[:-1], adjusted.iloc[:-1], NOW, CALENDAR)
    with pytest.raises(DataError, match="missing-or-invalid"):
        prepare("KO", raw.drop(raw.index[3]), adjusted.drop(adjusted.index[3]), NOW, CALENDAR)


def test_warmup_and_indicators():
    result = calculate(bars(8))
    assert result["sma"]["20"] is None
    assert result["rsi14"] is None
    assert result["macd"]["signal"] is None
    assert result["returns"]["6M"] is None
    result = calculate(bars(300))
    assert result["sma"]["20"] == pytest.approx(389.5)
    assert result["ema"]["20"] == pytest.approx(389.5)
    assert result["macd"]["line"] == pytest.approx(7)
    assert result["macd"]["signal"] == pytest.approx(7)
    assert result["volumeSma20"] == 3000
    assert result["changeRate"] == pytest.approx(399 / 398 - 1)


def test_publish_pairs_preserves_prior_files_if_new_generation_fails(tmp_path, monkeypatch):
    raw, adjusted, summary = prepare("KO", normalize(bars(), "KO"), normalize(bars(), "KO"), NOW, CALENDAR)
    publish(tmp_path, "KO", raw, adjusted, summary)
    pointer = tmp_path / "snapshots" / "KO"
    before = pointer.resolve()
    assert json.loads((pointer / "summary.json").read_text())["rows"] == len(raw)
    assert (tmp_path / "data_raw" / "KO_1d.csv").resolve() == before / "raw.csv"
    assert (tmp_path / "data_adj" / "KO_1d.csv").resolve() == before / "adjusted.csv"

    def incomplete(*args, **kwargs):
        raise OSError("write failed")

    monkeypatch.setattr(adjusted, "to_csv", incomplete)
    with pytest.raises(OSError):
        publish(tmp_path, "KO", raw, adjusted, summary)
    assert pointer.resolve() == before


def test_rate_limits_back_off_and_end_batch(monkeypatch):
    import collect

    calls = []
    time = [0.0]
    monkeypatch.setattr(collect, "monotonic", lambda: time[0])

    def sleep_for(duration):
        time[0] += duration

    class Ticker:
        def __init__(self, symbol):
            assert symbol == "KO"

        def history(self, **options):
            calls.append((time[0], options["auto_adjust"]))
            raise collect.YFRateLimitError()

    monkeypatch.setattr(collect, "sleep", sleep_for)
    monkeypatch.setattr(collect.yf, "Ticker", Ticker)
    with pytest.raises(collect.RateLimited):
        collect.Downloader().history("KO", True)
    assert calls == [(0.0, True), (15.0, True), (45.0, True)]


def test_connection_failure_retries_without_changing_mode(monkeypatch):
    import collect

    calls = []
    monkeypatch.setattr(collect, "sleep", lambda _: None)

    class Ticker:
        def __init__(self, _symbol):
            pass

        def history(self, **options):
            calls.append(options["auto_adjust"])
            if len(calls) == 1:
                raise TimeoutError
            return bars(10)

    monkeypatch.setattr(collect.yf, "Ticker", Ticker)
    assert len(collect.Downloader().history("KO", False)) == 10
    assert calls == [False, False]


@pytest.mark.parametrize("utc, date", [
    ("2026-07-06T20:30:00Z", "2026-07-06"),  # summer close at 20:00 UTC
    ("2026-11-30T20:30:00Z", "2026-11-27"),  # winter close at 21:00 UTC
    ("2026-11-28T22:00:00Z", "2026-11-27"),  # Saturday
    ("2026-11-26T22:00:00Z", "2026-11-25"),  # Thanksgiving
])
def test_us_completed_session_boundaries(utc, date):
    assert completed_session(pd.Timestamp(utc), CALENDAR) == pd.Timestamp(date)


def test_us_collector_persists_history_and_preserves_it_when_refresh_fails(tmp_path):
    from types import SimpleNamespace
    from collect import RateLimited
    from collect_us import check_cache, collect

    class FixtureDownloader:
        calls = 0
        offline = False
        ticker = SimpleNamespace(history_metadata={
            "currency": "USD", "exchangeTimezoneName": "America/New_York", "instrumentType": "EQUITY",
        })

        def history(self, symbol, adjusted, **window):
            self.calls += 1
            if self.offline:
                raise RateLimited("rate-limited")
            frame = normalize(bars(), symbol)
            if adjusted:
                frame.loc[:, ["Open", "High", "Low", "Close"]] *= 0.9
            return frame

    downloader = FixtureDownloader()
    symbols = ("^GSPC", "ABCD")
    assert collect(tmp_path, symbols, downloader, CALENDAR, NOW) == 0
    assert downloader.calls == 3
    path = tmp_path / "stocks" / "ABCD.json"
    previous = json.loads(path.read_text())
    assert len(previous["snapshot"]["adjusted"]) == 300
    assert previous["snapshot"]["adjusted"][-1]["close"] != previous["snapshot"]["raw"][-1]["close"]
    assert check_cache(tmp_path, symbols, CALENDAR, NOW) == 0
    assert check_cache(tmp_path, ("MISSING",), CALENDAR, NOW) == 1
    assert collect(tmp_path, symbols, downloader, CALENDAR, NOW) == 0
    assert downloader.calls == 3
    downloader.offline = True
    assert collect(tmp_path, ("ABCD",), downloader, CALENDAR, NOW + pd.Timedelta(days=1)) == 75
    failed = json.loads(path.read_text())
    assert failed["snapshot"] == previous["snapshot"]
    assert failed["attempt"]["reason"] == "rate-limited"


US_NOW = pd.Timestamp("2026-11-24T01:00:00Z")
VISA = pd.Timestamp("2026-11-23")
PRIOR = pd.Timestamp("2026-11-20")


def us_series(last=VISA):
    dates = CALENDAR.sessions_in_range("2024-01-02", last)[-502:]
    value = np.arange(len(dates), dtype=float) + 100
    return normalize(pd.DataFrame(dict(Open=value, High=value + 1, Low=value - 1,
                                       Close=value, Volume=100), index=dates), "V")


def us_seed(root, symbol="V", end=PRIOR, gap=None, *, attempt_count=3):
    import collect_us as us

    frame = us_series().loc[:end]
    snapshot = us.build_snapshot(symbol, (frame, frame), US_NOW, CALENDAR, end)
    if gap:
        for key in ("raw", "adjusted"):
            if snapshot[key] is not None:
                snapshot[key] = [row for row in snapshot[key] if row["tradingDate"] != gap]
    record = dict(version=1, symbol=symbol, snapshot=snapshot,
                  attempt=dict(target="2026-11-23", count=attempt_count, reason="not-published"))
    us.publish(us.path_for(root, symbol), record)
    return record


class USDownloader:
    def __init__(self, frame=None, error=None, adjusted=None):
        from types import SimpleNamespace
        self.frame = us_series() if frame is None else frame
        self.adjusted = adjusted
        self.error = error
        self.calls = []
        self.ticker = SimpleNamespace(history_metadata=dict(
            currency="USD", exchangeTimezoneName="America/New_York", instrumentType="EQUITY"))

    def history(self, symbol, adjusted, **window):
        self.calls.append((symbol, adjusted, window))
        if self.error:
            raise self.error
        frame = self.adjusted if adjusted and self.adjusted is not None else self.frame
        if window and not frame.empty:
            return frame.loc[(frame.index >= window["start"]) & (frame.index < window["end"])]
        return frame


def test_visa_plan_apply_and_idempotence(tmp_path):
    import collect_us as us

    original = us_seed(tmp_path)
    path = us.path_for(tmp_path, "V")
    before = path.read_bytes()
    _, entries = us.plan(tmp_path, ["V"], CALENDAR, US_NOW, [VISA])
    assert entries == [dict(symbol="V", status="missing", dates=["2026-11-23"], maxRequests=2)]
    assert us.check_cache(tmp_path, ["V"], CALENDAR, US_NOW) == 1
    assert path.read_bytes() == before
    assert not (tmp_path / ".collection-state.json").exists()
    downloader = USDownloader()
    assert us.collect(tmp_path, ["V"], downloader, CALENDAR, US_NOW, apply_only=True,
                      dates=[VISA], minimum_interval=0) == 0
    repaired = us.read_json(path)
    assert repaired["snapshot"]["tradingDate"] == "2026-11-23"
    for key in ("raw", "adjusted"):
        assert len(original["snapshot"][key]) == 501
        assert repaired["snapshot"][key][:-1] == original["snapshot"][key]
        assert repaired["snapshot"][key][-1]["tradingDate"] == "2026-11-23"
    assert repaired["version"] == 1 and repaired["attempt"] == {**original["attempt"], "reason": None}
    assert us.check_cache(tmp_path, ["V"], CALENDAR, US_NOW) == 0
    after = path.read_bytes()
    assert us.collect(tmp_path, ["V"], downloader, CALENDAR, US_NOW, apply_only=True,
                      dates=[VISA], minimum_interval=0) == 0
    assert len(downloader.calls) == 2
    assert path.read_bytes() == after


@pytest.mark.parametrize("apply_only", [True, False], ids=["recovery", "regular"])
@pytest.mark.parametrize("factor", [0.98, 0.5], ids=["dividend", "split"])
def test_adjusted_rebase_uses_stored_price_scale(tmp_path, apply_only, factor, caplog):
    import collect_us as us

    original = us_seed(tmp_path, attempt_count=0)
    raw = us_series()
    adjusted = raw.copy()
    adjusted[us.PRICE_COLUMNS] *= factor
    downloader = USDownloader(raw, adjusted=adjusted)
    assert us.collect(tmp_path, ["V"], downloader, CALENDAR, US_NOW,
                      apply_only=apply_only, minimum_interval=0) == 0
    updated = us.read_json(us.path_for(tmp_path, "V"))["snapshot"]
    assert updated["adjusted"][:-1] == original["snapshot"]["adjusted"]
    for field in ("open", "high", "low", "close"):
        assert updated["adjusted"][-1][field] == pytest.approx(updated["raw"][-1][field])
    assert "US_PRICE_BASIS_MISMATCH" not in caplog.text


@pytest.mark.parametrize("apply_only", [True, False], ids=["recovery", "regular"])
@pytest.mark.parametrize("branch", ["raw-ohlc", "adjustment-factor"])
def test_us_basis_mismatch_logs_fields_and_preserves_snapshot(tmp_path, apply_only, branch, caplog):
    import collect_us as us

    original = us_seed(tmp_path, symbol="GOOGL", attempt_count=0)
    raw = us_series()
    adjusted = raw.copy()
    if branch == "raw-ohlc":
        raw.loc[PRIOR, "High"] += 20
    else:
        adjusted.loc[PRIOR, "High"] += 1
    downloader = USDownloader(raw, adjusted=adjusted)
    downloader.ticker.history_metadata["credential"] = "private-provider-value"
    path = us.path_for(tmp_path, "GOOGL")
    before = path.read_bytes()
    assert us.collect(tmp_path, ["GOOGL"], downloader, CALENDAR, US_NOW,
                      apply_only=apply_only, minimum_interval=0) == 1
    assert us.read_json(path)["snapshot"] == original["snapshot"]
    if apply_only:
        assert path.read_bytes() == before
        journal = us.read_json(tmp_path / ".collection-state.json")
        attempt = journal["recovery"]["GOOGL"]["2026-11-23"]
    else:
        attempt = us.read_json(path)["attempt"]
    assert attempt["detail"] == "raw-adjusted-basis-mismatch"

    [message] = [message for message in caplog.messages if message.startswith("US_PRICE_BASIS_MISMATCH")]
    _, symbol, phase, target, payload = message.split(maxsplit=4)
    assert (symbol, phase, target) == ("GOOGL", "recovery" if apply_only else "regular", "2026-11-23")
    diagnostic = json.loads(payload)
    assert diagnostic["branch"] == branch
    assert diagnostic["mismatches"] == {"2026-11-20": ["High"]}
    if branch == "adjustment-factor":
        assert diagnostic["reference"] == {"date": "2026-11-20", "field": "Close"}
    assert "private-provider-value" not in caplog.text


def test_split_rebasing_raw_and_adjusted_is_still_rejected():
    import collect_us as us

    raw = us_series()
    old = raw.loc[:PRIOR]
    rebased = raw.copy()
    rebased[us.PRICE_COLUMNS] *= 0.5
    with pytest.raises(us.PriceBasisMismatch) as error:
        us.merge((old, old), (rebased, rebased), pd.DatetimeIndex([VISA]))
    assert error.value.diagnostic["branch"] == "raw-ohlc"


@pytest.mark.parametrize("kind", ["empty", "stale", "duplicate", "mismatch", "network", "rate"])
def test_failed_recovery_keeps_snapshot_and_records_specific_reason(tmp_path, kind):
    import collect_us as us

    us_seed(tmp_path)
    frame = us_series()
    if kind == "empty":
        downloader, expected = USDownloader(pd.DataFrame()), "empty-response"
    elif kind == "stale":
        downloader, expected = USDownloader(frame.iloc[:-1]), "stale-observation"
    elif kind == "duplicate":
        downloader, expected = USDownloader(pd.concat([frame, frame.iloc[-1:]])), "invalid-ohlcv"
    elif kind == "mismatch":
        downloader, expected = USDownloader(frame, adjusted=frame.iloc[:-1]), "raw-adjusted-mismatch"
    elif kind == "network":
        downloader, expected = USDownloader(error=ConnectionError("private payload")), "provider-error"
    else:
        downloader, expected = USDownloader(error=us.RateLimited("throttled")), "rate-limited"
    path = us.path_for(tmp_path, "V")
    before = path.read_bytes()
    status = us.collect(tmp_path, ["V"], downloader, CALENDAR, US_NOW, apply_only=True, minimum_interval=0)
    assert status == (75 if kind == "rate" else 1)
    assert path.read_bytes() == before
    state = us.read_json(tmp_path / ".collection-state.json")
    assert state["recovery"]["V"]["2026-11-23"]["reason"] == expected
    assert "private payload" not in json.dumps(state)


def test_automatic_repairs_old_interior_gap_without_refetching_healthy_assets(tmp_path, capsys):
    import collect_us as us

    us_seed(tmp_path, end=VISA, gap="2026-11-20")
    healthy = [symbol for symbol in (*us.INDICES, *us.STOCKS, *us.SECTOR_ETFS) if symbol != "V"]
    for symbol in healthy:
        us_seed(tmp_path, symbol, VISA)
    before = {symbol: us.path_for(tmp_path, symbol).read_bytes() for symbol in healthy}
    downloader = USDownloader()
    assert us.collect(tmp_path, [*healthy, "V"], downloader, CALENDAR, US_NOW, minimum_interval=0) == 0
    assert [call[0] for call in downloader.calls] == ["V", "V"]
    assert all(us.path_for(tmp_path, symbol).read_bytes() == value for symbol, value in before.items())
    assert us.check_cache(tmp_path, [*healthy, "V"], CALENDAR, US_NOW) == 0
    summary = json.loads(capsys.readouterr().out.splitlines()[-1].split(" ", 1)[1])
    assert summary["success"] == 24 and summary["recovered"] == 1


def test_cli_readonly_modes_and_shared_lock(tmp_path, monkeypatch):
    import sys
    import fcntl
    import collect_us as us

    monkeypatch.setattr(pd.Timestamp, "now", lambda tz: US_NOW)
    us_seed(tmp_path)
    before = {path: path.read_bytes() for path in tmp_path.rglob("*.json")}
    for mode, outcome in (("--plan", 0), ("--check", 1)):
        monkeypatch.setattr(sys, "argv", ["collect_us.py", "--cache", str(tmp_path), mode, "V"])
        monkeypatch.setattr(us, "Downloader", lambda **_: pytest.fail("read-only mode must not construct downloader"))
        assert us.main() == outcome
        assert {path: path.read_bytes() for path in tmp_path.rglob("*.json")} == before
        assert not (tmp_path / ".collect.lock").exists()
    with (tmp_path / ".collect.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        monkeypatch.setattr(sys, "argv", ["collect_us.py", "--cache", str(tmp_path), "--apply", "--symbols=V"])
        assert us.main() == 0
    assert {path: path.read_bytes() for path in tmp_path.rglob("*.json")} == before


def test_automatic_respects_legacy_three_attempts_and_dst(tmp_path):
    import collect_us as us

    us_seed(tmp_path)
    downloader = USDownloader()
    assert us.collect(tmp_path, ["V"], downloader, CALENDAR, US_NOW, minimum_interval=0) == 1
    assert not downloader.calls
    assert CALENDAR.session_close("2026-07-06").hour == 20
    assert CALENDAR.session_close("2026-11-23").hour == 21
    assert not CALENDAR.is_session("2026-11-26")
    assert CALENDAR.session_close("2026-11-27").hour == 18


def test_recovery_write_failure_preserves_existing_file(tmp_path, monkeypatch):
    import collect_us as us

    us_seed(tmp_path)
    path = us.path_for(tmp_path, "V")
    before = path.read_bytes()
    replace = us.Path.replace

    def fail_snapshot(src, target):
        if target == path:
            raise OSError("simulated disk failure")
        return replace(src, target)

    monkeypatch.setattr(us.Path, "replace", fail_snapshot)
    assert us.collect(tmp_path, ["V"], USDownloader(), CALENDAR, US_NOW,
                      apply_only=True, minimum_interval=0) == 1
    assert path.read_bytes() == before


def test_next_session_interior_visa_recovery_and_backup_restore(tmp_path):
    from shutil import copytree
    import collect_us as us

    next_day = pd.Timestamp("2026-11-24")
    now = US_NOW + pd.Timedelta(days=1)
    original = us_series()
    following = original.iloc[-1:].set_axis(pd.DatetimeIndex([next_day], name="Date"))
    complete = pd.concat([original, following])
    live = tmp_path / "live"
    live.mkdir()
    snapshot = us.build_snapshot("V", (complete, complete), now, CALENDAR, next_day)
    for series in ("raw", "adjusted"):
        snapshot[series] = [row for row in snapshot[series] if row["tradingDate"] != "2026-11-23"]
    us.publish(us.path_for(live, "V"), dict(version=1, symbol="V", snapshot=snapshot))
    backup = tmp_path / "backup"
    copytree(live, backup)
    before = us.path_for(backup, "V").read_bytes()
    downloader = USDownloader(complete)
    assert us.collect(live, ["V"], downloader, CALENDAR, now, minimum_interval=0) == 0
    assert us.check_cache(live, ["V"], CALENDAR, now) == 0
    assert us.read_json(us.path_for(live, "V"))["snapshot"]["tradingDate"] == "2026-11-24"
    restored = tmp_path / "restored"
    copytree(backup, restored)
    assert us.path_for(restored, "V").read_bytes() == before
    assert us.path_for(restored, "V").stat().st_mode & 0o777 == 0o640
    assert us.check_cache(restored, ["V"], CALENDAR, now) == 1


def test_partial_status_and_rate_limit_cooldown_survive_restart(tmp_path, capsys):
    import collect_us as us

    us_seed(tmp_path)
    us_seed(tmp_path, "AAPL", VISA)
    downloader = USDownloader()
    assert us.collect(tmp_path, ["V", "AAPL"], downloader, CALENDAR, US_NOW, minimum_interval=0) == 0
    assert '"status": "partial-success"' in capsys.readouterr().out
    assert not downloader.calls
    throttled = USDownloader(error=us.RateLimited("rate-limited"))
    assert us.collect(tmp_path, ["V"], throttled, CALENDAR, US_NOW,
                      apply_only=True, minimum_interval=0) == 75
    assert len(throttled.calls) == 1
    assert us.collect(tmp_path, ["V"], downloader, CALENDAR, US_NOW + pd.Timedelta(minutes=30),
                      apply_only=True, minimum_interval=0) == 75
    assert not downloader.calls


def test_only_regular_collection_expires_queue_entries(tmp_path, monkeypatch):
    import os
    import sys
    import collect_us as us

    queue = tmp_path / "queue"
    queue.mkdir()
    expired = queue / "OLD"
    active = queue / "FRESH"
    for path, age in ((expired, 31), (active, 1)):
        path.touch()
        timestamp = (US_NOW - pd.Timedelta(days=age)).timestamp()
        os.utime(path, (timestamp, timestamp))

    monkeypatch.setattr(pd.Timestamp, "now", lambda tz: US_NOW)
    monkeypatch.setattr(us, "Downloader", lambda **kwargs: object())
    monkeypatch.setattr(us, "collect", lambda *args, **kwargs: 0)
    command = ["collect_us.py", "--cache", str(tmp_path), "--queue", str(queue)]
    for mode in ("--plan", "--check", "--apply"):
        monkeypatch.setattr(sys, "argv", [*command, mode, "V"])
        us.main()
        assert expired.exists() and active.exists()
    monkeypatch.setattr(sys, "argv", [*command, "V"])
    assert us.main() == 0
    assert not expired.exists() and active.exists()


HOTFIX_NOW = pd.Timestamp("2026-12-01T01:00:00Z")
HOTFIX_TARGET = pd.Timestamp("2026-11-30")


def hotfix_series():
    dates = CALENDAR.sessions_in_range("2024-11-25", HOTFIX_TARGET)
    assert len(dates) == 504
    value = np.arange(len(dates), dtype=float) + 100
    return pd.DataFrame(dict(Open=value, High=value + 1, Low=value - 1,
                             Close=value, Volume=100, **{"Adj Close": value}), index=dates)


def hotfix_seed(root, symbol, last="2026-11-24", *, attempt=None, now=HOTFIX_NOW):
    import collect_us as us
    from collect import paired_bars

    frame = hotfix_series().loc[:last]
    snapshot = us.build_snapshot(symbol, paired_bars(frame, symbol), now,
                                 CALENDAR, pd.Timestamp(last))
    record = dict(version=1, symbol=symbol, snapshot=snapshot, attempt=attempt or {})
    us.publish(us.path_for(root, symbol), record)
    return record


class PairedDownloader:
    def __init__(self, frame=None, error=None):
        from types import SimpleNamespace
        self.frame = hotfix_series() if frame is None else frame
        self.error = error
        self.calls = []
        self.ticker = SimpleNamespace(history_metadata=dict(
            currency="USD", exchangeTimezoneName="America/New_York", instrumentType="EQUITY"))

    def history_pair(self, symbol, **window):
        from collect import paired_bars
        self.calls.append((symbol, window))
        if self.error:
            raise self.error
        frame = self.frame
        if window and not frame.empty:
            frame = frame.loc[(frame.index >= window["start"]) & (frame.index < window["end"])]
        return paired_bars(frame, symbol)


@pytest.mark.parametrize("symbol,last,count", [
    ("GOOGL", "2026-11-24", 501), ("DELL", "2026-11-24", 501),
    ("AAPL", "2026-11-27", 503), ("MSFT", "2026-11-27", 503),
    ("NVDA", "2026-11-27", 503),
])
def test_hotfix_bounded_overlap_recovers_missing_days_without_replacing_old_bars(tmp_path, symbol, last, count):
    import collect_us as us

    original = hotfix_seed(tmp_path, symbol, last)
    downloader = PairedDownloader()
    assert us.collect(tmp_path, [symbol], downloader, CALENDAR, HOTFIX_NOW, minimum_interval=0) == 0
    snapshot = us.read_json(us.path_for(tmp_path, symbol))["snapshot"]
    assert len(downloader.calls) == 1
    for key in ("raw", "adjusted"):
        assert len(snapshot[key]) == 504
        assert snapshot[key][:count] == original["snapshot"][key]
        assert snapshot[key][-1]["tradingDate"] == "2026-11-30"
    window = downloader.calls[0][1]
    assert window["end"] == "2026-12-01"  # exclusive
    assert window["start"] > "2026-10-01"
    assert pd.Timestamp(window["start"]) < pd.Timestamp(last)
    assert len(CALENDAR.sessions_in_range(window["start"], HOTFIX_TARGET)) == 11


@pytest.mark.parametrize("symbol", ["VOO", "AMZN", "BRK-B", "SCHD"])
def test_hotfix_current_504_bar_symbols_are_not_requested_or_rewritten(tmp_path, symbol, capsys):
    import collect_us as us

    hotfix_seed(tmp_path, symbol, "2026-11-30")
    path = us.path_for(tmp_path, symbol)
    before = path.read_bytes()
    downloader = PairedDownloader()
    assert us.collect(tmp_path, [symbol], downloader, CALENDAR, HOTFIX_NOW, minimum_interval=0) == 0
    assert not downloader.calls and path.read_bytes() == before
    summary = json.loads(capsys.readouterr().out.splitlines()[-1].split(" ", 1)[1])
    assert summary["requests"] == 0 and summary["skipped"]["current"] == 1


def test_hotfix_consecutive_recovery_gaps_include_cached_sessions(tmp_path):
    import collect_us as us

    hotfix_seed(tmp_path, "GOOGL")
    downloader = PairedDownloader()
    dates = pd.DatetimeIndex(["2026-11-25", "2026-11-27", "2026-11-30"])
    assert us.collect(tmp_path, ["GOOGL"], downloader, CALENDAR, HOTFIX_NOW,
                      apply_only=True, dates=dates, minimum_interval=0) == 0
    assert downloader.calls[0][1]["start"] < "2026-11-24"
    assert len(us.read_json(us.path_for(tmp_path, "GOOGL"))["snapshot"]["raw"]) == 504


@pytest.mark.parametrize("branch", ["no-overlap", "raw-ohlc", "adjusted-close", "empty", "timeout", "rate"])
def test_hotfix_bad_response_is_isolated_and_preserves_snapshot(tmp_path, branch):
    import collect_us as us

    original = hotfix_seed(tmp_path, "GOOGL")
    frame = hotfix_series()
    error = None
    if branch == "no-overlap":
        frame = frame.loc["2026-11-25":]
    elif branch == "raw-ohlc":
        frame.loc["2026-11-24", "High"] += 20
    elif branch == "adjusted-close":
        frame.loc["2026-11-24", "Adj Close"] *= 0.5
    elif branch == "empty":
        frame = pd.DataFrame()
    elif branch == "timeout":
        error = TimeoutError("private provider detail")
    else:
        error = us.RateLimited("429")
    downloader = PairedDownloader(frame, error)
    expected = 75 if branch == "rate" else 1
    assert us.collect(tmp_path, ["GOOGL"], downloader, CALENDAR, HOTFIX_NOW, minimum_interval=0) == expected
    record = us.read_json(us.path_for(tmp_path, "GOOGL"))
    assert record["snapshot"] == original["snapshot"]
    assert "private provider detail" not in json.dumps(record)


@pytest.mark.parametrize("factor", [0.98, 0.5], ids=["dividend", "split"])
def test_hotfix_full_basis_rebuild_is_explicit_complete_and_archives_original(tmp_path, factor):
    import collect_us as us

    original = hotfix_seed(tmp_path, "GOOGL")
    frame = hotfix_series()
    frame.loc[frame.index <= pd.Timestamp("2026-11-24"), us.PRICE_COLUMNS] *= factor
    frame["Adj Close"] = frame["Close"] * 0.95
    frame["Dividends"] = 0.0
    frame["Stock Splits"] = 0.0
    frame.loc["2026-11-25", "Dividends" if factor == 0.98 else "Stock Splits"] = 1.0 if factor == 0.98 else 2.0
    # The normal path cannot silently append or rebase the cached history.
    assert us.collect(tmp_path, ["GOOGL"], PairedDownloader(frame), CALENDAR, HOTFIX_NOW,
                      minimum_interval=0) == 1
    assert us.read_json(us.path_for(tmp_path, "GOOGL"))["snapshot"] == original["snapshot"]
    before_rebuild = us.read_json(us.path_for(tmp_path, "GOOGL"))
    downloader = PairedDownloader(frame)
    assert us.collect(tmp_path, ["GOOGL"], downloader, CALENDAR, HOTFIX_NOW + pd.Timedelta(hours=1),
                      apply_only=True, rebuild_basis=True, minimum_interval=0) == 0
    record = us.read_json(us.path_for(tmp_path, "GOOGL"))
    assert len(record["snapshot"]["raw"]) == len(record["snapshot"]["adjusted"]) == 504
    assert downloader.calls[0][1] == dict(start="2024-11-25", end="2026-12-01")
    assert us.read_json(tmp_path / record["basisRebuild"]["originalRecord"]) == before_rebuild
    for r, a in zip(record["snapshot"]["raw"], record["snapshot"]["adjusted"]):
        assert r["tradingDate"] == a["tradingDate"] and r["volume"] == a["volume"]
        assert a["close"] / r["close"] == pytest.approx(0.95)


def test_hotfix_incomplete_full_rebuild_keeps_original(tmp_path):
    import collect_us as us

    original = hotfix_seed(tmp_path, "DELL")
    downloader = PairedDownloader(hotfix_series().iloc[1:])
    assert us.collect(tmp_path, ["DELL"], downloader, CALENDAR, HOTFIX_NOW, apply_only=True,
                      rebuild_basis=True, minimum_interval=0) == 1
    assert us.read_json(us.path_for(tmp_path, "DELL"))["snapshot"] == original["snapshot"]
    assert not (tmp_path / "basis-backups").exists()


@pytest.mark.parametrize("mode", ["attemptLimit", "retryNotDue"])
def test_hotfix_0600_winter_grace_and_retry_skip_are_observable(tmp_path, mode, capsys):
    import collect_us as us

    attempt = dict(target="2026-11-27", count=3 if mode == "attemptLimit" else 1,
                   nextRetryAt=None if mode == "attemptLimit" else "2026-11-30T22:00:00Z")
    hotfix_seed(tmp_path, "AAPL", "2026-11-25", attempt=attempt,
                now=pd.Timestamp("2026-11-30T20:00:00Z"))
    downloader = PairedDownloader()
    assert us.collect(tmp_path, ["AAPL"], downloader, CALENDAR,
                      pd.Timestamp("2026-11-30T21:00:00Z"), minimum_interval=0) == 1
    summary = json.loads(capsys.readouterr().out.splitlines()[-1].split(" ", 1)[1])
    assert summary["targetDate"] == "2026-11-27" and summary["requests"] == 0
    assert summary["skipped"][mode] == 1 and not downloader.calls


def test_hotfix_pair_budget_and_failure_isolation(tmp_path, capsys):
    import collect_us as us

    for symbol in ["GOOGL", "DELL", "AAPL"]:
        hotfix_seed(tmp_path, symbol)
    downloader = PairedDownloader()
    assert us.collect(tmp_path, ["GOOGL", "DELL", "AAPL"], downloader, CALENDAR,
                      HOTFIX_NOW, max_requests=1, minimum_interval=0) == 0
    assert [symbol for symbol, window in downloader.calls] == ["GOOGL"]
    summary = json.loads(capsys.readouterr().out.splitlines()[-1].split(" ", 1)[1])
    assert summary["requests"] == 1 and summary["requestUnit"] == "history-call"
    assert summary["pending"] == 2 and summary["skipped"]["requestBudget"] >= 2


def test_downloader_pair_uses_one_unadjusted_response_and_adj_close(monkeypatch):
    import collect
    from types import SimpleNamespace

    calls = []
    frame = hotfix_series()
    frame["Adj Close"] *= 0.98
    def history(**options):
        calls.append(options)
        return frame
    monkeypatch.setattr(collect.yf, "Ticker", lambda symbol: SimpleNamespace(history=history))
    raw, adjusted = collect.Downloader(attempts=1).history_pair("GOOGL", start="2026-11-16", end="2026-12-01")
    assert len(calls) == 1 and calls[0]["auto_adjust"] is False
    assert calls[0]["end"] == "2026-12-01" and calls[0]["repair"] is False
    assert adjusted["Close"].to_numpy() == pytest.approx(frame["Adj Close"].to_numpy())
    assert raw["Volume"].equals(adjusted["Volume"])


@pytest.mark.parametrize("options", [[], ["--apply"], ["--apply", "GOOGL", "DELL"], ["--apply", "^GSPC"]])
def test_hotfix_rebuild_cli_rejects_implicit_or_multiple_symbols(tmp_path, monkeypatch, options):
    import sys
    import collect_us as us

    monkeypatch.setattr(sys, "argv", ["collect_us.py", "--cache", str(tmp_path), "--rebuild-basis", *options])
    with pytest.raises(SystemExit) as error:
        us.main()
    assert error.value.code == 2


def test_hotfix_one_symbol_failure_does_not_block_another(tmp_path):
    import collect_us as us

    original = hotfix_seed(tmp_path, "GOOGL")
    hotfix_seed(tmp_path, "DELL")
    class IsolatedDownloader(PairedDownloader):
        def history_pair(self, symbol, **window):
            if symbol == "GOOGL":
                self.calls.append((symbol, window))
                raise DataError("empty-response")
            return super().history_pair(symbol, **window)
    downloader = IsolatedDownloader()
    assert us.collect(tmp_path, ["GOOGL", "DELL"], downloader, CALENDAR, HOTFIX_NOW, minimum_interval=0) == 0
    assert us.read_json(us.path_for(tmp_path, "GOOGL"))["snapshot"] == original["snapshot"]
    assert us.read_json(us.path_for(tmp_path, "DELL"))["snapshot"]["tradingDate"] == "2026-11-30"


def test_hotfix_rebuild_atomic_replace_failure_keeps_snapshot_and_archive(tmp_path, monkeypatch):
    import collect_us as us

    original = hotfix_seed(tmp_path, "DELL")
    path = us.path_for(tmp_path, "DELL")
    replace = us.Path.replace
    def fail_new_snapshot(src, target):
        if target == path and json.loads(src.read_text())["snapshot"]["tradingDate"] == "2026-11-30":
            raise OSError("simulated final replacement failure")
        return replace(src, target)
    monkeypatch.setattr(us.Path, "replace", fail_new_snapshot)
    assert us.collect(tmp_path, ["DELL"], PairedDownloader(), CALENDAR, HOTFIX_NOW,
                      apply_only=True, rebuild_basis=True, minimum_interval=0) == 1
    assert us.read_json(path)["snapshot"] == original["snapshot"]
    [backup] = (tmp_path / "basis-backups").glob("DELL-*.json")
    assert us.read_json(backup) == original


def test_hotfix_unconfirmed_future_bar_never_reaches_cache(tmp_path):
    import collect_us as us

    hotfix_seed(tmp_path, "AAPL", "2026-11-27")
    frame = hotfix_series()
    frame.loc[pd.Timestamp("2026-12-01")] = frame.iloc[-1]
    assert us.collect(tmp_path, ["AAPL"], PairedDownloader(frame), CALENDAR, HOTFIX_NOW, minimum_interval=0) == 0
    record = us.read_json(us.path_for(tmp_path, "AAPL"))
    assert record["snapshot"]["tradingDate"] == "2026-11-30"
    assert len(record["snapshot"]["raw"]) == 504


@pytest.mark.parametrize("utc,expected", [
    ("2026-07-06T21:00:00Z", "2026-07-06"),
    ("2026-11-30T21:00:00Z", "2026-11-27"),
    ("2026-11-30T21:20:00Z", "2026-11-30"),
    ("2026-11-27T21:00:00Z", "2026-11-27"),
    ("2026-11-26T21:00:00Z", "2026-11-25"),
])
def test_hotfix_scheduler_target_respects_dst_holiday_half_day_and_grace(tmp_path, utc, expected):
    import collect_us as us

    target, entries = us.plan(tmp_path, [], CALENDAR, pd.Timestamp(utc))
    assert us.iso(target) == expected and entries == []


@pytest.mark.parametrize("bad_adj_close", [None, 0, np.inf])
def test_hotfix_missing_or_invalid_adj_close_is_rejected(bad_adj_close):
    from collect import paired_bars

    frame = hotfix_series()
    if bad_adj_close is None:
        frame = frame.drop(columns="Adj Close")
    else:
        frame.loc[frame.index[-1], "Adj Close"] = bad_adj_close
    with pytest.raises(DataError, match="adjust"):
        paired_bars(frame, "AAPL")


@pytest.mark.parametrize("failure", ["empty", "incomplete", "attempt-limit", "backoff", "budget", "rate"])
def test_current_cache_does_not_mask_failed_or_skipped_explicit_rebuild(tmp_path, failure, capsys):
    import collect_us as us

    attempt = dict(target="2026-11-30", count=3 if failure == "attempt-limit" else 0)
    if failure == "backoff":
        attempt.update(count=1, nextRetryAt="2026-12-01T03:00:00Z")
    original = hotfix_seed(tmp_path, "AAPL", "2026-11-30", attempt=attempt)
    frame = pd.DataFrame() if failure == "empty" else hotfix_series()
    if failure == "incomplete":
        frame = frame.iloc[1:]
    downloader = PairedDownloader(frame, us.RateLimited("429") if failure == "rate" else None)
    result = us.collect(tmp_path, ["AAPL"], downloader, CALENDAR, HOTFIX_NOW,
                        apply_only=True, rebuild_basis=True, max_requests=0 if failure == "budget" else 1,
                        minimum_interval=0)
    assert result == (75 if failure == "rate" else 1)
    assert us.read_json(us.path_for(tmp_path, "AAPL"))["snapshot"] == original["snapshot"]
    summary = json.loads(capsys.readouterr().out.splitlines()[-1].split(" ", 1)[1])
    assert summary["success"] == 0 and summary["pending"] == 1
    assert not (tmp_path / "basis-backups").exists()


def test_current_cache_explicit_rebuild_success_requires_publication(tmp_path, capsys):
    import collect_us as us

    original = hotfix_seed(tmp_path, "AAPL", "2026-11-30")
    assert us.collect(tmp_path, ["AAPL"], PairedDownloader(), CALENDAR,
                      HOTFIX_NOW + pd.Timedelta(minutes=1), apply_only=True,
                      rebuild_basis=True, minimum_interval=0) == 0
    record = us.read_json(us.path_for(tmp_path, "AAPL"))
    assert record["basisRebuild"]["originalRecord"]
    assert record["snapshot"]["collectedAt"] != original["snapshot"]["collectedAt"]
    summary = json.loads(capsys.readouterr().out.splitlines()[-1].split(" ", 1)[1])
    assert summary["success"] == 1 and summary["pending"] == 0


def revision_run(tmp_path, change, *, last="2026-11-24", apply_only=False):
    import collect_us as us

    original = hotfix_seed(tmp_path, "GOOGL", last)
    frame = hotfix_series()
    change(frame)
    code = us.collect(tmp_path, ["GOOGL"], PairedDownloader(frame), CALENDAR, HOTFIX_NOW,
                      apply_only=apply_only, minimum_interval=0)
    return us, original, us.read_json(us.path_for(tmp_path, "GOOGL")), code


def nudge(*cells, rate=1.001):
    def change(frame):
        for date, field in cells:
            frame.loc[date, field] *= rate
    return change


@pytest.mark.parametrize("apply_only", [True, False], ids=["recovery", "regular"])
@pytest.mark.parametrize("cells", [
    [("2026-11-20", "Open")], [("2026-11-24", "High")], [("2026-11-23", "Low")],
    [("2026-11-24", "Open"), ("2026-11-24", "High")],
], ids=["open", "high", "low", "two-fields"])
def test_single_bar_revision_is_applied_archived_and_gaps_are_filled(tmp_path, cells, apply_only, caplog):
    us, original, record, code = revision_run(tmp_path, nudge(*cells), apply_only=apply_only)
    assert code == 0
    snapshot = record["snapshot"]
    date = cells[0][0]
    for key in ("raw", "adjusted"):
        dates = [row["tradingDate"] for row in snapshot[key]]
        assert len(dates) == 504 and dates == sorted(set(dates)) and dates[-1] == "2026-11-30"
        before = {row["tradingDate"]: row for row in original["snapshot"][key]}
        for row in snapshot[key][:501]:
            if row["tradingDate"] == date:
                for _, field in cells:
                    assert row[field.lower()] == pytest.approx(before[date][field.lower()] * 1.001)
                assert row["close"] == before[date]["close"]
            else:
                assert row == before[row["tradingDate"]]
    assert record["barRevision"]["bars"][0]["date"] == date
    assert us.read_json(tmp_path / record["barRevision"]["originalRecord"])["snapshot"] == original["snapshot"]
    assert "US_BAR_REVISION" in caplog.text and "US_PRICE_BASIS_MISMATCH" not in caplog.text
    # A second run adds nothing and rewrites nothing.
    published = us.path_for(tmp_path, "GOOGL").read_bytes()
    again = PairedDownloader()
    assert us.collect(tmp_path, ["GOOGL"], again, CALENDAR, HOTFIX_NOW, minimum_interval=0) == 0
    assert not again.calls and us.path_for(tmp_path, "GOOGL").read_bytes() == published


def test_observed_dell_low_revision_no_longer_blocks_later_sessions(tmp_path):
    # Production 2026-12: one cached Low restated by -0.40% with every close unchanged kept DELL two sessions behind.
    us, original, record, code = revision_run(tmp_path, nudge(("2026-11-24", "Low"), rate=0.996036))
    assert code == 0 and record["snapshot"]["raw"][-1]["tradingDate"] == "2026-11-30"
    assert record["barRevision"]["bars"][0]["date"] == "2026-11-24"


@pytest.mark.parametrize("change", [
    nudge(("2026-11-24", "Close"), rate=1.0005),
    nudge(("2026-11-24", "High"), rate=1.02),
    nudge(("2026-11-20", "High"), ("2026-11-23", "High"), ("2026-11-24", "High")),
    nudge(("2026-11-24", "Adj Close"), rate=0.99),
    lambda frame: frame.__setitem__("Open", frame["Open"] * 1.001),
], ids=["close", "too-large", "three-bars", "factor", "every-bar"])
def test_unverifiable_revision_stays_blocked_and_is_not_retried(tmp_path, change, capsys):
    us, original, record, code = revision_run(tmp_path, change)
    assert code == 1 and record["snapshot"] == original["snapshot"]
    assert record["attempt"]["detail"] == "raw-adjusted-basis-mismatch"
    assert record["attempt"]["nextRetryAt"] is None and "barRevision" not in record
    frame = hotfix_series()
    change(frame)
    again = PairedDownloader(frame)
    assert us.collect(tmp_path, ["GOOGL"], again, CALENDAR, HOTFIX_NOW + pd.Timedelta(hours=3), minimum_interval=0) == 1
    assert not again.calls


def test_symbols_blocked_by_the_previous_rules_are_evaluated_again(tmp_path):
    import collect_us as us

    blocked = dict(target="2026-11-30", count=3, attemptCount=3, nextRetryAt=None,
                   detail="raw-adjusted-basis-mismatch", reason="provider-error")
    hotfix_seed(tmp_path, "GOOGL", attempt=blocked)
    downloader = PairedDownloader()
    assert us.collect(tmp_path, ["GOOGL"], downloader, CALENDAR, HOTFIX_NOW, minimum_interval=0) == 0
    assert len(downloader.calls) == 1


def test_long_outage_widens_the_window_so_a_revision_can_be_judged(tmp_path):
    us, original, record, code = revision_run(tmp_path, nudge(("2026-11-17", "Open")), last="2026-11-17")
    assert code == 0 and record["snapshot"]["raw"][-1]["tradingDate"] == "2026-11-30"
    assert record["barRevision"]["bars"][0]["date"] == "2026-11-17"


def test_trailing_bar_without_close_is_never_cached(tmp_path):
    def change(frame):
        frame.loc["2026-11-30", ["Close", "Adj Close"]] = np.nan

    us, original, record, code = revision_run(tmp_path, change)
    assert code == 1 and record["snapshot"] == original["snapshot"]


def test_revision_changes_only_the_restated_price_fields(tmp_path):
    def change(frame):
        frame.loc["2026-11-24", "High"] *= 1.001
        frame.loc["2026-11-24", "Volume"] *= 10

    us, original, record, code = revision_run(tmp_path, change)
    assert code == 0
    for key in ("raw", "adjusted"):
        before = {row["tradingDate"]: row for row in original["snapshot"][key]}["2026-11-24"]
        after = {row["tradingDate"]: row for row in record["snapshot"][key]}["2026-11-24"]
        assert after["high"] > before["high"]
        assert {**after, "high": before["high"]} == before


def test_two_revised_bars_with_a_five_session_gap_still_have_enough_overlap(tmp_path):
    us, original, record, code = revision_run(
        tmp_path, nudge(("2026-11-19", "Open"), ("2026-11-20", "High")), last="2026-11-20")
    assert code == 0 and record["snapshot"]["raw"][-1]["tradingDate"] == "2026-11-30"
    assert [bar["date"] for bar in record["barRevision"]["bars"]] == ["2026-11-19", "2026-11-20"]


def test_explicit_apply_retries_a_blocked_gap(tmp_path):
    import collect_us as us

    hotfix_seed(tmp_path, "GOOGL")
    bad = hotfix_series()
    bad.loc["2026-11-24", "Close"] *= 1.0005
    options = dict(apply_only=True, dates=pd.DatetimeIndex(["2026-11-25", "2026-11-27"]), minimum_interval=0)
    assert us.collect(tmp_path, ["GOOGL"], PairedDownloader(bad), CALENDAR, HOTFIX_NOW, **options) == 1
    good = PairedDownloader()
    us.collect(tmp_path, ["GOOGL"], good, CALENDAR, HOTFIX_NOW + pd.Timedelta(minutes=5), **options)
    assert len(good.calls) == 1
    dates = [row["tradingDate"] for row in us.read_json(us.path_for(tmp_path, "GOOGL"))["snapshot"]["raw"]]
    assert "2026-11-25" in dates and "2026-11-27" in dates


def test_revised_bar_stays_consistent_when_a_neighbouring_field_moved_within_tolerance(tmp_path):
    import collect_us as us
    from collect import normalize

    def change(frame):
        # High drops onto a slightly lower open: the open alone is inside the comparison tolerance.
        opening = frame.loc["2026-11-24", "Open"]
        frame.loc["2026-11-24", "Open"] = opening * 0.99995
        frame.loc["2026-11-24", ["High", "Close", "Adj Close"]] = [opening * 0.99996, opening * 0.99995, opening * 0.99995]

    def flat(frame):
        frame.loc["2026-11-24", "High"] = frame.loc["2026-11-24", "Open"] * 1.001

    original = hotfix_series()
    flat(original)
    frame = original.copy()
    change(frame)
    from collect import paired_bars
    cached = paired_bars(original.loc[:"2026-11-24"], "GOOGL")
    fresh = paired_bars(frame, "GOOGL")
    merged = us.merge(cached, fresh, frame.index[-3:])
    for series in merged:
        normalize(series, "GOOGL")
