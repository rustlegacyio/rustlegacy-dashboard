import http.server
import io
import json
import os
import queue
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

AGENT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(AGENT_DIR))

import rl_agent as agent  # noqa: E402

TOKEN = 'test-token-not-a-secret-123'


def entry(n=1, unit='rl@1.service', message='[Activity] JOIN Bob (76561198000000001)', ts_us=None):
    return {
        '__CURSOR': f's=abc;i={n}',
        '__REALTIME_TIMESTAMP': str(ts_us if ts_us is not None else 1_700_000_000_000_000 + n * 1000),
        '_SYSTEMD_UNIT': unit,
        'MESSAGE': message,
    }


def il(n, line=None, server=1):
    return {'server': server, 'cursor': f'c{n}', 'ts': 1000 + n, 'line': line if line is not None else f'line {n}'}


class FakeClock:
    def __init__(self):
        self.t = 0.0

    def __call__(self):
        return self.t


class ToIngestLineTests(unittest.TestCase):
    def test_converts_microseconds_to_ms_and_unit_to_server(self):
        r = agent.to_ingest_line(entry(2, unit='rl@2.service', ts_us=1_700_000_123_456_789))
        self.assertEqual(r, {'server': 2, 'cursor': 's=abc;i=2', 'ts': 1_700_000_123_456,
                             'line': '[Activity] JOIN Bob (76561198000000001)'})

    def test_server_1(self):
        self.assertEqual(agent.to_ingest_line(entry(unit='rl@1.service'))['server'], 1)

    def test_strips_time_prefix(self):
        r = agent.to_ingest_line(entry(message='12:34:56 Generic  [Stats] {"a":1}'))
        self.assertEqual(r['line'], '[Stats] {"a":1}')

    def test_strips_nul(self):
        r = agent.to_ingest_line(entry(message='ab\x00cd\x00'))
        self.assertEqual(r['line'], 'abcd')

    def test_truncates_to_250000_chars(self):
        r = agent.to_ingest_line(entry(message='x' * 300_000))
        self.assertEqual(len(r['line']), 250_000)

    def test_truncated_line_fits_in_body_even_with_control_chars(self):
        r = agent.to_ingest_line(entry(message='\x01' * 300_000))
        body = agent.encode_body({'agent_version': 'x', 'batch': [r]})
        self.assertLessEqual(len(body), agent.MAX_BODY_BYTES)
        self.assertGreater(len(r['line']), 0)

    def test_message_as_int_list_decoded_with_replace(self):
        msg = list('héllo'.encode('utf-8')) + [0xFF]
        r = agent.to_ingest_line(entry(message=msg))
        self.assertEqual(r['line'], 'héllo�')

    def test_missing_or_empty_message_is_skipped(self):
        e = entry()
        del e['MESSAGE']
        self.assertIsNone(agent.to_ingest_line(e))
        self.assertIsNone(agent.to_ingest_line(entry(message='')))
        self.assertIsNone(agent.to_ingest_line(entry(message=None)))
        self.assertIsNone(agent.to_ingest_line(entry(message='\x00')))

    def test_unknown_unit_or_bad_fields_skipped(self):
        self.assertIsNone(agent.to_ingest_line(entry(unit='other.service')))
        e = entry()
        del e['__CURSOR']
        self.assertIsNone(agent.to_ingest_line(e))
        e = entry()
        e['__REALTIME_TIMESTAMP'] = 'nope'
        self.assertIsNone(agent.to_ingest_line(e))

    def test_cursor_longer_than_512_skipped(self):
        e = entry()
        e['__CURSOR'] = 'c' * 513
        self.assertIsNone(agent.to_ingest_line(e))


class ReadBatchesTests(unittest.TestCase):
    def test_cuts_at_200_lines(self):
        batches = list(agent.read_batches((il(i) for i in range(450)), clock=FakeClock()))
        self.assertEqual([len(b) for b in batches], [200, 200, 50])
        self.assertEqual([l['cursor'] for b in batches for l in b], [f'c{i}' for i in range(450)])

    def test_cuts_at_2_seconds_with_fake_clock(self):
        clock = FakeClock()

        def src():
            for i in range(6):
                clock.t = i * 0.5
                yield il(i)

        batches = list(agent.read_batches(src(), clock=clock))
        # batch starts at t=0 with line 0; at t=2.0 (line 4) elapsed >= 2 -> flush including it
        self.assertEqual([len(b) for b in batches], [5, 1])

    def test_idle_tick_flushes_due_batch_and_yields_empty_otherwise(self):
        clock = FakeClock()

        def src():
            yield il(0)
            yield None            # not due: nothing pending to flush -> []
            clock.t = 3.0
            yield None            # due -> batch
            yield None            # nothing pending -> []

        out = list(agent.read_batches(src(), clock=clock))
        self.assertEqual(out, [[], [il(0)], []])

    def test_splits_by_byte_size(self):
        big = 'é' * 100_000   # 200 KB utf-8 each
        lines = (il(i, big) for i in range(10))
        batches = list(agent.read_batches(lines, clock=FakeClock()))
        self.assertGreater(len(batches), 1)
        self.assertEqual(sum(len(b) for b in batches), 10)
        for b in batches:
            self.assertLessEqual(len(agent.encode_body({'agent_version': agent.AGENT_VERSION, 'batch': b})),
                                 agent.MAX_BODY_BYTES)

    def test_empty_source(self):
        self.assertEqual(list(agent.read_batches(iter([]), clock=FakeClock())), [])


class StateTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.path = os.path.join(self.dir, 'sub', 'state.json')

    def test_missing_file_gives_empty(self):
        self.assertEqual(agent.load_state(self.path), {})

    def test_roundtrip_and_no_temp_left(self):
        agent.save_state(self.path, {'cursor': 's=1'})
        self.assertEqual(agent.load_state(self.path), {'cursor': 's=1'})
        self.assertEqual(os.listdir(os.path.dirname(self.path)), ['state.json'])

    def test_corrupt_file_gives_empty(self):
        os.makedirs(os.path.dirname(self.path))
        for content in ('{not json', '[1,2]', '', '\x00\x00'):
            Path(self.path).write_text(content)
            self.assertEqual(agent.load_state(self.path), {})

    def test_save_is_atomic_via_replace(self):
        agent.save_state(self.path, {'cursor': 'old'})
        calls = []
        real = os.replace

        def spy(a, b):
            calls.append((a, b))
            self.assertEqual(agent.load_state(self.path), {'cursor': 'old'})  # target untouched until replace
            real(a, b)

        os.replace = spy
        try:
            agent.save_state(self.path, {'cursor': 'new'})
        finally:
            os.replace = real
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][1], self.path)
        self.assertNotEqual(calls[0][0], self.path)
        self.assertEqual(agent.load_state(self.path), {'cursor': 'new'})


