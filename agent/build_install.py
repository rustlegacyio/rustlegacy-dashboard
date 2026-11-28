#!/usr/bin/env python3
"""Generates install.sh from install.sh.in, embedding rl_agent.py (byte for byte).

    python3 agent/build_install.py        # rewrites agent/install.sh
"""
from pathlib import Path

HERE = Path(__file__).resolve().parent
MARK = b'@@AGENT_SOURCE@@\n'
DELIMITER = b'RL_AGENT_PY_EOF'


def build():
    template = (HERE / 'install.sh.in').read_bytes()
    agent = (HERE / 'rl_agent.py').read_bytes()
    if template.count(MARK) != 1:
        raise SystemExit('install.sh.in must contain the marker line exactly once')
    if DELIMITER in agent or not agent.endswith(b'\n'):
        raise SystemExit('rl_agent.py must end with a newline and not contain the heredoc delimiter')
    return template.replace(MARK, agent)


if __name__ == '__main__':
    (HERE / 'install.sh').write_bytes(build())
