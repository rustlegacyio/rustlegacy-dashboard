#!/usr/bin/env python3
"""Rust Legacy dashboard agent.

Follows the systemd journal of the two game servers (rl@1, rl@2), sends the lines in
batches to the dashboard (POST <DASHBOARD_URL>/api/ingest) together with a machine sample
every 15 s. Standard library only, outbound HTTPS only: no port is opened. The only thing it receives is the
list of announcements typed in the dashboard (GET <DASHBOARD_URL>/api/agent/announcements every 5 s):
each one is written as a `server.announce "<text>"` line into the console pipe of the game server
(/run/rl/<n>.in, created by rl-run) and acknowledged once written.

Configuration (environment):
  DASHBOARD_URL         base URL, e.g. https://rust.example.com (https required, except
                        localhost / 127.0.0.1 or RL_AGENT_ALLOW_HTTP=1)
  INGEST_TOKEN          bearer token of the ingest endpoint (never logged)
  RL_AGENT_STATE        state file, default /var/lib/rl-agent/state.json
  RL_AGENT_BACKFILL=1   on a first start (no state file) read the last 24 h of the journal
                        instead of starting from the end of the journal
  RL_AGENT_ALLOW_HTTP=1 allow a plain http:// dashboard URL
  RL_AGENT_HOST         id of a second machine, e.g. na (letters, digits, -): machine samples only, every 15 s,
                        no journal and no announcements (its game servers send their own logs with their token)
  RL_AGENT_SERVERS      dashboard server ids of the local units rl@1, rl@2, default 1,2 (e.g. 3,4 on a second machine,
                        6 when it only runs rl@1)

State file: journald cursors are global to the journal, so a single `cursor` (last line
acknowledged by the dashboard, whatever the server) is kept, plus informational per-server
last-sent info under `servers`. The cursor is only written after a successful send.
Until the first acknowledgement, `start_cursor` (the first entry received, resumed inclusively with
`journalctl --cursor`) protects against a restart.
"""
import json
import os
import queue
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

AGENT_VERSION = '1.6.0'

MAX_LINE_CHARS = 250_000          # server limit per line
MAX_BODY_BYTES = 900_000          # our cap for a POST body (server: 1 MiB = 1_048_576)
MAX_LINE_BODY_BYTES = 800_000     # a single (truncated) line must fit comfortably in a body
BATCH_HEADROOM = 4096             # room kept for the envelope and the machine sample
HTTP_TIMEOUT = 10
MACHINE_EVERY = 15.0
ANNOUNCE_EVERY = 5.0
CONSOLE_PIPE = '/run/rl/{n}.in'
BACKOFF_START = 1
BACKOFF_MAX = 60
UNIT_RE = re.compile(r'^rl@([12])\.service$')
PREFIX_RE = re.compile(r'^\d{2}:\d{2}:\d{2} Generic {2}')
EOF_MARK = object()
BAD_RESPONSE = -1                 # pseudo status: HTTP 200 whose body is not an ingest answer
FAST_FAIL_SECONDS = 5
FAST_FAIL_LIMIT = 3


def log(msg):
    print(msg, flush=True)


class RateLimited:
    """Logs a message at most once per `every` seconds, with the number of hits since the last trace."""

    def __init__(self, log, clock=time.monotonic, every=60.0):
        self.log, self.clock, self.every = log, clock, every
        self.count = 0
        self.last = None

    def hit(self, msg):
        self.count += 1
        now = self.clock()
        if self.last is None or now - self.last >= self.every:
            self.log(f'{msg} [{self.count} depuis la dernière trace]')
            self.count = 0
            self.last = now


# ---------------------------------------------------------------- journal entries

def _decode_message(msg):
    if isinstance(msg, str):
        return msg
    if isinstance(msg, list) and all(isinstance(b, int) and 0 <= b <= 255 for b in msg):
        return bytes(msg).decode('utf-8', errors='replace')
    return None


def _body_len(text):
    return len(json.dumps(text, ensure_ascii=False).encode('utf-8'))


