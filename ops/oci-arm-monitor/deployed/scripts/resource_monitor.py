"""Observe existing resources and posted bills; never inspect creation capacity."""
import datetime as dt
import time
from monitor_common import finite

CPU_SKU, RAM_SKU = 'B93297', 'B93298'
LIVE = ('PROVISIONING', 'STARTING', 'RUNNING', 'STOPPING', 'STOPPED', 'CREATING_IMAGE', 'MOVING', 'TERMINATING')

def resource_inventory(reader, targets):
    o, config = reader.sdk, reader.config
    identity = reader.client(o.identity.IdentityClient)
    regions = reader.fetch('regions', identity.list_region_subscriptions, tenancy_id=config['tenancy'])
    compartments = reader.fetch('compartments', identity.list_compartments,
        compartment_id=config['tenancy'], compartment_id_in_subtree=True, access_level='ANY')
    ids = [config['tenancy']]+[x.id for x in compartments or [] if x.lifecycle_state!='DELETED']
    result = {'complete': regions is not None and compartments is not None,
              'instances': [], 'volumes': [], 'backups': [], 'targets': {}, 'scope': 'TENANCY_ALL_SUBSCRIBED_REGIONS_ALL_COMPARTMENTS'}
    for region in regions or []:
        if region.status!='READY':
            result['complete']=False
            continue
        name = region.region_name
        compute = reader.client(o.core.ComputeClient, name)
        storage = reader.client(o.core.BlockstorageClient, name)
        net = reader.client(o.core.VirtualNetworkClient, name)
        local_identity = reader.client(o.identity.IdentityClient, name)
        ads = reader.fetch('ads_'+name, local_identity.list_availability_domains, compartment_id=config['tenancy'])
        if ads is None: result['complete']=False
        for cid in ids:
            instances = reader.fetch('instances_'+name+'_'+cid, compute.list_instances, compartment_id=cid)
            if instances is None: result['complete']=False
            for item in instances or []:
                if item.lifecycle_state not in LIVE: continue
                data = {'id':item.id, 'region':name, 'display_name':item.display_name, 'shape':item.shape,
                        'lifecycle_state':item.lifecycle_state, 'ocpus':getattr(item.shape_config,'ocpus',None),
                        'memory_gb':getattr(item.shape_config,'memory_in_gbs',None),
                        'image_id':getattr(item,'image_id',None), 'created_at':str(item.time_created)}
                result['instances'].append(data)
                role = next((role for role, target in targets.items() if target['id']==item.id), None)
                if role is None: continue
                result['targets'][role]=data
                image = reader.call('image_'+role, compute.get_image, image_id=item.image_id) if item.image_id else None
                data['image'] = {field:getattr(image.data, field, None) for field in
                    ('id','display_name','operating_system','operating_system_version','compartment_id','launch_mode','billable_size_in_gbs')} if image else {'status':'UNVERIFIED'}
                attachments = reader.fetch('boot_attachments_'+role, compute.list_boot_volume_attachments,
                    compartment_id=cid, availability_domain=item.availability_domain, instance_id=item.id)
                data['boot_volume_ids'] = [x.boot_volume_id for x in attachments or [] if x.lifecycle_state!='DETACHED'] if attachments is not None else None
                vnics = reader.fetch('vnic_attachments_'+role, compute.list_vnic_attachments, compartment_id=cid, instance_id=item.id)
                data['vnics']=[]
                for attachment in vnics or []:
                    if attachment.lifecycle_state!='ATTACHED': continue
                    vnic = reader.call('vnic_'+role, net.get_vnic, vnic_id=attachment.vnic_id)
                    if vnic: data['vnics'].append({'private_ip':vnic.data.private_ip, 'public_ip':vnic.data.public_ip})
            for ad in ads or []:
                boots = reader.fetch('boots_'+name+'_'+ad.name+'_'+cid, storage.list_boot_volumes,
                    compartment_id=cid, availability_domain=ad.name)
                if boots is None: result['complete']=False
                for volume in boots or []:
                    if volume.lifecycle_state!='TERMINATED': result['volumes'].append(volume_summary(volume,name,'boot'))
            blocks = reader.fetch('blocks_'+name+'_'+cid, storage.list_volumes, compartment_id=cid)
            if blocks is None: result['complete']=False
            for volume in blocks or []:
                if volume.lifecycle_state!='TERMINATED': result['volumes'].append(volume_summary(volume,name,'block'))
            for kind, method in [('boot',storage.list_boot_volume_backups),('block',storage.list_volume_backups)]:
                backups=reader.fetch('backups_'+kind+'_'+name+'_'+cid,method,compartment_id=cid)
                if backups is None: result['complete']=False
                for backup in backups or []:
                    if backup.lifecycle_state!='TERMINATED':
                        result['backups'].append({'id':backup.id,'region':name,'kind':kind,
                            'size_gb':getattr(backup,'size_in_gbs',None),'state':backup.lifecycle_state})
    # Always reconcile tracked OCIDs even if a target disappears from list results.
    for role, target in targets.items():
        if role in result['targets']: continue
        compute=reader.client(o.core.ComputeClient,target['region'])
        response=reader.call('tracked_'+role,compute.get_instance,instance_id=target['id'])
        result['targets'][role]={'id':target['id'],'region':target['region'],
            'lifecycle_state':response.data.lifecycle_state if response else 'UNVERIFIED',
            'lookup_status':'DIRECT_GET' if response else 'UNVERIFIED'}
        result['complete']=False
    result['boot_gb']=sum(v['size_gb'] for v in result['volumes'] if v['kind']=='boot')
    result['block_gb']=sum(v['size_gb'] for v in result['volumes'] if v['kind']=='block')
    result['storage_gb']=result['boot_gb']+result['block_gb']
    result['arm_count']=sum('Standard.A1.' in x['shape'] for x in result['instances'])
    tracked={v['id'] for v in targets.values()}
    result['unexpected_instance_ids']=[x['id'] for x in result['instances'] if x['id'] not in tracked]
    result['in_progress_instance_ids']=[x['id'] for x in result['instances'] if x['lifecycle_state']=='PROVISIONING']
    return result