FAKE_PROC = {
    'loadavg': '0.52 0.40 0.30 1/200 12345\n',
    'meminfo': 'MemTotal:       16000000 kB\nMemFree: 1 kB\nMemAvailable:    8000000 kB\n',
    'disk': (50_000_000_000, 100_000_000_000),
    'rl@1': 'ActiveState=active\nMemoryCurrent=18446744073709551615\nNRestarts=2\nInvocationID=0123456789abcdef0123456789abcdef\n',
    'rl@2': 'ActiveState=failed\nMemoryCurrent=[not set]\nNRestarts=0\nInvocationID=\n',
}


class SampleMachineTests(unittest.TestCase):
    def test_second_machine_keys_local_units_by_dashboard_server(self):
        # a machine with one server never reports the missing rl@2 as stopped
        alone = agent.sample_machine(1, read=lambda k: FAKE_PROC[k], servers=(6,), host='br')
        self.assertEqual(list(alone['services']), ['rl@6'])
        s = agent.sample_machine(1, read=lambda k: FAKE_PROC[k], servers=(3, 4), host='na')
        self.assertEqual(s['host'], 'na')
        self.assertEqual(set(s['services']), {'rl@3', 'rl@4'})
        self.assertTrue(s['services']['rl@3']['active'])  # read from the local rl@1
        self.assertNotIn('host', agent.sample_machine(1, read=lambda k: FAKE_PROC[k]))

    def test_metrics_loop_sends_only_machine_samples(self):
        sent, stop = [], threading.Event()

        def post(url, headers, data):
            sent.append(json.loads(data))
            stop.set()
            return 200
        cfg = {'ingest_url': 'https://x/api/ingest', 'token': TOKEN, 'state_path': os.devnull, 'host': 'na', 'servers': (3, 4)}
        agent.metrics_loop(cfg, stop, post=post, sample=lambda now, servers, host: {'ts': now, 'host': host}, log=lambda m: None)
        self.assertEqual(sent[0]['batch'], [])
        self.assertEqual(sent[0]['machine']['host'], 'na')

    def test_keys_and_types(self):
        s = agent.sample_machine(1_700_000_000_000, read=lambda k: FAKE_PROC[k])
        self.assertEqual(set(s), {'ts', 'load1', 'mem_available_bytes', 'mem_total_bytes',
                                  'disk_used_bytes', 'disk_total_bytes', 'services'})
        self.assertEqual(s['ts'], 1_700_000_000_000)
        self.assertEqual(s['load1'], 0.52)
        self.assertEqual(s['mem_available_bytes'], 8_000_000 * 1024)
        self.assertEqual(s['mem_total_bytes'], 16_000_000 * 1024)
        self.assertEqual(s['disk_used_bytes'], 50_000_000_000)
        self.assertEqual(s['disk_total_bytes'], 100_000_000_000)
        self.assertEqual(set(s['services']), {'rl@1', 'rl@2'})
        # InvocationID changes at every start of the unit (NRestarts misses a manual restart); empty = left out
        self.assertEqual(s['services']['rl@1'], {'active': True, 'memory_bytes': None, 'restarts': 2,
                                                 'invocation': '0123456789abcdef0123456789abcdef'})
        self.assertEqual(s['services']['rl@2'], {'active': False, 'memory_bytes': None, 'restarts': 0})
        for k in ('ts', 'mem_available_bytes', 'mem_total_bytes', 'disk_used_bytes', 'disk_total_bytes'):
            self.assertIs(type(s[k]), int)
        self.assertIs(type(s['services']['rl@1']['active']), bool)
        json.dumps(s)

    def test_memory_current_value(self):
        fake = dict(FAKE_PROC, **{'rl@1': 'ActiveState=active\nMemoryCurrent=123456\nNRestarts=0\n'})
        s = agent.sample_machine(1, read=lambda k: fake[k])
        self.assertEqual(s['services']['rl@1']['memory_bytes'], 123456)

    def test_failing_read_raises_so_no_false_inactive_is_reported(self):
        def read(k):
            if k == 'rl@2':
                raise OSError('no systemctl')
            return FAKE_PROC[k]

        with self.assertRaises(OSError):
            agent.sample_machine(1, read=read)

    def test_unparsable_proc_raises(self):
        with self.assertRaises(ValueError):
            agent.sample_machine(1, read=lambda k: 'garbage' if k in ('loadavg', 'meminfo') else FAKE_PROC[k])

    def test_default_read_gives_valid_sample_for_proc_and_disk(self):
        # real /proc and disk, but no systemctl call (patched)
        orig = agent.default_read

        def read(k):
            if k.startswith('rl@'):
                return 'ActiveState=active\nMemoryCurrent=1\nNRestarts=0\n'
            return orig(k)

        s = agent.sample_machine(5, read=read)
        self.assertGreater(s['mem_total_bytes'], 0)
        self.assertGreater(s['disk_total_bytes'], 0)
        self.assertGreaterEqual(s['load1'], 0)


class FakePost:
    """post(url, headers, data) -> status; scripted statuses, records requests."""

    def __init__(self, script=None, default=200):
        self.script = list(script or [])
        self.default = default
        self.requests = []

    def __call__(self, url, headers, data):
        self.requests.append((url, headers, json.loads(data)))
        return self.script.pop(0) if self.script else self.default


class SendTests(unittest.TestCase):
    def test_send_true_only_on_200_and_sets_headers(self):
        p = FakePost([200, 500, 0])
        self.assertTrue(agent.send('https://x/api/ingest', TOKEN, {'batch': []}, post=p))
        self.assertFalse(agent.send('https://x/api/ingest', TOKEN, {'batch': []}, post=p))
        self.assertFalse(agent.send('https://x/api/ingest', TOKEN, {'batch': []}, post=p))
        url, headers, _ = p.requests[0]
        self.assertEqual(url, 'https://x/api/ingest')
        self.assertEqual(headers['Authorization'], f'Bearer {TOKEN}')
        self.assertEqual(headers['Content-Type'], 'application/json')
        self.assertEqual(headers['User-Agent'], f'rl-agent/{agent.AGENT_VERSION}')


