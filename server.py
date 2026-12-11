#!/usr/bin/python3
"""Private Proxmox dashboard. The VM credentials allow only the lab commands."""
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from functools import partial
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import ipaddress
import json
import mimetypes
import os
from pathlib import Path
import subprocess
import threading
import time
import urllib.error
import urllib.request

PUBLIC = Path(__file__).parent / 'public'
DATA = Path(os.environ.get('EDGE_DATA', '/var/lib/edge-lab-web'))
BIND = os.environ.get('EDGE_BIND', '127.0.0.1')
PORT = int(os.environ.get('EDGE_PORT', '8765'))
ORIGIN = os.environ.get('EDGE_ORIGIN', f'http://{BIND}:{PORT}')
OWNER = os.environ.get('EDGE_OWNER', '')
KEY_FILE = DATA / 'cold-key'
VMS = {
    'pc1': os.environ.get('EDGE_PC1', '192.0.2.11'),
    'pc2': os.environ.get('EDGE_PC2', '192.0.2.12'),
    'pc3': os.environ.get('EDGE_PC3', '192.0.2.13'),
    'pc4': os.environ.get('EDGE_PC4', '192.0.2.14'),
}
URL1 = f'http://{VMS["pc1"]}:18086'
URL2 = f'http://{VMS["pc4"]}:8085'
TAILNET = ipaddress.ip_network('100.64.0.0/10')
MODULES = ('m1', 'm2')
DEMO_VALUES = {'m1': {'cold01': 4, 'cold02': 5},
               'm2': {'roomTemp': 34, 'distance': 19.3}}
FIELD_LIMITS = {'cold01': (1, -10, 25), 'cold02': (1, -10, 25),
                'roomTemp': (2, 15, 45), 'distance': (2, 2, 60)}
BOOT = {'node-01': 0xed6e0001, 'node-02': 0xed6e0002}
SEQ_PREFIX = 1_000_000_000
WOKWI_GUIDE = 'https://docs.wokwi.com/wokwi-ci/cli-usage'
HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))
state_lock = threading.RLock()
events_file = DATA / 'events.json'
saved_events = json.loads(events_file.read_text()) if events_file.is_file() else {}
logs = {m: deque(saved_events.get(m, []), maxlen=36) for m in MODULES}
active = {}
queued_actions = {}
views = {m: {} for m in MODULES}
last_sequence = dict.fromkeys(MODULES, 0)
sensor_events = {m: threading.Event() for m in MODULES}
pauses = {}
pause_runs = {}
identity_cache = {}
control = {'enabled': dict.fromkeys(MODULES, True),
           'values': {**DEMO_VALUES['m1'], **DEMO_VALUES['m2']}}
config_file = DATA / 'controls.json'
if config_file.is_file():
    control = json.loads(config_file.read_text())


def stamp():
    return datetime.now(timezone.utc).isoformat()


def log(module, title, detail='', level='info', visual=None):
    with state_lock:
        entry = {'time': stamp(), 'title': title, 'detail': detail, 'level': level}
        if visual is not None:
            entry['visual'] = visual
        logs[module].appendleft(entry)
        staged = events_file.with_suffix('.tmp')
        try:
            staged.write_text(json.dumps({name: list(entries) for name, entries in logs.items()}))
            staged.replace(events_file)
        except OSError as error:
            print(f'Gagal menyimpan aktivitas: {error}', flush=True)


def trace(module, run, kind, title, detail='', level='info', **focus):
    log(module, title, detail, level, {'run': run, 'kind': kind, **focus})


def ssh(node, action, value=None, timeout=22):
    ip = VMS[node]
    command = ['/usr/bin/ssh', '-T', '-F', '/dev/null', '-i', str(DATA / 'lab_ed25519'),
               '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes',
               '-o', 'ConnectTimeout=4', '-o', 'StrictHostKeyChecking=yes',
               '-o', 'UserKnownHostsFile=/etc/edge-lab-web/known_hosts',
               '-o', 'ControlMaster=auto', '-o', 'ControlPersist=30s',
               '-o', 'ControlPath=/run/edge-lab-web/ssh-%h',
               f'ubuntu@{ip}', action]
    result = subprocess.run(command, input=json.dumps(value) if value is not None else '',
                            capture_output=True, text=True, timeout=timeout)
    if result.returncode:
        if result.returncode == 255:
            raise RuntimeError(f'SSH {node.upper()} tidak tersedia')
        raise RuntimeError(result.stderr.strip()[:180] or f'Operasi {node.upper()} gagal')
    return json.loads(result.stdout)


