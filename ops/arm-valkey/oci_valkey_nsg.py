"""finance-valkey: one NSG on the ARM VNIC only, one stateful ingress rule 10.0.0.19/32 -> TCP 6379.
Run on the AMD as rocky (OCI SDK config of the monitor). Dry run by default; --apply to create; --rollback to detach and delete.
The subnet security list is not modified."""
import json, sys
import oci

NAME = 'finance-worker-arm-valkey'
cfg = oci.config.from_file()
net = oci.core.VirtualNetworkClient(cfg, retry_strategy=oci.retry.NoneRetryStrategy())
compute = oci.core.ComputeClient(cfg, retry_strategy=oci.retry.NoneRetryStrategy())
m = oci.core.models
out = lambda step, **data: print(json.dumps(dict(step=step, **data)), flush=True)

arm = [i for i in compute.list_instances(cfg['tenancy']).data if i.display_name == 'finance-worker-arm' and i.lifecycle_state == 'RUNNING']
assert len(arm) == 1
attachments = compute.list_vnic_attachments(cfg['tenancy'], instance_id=arm[0].id).data
assert len(attachments) == 1
vnic = net.get_vnic(attachments[0].vnic_id).data
assert vnic.private_ip == '10.0.0.17' and vnic.public_ip is None
subnet = net.get_subnet(vnic.subnet_id).data
existing = [g for g in net.list_network_security_groups(compartment_id=cfg['tenancy'], vcn_id=subnet.vcn_id).data
            if g.display_name == NAME and g.lifecycle_state == 'AVAILABLE']
route_table = vnic.route_table_id
assert route_table, 'ARM VNIC must keep its NAT route table'
out('PRECHECK', vnic_nsgs=vnic.nsg_ids, route_table=route_table, existing=[g.id for g in existing])

def keep_route():
    # update_vnic must never drop the OCI07-2 NAT route table of the ARM VNIC.
    now = net.get_vnic(vnic.id).data.route_table_id
    if now != route_table:
        net.update_vnic(vnic.id, m.UpdateVnicDetails(route_table_id=route_table))
        out('ROUTE_TABLE_RESTORED', was=now, restored=route_table)
    return net.get_vnic(vnic.id).data.route_table_id == route_table
mode = sys.argv[1:]
if mode == ['--rollback']:
    for g in existing:
        net.update_vnic(vnic.id, m.UpdateVnicDetails(nsg_ids=[n for n in net.get_vnic(vnic.id).data.nsg_ids if n != g.id]))
        route_ok = keep_route()
        net.delete_network_security_group(g.id)
        out('ROLLED_BACK', id=g.id, route_table_unchanged=route_ok)
    raise SystemExit(0)
if mode != ['--apply']:
    raise SystemExit('DRY_RUN')
group = existing[0] if existing else net.create_network_security_group(m.CreateNetworkSecurityGroupDetails(
    compartment_id=cfg['tenancy'], vcn_id=subnet.vcn_id, display_name=NAME, freeform_tags={'task': 'v3.2.3-valkey'})).data
group = oci.wait_until(net, net.get_network_security_group(group.id), 'lifecycle_state', 'AVAILABLE', max_wait_seconds=120).data
rules = net.list_network_security_group_security_rules(group.id).data
if not rules:
    net.add_network_security_group_security_rules(group.id, m.AddNetworkSecurityGroupSecurityRulesDetails(security_rules=[
        m.AddSecurityRuleDetails(direction='INGRESS', protocol='6', source='10.0.0.19/32', source_type='CIDR_BLOCK', is_stateless=False,
            description='AMD API host -> finance-valkey', tcp_options=m.TcpOptions(destination_port_range=m.PortRange(min=6379, max=6379)))]))
current = net.get_vnic(vnic.id).data.nsg_ids
if group.id not in current:
    net.update_vnic(vnic.id, m.UpdateVnicDetails(nsg_ids=current + [group.id]))
rules = net.list_network_security_group_security_rules(group.id).data
out('APPLIED', nsg=group.id, route_table_unchanged=keep_route(), vnic_nsgs=net.get_vnic(vnic.id).data.nsg_ids,
    rules=[dict(direction=r.direction, protocol=r.protocol, source=r.source, ports=[r.tcp_options.destination_port_range.min, r.tcp_options.destination_port_range.max] if r.tcp_options else None, stateless=r.is_stateless) for r in rules])