def volume_summary(volume, region, kind):
    return {'id':volume.id,'region':region,'kind':kind,'state':volume.lifecycle_state,
            'size_gb':volume.size_in_gbs,'vpus_per_gb':getattr(volume,'vpus_per_gb',None),
            'auto_tuned_vpus_per_gb':getattr(volume,'auto_tuned_vpus_per_gb',None),
            'autotune_policies':str(getattr(volume,'autotune_policies',None)),
            'auto_tune_enabled':getattr(volume,'is_auto_tune_enabled',None),
            'image_id':getattr(volume,'image_id',None)}

def monthly_billing(reader, *, now=None):
    o=reader.sdk
    day=dt.datetime.fromtimestamp(now or time.time(),dt.timezone.utc)
    start=day.replace(day=1,hour=0,minute=0,second=0,microsecond=0)
    end=(start.replace(day=28)+dt.timedelta(days=4)).replace(day=1)
    usage=reader.client(o.usage_api.UsageapiClient)
    output={'checked_at':day.isoformat(),'billing_month':day.strftime('%Y-%m'),
        'scope':'TENANCY_ALL_REGIONS_ALL_COMPARTMENTS','billing_delay_hours':48,
        'settlement_status':'UNVERIFIED_REPORTING_DELAY_POSSIBLE',
        'billing_delay_source':'https://docs.oracle.com/en-us/iaas/Content/Billing/Concepts/costanalysisoverview.htm'}
    for query in ('USAGE','COST'):
        details=o.usage_api.models.RequestSummarizedUsagesDetails(tenant_id=reader.config['tenancy'],
            time_usage_started=start,time_usage_ended=end,granularity='DAILY',query_type=query,
            group_by=['skuPartNumber','skuName','unit','currency'])
        rows=reader.fetch('monthly_'+query,usage.request_summarized_usages,request_summarized_usages_details=details)
        records=[]
        field='computed_quantity' if query=='USAGE' else 'computed_amount'
        complete=rows is not None and all(finite(getattr(x,field,None)) for x in rows or [])
        for row in rows or []:
            records.append({k:str(getattr(row,k)) if k.startswith('time_') else getattr(row,k,None) for k in
                ('sku_part_number','sku_name','unit','currency','computed_quantity','computed_amount','time_usage_started','time_usage_ended')})
        value={'complete':complete,'row_count':len(records),'rows':records}
        if query=='USAGE':
            value.update(ocpu_hours=sum(x['computed_quantity'] or 0 for x in records if x['sku_part_number']==CPU_SKU),
                memory_gb_hours=sum(x['computed_quantity'] or 0 for x in records if x['sku_part_number']==RAM_SKU),
                latest_a1_interval_end=max((x['time_usage_ended'] for x in records if x['sku_part_number'] in (CPU_SKU,RAM_SKU)),default=None))
        else:
            totals={}
            for row in records:
                currency=row['currency'] or 'UNSPECIFIED'
                totals[currency]=totals.get(currency,0)+(row['computed_amount'] or 0)
            value.update(amounts_by_currency=totals,
                positive_rows=[x for x in records if (x['computed_amount'] or 0)>0],
                positive_cost=any((x['computed_amount'] or 0)>0 for x in records))
        output[query.lower()]=value
    output['query_complete']=all(output[q]['complete'] for q in ('usage','cost'))
    return output
