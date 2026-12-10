"""Queue one current status report for the most recent scheduled KST slot."""
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from status_snapshot import (
    BLOCK_REASONS, INSTANCE_STATES, PROVISION_STATES, STATUS_PATH, choice, collect_host, count, flag, number,
    read_json, retry_snapshot_events, timestamp, utc_now,
)

SEOUL = ZoneInfo("Asia/Seoul")
ROOT = Path(__file__).resolve().parent
ARM_RULE_LABELS = {
    "ssh": "SSH 감시 연결 실패", "stale": "지표 수집 중단", "cpu": "CPU 초과", "ram": "RAM 초과", "swap": "Swap 초과",
    "disk": "디스크 사용률", "https": "외부 HTTPS 실패", "watchdog": "감시 점검 지연",
}
WATCHDOG_LABELS = {
    "wd_timer": "ARM 감시 타이머 비활성", "wd_delay": "ARM 감시 실행 지연", "wd_service": "ARM 감시 서비스 오류",
    "wd_queue": "알림 큐 정체", "wd_notify": "알림 타이머 비활성",
}


PROVISION_LABELS = {
    "WAITING_ELIGIBILITY": "무료 자격 확인 대기", "CAPACITY_WAIT": "수용 공간 대기",
    "SUBMITTING": "요청 제출 중", "UNKNOWN_RESULT": "결과 미확인", "PROVISIONING": "생성 중",
    "COMPLETED": "생성 완료", "BLOCKED": "생성 차단",
}
BLOCK_LABELS = {
    "ARM_QUOTA_UNAVAILABLE": "Oracle 할당량 부족", "ARM_SHAPE_UNAVAILABLE": "Oracle Shape 사용 불가",
    "FREE_ELIGIBILITY_UNVERIFIED": "무료 이용 자격 미검증 (자체 정책)",
    "AUTO_CREATE_DISABLED": "자동 생성 비활성 (자체 정책)", "CAPACITY_WAIT": "수용 공간 대기",
    "UNKNOWN_RESULT": "생성 결과 대조 필요", "DUPLICATE_RISK": "중복 생성 위험 (자체 정책)",
    "LIMIT_REACHED": "생성 한도 도달 (자체 정책)", "SAFETY_GATE": "자체 안전 정책",
}
INSTANCE_LABELS = {
    "PROVISIONING": "프로비저닝 중", "STARTING": "시작 중", "RUNNING": "실행 중",
    "STOPPING": "중지 중", "STOPPED": "중지됨", "CREATING_IMAGE": "이미지 생성 중",
    "MOVING": "이동 중", "TERMINATING": "종료 중", "TERMINATED": "종료됨",
}


def kst_time(value):
    value = timestamp(value)
    return datetime.fromisoformat(value).astimezone(SEOUL).strftime("%Y-%m-%d %H:%M:%S KST") if value else "미확인"


def memory(value):
    value = count(value)
    if value is None:
        return "미확인"
    if value >= 1024 ** 3:
        return f"{value / 1024 ** 3:.2f} GiB"
    return f"{value / 1024 ** 2:.1f} MiB"


def percentage(value):
    value = number(value)
    return f"{value}%" if value is not None else "미확인"


def report_key(now):
    local = now.astimezone(SEOUL)
    if local.hour < 8:
        local -= timedelta(days=1)
        slot = "PM"
    else:
        slot = "AM" if local.hour < 20 else "PM"
    return f"HEARTBEAT_{local:%Y%m%d}_{slot}"


def display(value):
    return "미확인" if value is None else str(value)


def yes_no(value):
    return {True: "예", False: "아니요", None: "미확인"}[flag(value)]


def section(snapshot, key):
    value = snapshot.get(key)
    return value if isinstance(value, dict) else {}


def host_report(host):
    if not host:
        return ["기존 VPS 상태: 수집 실패"]
    return [
        f"기존 VPS 수집 시각: {kst_time(host.get('sampled_at'))}",
        f"기존 VPS CPU: {percentage(host.get('cpu_usage_percent'))}",
        f"가용 RAM: {memory(host.get('memory_available_bytes'))}",
        f"Swap 사용: {memory(host.get('swap_used_bytes'))}",
        f"디스크 사용: {percentage(host.get('disk_used_percent'))}",
    ]


def epoch_age(value, now):
    value = number(value)
    return now.timestamp() - value if value is not None else None


def epoch_text(value):
    value = number(value)
    return kst_time(datetime.fromtimestamp(value, SEOUL)) if value is not None else "미확인"


def active_labels(document, labels):
    rules = section(document, "rules")
    return [labels[name] for name, rule in rules.items() if name in labels and isinstance(rule, dict) and rule.get("active")]


