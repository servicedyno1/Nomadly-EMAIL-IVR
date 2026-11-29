#!/usr/bin/env python3
"""Read-only live status of the SIP server for the CloudIVR /voice map.

GET /status  (Authorization: Bearer $VOICE_AGENT_TOKEN) -> JSON: system health, services, Kamailio
registrations + stats, Asterisk channels / bridges / trunks (ARI), rtpengine sessions.
Never changes anything. TLS with the Asterisk ARI certificate; firewall allows only the bot droplet.
"""
import json, os, socket, ssl, subprocess, tempfile, time, urllib.request, base64, hmac, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TOKEN = os.environ['VOICE_AGENT_TOKEN']
PORT = int(os.environ.get('VOICE_AGENT_PORT', '8092'))
CERT = os.environ.get('VOICE_AGENT_CERT', '/etc/asterisk/keys/ari.pem')
KEY = os.environ.get('VOICE_AGENT_KEY') or None
ARI = os.environ.get('ARI_LOCAL', 'http://127.0.0.1:8088/ari')
ARI_AUTH = 'Basic ' + base64.b64encode(f"{os.environ['ARI_USER']}:{os.environ['ARI_PASS']}".encode()).decode()
KAM_SOCK = '/run/kamailio/kamailio_rpc.sock'
RTP_NG = ('127.0.0.1', 2223)
KAM_KEEP = {'tmx:active_transactions', 'core:rcv_requests', 'core:rcv_replies', 'core:fwd_requests', 'core:drop_requests', 'core:err_requests',
            'sl:sent_replies', 'sl:4xx_replies', 'sl:5xx_replies', 'usrloc:registered_users', 'usrloc:location-contacts'}
SERVICES = ['asterisk', 'kamailio', 'rtpengine', 'callengine-media', 'fail2ban']

_cpu = {'prev': None, 'pct': 0.0}
_ver = {}
_lock = threading.Lock()


def sh(cmd, t=4):
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=t).stdout.strip()
    except Exception:
        return ''


def cpu_pct():
    with open('/proc/stat') as f:
        v = [int(x) for x in f.readline().split()[1:]]
    idle, total = v[3] + v[4], sum(v)
    with _lock:
        p = _cpu['prev']
        _cpu['prev'] = (idle, total)
        if p and total > p[1]:
            _cpu['pct'] = round(100 * (1 - (idle - p[0]) / (total - p[1])), 1)
        return _cpu['pct']


def system():
    mem = {}
    with open('/proc/meminfo') as f:
        for line in f:
            k, v = line.split(':', 1)
            mem[k] = int(v.split()[0]) * 1024
    st = os.statvfs('/')
    with open('/proc/uptime') as f:
        up = float(f.read().split()[0])
    if not _ver:
        _ver['asterisk'] = sh(['asterisk', '-V']).replace('Asterisk ', '').split('~')[0]
        _ver['kamailio'] = (sh(['kamailio', '-v']).splitlines() or [''])[0].replace('version: ', '').split(' (')[0]
        _ver['rtpengine'] = sh(['rtpengine', '--version'])[:40]
    svc = {}
    for s in SERVICES:
        out = sh(['systemctl', 'show', s, '-p', 'ActiveState', '-p', 'ActiveEnterTimestamp', '-p', 'NRestarts', '-p', 'MainPID'])
        d = dict(l.split('=', 1) for l in out.splitlines() if '=' in l)
        svc[s] = {'state': d.get('ActiveState', 'unknown'), 'since': d.get('ActiveEnterTimestamp', ''), 'restarts': int(d.get('NRestarts') or 0)}
    return {
        'host': socket.gethostname(), 'uptime': int(up), 'cpus': os.cpu_count(), 'cpu': cpu_pct(), 'load': os.getloadavg(),
        'mem': {'total': mem['MemTotal'], 'available': mem['MemAvailable']},
        'disk': {'total': st.f_blocks * st.f_frsize, 'free': st.f_bavail * st.f_frsize},
        'versions': _ver, 'services': svc,
    }


def kam(method, params=None):
    path = tempfile.mktemp(prefix='vsa-', dir='/tmp')
    s = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
    try:
        s.bind(path)
        os.chmod(path, 0o666)  # kamailio runs as its own user and must be able to reply
        s.settimeout(3)
        s.sendto(json.dumps({'jsonrpc': '2.0', 'method': method, 'params': params or [], 'id': 1}).encode(), KAM_SOCK)
        data = s.recv(4 * 1024 * 1024)
        return json.loads(data).get('result')
    except Exception as e:
        return {'error': str(e)}
    finally:
        s.close()
        try:
            os.unlink(path)
        except OSError:
            pass


