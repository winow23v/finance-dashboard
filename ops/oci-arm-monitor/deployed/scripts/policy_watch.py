"""Observe Oracle's public policy. Account approval remains with the Safety Gate."""
import hashlib
import json
import re
import time
import unicodedata
from html.parser import HTMLParser
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener

URL = "https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm"
DAY = 86400
MAX_BYTES = 2 * 1024 * 1024
STATE = "oracle-policy-state.json"
REGION = r"chuncheon|ap-chuncheon-1|south korea north"
RESTRICTED = r"except|exclud\w*|restrict\w*|unsupported|not (?:currently )?(?:supported|available|eligible|allowed)"
POSITIVE = re.compile(
    r"(?:oci )?(?:ampere a1(?: compute)?(?: instances)?|vm\.standard\.a1\.flex)"
    r" (?:is|are) (?:now )?(?:available|supported|eligible)"
    r" (?:as|under|for) always free in (?:south korea north \(chuncheon\)|chuncheon|ap-chuncheon-1)\.?"
)


class PolicyHTML(HTMLParser):
    def __init__(self):
        super().__init__()
        self.blocks = []
        self.open_blocks = []
        self.hidden = []

    def handle_starttag(self, tag, attrs):
        if tag in {"nav", "header", "footer", "script", "style", "template", "aside"}:
            self.hidden.append(tag)
        if not self.hidden and tag in {"h1", "h2", "h3", "h4", "h5", "p", "li", "td", "dd"}:
            parts = []
            self.open_blocks.append((tag, parts))
            self.blocks.append((tag, parts))

    def handle_endtag(self, tag):
        if self.hidden:
            if self.hidden[-1] == tag:
                self.hidden.pop()
            return
        if self.open_blocks and self.open_blocks[-1][0] == tag:
            self.open_blocks.pop()

    def handle_data(self, data):
        if not self.hidden and self.open_blocks:
            self.open_blocks[-1][1].append(data)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def normalize(parts):
    raw = unicodedata.normalize("NFKC", "".join(parts)).casefold()
    return " ".join(raw.split())


def extract(body):
    parser = PolicyHTML()
    parser.feed(body.decode("utf-8"))
    parser.close()
    section = None
    compute, storage = [], []
    for tag, parts in parser.blocks:
        value = normalize(parts)
        if tag in {"h1", "h2", "h3"}:
            section = {"compute": compute, "block volume": storage}.get(value)
        elif section is not None and value:
            section.append(value)

    def number(pattern, lines):
        match = re.search(pattern, " ".join(lines))
        if not match:
            raise ValueError("Required policy quantity is missing")
        return int(match.group(1).replace(",", ""))

    a1 = [line for line in compute if re.search(r"ampere a1|vm\.standard\.a1\.flex", line)]
    regional = [line for line in compute if re.search(REGION, line)]
    limits = {
        "ocpus": number(r"([\d,]+) ocpus? and [\d,]+ gb", a1),
        "memory_gb": number(r"ocpus? and ([\d,]+) gb", a1),
        "monthly_ocpu_hours": number(r"([\d,]+) ocpu[ -]hours", a1),
        "monthly_memory_gb_hours": number(r"([\d,]+) gb[ -]hours", a1),
        "storage_gb": number(r"([\d,]+) gb total of combined boot volume and block volume", storage),
    }
    relevant = sorted(set(line for line in compute if re.search(
        r"ampere|shape|(^|\W)arm(\W|$)|home region|ocpu|memory|idle|reclaim|utilization|image|oracle linux|ubuntu|centos|"
        + REGION, line
    )))
    volumes = sorted(set(line for line in storage if re.search(
        r"always free|home region|\d+ gb|performance|vpu", line
    )))
    if not volumes or not all(any(re.search(pattern, line) for line in relevant)
                              for pattern in ("home region", "idle|reclaim", "image", "oracle linux")):
        raise ValueError("Required policy sections are missing")
    restricted = any(re.search(RESTRICTED, line) for line in regional)
    explicit = any(POSITIVE.fullmatch(line) for line in regional)
    region = "RESTRICTED" if restricted else "EXPLICITLY_SUPPORTED" if explicit else "UNKNOWN"
    return {"compute": relevant, "storage": volumes, "chuncheon": regional,
            "region_status": region, "limits": limits}


class RejectRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def fetch(old, *, force=False):
    headers = {"User-Agent": "finance-oci-policy-watch/1", "Accept": "text/html"}
    if not force:
        for field, header in (("etag", "If-None-Match"), ("last_modified", "If-Modified-Since")):
            if old.get(field):
                headers[header] = old[field]
    try:
        response = build_opener(RejectRedirects()).open(Request(URL, headers=headers), timeout=8)
    except HTTPError as error:
        with error:
            return error.code, {}, None
    with response:
        if response.status != 200 or response.geturl() != URL:
            return response.status, {}, None
        if response.headers.get_content_type() != "text/html":
            return 200, {}, None
        deadline = time.monotonic() + 10
        body = bytearray()
        while len(body) <= MAX_BYTES and time.monotonic() < deadline:
            part = response.read1(65536)
            if not part:
                return 200, {"etag": response.headers.get("ETag"),
                             "last_modified": response.headers.get("Last-Modified")}, bytes(body)
            body.extend(part)
        return 200, {}, None


def update(root, log=print, *, force=False, clock=time.time, retrieve=fetch):
    from notification_queue import enqueue
    from status_snapshot import atomic_json

    path = root / STATE
    state = read_state(root)
    now = int(clock())
    due = force or not 0 < state.get("next_check_at", 0) - now <= DAY
    if due:
        state.update(source=URL, last_check_at=now, next_check_at=now + DAY,
                     http_status=None, state="POLICY_UNKNOWN",
                     block_reason="POLICY_UNVERIFIED")
        old_hash = state.get("policy_sha256")
        try:
            code, headers, body = retrieve(state, force=force)
            state["http_status"] = code
            if code == 200 and body:
                latest = extract(body)
                new_hash = digest(json.dumps(latest, sort_keys=True).encode())
                if old_hash and old_hash != new_hash:
                    previous = state["policy"]
                    state["previous_policy"] = previous
                    state["last_change_at"] = now
                    sections = [label for key, label in {
                        "compute": "Compute/Shape/이미지",
                        "chuncheon": "춘천 A1",
                        "limits": "무료 제공량",
                        "storage": "스토리지",
                    }.items() if previous.get(key) != latest.get(key)]
                    event = digest(f"{old_hash}:{new_hash}".encode())
                    state.setdefault("pending_events", {})[f"ORACLE_POLICY_{event}"] = (
                        f"Oracle Always Free 정책 변경: {', '.join(sections)}. "
                        f"춘천 A1 상태: {latest['region_status']}. {URL}"
                    )
                state.update(headers, policy=latest, policy_sha256=new_hash,
                             document_sha256=digest(body))
            elif not (code == 304 and old_hash and not force):
                raise ValueError("Invalid policy response")

            region = state["policy"]["region_status"]
            changed = bool(old_hash and old_hash != state["policy_sha256"])
            if not old_hash or changed and region == "EXPLICITLY_SUPPORTED":
                try:
                    import oci
                    state["account_recheck"] = check_account(oci.config.from_file())
                except Exception as error:
                    code = getattr(error, "status", None)
                    state["account_recheck"] = {"error_type": type(error).__name__,
                                                "http_status": code}
                    if code in (401, 403, 404):
                        state.setdefault("pending_events", {})[f"ORACLE_POLICY_ACCOUNT_{code}"] = (
                            f"OCI 무료 자격 조회 권한을 확인해 주세요. HTTP {code}."
                        )
                state["account_recheck_at"] = now
            state.update(last_success_at=now, valid_until=now + DAY, failures=0,
                         latest_lookup="POLICY_CHANGED" if changed else "POLICY_UNCHANGED",
                         state={"RESTRICTED": "REGION_RESTRICTED",
                                "EXPLICITLY_SUPPORTED": "ELIGIBILITY_RECHECK_REQUIRED"}.get(
                                    region, "POLICY_UNKNOWN"),
                         block_reason={"RESTRICTED": "CHUNCHEON_A1_RESTRICTED",
                                       "EXPLICITLY_SUPPORTED": "ACCOUNT_RECHECK_REQUIRED"}.get(
                                           region, "CHUNCHEON_A1_SUPPORT_UNCONFIRMED"))
        except (OSError, ValueError):
            state["failures"] = state.get("failures", 0) + 1
            if state["failures"] == 3:
                key = f"ORACLE_POLICY_FAILURE_{state.get('last_success_at', 0)}"
                state.setdefault("pending_events", {})[key] = (
                    "Oracle Always Free 정책 조회 또는 해석이 3회 연속 실패했습니다."
                )
        atomic_json(path, state, mode=0o600)
        log(f"POLICY: {state['state']} HTTP={state['http_status']}")

    for key, message in list(state.get("pending_events", {}).items()):
        try:
            enqueue(key, message, root=root)
        except Exception:
            log("POLICY: notification remains pending")
        else:
            del state["pending_events"][key]
            atomic_json(path, state, mode=0o600)
    return state