class UploaderBase(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.state_path = os.path.join(self.dir, 'state.json')
        self.logs = []
        self.sleeps = []
        self.clock = FakeClock()
        self.stop = threading.Event()

    def make(self, post):
        def wait(seconds):
            self.sleeps.append(seconds)
            self.clock.t += seconds
            return self.stop.is_set()

        return agent.Uploader('https://dash.example/api/ingest', TOKEN, self.state_path, {},
                              post=post, wait=wait, log=self.logs.append, clock=self.clock, stop=self.stop)

    def saved(self):
        return agent.load_state(self.state_path)


class UploaderTests(UploaderBase):
    def test_fails_twice_then_succeeds_cursor_saved_only_at_success(self):
        seen_states = []

        class P(FakePost):
            def __call__(s, url, headers, data):
                seen_states.append(self.saved())
                return super().__call__(url, headers, data)

        post = P([500, 0, 200])
        up = self.make(post)
        batch = [il(1), il(2), il(3, server=2)]
        up.deliver(batch)
        self.assertEqual(len(post.requests), 3)
        self.assertEqual(seen_states, [{}, {}, {}])          # nothing persisted before success
        for _, _, body in post.requests:
            self.assertEqual(body['batch'], batch)           # the same batch each time, not lost
        self.assertEqual(self.sleeps, [1, 2])
        st = self.saved()
        self.assertEqual(st['cursor'], 'c3')
        self.assertEqual(st['servers']['2']['cursor'], 'c3')
        self.assertEqual(st['servers']['1']['cursor'], 'c2')
        self.assertEqual(st['servers']['1']['ts'], 1002)

    def test_backoff_doubles_and_caps_at_60(self):
        post = FakePost([503] * 9 + [200])
        self.make(post).deliver([il(1)])
        self.assertEqual(self.sleeps, [1, 2, 4, 8, 16, 32, 60, 60, 60])

    def test_429_is_retried(self):
        post = FakePost([429, 200])
        self.make(post).deliver([il(1)])
        self.assertEqual(self.sleeps, [1])
        self.assertEqual(self.saved()['cursor'], 'c1')

    def test_backoff_resets_after_success(self):
        post = FakePost([500, 500, 200, 500, 200])
        up = self.make(post)
        up.deliver([il(1)])
        up.deliver([il(2)])
        self.assertEqual(self.sleeps, [1, 2, 1])

    def test_401_retries_and_logs_once_per_minute_without_token(self):
        post = FakePost([401] * 5 + [200])
        up = self.make(post)
        up.deliver([il(1)])
        msgs = [m for m in self.logs if '401' in m]
        # sleeps 1,2,4,8,16 = 31 s elapsed in total: one log only
        self.assertEqual(len(msgs), 1)
        self.assertIn('token refusé (401)', msgs[0])
        self.assertEqual(self.saved()['cursor'], 'c1')
        self.assertFalse(any(TOKEN in m for m in self.logs))

    def test_401_logs_again_after_a_minute(self):
        post = FakePost([401] * 9 + [200])
        self.make(post).deliver([il(1)])
        # elapsed before attempts: 0,1,3,7,15,31,63(>=60),123,183 -> logs at t=0,63,123,183? at least 2
        self.assertGreaterEqual(len([m for m in self.logs if '401' in m]), 2)

    def test_400_bisects_isolates_poison_line_and_drops_it(self):
        lines = [il(i) for i in range(1, 9)]
        poison = 'c5'

        class P:
            requests = []

            def __call__(s, url, headers, data):
                body = json.loads(data)
                s.requests.append(body)
                return 400 if any(l['cursor'] == poison for l in body['batch']) else 200

        post = P()
        up = self.make(post)
        up.deliver(lines)
        accepted = [l['cursor'] for b in post.requests if not any(l['cursor'] == poison for l in b['batch'])
                    for l in b['batch']]
        self.assertEqual(sorted(accepted), sorted(l['cursor'] for l in lines if l['cursor'] != poison))
        self.assertEqual(self.saved()['cursor'], 'c8')
        self.assertTrue(any('c5' in m or 'line 5' in m for m in self.logs))
        self.assertEqual(self.sleeps, [])                    # 400 is not retried with delays

    def test_poison_last_line_still_advances_cursor(self):
        post = FakePost([400, 200, 400])   # [1,2] -> 400, [1] ok(200), [2] -> 400 dropped
        self.make(post).deliver([il(1), il(2)])
        self.assertEqual(self.saved()['cursor'], 'c2')

    def test_413_bisects_too(self):
        post = FakePost([413, 200, 200])
        self.make(post).deliver([il(1), il(2)])
        self.assertEqual([len(r[2]['batch']) for r in post.requests], [2, 1, 1])
        self.assertEqual(self.saved()['cursor'], 'c2')

    def test_single_line_drop_logs_first_200_chars_only_and_no_token(self):
        post = FakePost([400])
        self.make(post).deliver([il(1, 'Z' * 1000)])
        drop = [m for m in self.logs if 'Z' in m]
        self.assertEqual(len(drop), 1)
        self.assertIn('Z' * 200, drop[0])
        self.assertNotIn('Z' * 201, drop[0])
        self.assertFalse(any(TOKEN in m for m in self.logs))
        self.assertEqual(self.saved()['cursor'], 'c1')

    def test_machine_rejected_is_dropped_but_lines_still_sent(self):
        class P:
            requests = []

            def __call__(s, url, headers, data):
                body = json.loads(data)
                s.requests.append(body)
                return 400 if 'machine' in body else 200

        post = P()
        up = self.make(post)
        up.deliver([il(1), il(2)], machine={'ts': 1})
        self.assertEqual(self.saved()['cursor'], 'c2')
        self.assertTrue(any(b['batch'] == [il(1), il(2)] and 'machine' not in b for b in post.requests))

    def test_machine_sent_alone_in_empty_batch(self):
        post = FakePost([200])
        up = self.make(post)
        up.deliver([], machine={'ts': 7})
        self.assertEqual(post.requests[0][2]['batch'], [])
        self.assertEqual(post.requests[0][2]['machine'], {'ts': 7})
        self.assertEqual(post.requests[0][2]['agent_version'], agent.AGENT_VERSION)
        self.assertEqual(self.saved(), {})

    def test_machine_goes_only_with_first_chunk_when_split_by_size(self):
        big = 'é' * 100_000
        batch = [il(i, big) for i in range(1, 8)]
        post = FakePost()
        self.make(post).deliver(batch, machine={'ts': 1})
        self.assertGreater(len(post.requests), 1)
        self.assertEqual(['machine' in r[2] for r in post.requests], [True] + [False] * (len(post.requests) - 1))
        self.assertEqual(self.saved()['cursor'], 'c7')

    def test_oversized_batch_never_posted_above_limit(self):
        big = 'é' * 100_000
        sizes = []

        class P(FakePost):
            def __call__(s, url, headers, data):
                sizes.append(len(data))
                return 200

        self.make(P()).deliver([il(i, big) for i in range(1, 12)])
        self.assertTrue(all(n <= agent.MAX_BODY_BYTES for n in sizes), sizes)

    def test_stop_during_retry_returns_without_advancing(self):
        post = FakePost([500, 500, 500])
        up = self.make(post)
        self.stop.set()
        up.deliver([il(1)])
        self.assertEqual(len(post.requests), 1)    # one last attempt only
        self.assertEqual(self.saved(), {})

    def test_stop_set_still_flushes_with_one_attempt(self):
        post = FakePost([200])
        self.stop.set()
        self.make(post).deliver([il(1)])
        self.assertEqual(self.saved()['cursor'], 'c1')


class ConfigTests(unittest.TestCase):
    def cfg(self, **env):
        return agent.load_config(env)

    def test_second_machine(self):
        c = self.cfg(DASHBOARD_URL='https://rust.example.com', INGEST_TOKEN=TOKEN, RL_AGENT_HOST='NA', RL_AGENT_SERVERS='3,4')
        self.assertEqual((c['host'], c['servers']), ('na', (3, 4)))
        self.assertEqual(self.cfg(DASHBOARD_URL='https://rust.example.com', INGEST_TOKEN=TOKEN, RL_AGENT_SERVERS='6')['servers'], (6,))
        d = self.cfg(DASHBOARD_URL='https://rust.example.com', INGEST_TOKEN=TOKEN)
        self.assertEqual((d['host'], d['servers']), ('', (1, 2)))
        for bad in ({'RL_AGENT_HOST': 'n a'}, {'RL_AGENT_SERVERS': '3,'}, {'RL_AGENT_SERVERS': '3,4,5'}, {'RL_AGENT_SERVERS': '0,1'}):
            with self.assertRaises(agent.ConfigError):
                self.cfg(DASHBOARD_URL='https://rust.example.com', INGEST_TOKEN=TOKEN, **bad)

    def test_ok_and_defaults(self):
        c = self.cfg(DASHBOARD_URL='https://rust.example.com/', INGEST_TOKEN=TOKEN)
        self.assertEqual(c['ingest_url'], 'https://rust.example.com/api/ingest')
        self.assertEqual(c['state_path'], '/var/lib/rl-agent/state.json')
        self.assertEqual(c['token'], TOKEN)
        self.assertFalse(c['backfill'])

    def test_custom_state_and_backfill(self):
        c = self.cfg(DASHBOARD_URL='https://a.b', INGEST_TOKEN=TOKEN, RL_AGENT_STATE='/x/s.json', RL_AGENT_BACKFILL='1')
        self.assertEqual(c['state_path'], '/x/s.json')
        self.assertTrue(c['backfill'])

    def test_missing_config(self):
        with self.assertRaises(agent.ConfigError):
            self.cfg(INGEST_TOKEN=TOKEN)
        with self.assertRaises(agent.ConfigError):
            self.cfg(DASHBOARD_URL='https://a.b')
        with self.assertRaises(agent.ConfigError):
            self.cfg(DASHBOARD_URL='https://a.b', INGEST_TOKEN='  ')

    def test_http_refused_except_localhost_or_override(self):
        with self.assertRaises(agent.ConfigError):
            self.cfg(DASHBOARD_URL='http://rust.example.com', INGEST_TOKEN=TOKEN)
        with self.assertRaises(agent.ConfigError):
            self.cfg(DASHBOARD_URL='ftp://rust.example.com', INGEST_TOKEN=TOKEN)
        with self.assertRaises(agent.ConfigError):
            self.cfg(DASHBOARD_URL='rust.example.com', INGEST_TOKEN=TOKEN)
        for host in ('http://localhost:3000', 'http://127.0.0.1:3000/'):
            self.assertTrue(self.cfg(DASHBOARD_URL=host, INGEST_TOKEN=TOKEN)['ingest_url'].endswith('/api/ingest'))
        c = self.cfg(DASHBOARD_URL='http://10.0.0.5:3000', INGEST_TOKEN=TOKEN, RL_AGENT_ALLOW_HTTP='1')
        self.assertEqual(c['ingest_url'], 'http://10.0.0.5:3000/api/ingest')

    def test_config_error_never_contains_token(self):
        try:
            self.cfg(DASHBOARD_URL='http://evil.example.com', INGEST_TOKEN=TOKEN)
        except agent.ConfigError as e:
            self.assertNotIn(TOKEN, str(e))

    def test_main_exits_nonzero_with_message(self):
        out, err = io.StringIO(), io.StringIO()
        code = agent.main(env={}, stdout=out, stderr=err)
        self.assertNotEqual(code, 0)
        self.assertIn('DASHBOARD_URL', out.getvalue() + err.getvalue())


class JournalCommandTests(unittest.TestCase):
    def test_with_cursor(self):
        cmd = agent.journal_command({'cursor': 's=1;i=2'}, backfill=False)
        self.assertEqual(cmd[:2], ['journalctl', '-u'])
        for part in ('rl@1', 'rl@2', '-f', '-o', 'json'):
            self.assertIn(part, cmd)
        self.assertEqual(cmd[cmd.index('--after-cursor') + 1], 's=1;i=2')
        self.assertNotIn('--since', cmd)

    def test_first_start_goes_to_end_of_journal(self):
        cmd = agent.journal_command({}, backfill=False)
        self.assertNotIn('--after-cursor', cmd)
        self.assertEqual(cmd[cmd.index('-n') + 1], '0')

    def test_backfill_last_24h(self):
        cmd = agent.journal_command({}, backfill=True)
        self.assertIn('24 hours ago', cmd)
        self.assertNotIn('-n', cmd)

    def test_cursor_wins_over_backfill(self):
        cmd = agent.journal_command({'cursor': 'c'}, backfill=True)
        self.assertIn('--after-cursor', cmd)
        self.assertNotIn('--since', cmd)


class FakeProc:
    """Stands in for subprocess.Popen: stdout yields queued byte lines until closed."""

    def __init__(self, rc=0):
        self.q = queue.Queue()
        self.stdout = iter(self.q.get, None)
        self.terminated = False
        self.rc = rc

    def feed(self, e):
        self.q.put((json.dumps(e) + '\n').encode())

    def terminate(self):
        self.terminated = True
        self.q.put(None)

    kill = terminate

    def wait(self, timeout=None):
        return self.rc

    def poll(self):
        return None


class RunLoopTests(UploaderBase):
    def start(self, procs, post, sample=None, tick=0.05):
        spawned = []

        def spawn(cmd):
            spawned.append(cmd)
            return procs(cmd) if callable(procs) else procs.pop(0)

        cfg = {'ingest_url': 'https://dash.example/api/ingest', 'token': TOKEN, 'state_path': self.state_path,
               'backfill': False}
        self.result = {}

        def target():
            self.result['code'] = agent.run(cfg, stop=self.stop, spawn=spawn, post=post,
                                            sample=sample or (lambda ms: {'ts': ms}), log=self.logs.append,
                                            machine_every=tick, poll=0.01, max_seconds=0.05,
                                            wait=lambda s: self.stop.wait(min(s, 0.01)))

        self.thread = threading.Thread(target=target)
        self.thread.start()
        self.addCleanup(self._cleanup)
        return spawned

    def _cleanup(self):
        self.stop.set()
        self.thread.join(5)

    def until(self, cond, timeout=5):
        end = time.time() + timeout
        while time.time() < end:
            if cond():
                return True
            time.sleep(0.01)
        return False

    def test_lines_are_sent_and_cursor_persisted_then_sigterm_stops_cleanly(self):
        proc = FakeProc()
        post = FakePost()
        spawned = self.start([proc], post, sample=lambda ms: {'ts': ms}, tick=60)
        proc.feed(entry(1))
        proc.feed(entry(2, unit='rl@2.service'))
        self.assertTrue(self.until(lambda: self.saved().get('cursor') == 's=abc;i=2'))
        self.stop.set()                      # what the SIGTERM handler does
        self.thread.join(5)
        self.assertFalse(self.thread.is_alive())
        self.assertEqual(self.result['code'], 0)
        self.assertTrue(proc.terminated)
        sent = [l for r in post.requests for l in r[2]['batch']]
        self.assertEqual([l['server'] for l in sent], [1, 2])
        self.assertEqual(spawned[0][spawned[0].index('-n') + 1], '0')

    def test_machine_sample_sent_every_tick_even_when_journal_is_quiet(self):
        proc = FakeProc()
        post = FakePost()
        self.start([proc], post, tick=0.05)
        self.assertTrue(self.until(lambda: sum(1 for r in post.requests if 'machine' in r[2]) >= 2))
        self.assertTrue(all(r[2]['batch'] == [] for r in post.requests))

    def test_sample_failure_does_not_stop_the_agent(self):
        proc = FakeProc()
        post = FakePost()

        def boom(ms):
            raise OSError('proc gone')

        self.start([proc], post, sample=boom, tick=0.02)
        proc.feed(entry(1))
        self.assertTrue(self.until(lambda: self.saved().get('cursor') == 's=abc;i=1'))

    def test_journalctl_dying_is_restarted_from_saved_cursor(self):
        p1, p2 = FakeProc(), FakeProc()
        post = FakePost()
        spawned = self.start([p1, p2], post, tick=60)
        p1.feed(entry(1))
        self.assertTrue(self.until(lambda: self.saved().get('cursor') == 's=abc;i=1'))
        p1.q.put(None)                      # journalctl exits
        self.assertTrue(self.until(lambda: len(spawned) == 2))
        self.assertEqual(spawned[1][spawned[1].index('--after-cursor') + 1], 's=abc;i=1')
        p2.feed(entry(2))
        self.assertTrue(self.until(lambda: self.saved().get('cursor') == 's=abc;i=2'))

    def test_resumes_from_existing_state_file(self):
        agent.save_state(self.state_path, {'cursor': 'saved-cursor'})
        proc = FakeProc()
        spawned = self.start([proc], FakePost(), tick=60)
        self.assertTrue(self.until(lambda: len(spawned) == 1))
        self.assertEqual(spawned[0][spawned[0].index('--after-cursor') + 1], 'saved-cursor')

    def test_corrupt_state_starts_from_end(self):
        Path(self.state_path).write_text('{corrupt')
        spawned = self.start([FakeProc()], FakePost(), tick=60)
        self.assertTrue(self.until(lambda: len(spawned) == 1))
        self.assertNotIn('--after-cursor', spawned[0])

    def test_token_never_logged(self):
        proc = FakeProc()
        self.start([proc], FakePost([401, 500, 200]), tick=60)
        proc.feed(entry(1))
        self.assertTrue(self.until(lambda: self.saved().get('cursor') == 's=abc;i=1', timeout=10))
        self.assertFalse(any(TOKEN in m for m in self.logs))


class SignalTests(unittest.TestCase):
    def test_install_signal_handlers_sets_stop(self):
        import signal
        stop = threading.Event()
        old = signal.getsignal(signal.SIGTERM)
        self.addCleanup(signal.signal, signal.SIGTERM, old)
        agent.install_signal_handlers(stop)
        signal.raise_signal(signal.SIGTERM)
        self.assertTrue(stop.is_set())


class QuietHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_POST(self):
        n = int(self.headers.get('Content-Length', 0))
        body = self.rfile.read(n)
        self.server.seen.append((self.path, dict(self.headers), body))
        status = self.server.statuses.pop(0) if self.server.statuses else 200
        out = self.server.bodies.pop(0) if getattr(self.server, 'bodies', None) else b'{"accepted":1,"ignored":0}'
        self.send_response(status)
        self.send_header('Content-Length', str(len(out)))
        self.end_headers()
        self.wfile.write(out)


class RealHttpTests(unittest.TestCase):
    def test_default_post_against_local_server(self):
        srv = http.server.HTTPServer(('127.0.0.1', 0), QuietHandler)
        srv.seen, srv.statuses = [], [500, 401, 200]
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        url = f'http://127.0.0.1:{srv.server_address[1]}/api/ingest'
        body = {'agent_version': agent.AGENT_VERSION, 'batch': [il(1)]}
        self.assertFalse(agent.send(url, TOKEN, body))
        self.assertFalse(agent.send(url, TOKEN, body))
        self.assertTrue(agent.send(url, TOKEN, body))
        path, headers, raw = srv.seen[-1]
        self.assertEqual(path, '/api/ingest')
        self.assertEqual(headers['Authorization'], f'Bearer {TOKEN}')
        self.assertTrue(headers['User-Agent'].startswith('rl-agent/'))
        self.assertEqual(json.loads(raw)['batch'][0]['cursor'], 'c1')

    def test_network_error_is_status_0(self):
        s = http.server.HTTPServer(('127.0.0.1', 0), QuietHandler)
        port = s.server_address[1]
        s.server_close()
        self.assertFalse(agent.send(f'http://127.0.0.1:{port}/api/ingest', TOKEN, {'batch': []}))
        self.assertEqual(agent.default_post(f'http://127.0.0.1:{port}/api/ingest', {}, b'{}'), 0)


class InstallScriptTests(unittest.TestCase):
    INSTALL = AGENT_DIR / 'install.sh'

    def test_embedded_agent_is_byte_identical(self):
        text = self.INSTALL.read_bytes()
        m = re.search(rb"<<'RL_AGENT_PY_EOF'\n(.*?)\nRL_AGENT_PY_EOF\n", text, re.S)
        self.assertIsNotNone(m)
        self.assertEqual(m.group(1) + b'\n', (AGENT_DIR / 'rl_agent.py').read_bytes())

    def test_install_sh_is_up_to_date_with_template(self):
        sys.path.insert(0, str(AGENT_DIR))
        import build_install
        self.assertEqual(build_install.build(), self.INSTALL.read_bytes())

    def test_agent_does_not_contain_heredoc_delimiter(self):
        self.assertNotIn(b'RL_AGENT_PY_EOF', (AGENT_DIR / 'rl_agent.py').read_bytes())

    def test_bash_syntax(self):
        r = subprocess.run(['bash', '-n', str(self.INSTALL)], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)

    @unittest.skipUnless(shutil.which('shellcheck'), 'shellcheck not installed')
    def test_shellcheck(self):
        r = subprocess.run(['shellcheck', str(self.INSTALL)], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stdout)

    def run_install(self, env_extra, path=None):
        env = {'PATH': path if path is not None else os.environ['PATH'], 'RL_INSTALL_EUID': '1000'}
        env.update(env_extra)
        return subprocess.run(['/bin/bash', str(self.INSTALL)], env=env, capture_output=True, text=True,
                              stdin=subprocess.DEVNULL, timeout=20)

    def test_refuses_non_root_before_doing_anything(self):
        r = self.run_install({'DASHBOARD_URL': 'https://a.b', 'INGEST_TOKEN': TOKEN})
        self.assertNotEqual(r.returncode, 0)
        self.assertIn('root', r.stderr + r.stdout)
        self.assertNotIn(TOKEN, r.stderr + r.stdout)

    def test_refuses_when_python3_missing(self):
        empty = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, empty, True)
        r = self.run_install({'RL_INSTALL_EUID': '0', 'DASHBOARD_URL': 'https://a.b', 'INGEST_TOKEN': TOKEN},
                             path=empty)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn('python3', r.stderr + r.stdout)

    def test_script_properties(self):
        t = self.INSTALL.read_text()
        self.assertIn('set -euo pipefail', t)
        for needle in ('read -rs', 'chmod 0600', 'User=rl-agent', 'SupplementaryGroups=systemd-journal',
                       'EnvironmentFile=/etc/rl-agent.env', 'Restart=always', 'RestartSec=5',
                       'StateDirectory=rl-agent', 'NoNewPrivileges=yes', 'ProtectSystem=strict',
                       'ProtectHome=yes', 'PrivateTmp=yes', 'ProtectKernelTunables=yes',
                       'RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX', 'MemoryMax=128M',
                       'ExecStart=/usr/bin/python3 /opt/rl-agent/rl_agent.py'):
            self.assertIn(needle, t)
        # never touches the game services or opens ports
        for bad in ('rl@', 'ufw', 'iptables', '/srv/rl'):
            self.assertNotIn(bad, re.sub(r"<<'RL_AGENT_PY_EOF'.*?\nRL_AGENT_PY_EOF\n", '', t, flags=re.S))


