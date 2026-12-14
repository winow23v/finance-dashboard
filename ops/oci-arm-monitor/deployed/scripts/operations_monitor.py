"""Hourly read-only observer for the two retained VPSs. No creation entry point."""
import argparse
import fcntl
import inspect
import ipaddress
import json
import os
import socket
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import urlopen

from monitor_common import Reader, atomic_json, digest, read_json
from notification_queue import enqueue
from resource_monitor import monthly_billing, resource_inventory
from status_snapshot import collect_host, cpu_counters

ROOT = Path(__file__).resolve().parent
TARGETS = Path('/etc/oci-arm-monitor/monitored-instances.json')

def guest_probe(target):
    """Reuse the existing /proc sample through existing SSH access only."""
    data={'status':'UNVERIFIED','tcp_22':'UNVERIFIED','ssh':'UNVERIFIED',
          'metrics':'UNVERIFIED','reason':'NO_VERIFIED_PRIVATE_IP'}
    address=next((x.get('private_ip') for x in target.get('vnics',[]) if x.get('private_ip')),None)
    if not address: return data
    parsed=ipaddress.ip_address(address)
    if not any(parsed in ipaddress.ip_network(n) for n in ('10.0.0.0/8','172.16.0.0/12','192.168.0.0/16')): return data
    try:
        with socket.create_connection((address,22),timeout=3):
            data['tcp_22']='REACHABLE'
    except OSError as error:
        data['reason']='TCP_'+type(error).__name__
        return data
    # Host keys and identities must already exist. Never enroll or replace either.
    script='import os,time,json\nfrom shutil import disk_usage\nfrom datetime import datetime,timezone\n'
    script+='def utc_now(): return datetime.now(timezone.utc)\n'
    script+='def timestamp(value): return value.isoformat()\n'
    script+=inspect.getsource(cpu_counters)+'\n'+inspect.getsource(collect_host)+'\nprint(json.dumps(collect_host()))\n'
    try:
        result=subprocess.run(['ssh','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
            '-o','ConnectTimeout=4','-o','ConnectionAttempts=1','-o','ForwardAgent=no',
            '-o','ClearAllForwardings=yes','opc@'+address,'python3','-'],input=script,
            capture_output=True,text=True,timeout=12)
        if result.returncode==0:
            metrics=json.loads(result.stdout)
            assert all(k in metrics for k in ('cpu_usage_percent','memory_total_bytes','memory_available_bytes','disk_used_percent','load_average'))
            data.update(status='VERIFIED',ssh='VERIFIED',metrics=metrics,reason=None)
        else: data['reason']='EXISTING_SSH_ACCESS_UNAVAILABLE'
    except (OSError,subprocess.SubprocessError,ValueError,AssertionError):
        data['reason']='SSH_SAMPLE_UNVERIFIED'
    return data