def arm_watch_lines(watch, now):
    """ARM lines from the five-minute watch state. None means keep the hourly probe's own line."""
    state = section(watch, "state")
    sample, last = state.get("previous"), state.get("last_observation")
    if not isinstance(sample, dict) or not isinstance(last, dict):
        return None
    limit = number(section(watch, "config").get("stale_seconds")) or 900
    sample_age, check_age = epoch_age(sample.get("sampled"), now), epoch_age(last.get("at"), now)
    if sample_age is None or check_age is None:
        return None
    fresh = last.get("kind") == "ok" and -300 <= sample_age <= limit and -300 <= check_age <= limit
    if fresh:
        lines = [f"ARM 감시: 최근 수집 (표본 {epoch_text(sample.get('sampled'))})"]
    else:
        reason = {"ssh_failed": "SSH 연결 실패", "no_data": "지표 판독 실패"}.get(last.get("kind"), "감시 지연")
        lines = [f"ARM 감시: {reason} — 아래 성능은 마지막 저장값 (표본 {epoch_text(sample.get('sampled'))})",
                 f"ARM 마지막 수집 성공: {epoch_text(state.get('last_success_at') or sample.get('sampled'))}"]
    rounded = {key: None if number(sample.get(key)) is None else round(sample[key], 1)
               for key in ("cpu_interval_percent", "ram", "disk", "swap")}
    internet = {True: "연결", False: "실패", None: "미확인"}[flag(sample.get("internet_ok"))]
    lines += [f"CPU {percentage(rounded['cpu_interval_percent'])}, RAM {percentage(rounded['ram'])}, "
              f"디스크 {percentage(rounded['disk'])}, Swap {percentage(rounded['swap'])}",
              f"시스템 부하: {sample.get('load')}",
              f"ARM 외부 HTTPS{'' if fresh else '(저장값)'}: {internet}",
              f"ARM 활성 장애: {', '.join(active_labels(state, ARM_RULE_LABELS)) or '없음'}"]
    return lines


def watchdog_line(watch, now):
    document = section(watch, "watchdog")
    age = epoch_age(document.get("checked_at"), now)
    if age is None:
        return "ARM 감시 점검: 미확인"
    if not -300 <= age <= 3600:
        return f"ARM 감시 점검: 지연 (마지막 {epoch_text(document.get('checked_at'))})"
    return f"ARM 감시 점검: {', '.join(active_labels(document, WATCHDOG_LABELS)) or '이상 없음'}"


def read_arm_watch(root=ROOT):
    """Read-only. Collects nothing; a missing or damaged file just yields an empty section."""
    return {key: read_json(Path(root) / name) or {} for key, name in (
        ("state", "arm-watch-state.json"), ("config", "arm_watch.json"), ("watchdog", "arm-watchdog-state.json"))}