def request(url, payload=None, lab_key=None):
    headers = {'Content-Type': 'application/json'} if payload is not None else {}
    if lab_key:
        headers['X-Lab-Key'] = lab_key
    req = urllib.request.Request(url, json.dumps(payload).encode() if payload is not None else None, headers)
    with HTTP.open(req, timeout=4) as response:
        return json.load(response)


def save_control(settings=None):
    path = config_file.with_suffix('.tmp')
    path.write_text(json.dumps(control if settings is None else settings))
    path.replace(config_file)


def sensor_source(module, values, paused, seq):
    if module == 'm1':
        key = KEY_FILE.read_text().strip()
        for device, field in (('cold-01', 'cold01'), ('cold-02', 'cold02')):
            request(URL1 + '/ingest', {'device': device, 'seq': seq, 'temperature_c': values[field]}, key)
    else:
        rows = [
            {'device': 'node-01', 'source': 'wokwi', 'boot': BOOT['node-01'], 'seq': seq,
             'temperature_c': values['roomTemp'], 'humidity_percent': 62, 'light_adc': 1001},
        ]
        if not paused:
            rows.append({'device': 'node-02', 'source': 'wokwi', 'boot': BOOT['node-02'], 'seq': seq,
                         'distance_cm': values['distance'], 'motion': 0})
        ssh('pc4', 'mqtt', rows)


def simulator(module):
    last_ok = None
    while True:
        with state_lock:
            enabled = control['enabled'][module]
            values = control['values'].copy()
            pause_until = pauses.get(module, 0)
            paused = pause_until > time.monotonic()
            if enabled:
                seq = max(last_sequence[module] + 1, SEQ_PREFIX + int(time.time() - 1_700_000_000))
                last_sequence[module] = seq
        if enabled:
            try:
                sensor_source(module, values, paused, seq)
                if last_ok is not True:
                    log(module, 'Simulasi server mengirim data', 'HTTP ke PC1' if module == 'm1' else 'MQTT ke PC4', 'ok')
                last_ok = True
            except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
                if last_ok is not False:
                    log(module, 'Pengiriman sensor tertunda', 'Layanan akan mencoba kembali.', 'warn')
                last_ok = False
        else:
            last_ok = None
        elapsed = pause_until - time.monotonic()
        sensor_events[module].wait(min(9, elapsed) if paused and elapsed > 0 else 9)
        sensor_events[module].clear()


def get_sensors(module):
    data = request((URL1 if module == 'm1' else URL2) + '/status.json')
    rows = data['sensors' if module == 'm1' else 'nodes']
    for name, row in rows.items():
        if module == 'm1':
            is_sim = row['seq'] >= SEQ_PREFIX
        else:
            is_sim = row.get('boot') == BOOT.get(name)
            row['age_s'] = max(0, int(time.time() - datetime.fromisoformat(row['received_utc']).timestamp()))
            row['fresh'] = row['age_s'] <= 25
        row['source_mode'] = 'server' if is_sim else 'wokwi'
    return rows


def collect(module, pool):
    cluster = pool.submit(ssh, 'pc1' if module == 'm1' else 'pc3', 'state')
    telemetry = pool.submit(get_sensors, module)
    proof = pool.submit(ssh, 'pc1' if module == 'm1' else 'pc4', 'check' if module == 'm1' else 'link')
    checks = {'cluster': cluster, 'sensors': telemetry, 'probe': proof}
    if module == 'm1':
        checks['agent'] = pool.submit(ssh, 'pc2', 'status', timeout=7)
    result = {'seen': stamp()}
    for key, job in checks.items():
        try:
            result[key] = job.result()
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
            result[key] = None
    if module == 'm2':
        result['http'] = 200 if result['sensors'] is not None else None
    else:
        result['http'] = (result['probe'] or {}).get('http')
    return result