class FixRound1Tests(UploaderBase):
    start = RunLoopTests.start
    _cleanup = RunLoopTests._cleanup
    until = RunLoopTests.until

    # C1
    def test_all_flag_in_every_start_mode(self):
        for state, backfill in (({}, False), ({}, True), ({'cursor': 'c'}, False), ({'start_cursor': 's'}, False)):
            self.assertIn('--all', agent.journal_command(state, backfill=backfill))

    def test_null_message_entries_are_counted_and_logged_rate_limited(self):
        proc = FakeProc()
        self.start([proc], FakePost(), tick=60)
        for n in (1, 2, 3):
            e = entry(n)
            e['MESSAGE'] = None
            proc.q.put((json.dumps(e) + '\n').encode())
        self.assertTrue(self.until(lambda: any('sans MESSAGE' in m for m in self.logs)))
        time.sleep(0.2)
        self.assertEqual(len([m for m in self.logs if 'sans MESSAGE' in m]), 1)

    def test_rate_limited_log_counts(self):
        clock = FakeClock()
        out = []
        r = agent.RateLimited(out.append, clock, every=60)
        r.hit('x')
        r.hit('x')
        r.hit('x')
        self.assertEqual(len(out), 1)
        clock.t = 61
        r.hit('x')
        self.assertEqual(len(out), 2)
        self.assertIn('3', out[1])      # 2 hits suppressed + this one

    # I1
    def test_rejected_cursor_falls_back_to_end_of_journal(self):
        agent.save_state(self.state_path, {'cursor': 'bad', 'servers': {}})
        good = FakeProc()

        def factory(cmd):
            if '--after-cursor' in cmd:
                p = FakeProc(rc=1)
                p.q.put(None)
                return p
            return good

        spawned = self.start(factory, FakePost(), tick=60)
        self.assertTrue(self.until(lambda: len(spawned) >= 4))
        self.assertTrue(all('--after-cursor' in c for c in spawned[:3]))
        self.assertNotIn('--after-cursor', spawned[3])
        self.assertEqual(spawned[3][spawned[3].index('-n') + 1], '0')
        self.assertNotIn('cursor', self.saved())
        self.assertTrue(any('curseur rejeté par journalctl, repli sur la fin du journal' in m for m in self.logs))
        good.feed(entry(1))
        self.assertTrue(self.until(lambda: self.saved().get('cursor') == 's=abc;i=1'))

    def test_healthy_runs_do_not_drop_cursor(self):
        agent.save_state(self.state_path, {'cursor': 'ok'})
        procs = []

        def factory(cmd):
            p = FakeProc(rc=0)
            p.q.put(None)
            procs.append(p)
            return p

        spawned = self.start(factory, FakePost(), tick=60)
        self.assertTrue(self.until(lambda: len(spawned) >= 5))
        self.assertEqual(self.saved()['cursor'], 'ok')
        self.assertTrue(all('--after-cursor' in c for c in spawned[:5]))

    # M2
    def test_start_cursor_is_inclusive_and_cursor_wins(self):
        cmd = agent.journal_command({'start_cursor': 's=1'}, backfill=True)
        self.assertEqual(cmd[cmd.index('--cursor') + 1], 's=1')
        self.assertNotIn('--after-cursor', cmd)
        self.assertNotIn('-n', cmd)
        cmd = agent.journal_command({'start_cursor': 's=1', 'cursor': 's=2'})
        self.assertIn('--after-cursor', cmd)
        self.assertNotIn('--cursor', cmd)

    def test_first_entry_cursor_recorded_before_first_send(self):
        seen = []
        test = self

        class P(FakePost):
            def __call__(s, url, headers, data):
                body = json.loads(data)
                seen.append((bool(body['batch']), test.saved().get('start_cursor')))
                return super().__call__(url, headers, data)

        proc = FakeProc()
        self.start([proc], P(), tick=60)
        proc.feed(entry(1))
        self.assertTrue(self.until(lambda: self.saved().get('cursor') == 's=abc;i=1'))
        self.assertIn((True, 's=abc;i=1'), seen)
        self.assertNotIn('start_cursor', self.saved())

    def test_restart_before_first_ack_resumes_inclusively(self):
        agent.save_state(self.state_path, {'start_cursor': 's=first'})
        spawned = self.start([FakeProc()], FakePost(), tick=60)
        self.assertTrue(self.until(lambda: len(spawned) == 1))
        self.assertEqual(spawned[0][spawned[0].index('--cursor') + 1], 's=first')

    # M3
    def test_heartbeat_sent_when_machine_sample_fails_and_failure_logged_once(self):
        proc = FakeProc()
        post = FakePost()

        def boom(ms):
            raise OSError('systemctl gone')

        self.start([proc], post, sample=boom, tick=0.02)
        self.assertTrue(self.until(lambda: len(post.requests) >= 3))
        self.assertTrue(all(r[2]['batch'] == [] and 'machine' not in r[2] for r in post.requests))
        self.assertEqual(len([m for m in self.logs if 'mesure machine ignorée' in m]), 1)

    # M5
    def test_url_userinfo_and_scheme_tricks_rejected(self):
        for url in ('https://u:p@host.example', 'http://localhost:1@evil.com', 'https://@host.example',
                    'HTTP://evil.example.com', 'http://localhost:abc', 'http://localhost.evil.com'):
            with self.assertRaises(agent.ConfigError, msg=url) as cm:
                agent.load_config({'DASHBOARD_URL': url, 'INGEST_TOKEN': TOKEN})
            self.assertNotIn('u:p', str(cm.exception))
        c = agent.load_config({'DASHBOARD_URL': 'HTTPS://Rust.Example.com', 'INGEST_TOKEN': TOKEN})
        self.assertEqual(c['ingest_url'], 'https://Rust.Example.com/api/ingest')

    def test_install_sh_url_validation_before_any_change(self):
        stub = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, stub, True)
        for name in ('python3', 'getent'):
            f = Path(stub) / name
            f.write_text('#!/bin/sh\nexit 0\n')
            f.chmod(0o755)

        def run(url):
            return subprocess.run(['/bin/bash', str(InstallScriptTests.INSTALL)], capture_output=True, text=True,
                                  stdin=subprocess.DEVNULL, timeout=20,
                                  env={'PATH': stub, 'RL_INSTALL_EUID': '0', 'DASHBOARD_URL': url,
                                       'INGEST_TOKEN': TOKEN})

        for url in ('https://u:p@host.example', 'http://localhost:1@evil.com', 'http://localhost.evil.com',
                    'HTTPS://host.example', 'http://evil.example.com', 'http://127.0.0.1:80@evil.com'):
            r = run(url)
            self.assertNotEqual(r.returncode, 0, url)
            self.assertIn('DASHBOARD_URL', r.stderr, url)
        for url in ('https://rust.example.com', 'http://localhost:3000', 'http://127.0.0.1'):
            r = run(url)      # passes validation, then stops at the first missing command (PATH is a stub)
            self.assertNotIn('DASHBOARD_URL', r.stderr, url)
            self.assertNotEqual(r.returncode, 0)

    # I2 / M7
    def test_docs_do_not_recommend_token_on_command_line(self):
        readme = (AGENT_DIR.parent / 'README.md').read_text()
        section = readme[readme.index('VPS agent (optional)'):]
        script = (AGENT_DIR / 'install.sh').read_text()
        for text in (section, script):
            self.assertIsNone(re.search(r'sudo[^\n]*INGEST_TOKEN=', text))
            self.assertIn('sudo bash install.sh', text)
        self.assertIn('ne le collez pas', script.lower())
        self.assertIn('do not paste', section.lower())
        self.assertIn('copy the contents', section.lower())