def to_ingest_line(entry):
    """Converts one `journalctl -o json` entry to {server, cursor, ts(ms), line}.

    Returns None for entries that cannot be sent (no MESSAGE, empty after cleaning,
    unknown unit, missing or invalid cursor/timestamp).
    """
    m = UNIT_RE.match(str(entry.get('_SYSTEMD_UNIT', '')))
    cursor = entry.get('__CURSOR')
    if not m or not isinstance(cursor, str) or not 1 <= len(cursor) <= 512:
        return None
    try:
        ts = int(str(entry.get('__REALTIME_TIMESTAMP', '')).strip()) // 1000
    except ValueError:
        return None
    if ts < 0:
        return None
    line = _decode_message(entry.get('MESSAGE'))
    if line is None:
        return None
    line = line.replace('\x00', '')           # SQLite stops at NUL
    line = PREFIX_RE.sub('', line, count=1)
    if not line:
        return None
    line = line[:MAX_LINE_CHARS]
    while _body_len(line) > MAX_LINE_BODY_BYTES:   # control chars expand to 6 bytes in JSON
        line = line[:len(line) // 2]
    return {'server': int(m.group(1)), 'cursor': cursor, 'ts': ts, 'line': line}


# ---------------------------------------------------------------- batching

def encode_body(body):
    return json.dumps(body, ensure_ascii=False, separators=(',', ':')).encode('utf-8')


def _item_size(item):
    return len(encode_body(item)) + 1


def read_batches(lines, max_lines=200, max_seconds=2.0, clock=time.monotonic,
                 max_bytes=MAX_BODY_BYTES - BATCH_HEADROOM):
    """Groups ingest lines into batches of at most `max_lines` lines, `max_seconds`
    seconds (measured from the first line of the batch) and `max_bytes` of JSON.

    `lines` may contain None as an "idle tick" (nothing arrived for a while): a pending
    batch that is due is flushed, otherwise an empty list is yielded so the caller can do
    its periodic work (machine sample). The remaining batch is flushed when `lines` ends.
    """
    batch, size, start = [], 0, 0.0
    for item in lines:
        if item is None:
            if batch and clock() - start >= max_seconds:
                yield batch
                batch, size = [], 0
            else:
                yield []
            continue
        isz = _item_size(item)
        if batch and size + isz > max_bytes:
            yield batch
            batch, size = [], 0
        if not batch:
            start = clock()
        batch.append(item)
        size += isz
        if len(batch) >= max_lines or clock() - start >= max_seconds:
            yield batch
            batch, size = [], 0
    if batch:
        yield batch


def split_by_size(batch, max_bytes=MAX_BODY_BYTES - BATCH_HEADROOM):
    chunks, cur, size = [], [], 0
    for item in batch:
        isz = _item_size(item)
        if cur and size + isz > max_bytes:
            chunks.append(cur)
            cur, size = [], 0
        cur.append(item)
        size += isz
    if cur:
        chunks.append(cur)
    return chunks


# ---------------------------------------------------------------- state file

def load_state(path):
    try:
        with open(path, 'r', encoding='utf-8') as f:
            data = json.load(f)
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def save_state(path, state):
    """Atomic write: temp file in the same directory, fsync, os.replace."""
    directory = os.path.dirname(path) or '.'
    os.makedirs(directory, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix='.state-', suffix='.tmp', dir=directory)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            json.dump(state, f)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


# ---------------------------------------------------------------- machine sample

def default_read(what):
    """Reads one machine fact. `what`: loadavg | meminfo | disk | rl@1 | rl@2."""
    if what == 'loadavg':
        with open('/proc/loadavg', 'r', encoding='ascii') as f:
            return f.read()
    if what == 'meminfo':
        with open('/proc/meminfo', 'r', encoding='ascii') as f:
            return f.read()
    if what == 'disk':
        u = shutil.disk_usage('/')
        return (u.used, u.total)
    if what in ('rl@1', 'rl@2'):
        r = subprocess.run(['systemctl', 'show', what, '-p', 'ActiveState', '-p', 'MemoryCurrent',
                            '-p', 'NRestarts', '-p', 'InvocationID'], capture_output=True, text=True, timeout=5, check=True)
        return r.stdout
    raise ValueError(what)


def _kv(text):
    out = {}
    for ln in text.splitlines():
        k, sep, v = ln.partition('=')
        if sep:
            out[k.strip()] = v.strip()
    return out


def _meminfo_bytes(text, key):
    m = re.search(rf'^{key}:\s+(\d+)\s*kB', text, re.M)
    if not m:
        raise ValueError(f'{key} missing from meminfo')
    return int(m.group(1)) * 1024


def _service(text):
    kv = _kv(text)
    mem = kv.get('MemoryCurrent', '')
    memory = int(mem) if mem.isdigit() and int(mem) != 2 ** 64 - 1 else None
    restarts = kv.get('NRestarts', '')
    svc = {'active': kv.get('ActiveState') == 'active', 'memory_bytes': memory,
           'restarts': int(restarts) if restarts.isdigit() else 0}
    # NRestarts only counts automatic restarts; InvocationID changes at every start (manual restart, deploy, reboot).
    if kv.get('InvocationID'):
        svc['invocation'] = kv['InvocationID']
    return svc


def sample_machine(now_ms, read=default_read, servers=(1, 2), host=''):
    """MachineSample for the dashboard. Any failing read raises (the caller skips the
    sample: reporting a false "inactive" service would close player sessions).
    The local units rl@1, rl@2 are keyed by their dashboard server ids (`servers`)."""
    load1 = float(read('loadavg').split()[0])
    if load1 < 0:
        raise ValueError('negative load')
    meminfo = read('meminfo')
    used, total = read('disk')
    sample = {
        'ts': int(now_ms),
        'load1': load1,
        'mem_available_bytes': _meminfo_bytes(meminfo, 'MemAvailable'),
        'mem_total_bytes': _meminfo_bytes(meminfo, 'MemTotal'),
        'disk_used_bytes': int(used),
        'disk_total_bytes': int(total),
        'services': {f'rl@{n}': _service(read(f'rl@{i + 1}')) for i, n in enumerate(servers)},
    }
    if host:
        sample['host'] = host
    return sample


# ---------------------------------------------------------------- HTTP

class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None     # never follow: the bearer token must not travel to another host


def _is_ingest_answer(raw):
    try:
        data = json.loads(raw.decode('utf-8'))
    except ValueError:
        return False
    return isinstance(data, dict) and all(
        isinstance(data.get(k), (int, float)) and not isinstance(data.get(k), bool)
        for k in ('accepted', 'ignored'))


def default_post(url, headers, data):
    """POSTs `data`; returns the HTTP status, or 0 on a network error / timeout."""
    req = urllib.request.Request(url, data=data, headers=headers, method='POST')
    opener = urllib.request.build_opener(_NoRedirect)
    try:
        with opener.open(req, timeout=HTTP_TIMEOUT) as resp:
            raw = resp.read(65536)
            if resp.status == 200 and not _is_ingest_answer(raw):
                return BAD_RESPONSE
            return resp.status
    except urllib.error.HTTPError as e:
        e.close()
        return e.code
    except Exception:       # URLError, timeouts, TLS, connection reset, bad URL...
        return 0


def _headers(token):
    return {'Authorization': f'Bearer {token}', 'Content-Type': 'application/json',
            'User-Agent': f'rl-agent/{AGENT_VERSION}'}


def post_status(url, token, body, post=default_post):
    return post(url, _headers(token), encode_body(body))


def send(url, token, body, post=default_post):
    """True only on HTTP 200; False on a network error or any other status."""
    return post_status(url, token, body, post) == 200


def make_body(batch, machine=None):
    body = {'agent_version': AGENT_VERSION, 'batch': batch}
    if machine is not None:
        body['machine'] = machine
    return body


class Uploader:
    """Delivers batches reliably. The cursor is saved only after the dashboard acknowledged."""

    def __init__(self, url, token, state_path, state, post=default_post, wait=None, log=log,
                 clock=time.monotonic, stop=None):
        self.url, self.token, self.state_path, self.state = url, token, state_path, state
        self.post, self.log, self.clock = post, log, clock
        self.stop = stop or threading.Event()
        self.wait = wait or self.stop.wait
        self._last_401_log = None

    # -- persistence
    def _commit(self, chunk):
        if not chunk:
            return
        self.state['cursor'] = chunk[-1]['cursor']
        self.state.pop('start_cursor', None)
        servers = self.state.setdefault('servers', {})
        for item in chunk:
            servers[str(item['server'])] = {'cursor': item['cursor'], 'ts': item['ts']}
        try:
            save_state(self.state_path, self.state)
        except OSError as e:
            self.log(f'état non enregistré: {e}')

    # -- one POST with infinite retry on transient errors
    def _post_retry(self, body):
        delay = BACKOFF_START
        while True:
            status = post_status(self.url, self.token, body, self.post)
            if status in (200, 400, 413):
                return status
            if status == 401:
                now = self.clock()
                if self._last_401_log is None or now - self._last_401_log >= 60:
                    self._last_401_log = now
                    self.log('token refusé (401): vérifier INGEST_TOKEN dans /etc/rl-agent.env')
            else:
                what = 'réseau' if status == 0 else 'réponse inattendue' if status == BAD_RESPONSE \
                    else f'HTTP {status}'
                self.log(f'envoi échoué ({what}), nouvel essai dans {delay}s')
            if self.stop.is_set() or self.wait(delay):
                return None
            delay = min(delay * 2, BACKOFF_MAX)

    def _deliver_chunk(self, chunk, machine):
        """Returns False when interrupted by a shutdown (nothing acknowledged)."""
        status = self._post_retry(make_body(chunk, machine))
        if status is None:
            return False
        if status == 200:
            self._commit(chunk)
            return True
        # 400 / 413: the dashboard refuses this content.
        if machine is not None:
            if not chunk:
                self.log(f'mesure machine rejetée (HTTP {status}), abandonnée')
                return True
            return self._deliver_chunk([], machine) and self._deliver_chunk(chunk, None)
        if len(chunk) > 1:
            mid = len(chunk) // 2
            return self._deliver_chunk(chunk[:mid], None) and self._deliver_chunk(chunk[mid:], None)
        if chunk:
            item = chunk[0]
            self.log(f'ligne rejetée (HTTP {status}) et abandonnée, serveur {item["server"]}: '
                     f'{item["line"][:200]!r}')
            self._commit(chunk)
        return True

    def deliver(self, batch, machine=None, force=False):
        """`force`: send even an empty batch without machine (heartbeat).
        Returns False when interrupted by a shutdown, with lines left unacknowledged."""
        if not batch and machine is None and not force:
            return True
        for i, chunk in enumerate(split_by_size(batch) or [[]]):
            if not self._deliver_chunk(chunk, machine if i == 0 else None):
                return False
        return True


# ---------------------------------------------------------------- journal reader

def journal_command(state, backfill=False):
    cmd = ['journalctl', '-u', 'rl@1', '-u', 'rl@2', '-f', '-o', 'json', '--all', '--no-pager']
    cursor = state.get('cursor')
    if isinstance(cursor, str) and cursor:
        cmd += ['--after-cursor', cursor]
    elif isinstance(state.get('start_cursor'), str) and state['start_cursor']:
        cmd += ['--cursor', state['start_cursor']]      # inclusive: the entry itself was never acknowledged
    elif backfill:
        cmd += ['--since', '24 hours ago']
    else:
        cmd += ['-n', '0']      # first start: from the end of the journal, not the history
    return cmd


def default_spawn(cmd):
    return subprocess.Popen(cmd, stdout=subprocess.PIPE, stdin=subprocess.DEVNULL)


def _reader(proc, q, stop, on_skip=None):
    def put(x):
        while not stop.is_set():
            try:
                q.put(x, timeout=0.5)
                return
            except queue.Full:
                pass

    try:
        for raw in proc.stdout:
            try:
                e = json.loads(raw.decode('utf-8', errors='replace'))
            except ValueError:
                continue
            item = to_ingest_line(e) if isinstance(e, dict) else None
            if item is not None:
                put(item)
            elif on_skip and isinstance(e, dict) and e.get('MESSAGE') is None \
                    and UNIT_RE.match(str(e.get('_SYSTEMD_UNIT', ''))):
                on_skip('entrées du journal sans MESSAGE ignorées (champ trop gros ou absent)')
    except (OSError, ValueError):
        pass
    finally:
        put(EOF_MARK)


def queue_source(q, stop, poll=0.5):
    """Yields queued lines, None every `poll` s while quiet; ends at EOF or on stop."""
    while not stop.is_set():
        try:
            item = q.get(timeout=poll)
        except queue.Empty:
            yield None
            continue
        if item is EOF_MARK:
            return
        yield item


def _exit_code(proc):
    try:
        return proc.wait(timeout=2)
    except Exception:
        return None


def run(cfg, stop, spawn=default_spawn, post=default_post, sample=None, log=log,
        machine_every=MACHINE_EVERY, poll=0.5, max_seconds=2.0, wait=None, clock=time.monotonic):
    sample = sample or sample_machine
    wait = wait or stop.wait
    state = load_state(cfg['state_path'])
    up = Uploader(cfg['ingest_url'], cfg['token'], cfg['state_path'], state, post=post, wait=wait,
                  log=log, clock=clock, stop=stop)
    next_machine = clock()
    skips = RateLimited(log, clock)
    sample_fails = RateLimited(log, clock)
    fast_fails = 0
    delay = BACKOFF_START
    while not stop.is_set():
        started = clock()
        got_lines = False
        rc = 0
        resuming = bool(state.get('cursor') or state.get('start_cursor'))
        try:
            proc = spawn(journal_command(state, cfg.get('backfill', False)))
        except OSError as e:
            log(f'journalctl introuvable ou refusé: {e}')
            proc = None
        if proc is not None:
            q = queue.Queue(maxsize=5000)
            t = threading.Thread(target=_reader, args=(proc, q, stop, skips.hit), daemon=True)
            t.start()
            try:
                for batch in read_batches(queue_source(q, stop, poll), max_seconds=max_seconds, clock=clock):
                    machine, heartbeat = None, False
                    if clock() >= next_machine:
                        next_machine = clock() + machine_every
                        try:
                            machine = sample(int(time.time() * 1000))
                        except Exception as e:      # a failing read must never stop log shipping
                            heartbeat = True        # keep the dashboard from seeing a silent agent
                            sample_fails.hit(f'mesure machine ignorée: {e}')
                    got_lines = got_lines or bool(batch)
                    if batch and not state.get('cursor') and not state.get('start_cursor'):
                        state['start_cursor'] = batch[0]['cursor']
                        try:
                            save_state(cfg['state_path'], state)
                        except OSError as e:
                            log(f'état non enregistré: {e}')
                    if not up.deliver(batch, machine, force=heartbeat):
                        break       # a later batch would move the cursor past the unsent lines
                if not stop.is_set():
                    rc = _exit_code(proc)
            finally:
                try:
                    proc.terminate()
                    proc.wait(timeout=5)
                except Exception:
                    try:
                        proc.kill()
                    except Exception:
                        pass
                t.join(2)
        if stop.is_set():
            break
        if resuming and not got_lines and rc not in (0, None) and clock() - started < FAST_FAIL_SECONDS:
            fast_fails += 1
        else:
            fast_fails = 0
        if fast_fails >= FAST_FAIL_LIMIT:
            log('curseur rejeté par journalctl, repli sur la fin du journal')
            state.pop('cursor', None)
            state.pop('start_cursor', None)
            try:
                save_state(cfg['state_path'], state)
            except OSError as e:
                log(f'état non enregistré: {e}')
            fast_fails = 0
        if got_lines or clock() - started > 30:
            delay = BACKOFF_START
        log(f'lecture du journal interrompue, nouvel essai dans {delay}s')
        if wait(delay):
            break
        delay = min(delay * 2, BACKOFF_MAX)
    log('arrêt')
    return 0


def metrics_loop(cfg, stop, post=default_post, sample=None, log=log, every=MACHINE_EVERY):
    """Second machine (RL_AGENT_HOST): one machine sample every `every` s, nothing else."""
    sample = sample or sample_machine
    up = Uploader(cfg['ingest_url'], cfg['token'], cfg['state_path'], {}, post=post, log=log, stop=stop)
    fails = RateLimited(log)
    while not stop.is_set():
        try:
            up.deliver([], sample(int(time.time() * 1000), servers=cfg['servers'], host=cfg['host']))
        except Exception as e:
            fails.hit(f'mesure machine ignorée: {e}')
        if stop.wait(every):
            break
    log('arrêt')
    return 0


# ---------------------------------------------------------------- announcements (dashboard -> game console)

# Moderation the dashboard may order (as the game's DashboardFeed.Moderation): the target SteamID, then the text's words
# (« minutes reason » for a ban or a mute, the reason of a kick, nothing to lift one, the role: admin, moderator or none).
# Never a free console line. A game build without rl_role answers « unknown command » on its console, nothing else.
MODERATION = {'ban': 'rl_ban', 'unban': 'removeid', 'kick': 'rl_kick', 'mute': 'rl_mute', 'voicemute': 'rl_voicemute',
              'unmute': 'rl_unmute', 'role': 'rl_role'}
ROLES = ('admin', 'moderator', 'none')


def announce_line(text, kind='announce', to=None):
    """Console line of one dashboard message: a popup (announce), a chat line (say), a whisper to one SteamID (whisper) or a
    moderation command (MODERATION). None when nothing sendable is left (quotes, semicolons and control chars are dropped,
    unknown kind, bad SteamID)."""
    # « ; » may end a console command even between quotes (engine behaviour unverified): never let one through
    text = re.sub(r'[\x00-\x1f\x7f]+', ' ', str(text or '')).replace('"', "'").replace('\\', '/').replace(';', ',')
    text = ' '.join(text.split())[:200]
    if kind in MODERATION:
        if not (isinstance(to, str) and re.fullmatch(r'\d{17}', to)) or (kind == 'role' and text not in ROLES):
            return None
        return f'{MODERATION[kind]} {to}{" " + text if text else ""}\n'
    if not text:
        return None
    if kind == 'whisper':
        return f'server.whisper {to} "{text}"\n' if isinstance(to, str) and re.fullmatch(r'\d{17}', to) else None
    return f'server.{kind} "{text}"\n' if kind in ('announce', 'say') else None


def write_console(server, line, pipe=CONSOLE_PIPE):
    """Writes one line into the console pipe of a server. Non-blocking: False when nobody reads the pipe."""
    path = pipe.format(n=server)
    try:
        fd = os.open(path, os.O_WRONLY | os.O_NONBLOCK)
    except OSError:
        return False
    try:
        os.write(fd, line.encode('utf-8'))
        return True
    except OSError:
        return False
    finally:
        os.close(fd)


def default_get(url, headers):
    """GET returning (status, parsed JSON or None); status 0 on a network error."""
    req = urllib.request.Request(url, headers=headers, method='GET')
    opener = urllib.request.build_opener(_NoRedirect)
    try:
        with opener.open(req, timeout=HTTP_TIMEOUT) as resp:
            return resp.status, json.loads(resp.read(262144).decode('utf-8'))
    except urllib.error.HTTPError as e:
        e.close()
        return e.code, None
    except Exception:
        return 0, None


def poll_announcements(url, token, get=default_get, post=default_post, write=write_console, log=log):
    """One round: fetch pending announcements, write each to its console, acknowledge the written ones.
    Returns the number of announcements delivered."""
    status, data = get(url, _headers(token))
    items = data.get('announcements') if status == 200 and isinstance(data, dict) else None
    if not isinstance(items, list):
        return 0
    done = []
    for a in items:
        if not isinstance(a, dict) or a.get('server') not in (1, 2) or not isinstance(a.get('id'), int):
            continue
        line = announce_line(a.get('text'), a.get('kind') or 'announce', a.get('to'))
        if line is None or write(a['server'], line):
            done.append(a['id'])
        else:
            log(f'annonce {a["id"]} non remise: console de rl@{a["server"]} injoignable, nouvel essai')
    if done:
        # A lost ack only means the (idempotent on our side) message is fetched again until the TTL; acceptable.
        post(url, _headers(token), encode_body({'ids': done}))
    return len(done)


def announce_loop(cfg, stop, get=default_get, post=default_post, write=write_console, every=ANNOUNCE_EVERY, log=log):
    url = cfg['ingest_url'].rsplit('/', 1)[0] + '/agent/announcements'
    while not stop.is_set():
        try:
            poll_announcements(url, cfg['token'], get, post, write, log)
        except Exception as e:      # never let this thread die: log shipping is independent
            log(f'annonces: {e}')
        if stop.wait(every):
            break


# ---------------------------------------------------------------- config / entry point

class ConfigError(Exception):
    pass


def load_config(env):
    base = (env.get('DASHBOARD_URL') or '').strip().rstrip('/')
    token = (env.get('INGEST_TOKEN') or '').strip()
    if not base:
        raise ConfigError('DASHBOARD_URL manquant')
    if not token:
        raise ConfigError('INGEST_TOKEN manquant')
    try:
        u = urllib.parse.urlparse(base)
        u.port
    except ValueError:
        raise ConfigError('DASHBOARD_URL invalide (attendu: https://hote)') from None
    if u.scheme not in ('http', 'https') or not u.hostname:
        raise ConfigError('DASHBOARD_URL invalide (attendu: https://hote)')
    if '@' in u.netloc:
        raise ConfigError('DASHBOARD_URL ne doit pas contenir d\'identifiants (utilisateur:mot de passe@)')
    if u.scheme == 'http' and u.hostname not in ('localhost', '127.0.0.1') \
            and env.get('RL_AGENT_ALLOW_HTTP') != '1':
        raise ConfigError('DASHBOARD_URL doit être en https (RL_AGENT_ALLOW_HTTP=1 pour forcer)')
    host = (env.get('RL_AGENT_HOST') or '').strip().lower()
    if host and not re.fullmatch(r'[a-z0-9-]{1,16}', host):
        raise ConfigError('RL_AGENT_HOST invalide (lettres, chiffres, -, 16 au plus)')
    servers = (env.get('RL_AGENT_SERVERS') or '1,2').strip()
    if not re.fullmatch(r'[1-9]\d{0,2}(,[1-9]\d{0,2})?', servers):
        raise ConfigError('RL_AGENT_SERVERS invalide (attendu: un ou deux numéros, ex. 3,4)')
    return {'ingest_url': u.scheme + base[len(base.split(':', 1)[0]):] + '/api/ingest', 'token': token,
            'state_path': env.get('RL_AGENT_STATE') or '/var/lib/rl-agent/state.json',
            'backfill': env.get('RL_AGENT_BACKFILL') == '1',
            'host': host, 'servers': tuple(int(n) for n in servers.split(','))}


def install_signal_handlers(stop):
    def handler(signum, frame):
        stop.set()

    signal.signal(signal.SIGTERM, handler)
    signal.signal(signal.SIGINT, handler)


def main(env=None, stdout=None, stderr=None):
    env = os.environ if env is None else env
    try:
        cfg = load_config(env)
    except ConfigError as e:
        print(f'rl-agent: {e}', file=stderr or sys.stderr, flush=True)
        return 2
    stop = threading.Event()
    install_signal_handlers(stop)
    log(f'rl-agent {AGENT_VERSION} démarré, envoi vers {cfg["ingest_url"]}')
    if cfg['host']:
        return metrics_loop(cfg, stop)
    threading.Thread(target=announce_loop, args=(cfg, stop), daemon=True).start()
    return run(cfg, stop, sample=lambda now_ms: sample_machine(now_ms, servers=cfg['servers']))


if __name__ == '__main__':
    sys.exit(main())