def observe_pods(run, before, after, action):
    old_pods = {pod['name']: pod for pod in before['pods'] if pod['app'] == 'cold-dashboard'}
    new_pods = {pod['name']: pod for pod in after['pods'] if pod['app'] == 'cold-dashboard'}
    terminating = [pod for name, pod in new_pods.items() if pod['phase'] == 'Terminating'
                   and old_pods.get(name, {}).get('phase') != 'Terminating']
    removed = [pod for name, pod in old_pods.items() if name not in new_pods]
    if terminating:
        trace('m1', run, 'pods-terminating', 'Pod masuk fase Terminating',
              'API Kubernetes mencatat penghapusan sedang berlangsung.', 'warn', pods=terminating)
    if action == 'scale' and removed:
        trace('m1', run, 'pods-removed', 'Pod berkurang',
              'Pod ini sudah hilang dari daftar API Kubernetes.', 'warn', pods=removed)
    assigned = [pod for name, pod in new_pods.items() if pod['node'] and pod['phase'] != 'Terminating'
                and old_pods.get(name, {}).get('node') != pod['node']]
    if assigned:
        placements = ', '.join(sorted({pod['node'].upper() for pod in assigned}))
        trace('m1', run, 'pods-assigned', f'Pod baru ditempatkan di {placements}',
              'ReplicaSet membuat Pod untuk memenuhi target. Scheduler menetapkan node yang terlihat di sini.', pods=assigned)


def observe_pause(result):
    run = pause_runs.get('m2')
    if not run:
        return
    sensors = result.get('sensors') or {}
    latest = sensors.get('node-02', {})
    marker = (latest.get('boot'), latest.get('seq'))
    local_time = time.monotonic()
    if local_time < pauses.get('m2', 0):
        first = sensors.get('node-01', {})
        if (not run['continued'] and first.get('fresh') and first.get('source_mode') == 'server'
                and first['seq'] > run['node01_seq'] and marker == run['marker']):
            trace('m2', run['id'], 'sensor-continues', 'Node-01 tetap mengalir',
                  f'Kolektor PC4 menerima seq {first["seq"]} dari Node-01, sementara seq Node-02 tidak bertambah.',
                  'ok', nodes=['node-01', 'pc4'], link='s1')
            run['continued'] = True
        if latest.get('source_mode') == 'server':
            run['marker'] = marker
        return
    if latest.get('source_mode') == 'server' and marker != run['marker'] and latest.get('fresh'):
        trace('m2', run['id'], 'sensor-up', 'Node-02 mengirim lagi',
              f'Kolektor PC4 menerima pembacaan baru (seq {latest["seq"]}).', 'ok',
              nodes=['node-02', 'pc4'], link='s2', done=True)
    elif local_time < run['deadline']:
        return
    else:
        trace('m2', run['id'], 'error', 'Belum ada data baru dari Node-02',
              'Jeda telah berakhir. API PC4 belum menunjukkan pembacaan baru.', 'warn',
              nodes=['node-02'], done=True)
    del pause_runs['m2']


def refresh(module, pool):
    previous = None
    while True:
        result = collect(module, pool)
        with state_lock:
            ongoing = active.get(module)
            cluster = result.get('cluster')
            if cluster and previous:
                for node, data in cluster['nodes'].items():
                    was_ready = previous['nodes'].get(node, {}).get('ready')
                    if was_ready is None or was_ready == data['ready']:
                        continue
                    title = f'{node.upper()} {"Ready" if data["ready"] else "NotReady"}'
                    detail = 'API Kubernetes kembali menerima heartbeat.' if data['ready'] else 'API Kubernetes menandai node tidak siap setelah heartbeat terhenti.'
                    level = 'ok' if data['ready'] else 'warn'
                    if ongoing and ongoing[0] in ('failover', 'isolate', 'restore', 'reset'):
                        trace(module, ongoing[2], 'node-up' if data['ready'] else 'node-down',
                              title, detail, level, nodes=[node])
                    else:
                        log(module, title, detail, level)
                if module == 'm1' and ongoing and ongoing[0] in ('scale', 'delete', 'failover', 'reset'):
                    observe_pods(ongoing[2], previous, cluster, ongoing[0])
            if cluster:
                previous = cluster
            if module == 'm2':
                observe_pause(result)
            views[module] = result
            fast = bool(ongoing or module in pause_runs)
        time.sleep(1.25 if fast else 3.5)