def monitor_events(observation, previous, *, now):
    inventory,billing=observation['inventory'],observation['billing']
    month=billing['billing_month']
    if not inventory['complete']:
        yield 'OCI06_INVENTORY_FAILED_'+month,'[중요] OCI 자원 전체 조회 불완전. 마지막 저장값을 현재 상태로 간주하지 않습니다.'
    if not billing['query_complete']:
        yield 'OCI06_BILLING_FAILED_'+month,'[중요] OCI Usage/Cost 조회 불완전. 비용 확인이 필요합니다.'
    if billing['cost']['positive_cost']:
        amounts=json.dumps(billing['cost']['amounts_by_currency'],sort_keys=True)
        import hashlib
        key=hashlib.sha256(amounts.encode()).hexdigest()[:16]
        yield 'OCI06_PAID_COST_'+month+'_'+key,'[중요] 실제 게시된 OCI 유료 비용 감지: '+amounts+' (계정 전체, 서비스별 세부 운영 기록 확인)'
    for field,limit in [('ocpu_hours',1500),('memory_gb_hours',9000)]:
        value=billing['usage'][field]
        for threshold in (80,90,95,100):
            if value>=limit*threshold/100:
                yield f'OCI06_USAGE_{month}_{field}_{threshold}',f'[주의] ARM 사용량 내부 한도 {threshold}%: {field}={value}/{limit}. 집계 지연 가능.'
    if inventory['storage_gb']>=180 or inventory['backups']:
        yield 'OCI06_STORAGE_'+str(inventory['storage_gb']),f"[주의] 전체 Boot/Block={inventory['storage_gb']}GB, 백업={len(inventory['backups'])}개. 무료 스토리지/성능 조건 검토 필요."
    if inventory['unexpected_instance_ids'] or inventory['arm_count']>1 or inventory['in_progress_instance_ids']:
        yield 'OCI06_EXTRA_INSTANCE_'+month,'[중요] 미등록/중복 또는 생성 진행 인스턴스 감지. 자동 생성은 영구 종료 상태입니다.'
    arm_capacity=[x for x in inventory['instances'] if 'Standard.A1.' in x['shape']]
    if sum(x.get('ocpus') or 0 for x in arm_capacity)>2 or sum(x.get('memory_gb') or 0 for x in arm_capacity)>12:
        yield 'OCI06_ARM_CAPACITY_'+month,'[중요] 계정 A1 CPU/RAM 합계가 사용자 전달 Support 기준 2 OCPU/12GB를 초과했습니다.'
    old_targets=previous.get('inventory',{}).get('targets',{})
    for role,target in inventory['targets'].items():
        state=target['lifecycle_state']
        if state!=old_targets.get(role,{}).get('lifecycle_state'):
            yield f'OCI06_LIFECYCLE_{role}_{state}_{int(now)}',f'[정보] {role.upper()} OCI 상태: {state}. 자동 생성·재생성 없음.'
    health=observation['api_health_http']
    if health!=200 and previous.get('api_health_http')!=health:
        yield 'OCI06_API_HEALTH_'+str(int(now)),'[중요] 금융 대시보드 API 헬스체크 실패: '+str(health)
    for role,guest in observation['guests'].items():
        host=guest.get('metrics')
        if not isinstance(host,dict): continue
        total,available=host.get('memory_total_bytes'),host.get('memory_available_bytes')
        ram=100*(total-available)/total if total and available is not None else None
        for label,value,threshold in [('CPU',host.get('cpu_usage_percent'),90),('RAM',ram,90),('DISK',host.get('disk_used_percent'),90)]:
            if value is not None and value>=threshold:
                yield f'OCI06_HOST_{role}_{label}_{datetime.fromtimestamp(now,timezone.utc):%Y%m%d%H}',f'[주의] {role.upper()} {label} 사용률 {value:.1f}%'

def drain_events(root, events):
    path=root/'operations-events.json'
    pending=read_json(path) if path.exists() else {}
    pending.update(events)
    atomic_json(path,pending)
    for key,message in list(pending.items()):
        enqueue(key,message,root=root)
        del pending[key]
        atomic_json(path,pending)

def public_operations(observation):
    billing=observation['billing']
    return {'checked_at':observation['observed_at'],'inventory_complete':observation['inventory']['complete'],
        'storage_gb':observation['inventory']['storage_gb'],'billing_query_complete':billing['query_complete'],
        'billing_checked_at':billing['checked_at'],'usage':{k:v for k,v in billing['usage'].items() if k!='rows'},
        'cost':{k:v for k,v in billing['cost'].items() if k not in ('rows','positive_rows')},
        'billing_delay_hours':48,'settlement_status':billing['settlement_status'],
        'api_health_http':observation['api_health_http'],
        'instances':{role:{k:item.get(k) for k in ('lifecycle_state','ocpus','memory_gb')} for role,item in observation['inventory']['targets'].items()},
        'guests':observation['guests']}