def build_report(snapshot, now, host, arm_watch=None):
    lines = ["[OCI ARM 정기 상태 보고]", f"보고 기준: {now.astimezone(SEOUL):%Y-%m-%d %H:%M %Z}"]
    if snapshot and snapshot.get('operating_mode') == 'MONITORING_ONLY':
        operations = section(snapshot, 'operations')
        lines += ['자동 생성·재생성: 영구 종료', f"운영 조회: {kst_time(operations.get('checked_at'))}"]
        checked = timestamp(operations.get('checked_at'))
        if not checked or not 0 <= (now-datetime.fromisoformat(checked)).total_seconds() <= 4500:
            lines.append('운영 감시 조회 지연: 아래 값은 마지막 저장값입니다.')
        if section(snapshot, 'monitor').get('last_check_failed'):
            lines.append('마지막 OCI 조회 실패: 운영 기록을 확인하세요.')
        for role, instance in operations.get('instances', {}).items():
            guest = operations.get('guests', {}).get(role, {})
            metrics = guest.get('metrics')
            lines.append(f"{role.upper()}: {instance.get('lifecycle_state', 'UNVERIFIED')} / {display(instance.get('ocpus'))} OCPU / {display(instance.get('memory_gb'))} GB")
            watched = None
            if role == 'arm' and arm_watch is not None:
                try:
                    watched = arm_watch_lines(arm_watch, now)
                except Exception:
                    watched = None
            if watched:
                lines += watched
            elif isinstance(metrics, dict):
                total, available = metrics.get('memory_total_bytes'), metrics.get('memory_available_bytes')
                ram = round(100*(total-available)/total, 1) if total and available is not None else None
                lines += [f"CPU {percentage(metrics.get('cpu_usage_percent'))}, RAM {percentage(ram)}, 디스크 {percentage(metrics.get('disk_used_percent'))}", f"시스템 부하: {metrics.get('load_average')}"]
            else:
                lines.append(f"성능: UNVERIFIED ({guest.get('reason')}); 내부 TCP22={guest.get('tcp_22')}, SSH={guest.get('ssh')}")
        usage = operations.get('usage', {})
        cost = operations.get('cost', {})
        policy = section(snapshot, 'oracle_policy')
        lines += [f"Boot/Block 합계: {operations.get('storage_gb')} GB",
            f"월 CPU: {usage.get('ocpu_hours')} OCPU-hour, RAM: {usage.get('memory_gb_hours')} GB-hour",
            f"게시 비용: {cost.get('amounts_by_currency')} (집계 지연 가능)",
            f"비용 조회 성공: {operations.get('billing_query_complete')}",
            f"Oracle 정책 마지막 성공: {kst_time(policy.get('last_success_at'))}",
            f"금융 API HTTP: {operations.get('api_health_http')}",
            f"ntfy 대기: {section(snapshot, 'notification').get('pending_count')}"]
        if arm_watch is not None:
            try:
                lines.append(watchdog_line(arm_watch, now))
            except Exception:
                lines.append("ARM 감시 점검: 미확인")
        return '\n'.join(lines)
    if not snapshot or snapshot.get("schema_version") != 1:
        return "\n".join(lines + ["감시 상태: 스냅샷 없음 또는 손상", "", "③ 기존 VPS 상태"] + host_report(host))
    arm = section(snapshot, "arm")
    monitor = section(snapshot, "monitor")
    provisioning = section(snapshot, "provisioning")
    checked = timestamp(monitor.get("last_success_at"))
    age = (now - datetime.fromisoformat(checked)).total_seconds() if checked else None
    failed = flag(monitor.get("last_check_failed"))
    if age is None or age < 0 or failed is None:
        freshness = "조회 결과 미확인"
    elif age > 10800:
        freshness = "심각한 지연"
    elif age > 4500:
        freshness = "조회 지연"
    else:
        freshness = "최근 조회"
    if failed:
        freshness += " / 마지막 OCI 조회 실패"
    label = "" if freshness == "최근 조회" else " (마지막 저장값)"
    status = choice(provisioning.get("status"), PROVISION_STATES)
    block = choice(provisioning.get("block_reason"), BLOCK_REASONS)
    next_time = kst_time(monitor.get("next_run_at"))
    if monitor.get("next_run_source") == "monotonic_estimate" and next_time != "미확인":
        next_time += " (시계 환산 예상)"
    lines += [
        "", "① 신규 ARM 서버",
        f"생성 상태: {display(PROVISION_LABELS.get(status))}",
        f"CPU 확보 / 목표{label}: {display(number(arm.get('available_ocpus')))} / "
        f"{display(number(arm.get('target_ocpus')))} OCPU",
        f"RAM 확보 / 목표{label}: {display(number(arm.get('available_memory_gb')))} / "
        f"{display(number(arm.get('target_memory_gb')))} GiB",
        f"ARM Shape 가용: {yes_no(arm.get('shape_available'))}",
        "실제 물리 수용 공간: 미확인",
        f"생성 완료: {yes_no(provisioning.get('created'))}",
        f"생성 시도: {display(count(provisioning.get('attempts')))}회",
    ]
    observed_at = timestamp(provisioning.get("instance_observed_at"))
    lifecycle = choice(provisioning.get("instance_lifecycle_state"), INSTANCE_STATES)
    if lifecycle and observed_at and datetime.fromisoformat(observed_at) <= now:
        lines.append(f"인스턴스 마지막 관측: {INSTANCE_LABELS[lifecycle]} ({kst_time(observed_at)})")
    lines += [
        "", "② 무료 생성 안전장치",
        f"무료 조건 검증: {yes_no(arm.get('free_eligibility_verified'))}",
        f"자동 생성 설정: {yes_no(provisioning.get('auto_create_enabled'))}",
        f"유료 생성 허용: {yes_no(provisioning.get('paid_creation_allowed'))}",
        f"생성 차단 사유: {display(BLOCK_LABELS.get(block))}",
        "", "③ 기존 VPS 상태", *host_report(host),
        "", "④ 모니터링",
        f"감시 상태: {freshness}",
        f"마지막 OCI 조회 성공: {kst_time(checked)}",
        f"다음 감시 예정: {next_time}",
        f"현재 조치: {display(BLOCK_LABELS.get(block) or PROVISION_LABELS.get(status))}",
    ]
    return "\n".join(lines)


def queue_report(enqueue, *, path=STATUS_PATH, now=None, host_reader=collect_host, watch_reader=read_arm_watch):
    try:
        host = host_reader()
    except (OSError, ValueError, KeyError, IndexError):
        host = None
    now = now or utc_now()
    try:
        watch = watch_reader()
    except Exception:
        watch = {}
    message = build_report(read_json(path), now, host, watch)
    # The existing queue's UNIQUE event_key is the deduplication boundary.
    return enqueue(report_key(now), message)


def main():
    try:
        from notification_queue import enqueue

        queue_report(enqueue)
    except Exception:
        raise SystemExit("OCI ARM heartbeat could not enqueue a report") from None
    finally:
        retry_snapshot_events(Path(__file__).resolve().parent)


if __name__ == "__main__":
    main()
