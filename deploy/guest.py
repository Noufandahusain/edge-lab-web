#!/usr/bin/python3
"""Fixed commands available to the dashboard SSH key."""
import ipaddress
import json
from pathlib import Path
import re
import socket
import subprocess
import sys
import urllib.request

SERVICE = '/usr/bin/systemctl'
IPTABLES = '/usr/sbin/iptables'
K3S = '/usr/local/bin/k3s'
TAG = 'edge-lab-web'
SETTINGS = Path('/etc/edge-lab-web')


def setting(name, example):
    path = SETTINGS / name
    return path.read_text().strip() if path.is_file() else example



def run(*args, check=True, timeout=12):
    return subprocess.run(args, check=check, timeout=timeout,
                          capture_output=True, text=True)


def kubectl(*args):
    return run(K3S, 'kubectl', '--request-timeout=7s', *args).stdout


def snapshot(namespace, cloud=False, dashboard_endpoints=False):
    resources = 'node,deploy,pod,endpointslice' if dashboard_endpoints else 'node,deploy,pod'
    data = json.loads(kubectl('-n', namespace, 'get', resources, '-o', 'json'))
    if cloud:
        obj = json.loads(kubectl('-n', 'kubeedge', 'get', 'deploy/cloudcore', '-o', 'json'))
        data['items'].append(obj)
    result = {'nodes': {}, 'deployments': {}, 'pods': []}
    if dashboard_endpoints:
        result['dashboardEndpoints'] = []
    for item in data['items']:
        name = item['metadata']['name']
        spec, status = item.get('spec', {}), item.get('status', {})
        if item['kind'] == 'Node' and name in ('pc1', 'pc2', 'pc3', 'pc4'):
            ready = next((c['status'] == 'True' for c in status['conditions'] if c['type'] == 'Ready'), False)
            result['nodes'][name] = {'ready': ready, 'version': status['nodeInfo']['kubeletVersion']}
        if item['kind'] == 'Deployment' and name in ('cold-ingest', 'cold-dashboard', 'cloudcore', 'gateway-wokwi'):
            result['deployments'][name] = {'target': spec.get('replicas', 1), 'ready': status.get('readyReplicas', 0)}
        if (item['kind'] == 'EndpointSlice' and
                item['metadata'].get('labels', {}).get('kubernetes.io/service-name') == 'cold-dashboard'):
            for endpoint in item.get('endpoints', []):
                target = endpoint.get('targetRef', {})
                conditions = endpoint.get('conditions', {})
                if (target.get('kind') == 'Pod' and target.get('name') and
                        conditions.get('ready', True) and not conditions.get('terminating')):
                    result['dashboardEndpoints'].append(target['name'])
        if item['kind'] == 'Pod':
            app = item['metadata'].get('labels', {}).get('app')
            if app in ('cold-ingest', 'cold-dashboard', 'gateway-wokwi'):
                containers = status.get('containerStatuses', [])
                result['pods'].append({'name': name, 'app': app, 'node': spec.get('nodeName'),
                                       'phase': 'Terminating' if item['metadata'].get('deletionTimestamp') else status.get('phase'),
                                       'ready': sum(bool(c['ready']) for c in containers), 'total': len(spec['containers'])})
    return result


def cold_dashboard():
    ip = kubectl('-n', 'cold-storage', 'get', 'svc/cold-dashboard', '-o', 'jsonpath={.spec.clusterIP}')
    if not re.fullmatch(r'10\.43\.\d{1,3}\.\d{1,3}', ip):
        raise ValueError('ClusterIP dashboard tidak sesuai subnet lab')
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with client.open(f'http://{ip}/status.json', timeout=4) as response:
        pod = response.headers.get('X-Dashboard-Pod', '')
        return {'http': response.status,
                'pod': pod if re.fullmatch(r'cold-dashboard-[a-z0-9]+-[a-z0-9]+', pod) else None,
                'readings': json.load(response)['sensors']}


def delete_dashboard():
    pods = [p for p in snapshot('cold-storage')['pods']
            if p['app'] == 'cold-dashboard' and p['phase'] == 'Running' and p['ready'] == p['total']]
    if len(pods) == 0:
        raise ValueError('Tidak ada Pod dashboard yang siap')
    pod = min(pods, key=lambda p: (p['node'] != 'pc2', p['name']))
    if not re.fullmatch(r'cold-dashboard-[a-z0-9]+-[a-z0-9]+', pod['name']):
        raise ValueError('Nama Pod tidak sesuai')
    kubectl('-n', 'cold-storage', 'delete', 'pod', pod['name'], '--wait=false')
    return pod


def pc2(action):
    if action == 'status':
        status = run(SERVICE, 'is-active', 'k3s-agent', check=False).stdout.strip()
        return {'agent': status}
    if action == 'pause':
        if run(SERVICE, 'is-active', '--quiet', 'k3s-agent', check=False).returncode:
            raise ValueError('Agent PC2 belum aktif')
        run(SERVICE, 'stop', 'k3s-agent', timeout=22)
        return {'agent': 'inactive'}
    if action == 'restore':
        run(SERVICE, 'start', 'k3s-agent', timeout=40)
        return {'agent': 'active'}
    raise ValueError('Perintah PC2 tidak tersedia')