class ResponseCheckTests(unittest.TestCase):
    def serve(self, statuses, bodies):
        srv = http.server.HTTPServer(('127.0.0.1', 0), QuietHandler)
        srv.seen, srv.statuses, srv.bodies = [], statuses, bodies
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        return f'http://127.0.0.1:{srv.server_address[1]}/api/ingest'

    def test_200_without_valid_json_is_a_failure(self):
        url = self.serve([200] * 5, [b'<html>proxy login</html>', b'{}', b'{"accepted":"1","ignored":0}',
                                     b'{"accepted":1,"ignored":0}', b'[1]'])
        self.assertEqual(agent.default_post(url, {}, b'{}'), agent.BAD_RESPONSE)
        self.assertFalse(agent.send(url, TOKEN, {'batch': []}))
        self.assertFalse(agent.send(url, TOKEN, {'batch': []}))
        self.assertTrue(agent.send(url, TOKEN, {'batch': []}))

    def test_uploader_retries_bad_response_and_does_not_advance(self):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        path = os.path.join(d, 's.json')
        logs = []
        post = FakePost([agent.BAD_RESPONSE, 200])
        up = agent.Uploader('u', TOKEN, path, {}, post=post, wait=lambda s: False, log=logs.append)
        up.deliver([il(1)])
        self.assertTrue(any('réponse inattendue' in m for m in logs))
        self.assertEqual(len(post.requests), 2)
        self.assertEqual(agent.load_state(path)['cursor'], 'c1')