def snapshot():
    with state_lock:
        result = {}
        for module in MODULES:
            ongoing = active.get(module)
            run = ongoing[2] if ongoing else pause_runs.get(module, {}).get('id')
            queued = queued_actions.get(module)
            agent_state = (views[module].get('agent') or {}).get('agent')
            result[module] = {**views[module], 'log': list(logs[module]), 'sim': control['enabled'][module],
                              'values': control['values'].copy(),
                              'busy': queued[0] if queued else ongoing[0] if ongoing else None,
                              'run': queued[2] if queued else run,
                              'agentStopped': agent_state in ('inactive', 'failed', 'deactivating'),
                              'paused': max(0, round(pauses.get(module, 0) - time.monotonic()))}
        return result


def dashboards(cluster):
    return [pod for pod in cluster['pods'] if
            pod['app'] == 'cold-dashboard' and pod['phase'] == 'Running' and pod['ready'] == pod['total']]


def wait_for(module, predicate, seconds, cancel=None):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if cancel and cancel.is_set():
            return None
        with state_lock:
            view = views[module]
        if view.get('cluster') and predicate(view):
            return view
        time.sleep(1)
    raise RuntimeError('Batas waktu pemeriksaan tercapai')


def seqs(view):
    return {k: v['seq'] for k, v in (view.get('sensors') or {}).items() if v['fresh']}


def failover(cancel, run):
    initial = wait_for('m1', lambda v: all(v['cluster']['nodes'].get(n, {}).get('ready') for n in ('pc1', 'pc2'))
                       and len(dashboards(v['cluster'])) >= 2, 18, cancel)
    if initial is None:
        return
    target = initial['cluster']['deployments']['cold-dashboard']['target']
    initial_pods = dashboards(initial['cluster'])
    has_ready_pod_pc2 = any(pod['node'] == 'pc2' for pod in initial_pods)
    baseline = seqs(initial)
    original = {pod['name'] for pod in initial_pods}
    if cancel.is_set():
        return
    ssh('pc2', 'pause', timeout=32)
    waiting = 'Heartbeat berhenti. PC1 menunggu sampai PC2 ditandai NotReady.'
    if has_ready_pod_pc2:
        waiting += ' Setelah taint diterapkan, Kubernetes menunggu toleransi Pod habis.'
    trace('m1', run, 'agent-off', 'Agent PC2 dihentikan',
          waiting, 'warn', nodes=['pc2'], link='cluster')

    def dashboard_available(view):
        cluster = view['cluster']
        current = dashboards(cluster)
        return (cluster['nodes'].get('pc2', {}).get('ready') is False
                and sum(p['node'] == 'pc1' for p in current) >= target and view['http'] == 200)

    result = wait_for('m1', dashboard_available, 138, cancel)
    if result is None:
        return
    now = seqs(result)
    advances = [key for key, seq in baseline.items() if now.get(key, -1) > seq]
    proof = f' Data baru diterima dari {", ".join(advances)}.' if advances else ''
    dashboard_status = f'{target} Pod dashboard Ready di PC1 dan API HTTP 200.{proof} Klik Pulihkan PC2 untuk menyalakan agent.'
    if not has_ready_pod_pc2:
        trace('m1', run, 'node-down', 'PC2 NotReady, dashboard tetap aktif',
              'PC2 memiliki 0 Pod dashboard Ready saat uji dimulai. ' + dashboard_status,
              'ok', nodes=['pc2'], link='api', done=True)
        return
    replacement = [pod for pod in dashboards(result['cluster']) if pod['name'] not in original and pod['node'] == 'pc1']
    trace('m1', run, 'pods-ready', 'Failover terverifikasi',
          dashboard_status, 'ok', nodes=['pc1'], pods=replacement, link='api', done=True)