def pc3_host():
    return str(ipaddress.IPv4Address(setting('pc3-host', '192.0.2.13')))


def isolation_rules():
    address = pc3_host() + '/32'
    return (
        ('OUTPUT', '-d', address, '-m', 'comment', '--comment', TAG, '-j', 'REJECT'),
        ('INPUT', '-s', address, '-m', 'comment', '--comment', TAG, '-j', 'DROP'),
    )


def rule_exists(rule):
    code = run(IPTABLES, '-w', '3', '-C', *rule, check=False).returncode
    if code not in (0, 1):
        raise RuntimeError('Gagal memeriksa aturan jaringan')
    return code == 0


def remove_isolation():
    for rule in isolation_rules():
        if rule_exists(rule):
            run(IPTABLES, '-w', '3', '-D', *rule)


def pc4(action):
    if action == 'isolate':
        if any(map(rule_exists, isolation_rules())):
            raise ValueError('Aturan isolasi dashboard sudah aktif')
        try:
            for chain, *rule in isolation_rules():
                run(IPTABLES, '-w', '3', '-I', chain, '1', *rule)
        except (subprocess.SubprocessError, OSError):
            remove_isolation()
            raise
        return edge_link()
    if action == 'restore':
        remove_isolation()
        return edge_link()
    if action == 'link':
        return edge_link()
    if action == 'mqtt':
        return publish_mqtt(json.loads(sys.stdin.buffer.read(4097)))
    raise ValueError('Perintah PC4 tidak tersedia')


def port_open(host, port):
    try:
        with socket.create_connection((host, port), timeout=2):
            return True
    except OSError:
        return False


def edge_link():
    return {'connected': port_open(pc3_host(), 10000), 'broker': port_open('127.0.0.1', 1884),
            'isolated': any(map(rule_exists, isolation_rules()))}


def mqtt_string(value):
    return len(value).to_bytes(2, 'big') + value


def mqtt_packet(kind, body):
    remaining = len(body)
    length = bytearray()
    while remaining >= 128:
        length.append(128 | (remaining % 128))
        remaining //= 128
    length.append(remaining)
    return bytes([kind]) + length + body


def publish_mqtt(rows):
    if not isinstance(rows, list) or len(rows) not in (1, 2):
        raise ValueError('Jumlah sensor MQTT tidak valid')
    frames = []
    prefix = setting('mqtt-topic', 'lab-ruang-server')
    for row in rows:
        node = row['device']
        if node not in ('node-01', 'node-02') or row.get('boot') != (0xed6e0001 if node == 'node-01' else 0xed6e0002):
            raise ValueError('Sumber MQTT tidak valid')
        if row.get('source') != 'wokwi' or not isinstance(row.get('seq'), int):
            raise ValueError('Format MQTT tidak valid')
        topic = f'{prefix}/{node}'.encode()
        frames.append(mqtt_packet(0x30, mqtt_string(topic) + json.dumps(row, separators=(',', ':')).encode()))
    connect = mqtt_packet(0x10, mqtt_string(b'MQTT') + b'\x04\x02\x00\x14' + mqtt_string(b'edge-lab-server'))
    with socket.create_connection(('127.0.0.1', 1884), timeout=3) as broker:
        broker.sendall(connect)
        if broker.makefile('rb').read(4) != b'\x20\x02\x00\x00':
            raise RuntimeError('Broker menolak koneksi simulator')
        broker.sendall(b''.join(frames) + b'\xe0\x00')
    return {'published': len(frames)}


def dispatch(node, action):
    if node == 'pc1':
        if action == 'state':
            return snapshot('cold-storage', dashboard_endpoints=True)
        if action == 'check':
            return cold_dashboard()
        if action in ('scale-2', 'scale-3', 'scale-4'):
            kubectl('-n', 'cold-storage', 'scale', 'deployment/cold-dashboard', '--replicas=' + action[-1])
            return {'replicas': int(action[-1])}
        if action == 'delete':
            return delete_dashboard()
    if node == 'pc2':
        return pc2(action)
    if node == 'pc3':
        if action == 'state':
            return snapshot('praktikum-kubeedge', cloud=True)
        if action == 'scale-gateway-1':
            kubectl('-n', 'praktikum-kubeedge', 'scale', 'deployment/gateway-wokwi', '--replicas=1')
            return {'replicas': 1}
    if node == 'pc4':
        return pc4(action)
    raise ValueError('Perintah tidak tersedia')


if __name__ == '__main__':
    try:
        if len(sys.argv) != 3:
            raise ValueError('Perintah tidak tersedia')
        print(json.dumps(dispatch(*sys.argv[1:]), separators=(',', ':')))
    except (ValueError, KeyError, OSError, subprocess.SubprocessError, RuntimeError) as error:
        print(str(error) if isinstance(error, (ValueError, RuntimeError)) else 'Perintah lab gagal', file=sys.stderr)
        sys.exit(1)