def run(root=ROOT, targets_path=TARGETS, *, force_policy=False):
    import oci
    from policy_watch import update
    from status_snapshot import STATUS_PATH, record_oci_result, read_notification_status, write_operational_snapshot
    root=Path(root)
    with (root/'operations.lock').open('a') as lock:
        try: fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError: return
        targets=read_json(targets_path)
        assert set(targets)=={'amd','arm'}
        config=oci.config.from_file(); oci.config.validate_config(config)
        reader=Reader(config)
        now=time.time()
        previous=read_json(root/'operations-observation.json') if (root/'operations-observation.json').exists() else {}
        policy=update(root,force=force_policy)
        inventory=resource_inventory(reader,targets)
        billing=monthly_billing(reader)
        budget_client=reader.client(oci.budget.BudgetClient)
        budgets=reader.fetch('budgets',budget_client.list_budgets,compartment_id=config['tenancy'])
        budget_records=[]
        for budget in budgets or []:
            rules=reader.fetch('budget_rules',budget_client.list_alert_rules,budget_id=budget.id)
            budget_records.append({'id':budget.id,'amount':budget.amount,'reset_period':budget.reset_period,
                'lifecycle_state':budget.lifecycle_state,'actual_spend':getattr(budget,'actual_spend',None),
                'forecasted_spend':getattr(budget,'forecasted_spend',None),
                'alert_rule_count':len(rules) if rules is not None else None})
        try:
            with urlopen('http://127.0.0.1:3000/health',timeout=5) as response: health=response.status
        except OSError: health=None
        guests={'amd':{'status':'VERIFIED','metrics':collect_host(),'method':'EXISTING_LOCAL_PROC_SAMPLE'},
                'arm':guest_probe(inventory['targets']['arm'])}
        observation={'observed_at':datetime.now(timezone.utc).isoformat(),'mode':'MONITORING_ONLY',
            'creation_permanently_disabled':True,'inventory':inventory,'billing':billing,'guests':guests,
            'budgets':{'query_complete':budgets is not None,'items':budget_records},
            'api_health_http':health,'policy':{k:policy.get(k) for k in ('last_check_at','last_success_at','next_check_at','http_status','latest_lookup','state')},
            'read_only_operations':reader.operations,'errors':reader.errors}
        events=dict(monitor_events(observation,previous,now=now))
        # Persist failed deliveries independently before committing a new baseline.
        drain_events(root,events)
        atomic_json(root/'operations-observation.json',observation)
        atomic_json(root/'eligibility-state.json',{'profile':'MONITOR_ONLY','allows_launch':False,'creation_permanently_disabled':True})
        record_oci_result({},failed=not inventory['complete'])
        arm=inventory['targets']['arm']
        snapshot=write_operational_snapshot(root,notification=read_notification_status(root),interval_seconds=3600,
            observation={'instance_id':targets['arm']['id'],'lifecycle_state':arm['lifecycle_state'],'observed_at':observation['observed_at']})
        snapshot.update(operating_mode='MONITORING_ONLY',creation_permanently_disabled=True,operations=public_operations(observation))
        # The API reads this one file through the directory's group; every other state file stays 0600.
        atomic_json(STATUS_PATH,snapshot,mode=0o640)
        print(json.dumps({'mode':'MONITORING_ONLY','inventory_complete':inventory['complete'],
            'billing_complete':billing['query_complete'],'storage_gb':inventory['storage_gb'],
            'states':{k:v['lifecycle_state'] for k,v in inventory['targets'].items()},
            'positive_cost':billing['cost']['positive_cost'],'read_calls':len(reader.operations),'errors':reader.errors}))
        if not inventory['complete'] or not billing['query_complete']: raise SystemExit(1)

if __name__=='__main__':
    os.umask(0o077)
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--force-policy',action='store_true')
    args=parser.parse_args()
    run(force_policy=args.force_policy)