def isolation(cancel, run):
    baseline = wait_for('m2', lambda v: v['cluster']['nodes'].get('pc4', {}).get('ready')
                        and (v.get('probe') or {}).get('connected') and v['http'] == 200, 20, cancel)
    if baseline is None or cancel.is_set():
        return
    prior = seqs(baseline)
    result = ssh('pc4', 'isolate')
    if result['connected'] or not result.get('isolated'):
        raise RuntimeError('Jalur PC3–PC4 belum berhasil diisolasi')
    trace('m2', run, 'link-down', 'Jalur PC3–PC4 terputus',
          'Aturan uji memblokir koneksi ke CloudCore. Menunggu status node dan memeriksa API lokal.',
          'warn', nodes=['pc3', 'pc4'], link='cluster')

    def offline(view):
        probe = view.get('probe') or {}
        return (view['cluster']['nodes'].get('pc4', {}).get('ready') is False
                and probe.get('isolated') and probe.get('connected') is False and view['http'] == 200)

    result = wait_for('m2', offline, 130, cancel)
    if result is None:
        return
    current = seqs(result)
    advances = [name for name, seq in prior.items() if current.get(name, -1) > seq]
    detail = ' Data baru diterima dari ' + ', '.join(advances) + '.' if advances else ''
    title = 'Otonomi edge terverifikasi' if set(BOOT).issubset(advances) else 'PC4 terisolasi, API lokal aktif'
    trace('m2', run, 'edge-live', title,
          'PC4 NotReady dan API lokal tetap HTTP 200.' + detail + ' Klik Pulihkan koneksi PC4 saat selesai.',
          'ok', nodes=['pc4', *advances], link='api', done=True)


def replace_pod(cancel, run):
    initial = wait_for('m1', lambda v: len(dashboards(v['cluster'])) >= 2, 12, cancel)
    names = {p['name'] for p in dashboards(initial['cluster'])}
    desired = initial['cluster']['deployments']['cold-dashboard']['target']
    if len(names) != desired:
        raise RuntimeError('Tunggu sampai seluruh replika siap')
    old = ssh('pc1', 'delete')
    trace('m1', run, 'pods-out', 'Pod dashboard dihapus',
          f'API menerima hapus {old["name"]} di {old["node"].upper()}. Replika yang diminta tetap {desired}.',
          'warn', pods=[old])
    current = wait_for('m1', lambda v: v['http'] == 200 and len(dashboards(v['cluster'])) == desired
                       and any(p['name'] not in names for p in dashboards(v['cluster'])), 90)
    new = next(p for p in dashboards(current['cluster']) if p['name'] not in names)
    trace('m1', run, 'pods-ready', 'Pod pengganti Ready',
          f'{new["name"]} di {new["node"].upper()}. Dashboard kembali {desired}/{desired} dan API HTTP 200.',
          'ok', pods=[new], link='api', done=True)


def scale(count, _cancel, run):
    with state_lock:
        previous = views['m1'].get('cluster') or {}
    previous_target = previous.get('deployments', {}).get('cold-dashboard', {}).get('target')
    ssh('pc1', f'scale-{count}')
    if previous_target == count:
        instruction = f'Deployment sudah meminta {count} replika.'
    else:
        instruction = f'Deployment meminta {count} replika. ReplicaSet menyelaraskan jumlah Pod.'
    trace('m1', run, 'desired', 'Target Deployment diperbarui', instruction, nodes=['pc1'])
    result = wait_for('m1', lambda v: v['http'] == 200 and
                      v['cluster']['deployments']['cold-dashboard'] == {'ready': count, 'target': count}, 85)
    trace('m1', run, 'pods-ready', f'{count} replika dashboard siap',
          'Jumlah replika Ready cocok dengan target. Dashboard HTTP 200.',
          'ok', pods=dashboards(result['cluster']), link='api', done=True)


def restore(module, _cancel, run):
    node = 'pc2' if module == 'm1' else 'pc4'
    outcome = ssh(node, 'restore', timeout=50)
    if module == 'm1':
        trace(module, run, 'agent-on', 'Pemulihan PC2 dijalankan', 'Agent K3s aktif kembali.',
              nodes=[node], link='cluster')
    else:
        if outcome.get('isolated'):
            raise RuntimeError('Aturan isolasi PC4 masih aktif')
        trace(module, run, 'link-up', 'Aturan isolasi PC4 dilepas',
              'Menunggu EdgeHub tersambung kembali ke CloudCore dan PC4 Ready.', nodes=['pc3', node], link='cluster')

    def recovered(view):
        if not view['cluster']['nodes'].get(node, {}).get('ready'):
            return False
        if module == 'm1':
            return (view.get('agent') or {}).get('agent') == 'active'
        probe = view.get('probe') or {}
        return probe.get('connected') and probe.get('isolated') is False

    wait_for(module, recovered, 65 if module == 'm1' else 180)
    title = 'PC2 Ready' if module == 'm1' else 'Koneksi PC3 dan PC4 pulih'
    trace(module, run, 'node-up', title,
          'Pemeriksaan setelah pemulihan selesai.', 'ok', nodes=[node], done=True)


