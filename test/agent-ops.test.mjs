import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildNovncUrl,
  buildSshArgs,
  extractFailoverTarget,
  isAgentOpsCommand,
  parseAgentOpsArgs,
  parseKeyValueEnv,
  selectTarget,
} from '../dist/agent-ops.js';

test('recognizes failover-aware agent ops commands and aliases', () => {
  assert.equal(isAgentOpsCommand('status'), true);
  assert.equal(isAgentOpsCommand('ssh'), true);
  assert.equal(isAgentOpsCommand('vnc'), true);
  assert.equal(isAgentOpsCommand('vpn'), true);
  assert.equal(isAgentOpsCommand('screen'), true);
  assert.equal(isAgentOpsCommand('define'), false);
  assert.equal(parseAgentOpsArgs(['vpn', '--test']).cmd, 'vnc');
  assert.equal(parseAgentOpsArgs(['screen', '--status']).cmd, 'vnc');
});

test('parses ssh flags and preserves remote command arguments', () => {
  const parsed = parseAgentOpsArgs(['ssh', '--failover', '-H', 'systemctl', 'is-active', 'psi-agent']);
  assert.equal(parsed.cmd, 'ssh');
  assert.equal(parsed.forceMode, 'failover');
  assert.equal(parsed.asHermes, true);
  assert.deepEqual(parsed.remoteArgs, ['systemctl', 'is-active', 'psi-agent']);
});

test('extracts active EC2 failover target from PSI MCP agent.failover payload', () => {
  const payload = {
    evaluations: [
      {
        agent_name: 'Aria',
        primary_host: 'mac-mini',
        primary_offline: true,
        active_instance: {
          failover_id: 'fo_123',
          agent_name: 'Aria',
          status: 'online',
          aws_region: 'us-east-2',
          instance_id: 'i-0123456789abcdef0',
          public_ip: '198.51.100.10',
          backup_sha: 'abc1234',
        },
      },
    ],
  };
  const target = extractFailoverTarget(payload, 'Aria');
  assert.equal(target?.instanceId, 'i-0123456789abcdef0');
  assert.equal(target?.publicIp, '198.51.100.10');
  assert.equal(target?.primaryOffline, true);

  payload.evaluations[0].active_instance.status = 'stopped';
  assert.equal(extractFailoverTarget(payload, 'Aria'), null);
});

test('prefers reachable primary host and automatically falls back to EC2 failover', () => {
  const base = {
    forceMode: null,
    forceNet: null,
    primaryLan: '192.0.2.10',
    primaryTs: 'box.tailnet.ts.net',
    primaryUser: 'agent',
    primaryKey: '/keys/primary',
    failover: {
      instanceId: 'i-abc',
      publicIp: '198.51.100.10',
      region: 'us-east-2',
      status: 'online',
      failoverId: 'fo_1',
      backupSha: 'deadbeef',
      agentName: 'Aria',
      primaryHost: 'box',
      primaryOffline: true,
    },
    failoverUser: 'ubuntu',
    failoverKey: '/keys/ec2.pem',
  };

  const primary = selectTarget({ ...base, primaryLanUp: false, primaryTsUp: true });
  assert.equal(primary?.mode, 'primary');
  assert.equal(primary?.host, 'box.tailnet.ts.net');

  const failover = selectTarget({ ...base, primaryLanUp: false, primaryTsUp: false });
  assert.equal(failover?.mode, 'failover');
  assert.equal(failover?.host, '198.51.100.10');
  assert.equal(failover?.user, 'ubuntu');

  const forced = selectTarget({ ...base, forceMode: 'failover', primaryLanUp: true, primaryTsUp: true });
  assert.equal(forced?.mode, 'failover');
});

test('wraps -H commands with sudo -iu hermes on failover EC2 and encodes noVNC URLs', () => {
  const target = { mode: 'failover', host: '198.51.100.10', user: 'ubuntu', key: '/keys/ec2.pem' };
  const interactive = buildSshArgs(target, { asHermes: true, forceTty: true });
  assert.ok(interactive.includes('-t'));
  assert.equal(interactive[interactive.length - 1], 'sudo -iu hermes');

  const oneshot = buildSshArgs(target, { asHermes: true, remoteArgs: ['whoami'] });
  assert.equal(oneshot[oneshot.length - 1], "sudo -iu hermes bash -lc 'whoami'");

  assert.equal(
    buildNovncUrl(6081, 'abc+123/='),
    'http://127.0.0.1:6081/vnc.html?autoconnect=1&reconnect=1&resize=remote&path=websockify&password=abc%2B123%2F%3D',
  );
  assert.deepEqual(parseKeyValueEnv('PSI_TOKEN="tok_1"\nPSI_SPACE=sp_1\n'), { PSI_TOKEN: 'tok_1', PSI_SPACE: 'sp_1' });
});