def permits_recheck(state, now):
    policy = state.get("policy", {})
    limits = policy.get("limits", {})
    return (
        state.get("state") == "ELIGIBILITY_RECHECK_REQUIRED"
        and state.get("last_success_at", 0) <= now < state.get("valid_until", 0)
        and policy.get("region_status") == "EXPLICITLY_SUPPORTED"
        and all(limits.get(key, 0) >= target for key, target in {
            "ocpus": 2, "memory_gb": 12, "monthly_ocpu_hours": 1488,
            "monthly_memory_gb_hours": 8928, "storage_gb": 200,
        }.items())
    )


def check_account(config):
    """Read account signals that can be verified independently of service limits."""
    import oci
    from oci.tenant_manager_control_plane import SubscriptionClient

    def items(method, **kwargs):
        result = oci.pagination.list_call_get_all_results(
            method, retry_strategy=oci.retry.NoneRetryStrategy(), **kwargs
        ).data
        return getattr(result, "items", result)

    identity = oci.identity.IdentityClient(config, timeout=(4, 8))
    billing = SubscriptionClient(config, timeout=(4, 8))
    regions = items(identity.list_region_subscriptions, tenancy_id=config["tenancy"])
    plans = items(billing.list_subscriptions, compartment_id=config["tenancy"])
    home = any(r.region_name == "ap-chuncheon-1" and r.is_home_region
               and r.status == "READY" for r in regions)
    models = sorted({str(p.payment_model) for p in plans if p.lifecycle_state == "ACTIVE"})
    return {"home_region_matches": home, "payment_models": models,
            "free_plan_signal": models == ["FREE_TRIAL"],
            "payg_active": models == ["PAYG"]}


def prelaunch(root, config, log=print):
    """Require a new successful document fetch and current account signals."""
    from status_snapshot import atomic_json

    state = update(root, log, force=True)
    if not permits_recheck(state, int(time.time())):
        return False
    try:
        state["account_recheck"] = check_account(config)
    except Exception as error:
        state["account_recheck"] = {"error_type": type(error).__name__,
                                    "http_status": getattr(error, "status", None)}
    state["account_recheck_at"] = int(time.time())
    atomic_json(root / STATE, state, mode=0o600)
    account = state["account_recheck"]
    return account.get("home_region_matches") and account.get("free_plan_signal")


def read_state(root):
    try:
        with (root / STATE).open("rb") as data:
            state = json.loads(data.read(MAX_BYTES))
        return state if isinstance(state, dict) else {}
    except (OSError, ValueError):
        return {}


def public_summary(root):
    state = read_state(root)
    return {key: state.get(key) for key in (
        "source", "state", "latest_lookup", "last_check_at", "last_success_at",
        "last_change_at", "next_check_at", "valid_until", "http_status", "block_reason"
    )}