def reset_readings(rows, expected, sequence):
    for sensor, attributes in expected.items():
        row = rows.get(sensor, {})
        if not row.get('fresh') or row.get('seq', 0) <= sequence:
            return False
        if any(row.get(key) != value for key, value in attributes.items()):
            return False
    return True


def demo_ready(module, view, sequence):
    cluster = view['cluster']
    names = ('pc1', 'pc2') if module == 'm1' else ('pc3', 'pc4')
    if view.get('http') != 200 or any(not cluster['nodes'].get(node, {}).get('ready') for node in names):
        return False

    probe = view.get('probe') or {}
    if module == 'm1':
        if cluster['deployments'].get('cold-dashboard') != {'ready': 2, 'target': 2}:
            return False
        rows = probe.get('readings') or {}
        expected = {'cold-01': {'temperature_c': DEMO_VALUES['m1']['cold01']},
                    'cold-02': {'temperature_c': DEMO_VALUES['m1']['cold02']}}
    else:
        if not (probe.get('connected') and probe.get('broker')):
            return False
        if cluster['deployments'].get('gateway-wokwi') != {'ready': 1, 'target': 1}:
            return False
        if not any(p['app'] == 'gateway-wokwi' and p['node'] == 'pc4' and p['ready'] == p['total'] == 2
                   for p in cluster['pods']):
            return False
        rows = view.get('sensors') or {}
        expected = {'node-01': {'temperature_c': DEMO_VALUES['m2']['roomTemp'], 'source_mode': 'server'},
                    'node-02': {'distance_cm': DEMO_VALUES['m2']['distance'], 'water_cm': 40.7,
                                'source_mode': 'server'}}
    return reset_readings(rows, expected, sequence)


def reset_demo(module, _cancel, run):
    with state_lock:
        stored = (views[module].get('sensors') or {}).values()
        sequence = max(last_sequence[module], *(row.get('seq', 0) for row in stored), 0)
        settings = {'enabled': {**control['enabled'], module: True},
                    'values': {**control['values'], **DEMO_VALUES[module]}}
        save_control(settings)
        control.update(settings)
        pauses.pop(module, None)
        pause_run = pause_runs.pop(module, None)
        if pause_run:
            trace(module, pause_run['id'], 'restore', 'Jeda sensor diakhiri',
                  'Reset Demo melanjutkan pengiriman kedua sensor.', done=True)
    sensor_events[module].set()

    node = 'pc2' if module == 'm1' else 'pc4'
    trace(module, run, 'restore', f'Memulihkan {node.upper()}',
          'Simulasi server aktif dan nilai awal sensor sudah diterapkan. Menunggu pembacaan baru.',
          nodes=[node])
    ssh(node, 'restore', timeout=50)
    if module == 'm1':
        ssh('pc1', 'scale-2')
        detail = 'Dashboard kembali 2/2. Sensor cold-01 4 °C dan cold-02 5 °C.'
    else:
        ssh('pc3', 'scale-gateway-1')
        detail = 'Gateway kembali 1/1. Node-01 34 °C dan Node-02 berjarak 19,3 cm.'
    wait_for(module, lambda view: demo_ready(module, view, sequence), 100)
    trace(module, run, 'reset-ready', 'Demo siap dari kondisi awal',
          detail + ' Kedua node Ready dan API merespons HTTP 200.',
          'ok', nodes=['pc1', 'pc2'] if module == 'm1' else ['pc3', 'pc4'], link='api', done=True)


def start_action(module, name, fn, run):
    cancel = threading.Event()
    active[module] = (name, cancel, run)
    threading.Thread(target=execute, args=(module, fn, cancel, run), daemon=True).start()


def request_reset(module):
    ongoing = active.get(module)
    queued = queued_actions.get(module)
    if (queued and queued[0] == 'reset') or (ongoing and ongoing[0] == 'reset'):
        return
    run = str(time.time_ns())
    reset = partial(reset_demo, module)
    if ongoing:
        queued_actions[module] = ('reset', reset, run)
        if ongoing[0] in ('failover', 'isolate'):
            ongoing[1].set()
        detail = 'Menunggu pengujian berhenti, lalu menjalankan pemulihan.'
    else:
        detail = 'Mengembalikan node, workload, dan sensor ke kondisi awal modul.'
    trace(module, run, 'request', 'Reset Demo', detail)
    if not ongoing:
        start_action(module, 'reset', reset, run)