class AnnouncementTests(unittest.TestCase):
    def test_announce_line_cleans_the_text(self):
        self.assertEqual(agent.announce_line('Restart "dans" 5\n min'), 'server.announce "Restart \'dans\' 5 min"\n')
        self.assertIsNone(agent.announce_line('  \n '))
        self.assertEqual(len(agent.announce_line('x' * 500)), len('server.announce ""\n') + 200)

    def test_announce_line_moderation(self):
        sid = '76561198000000001'
        self.assertEqual(agent.announce_line('60 griefing "the" spawn', 'ban', sid), f"rl_ban {sid} 60 griefing 'the' spawn\n")
        self.assertEqual(agent.announce_line('moderator', 'role', sid), f"rl_role {sid} moderator\n")
        self.assertEqual(agent.announce_line('none', 'role', sid), f"rl_role {sid} none\n")
        self.assertIsNone(agent.announce_line('owner', 'role', sid))
        self.assertIsNone(agent.announce_line('admin; rl_wipe', 'role', sid))
        self.assertEqual(agent.announce_line('', 'unban', sid), f'removeid {sid}\n')
        self.assertEqual(agent.announce_line(None, 'unmute', sid), f'rl_unmute {sid}\n')
        self.assertEqual(agent.announce_line('spam; rl_wipe_now full', 'kick', sid), f'rl_kick {sid} spam, rl_wipe_now full\n')
        self.assertEqual(agent.announce_line('5 x\nrl_wipe_now', 'mute', sid), f'rl_mute {sid} 5 x rl_wipe_now\n')
        self.assertIsNone(agent.announce_line('60 x', 'ban', '7656; rl_wipe_now full'))
        self.assertIsNone(agent.announce_line('60 x', 'ban', None))
        self.assertIsNone(agent.announce_line('rl_wipe_now full', 'console', sid))

    def test_announce_line_chat_kinds(self):
        self.assertEqual(agent.announce_line('salut', 'say'), 'server.say "salut"\n')
        self.assertEqual(agent.announce_line('x"; rl_wipe_now full'), 'server.announce "x\', rl_wipe_now full"\n')
        self.assertEqual(agent.announce_line('yo', 'whisper', '76561198000000001'), 'server.whisper 76561198000000001 "yo"\n')
        self.assertIsNone(agent.announce_line('yo', 'whisper', '7656; rl_wipe_now full'))
        self.assertIsNone(agent.announce_line('yo', 'whisper'))
        self.assertIsNone(agent.announce_line('yo', 'rl_wipe_now'))

    def test_poll_writes_then_acknowledges_only_the_written(self):
        written, posted = [], []
        items = [{'id': 1, 'server': 1, 'text': 'Salut'}, {'id': 2, 'server': 2, 'text': 'Echec'},
                 {'id': 'x', 'server': 1, 'text': 'bad'}, {'id': 3, 'server': 3, 'text': 'bad'}]

        def write(server, line):
            written.append((server, line))
            return server == 1

        n = agent.poll_announcements('https://d/api/agent/announcements', 'tok',
                                     get=lambda u, h: (200, {'announcements': items}),
                                     post=lambda u, h, d: posted.append(json.loads(d)) or 200,
                                     write=write, log=lambda m: None)
        self.assertEqual(n, 1)
        self.assertEqual(written, [(1, 'server.announce "Salut"\n'), (2, 'server.announce "Echec"\n')])
        self.assertEqual(posted, [{'ids': [1]}])

    def test_poll_does_nothing_on_error_or_empty(self):
        def boom(*a):
            raise AssertionError('must not be called')

        for got in ((401, None), (0, None), (200, {'announcements': []}), (200, {'x': 1})):
            self.assertEqual(agent.poll_announcements('u', 't', get=lambda u, h, g=got: g, post=boom, write=boom), 0)

    def test_write_console_needs_a_reader(self):
        with tempfile.TemporaryDirectory() as d:
            pipe = os.path.join(d, '{n}.in')
            os.mkfifo(pipe.format(n=1))
            self.assertFalse(agent.write_console(1, 'a\n', pipe))          # nobody reads the pipe
            fd = os.open(pipe.format(n=1), os.O_RDONLY | os.O_NONBLOCK)
            try:
                self.assertTrue(agent.write_console(1, 'hello\n', pipe))
                self.assertEqual(os.read(fd, 100), b'hello\n')
            finally:
                os.close(fd)
            self.assertFalse(agent.write_console(2, 'a\n', pipe))          # no pipe at all



if __name__ == '__main__':
    unittest.main()