def kamailio():
    regs = []
    dump = kam('ul.dump') or {}
    for dom in (dump.get('Domains') or []) if isinstance(dump, dict) else []:
        for a in dom.get('Domain', {}).get('AoRs', []) or []:
            info = a.get('Info', {})
            for c in info.get('Contacts', []) or []:
                c = c.get('Contact', c)
                regs.append({'user': info.get('AoR'), 'ua': c.get('User-Agent', ''), 'received': c.get('Received', '') or c.get('Address', ''),
                             'socket': c.get('Socket', ''), 'expires': c.get('Expires'), 'last': c.get('Last-Modified')})
    stats = kam('stats.get_statistics', ['tmx:', 'core:', 'sl:', 'usrloc:']) or []
    keep = {}
    for line in stats if isinstance(stats, list) else []:
        k, _, v = str(line).partition(' = ')
        if k in KAM_KEEP:
            try:
                keep[k] = int(v)
            except ValueError:
                pass
    return {'registrations': regs, 'stats': keep, 'uptime': (kam('core.uptime') or {}).get('uptime'), 'shm': kam('core.shmmem')}


def ari(path):
    req = urllib.request.Request(ARI + path, headers={'Authorization': ARI_AUTH})
    with urllib.request.urlopen(req, timeout=3) as r:
        return json.loads(r.read())


def asterisk():
    out = {}
    for k, p in (('channels', '/channels'), ('bridges', '/bridges'), ('endpoints', '/endpoints'), ('info', '/asterisk/info?only=status,system')):
        try:
            out[k] = ari(p)
        except Exception as e:
            out[k] = {'error': str(e)}
    chans = out['channels'] if isinstance(out['channels'], list) else []
    out['channels'] = [{'id': c.get('id'), 'name': c.get('name'), 'state': c.get('state'), 'created': c.get('creationtime'),
                        'caller': (c.get('caller') or {}).get('number'), 'connected': (c.get('connected') or {}).get('number'),
                        'context': (c.get('dialplan') or {}).get('context'), 'exten': (c.get('dialplan') or {}).get('exten'),
                        'app': (c.get('dialplan') or {}).get('app_name')} for c in chans]
    br = out['bridges'] if isinstance(out['bridges'], list) else []
    out['bridges'] = [{'id': b.get('id'), 'type': b.get('bridge_type'), 'channels': b.get('channels', [])} for b in br]
    eps = out['endpoints'] if isinstance(out['endpoints'], list) else []
    out['endpoints'] = [{'tech': e.get('technology'), 'name': e.get('resource'), 'state': e.get('state'), 'channels': len(e.get('channel_ids', []))} for e in eps]
    return out


def bencode(x):
    if isinstance(x, dict):
        return b'd' + b''.join(bencode(k) + bencode(v) for k, v in sorted(x.items())) + b'e'
    if isinstance(x, str):
        x = x.encode()
    if isinstance(x, bytes):
        return str(len(x)).encode() + b':' + x
    if isinstance(x, int):
        return b'i%de' % x
    if isinstance(x, list):
        return b'l' + b''.join(bencode(i) for i in x) + b'e'


def bdecode(b, i=0):
    c = b[i:i + 1]
    if c == b'd':
        i += 1; d = {}
        while b[i:i + 1] != b'e':
            k, i = bdecode(b, i); v, i = bdecode(b, i); d[k.decode(errors='replace')] = v
        return d, i + 1
    if c == b'l':
        i += 1; l = []
        while b[i:i + 1] != b'e':
            v, i = bdecode(b, i); l.append(v)
        return l, i + 1
    if c == b'i':
        j = b.index(b'e', i); return int(b[i + 1:j]), j + 1
    j = b.index(b':', i); n = int(b[i:j]); return b[j + 1:j + 1 + n], j + 1 + n


def rtpengine():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.settimeout(2)
    try:
        cookie = b'vsa%d ' % int(time.time() * 1000)
        s.sendto(cookie + bencode({'command': 'list', 'limit': 64}), RTP_NG)
        data = s.recv(65535)
        res, _ = bdecode(data[data.index(b' ') + 1:])
        calls = res.get('calls') or []
        return {'ok': res.get('result') == b'ok', 'sessions': len(calls)}
    except Exception as e:
        return {'ok': False, 'error': str(e)}
    finally:
        s.close()


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        if not hmac.compare_digest(self.headers.get('Authorization', ''), 'Bearer ' + TOKEN):
            self.send_response(401); self.end_headers(); return
        if self.path.split('?')[0] != '/status':
            self.send_response(404); self.end_headers(); return
        body = json.dumps({'at': time.time(), 'system': system(), 'kamailio': kamailio(), 'asterisk': asterisk(), 'rtpengine': rtpengine()}, default=str).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == '__main__':
    cpu_pct()
    srv = ThreadingHTTPServer(('0.0.0.0', PORT), H)
    ctx = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
    ctx.load_cert_chain(CERT, KEY)
    srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
    srv.serve_forever()