def execute(module, fn, cancel, run):
    try:
        fn(cancel, run)
        if cancel.is_set():
            with state_lock:
                if not any(entry.get('visual', {}).get('run') == run and entry['visual'].get('done')
                           for entry in logs[module]):
                    trace(module, run, 'restore', 'Uji dihentikan',
                          'Tahap gangguan tidak dilanjutkan.', done=True)
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        with state_lock:
            resetting = active.get(module, (None,))[0] == 'reset'
        title = 'Reset Demo belum selesai' if resetting else 'Uji belum berhasil'
        trace(module, run, 'error', title, str(error)[:180], 'error', done=True)
    finally:
        with state_lock:
            if module in active and active[module][2] == run:
                del active[module]
                queued = queued_actions.pop(module, None)
                if queued:
                    start_action(module, *queued)


def accept_action(module, payload):
    if not isinstance(payload, dict):
        raise ValueError('Parameter aksi tidak valid')
    name, value = payload.get('action'), payload.get('value')
    with state_lock:
        if name == 'reset':
            return request_reset(module)
        pending = queued_actions.get(module)
        if pending or active.get(module, (None,))[0] == 'reset':
            message = 'Tunggu pemulihan selesai' if pending and pending[0] == 'restore' else 'Tunggu Reset Demo selesai'
            raise RuntimeError(message)
        return run_action(module, name, value)


def run_action(module, name, value):
    if name == 'sensor':
        if not isinstance(value, dict):
            raise ValueError('Parameter sensor tidak valid')
        field, number = value.get('field'), value.get('reading')
        if not isinstance(field, str) or field not in FIELD_LIMITS:
            raise ValueError('Sensor tidak tersedia')
        owner, min_value, max_value = FIELD_LIMITS[field]
        if f'm{owner}' != module or type(number) not in (int, float) or not min_value <= number <= max_value:
            raise ValueError('Nilai sensor di luar rentang')
        if not control['enabled'][module]:
            raise ValueError('Aktifkan simulasi server untuk mengatur sensor')
        control['values'][field] = number
        save_control()
        sensor_events[module].set()
        return
    if name == 'sim':
        if type(value) is not bool:
            raise ValueError('Pilih status simulasi')
        control['enabled'][module] = value
        save_control()
        sensor_events[module].set()
        if not value:
            log(module, 'Simulasi server dijeda', 'Lab dapat menerima data ESP32 Wokwi jika tunnel tersedia.')
        return
    if module == 'm2' and name == 'pause-sensor':
        if not control['enabled'][module]:
            raise ValueError('Aktifkan simulasi server untuk menjeda sensor')
        if module in pause_runs:
            raise RuntimeError('Tunggu pembacaan Node-02 berikutnya')
        rows = views[module].get('sensors') or {}
        row = rows.get('node-02', {})
        now = time.monotonic()
        pauses[module] = now + 30
        run = str(time.time_ns())
        pause_runs[module] = {'id': run, 'marker': (row.get('boot'), row.get('seq')),
                              'node01_seq': rows.get('node-01', {}).get('seq', 0),
                              'continued': False, 'deadline': now + 60}
        trace(module, run, 'sensor-pause', 'Node-02 dijeda 30 detik',
              'Generator berhenti memublikasikan Node-02. Jalur Node-01 tetap aktif.',
              'warn', nodes=['node-02'], link='s2')
        sensor_events[module].set()
        return
    functions = ({'delete': replace_pod, 'failover': failover} if module == 'm1' else {'isolate': isolation})
    if module == 'm1' and name == 'scale' and type(value) is int and value in (2, 3, 4):
        functions['scale'] = partial(scale, value)
    if name == 'restore':
        functions['restore'] = partial(restore, module)
    if not isinstance(name, str) or name not in functions:
        raise ValueError('Aksi tidak tersedia')
    if module in active:
        ongoing, event, _ = active[module]
        if name == 'restore' and ongoing in ('failover', 'isolate'):
            run = str(time.time_ns())
            queued_actions[module] = ('restore', functions[name], run)
            trace(module, run, 'restore', 'Pemulihan diminta', 'Menunggu pengujian berhenti, lalu menjalankan pemulihan.')
            event.set()
            return
        raise RuntimeError('Tunggu sampai pengujian berjalan selesai')
    if name == 'isolate' and (views[module].get('probe') or {}).get('isolated'):
        raise RuntimeError('PC4 masih terisolasi. Klik Pulihkan koneksi PC4 untuk membuka jalur.')
    run = str(time.time_ns())
    titles = {'delete': 'Terminate satu Pod', 'scale': 'Ubah jumlah replika',
              'failover': 'Uji gangguan PC2', 'isolate': 'Uji isolasi PC4', 'restore': 'Pemulihan node'}
    trace(module, run, 'request', titles[name], 'Perintah diterima dashboard. Menunggu konfirmasi dari VM lab.')
    start_action(module, name, functions[name], run)

def permitted(ip):
    try:
        if not OWNER or ipaddress.ip_address(ip) not in TAILNET:
            return False
        cached = identity_cache.get(ip)
        if cached and cached[0] > time.monotonic():
            return cached[1]
        result = subprocess.run(['/usr/bin/tailscale', 'whois', '--json', ip], capture_output=True,
                                timeout=3, check=True)
        allowed = json.loads(result.stdout)['UserProfile']['LoginName'] == OWNER
        identity_cache[ip] = (time.monotonic() + 60, allowed)
        return allowed
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        return False


class Handler(BaseHTTPRequestHandler):
    def respond(self, code, data, content_type='application/json'):
        if isinstance(data, dict):
            data = json.dumps(data, separators=(',', ':')).encode()
        self.send_response(code)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('X-Frame-Options', 'DENY')
        self.send_header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'")
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(data)

    def authorized(self):
        if self.headers.get('Host', '').lower() != ORIGIN.split('://', 1)[1].lower() or not permitted(self.client_address[0]):
            self.respond(403, {'error': 'Buka dashboard dari perangkat pada akun Tailscale pemilik lab.'})
            return False
        return True

    def do_GET(self):
        if not self.authorized():
            return
        path = self.path.split('?', 1)[0]
        if path == '/api/state':
            self.respond(200, {'modules': snapshot(), 'wokwiGuide': WOKWI_GUIDE})
            return
        files = {'/': 'index.html', '/style.css': 'style.css', '/app.js': 'app.js',
                 '/mark.svg': 'mark.svg', '/inter.woff2': 'inter.woff2',
                 '/inter-license.txt': 'inter-license.txt', '/three-license.txt': 'three-license.txt'}
        if path not in files:
            self.respond(404, {'error': 'Halaman tidak ditemukan'})
            return
        filename = PUBLIC / files[path]
        self.respond(200, filename.read_bytes(), mimetypes.guess_type(filename)[0] or 'application/octet-stream')

    do_HEAD = do_GET

    def do_POST(self):
        if not self.authorized():
            return
        if self.headers.get('Origin') != ORIGIN or self.headers.get_content_type() != 'application/json':
            self.respond(403, {'error': 'Asal permintaan tidak valid'})
            return
        if self.path not in ('/api/m1/action', '/api/m2/action'):
            self.respond(404, {'error': 'Aksi tidak tersedia'})
            return
        try:
            size = int(self.headers.get('Content-Length', 0))
            if not 1 <= size <= 2048:
                raise ValueError('Ukuran permintaan tidak valid')
            self.connection.settimeout(4)
            accept_action(self.path.split('/')[2], json.loads(self.rfile.read(size)))
        except (ValueError, OSError) as error:
            self.respond(400, {'error': str(error)[:160]})
        except RuntimeError as error:
            self.respond(409, {'error': str(error)})
        else:
            self.respond(202, {'accepted': True})

    def log_message(self, format, *args):
        if len(args) > 1 and str(args[1]) not in ('200', '202', '304'):
            super().log_message(format, *args)


if __name__ == '__main__':
    server = ThreadingHTTPServer((BIND, PORT), Handler)
    pool = ThreadPoolExecutor(max_workers=6)
    for module in MODULES:
        threading.Thread(target=simulator, args=(module,), daemon=True).start()
        threading.Thread(target=refresh, args=(module, pool), daemon=True).start()
    server.serve_forever()
