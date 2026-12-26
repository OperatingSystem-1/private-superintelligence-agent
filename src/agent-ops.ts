// Failover-aware SSH, VNC/screen-sharing, and status operations for Private SuperIntelligence agents.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_MEMBER_MCP_URL = 'https://app.privatesuperintelligence.si/mcp?profile=core';
export const DEFAULT_VNC_LOCAL_PORT = 6081;
export const DEFAULT_VNC_REMOTE_PORT = 6080;

export interface AgentOpsConfig {
  mcpUrl: string;
  projectId: string;
  agent: string;
  region: string;
  primaryUser: string;
  primaryLan: string;
  primaryTs: string;
  primaryKey: string;
  failoverUser: string;
  failoverKey: string;
  vncLocalPort: number;
  token: string;
}

export interface AgentOpsArgs {
  cmd: string;
  rawCmd: string;
  agent: string | null;
  projectId: string | null;
  forceMode: 'primary' | 'failover' | null;
  forceNet: 'lan' | 'tailnet' | null;
  asHermes: boolean;
  test: boolean;
  status: boolean;
  urlOnly: boolean;
  stop: boolean;
  json: boolean;
  help: boolean;
  remoteArgs: string[];
}

export interface FailoverTarget {
  instanceId: string;
  publicIp: string;
  region: string;
  status: string;
  failoverId: string;
  backupSha: string;
  agentName: string;
  primaryHost: string;
  primaryOffline: boolean;
  keyName?: string;
}

export interface ResolvedTarget {
  mode: 'primary' | 'failover';
  route: string;
  host: string;
  user: string;
  key: string;
  reachable: boolean;
  failover: FailoverTarget | null;
}

export function expandHome(p: string): string {
  if (!p) return '';
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

export function parseKeyValueEnv(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of String(raw || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

export function loadAgentOpsConfig(): AgentOpsConfig {
  const home = os.homedir();
  const cfgPath = path.join(home, '.psi', 'cli.json');
  let fileCfg: Record<string, unknown> = {};
  try {
    if (fs.existsSync(cfgPath)) fileCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Record<string, unknown>;
  } catch {
    fileCfg = {};
  }

  let envFile: Record<string, string> = {};
  try {
    const envPath = path.join(home, '.psi', 'config.env');
    if (fs.existsSync(envPath)) envFile = parseKeyValueEnv(fs.readFileSync(envPath, 'utf8'));
  } catch {
    envFile = {};
  }

  let token = (process.env.PSI_TOKEN || process.env.PSI_MEMBER_TOKEN || process.env.PSI_DEV_TOKEN || '').trim();
  if (!token) {
    const devTokPath = path.join(home, '.psi', 'dev-token');
    try {
      if (fs.existsSync(devTokPath)) token = fs.readFileSync(devTokPath, 'utf8').trim();
    } catch {
      // ignore unreadable token file
    }
  }
  if (!token && envFile.PSI_TOKEN) token = envFile.PSI_TOKEN.trim();

  const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

  return {
    mcpUrl: process.env.PSI_MCP_URL || str(fileCfg.mcpUrl) || envFile.PSI_MCP_URL || DEFAULT_MEMBER_MCP_URL,
    projectId: process.env.PSI_PROJECT_ID || process.env.PSI_SPACE || str(fileCfg.projectId) || envFile.PSI_SPACE || '',
    agent: process.env.PSI_AGENT_NAME || str(fileCfg.agent) || envFile.PSI_AGENT_NAME || '',
    region: process.env.PSI_AWS_REGION || process.env.AWS_REGION || str(fileCfg.region) || 'us-east-2',
    primaryUser: process.env.PSI_PRIMARY_USER || str(fileCfg.primaryUser) || '',
    primaryLan: process.env.PSI_PRIMARY_LAN || str(fileCfg.primaryLan) || '',
    primaryTs: process.env.PSI_PRIMARY_TS || str(fileCfg.primaryTs) || '',
    primaryKey: expandHome(process.env.PSI_PRIMARY_KEY || str(fileCfg.primaryKey) || ''),
    failoverUser: process.env.PSI_FAILOVER_USER || str(fileCfg.failoverUser) || 'ubuntu',
    failoverKey: expandHome(process.env.PSI_FAILOVER_KEY || str(fileCfg.failoverKey) || ''),
    vncLocalPort: Number(process.env.PSI_VNC_LPORT || fileCfg.vncLocalPort || DEFAULT_VNC_LOCAL_PORT),
    token,
  };
}

export function isAgentOpsCommand(cmd: string | undefined): boolean {
  const c = (cmd || '').toLowerCase();
  return c === 'status' || c === 'ssh' || c === 'vnc' || c === 'vpn' || c === 'screen';
}

export function parseAgentOpsArgs(argv: string[]): AgentOpsArgs {
  const args = [...argv];
  const rawCmd = (args[0] && !args[0].startsWith('-')) ? args.shift()!.toLowerCase() : 'help';
  const cmd = rawCmd === 'vpn' || rawCmd === 'screen' ? 'vnc' : rawCmd;

  const opts: AgentOpsArgs = {
    cmd,
    rawCmd,
    agent: null,
    projectId: null,
    forceMode: null,
    forceNet: null,
    asHermes: false,
    test: false,
    status: false,
    urlOnly: false,
    stop: false,
    json: false,
    help: false,
    remoteArgs: [],
  };

  while (args.length > 0) {
    const a = args[0]!;
    if (a === '--') {
      args.shift();
      opts.remoteArgs.push(...args);
      break;
    }
    if (opts.cmd === 'ssh' && !a.startsWith('-')) {
      opts.remoteArgs.push(...args);
      break;
    }
    args.shift();
    switch (a) {
      case '-h':
      case '--help':
        opts.help = true;
        break;
      case '--agent':
        opts.agent = args.shift() || null;
        break;
      case '--project':
      case '--space':
        opts.projectId = args.shift() || null;
        break;
      case '--primary':
      case '--mini':
        opts.forceMode = 'primary';
        break;
      case '--failover':
      case '--ec2':
        opts.forceMode = 'failover';
        break;
      case '--lan':
        opts.forceNet = 'lan';
        break;
      case '--tailnet':
        opts.forceNet = 'tailnet';
        break;
      case '-H':
      case '--hermes':
        opts.asHermes = true;
        break;
      case '--test':
        opts.test = true;
        break;
      case '--status':
        opts.status = true;
        break;
      case '--url':
        opts.urlOnly = true;
        break;
      case '--stop':
        opts.stop = true;
        break;
      case '--json':
        opts.json = true;
        break;
      default:
        opts.remoteArgs.push(a);
        break;
    }
  }
  return opts;
}

export function extractFailoverTarget(mcpPayload: unknown, agentName?: string): FailoverTarget | null {
  if (!mcpPayload || typeof mcpPayload !== 'object') return null;
  const payload = mcpPayload as Record<string, unknown>;
  const want = String(agentName || '').toLowerCase();
  const evals = Array.isArray(payload.evaluations) ? (payload.evaluations as Record<string, unknown>[]) : [];
  const activeList = Array.isArray(payload.active_instances) ? (payload.active_instances as Record<string, unknown>[]) : [];

  const matchEval = evals.find((e) => !want || String(e?.agent_name || '').toLowerCase() === want) || evals[0];
  const inst = (
    (matchEval?.active_instance as Record<string, unknown> | undefined) ||
    activeList.find((i) => !want || String(i?.agent_name || '').toLowerCase() === want) ||
    activeList[0] ||
    null
  );

  if (!inst || typeof inst.public_ip !== 'string' || !inst.public_ip) return null;
  if (inst.status && !['online', 'provisioning', 'triggering'].includes(String(inst.status))) return null;

  return {
    instanceId: String(inst.instance_id || ''),
    publicIp: inst.public_ip,
    region: String(inst.aws_region || 'us-east-2'),
    status: String(inst.status || 'online'),
    failoverId: String(inst.failover_id || ''),
    backupSha: String(inst.backup_sha || ''),
    agentName: String(inst.agent_name || matchEval?.agent_name || agentName || 'agent'),
    primaryHost: String(matchEval?.primary_host || inst.primary_host || 'primary'),
    primaryOffline: Boolean(matchEval?.primary_offline),
  };
}

export function selectTarget(input: {
  forceMode: 'primary' | 'failover' | null;
  forceNet: 'lan' | 'tailnet' | null;
  primaryLanUp: boolean;
  primaryTsUp: boolean;
  primaryLan: string;
  primaryTs: string;
  primaryUser: string;
  primaryKey: string;
  failover: FailoverTarget | null;
  failoverUser: string;
  failoverKey: string;
}): ResolvedTarget | null {
  const {
    forceMode,
    forceNet,
    primaryLanUp,
    primaryTsUp,
    primaryLan,
    primaryTs,
    primaryUser,
    primaryKey,
    failover,
    failoverUser,
    failoverKey,
  } = input;

  const primaryAddr = forceNet === 'lan' ? primaryLan : forceNet === 'tailnet' ? primaryTs : primaryLanUp ? primaryLan : primaryTsUp ? primaryTs : '';
  const primaryRoute = forceNet || (primaryLanUp ? 'lan' : 'tailnet');

  if (forceMode === 'primary') {
    const host = primaryAddr || (forceNet === 'lan' ? primaryLan : primaryTs);
    if (!host) return null;
    return {
      mode: 'primary',
      route: primaryRoute,
      host,
      user: primaryUser || os.userInfo().username,
      key: primaryKey,
      reachable: forceNet === 'lan' ? primaryLanUp : forceNet === 'tailnet' ? primaryTsUp : primaryLanUp || primaryTsUp,
      failover: null,
    };
  }

  if (forceMode === 'failover') {
    if (!failover?.publicIp) return null;
    return {
      mode: 'failover',
      route: 'ec2-failover',
      host: failover.publicIp,
      user: failoverUser,
      key: failoverKey,
      reachable: true,
      failover,
    };
  }

  if ((primaryLanUp && primaryLan) || (primaryTsUp && primaryTs)) {
    return {
      mode: 'primary',
      route: primaryLanUp ? 'lan' : 'tailnet',
      host: primaryLanUp ? primaryLan : primaryTs,
      user: primaryUser || os.userInfo().username,
      key: primaryKey,
      reachable: true,
      failover: failover || null,
    };
  }

  if (failover?.publicIp) {
    return {
      mode: 'failover',
      route: 'ec2-failover',
      host: failover.publicIp,
      user: failoverUser,
      key: failoverKey,
      reachable: true,
      failover,
    };
  }

  return null;
}

export function shellQuote(s: string): string {
  return `'${String(s).replace(/'/g, "'\\''")}'`;
}

export function buildSshArgs(
  target: Pick<ResolvedTarget, 'mode' | 'host' | 'user' | 'key'>,
  opts: { asHermes?: boolean; remoteArgs?: string[]; batch?: boolean; extra?: string[]; forceTty?: boolean } = {},
): string[] {
  const { asHermes = false, remoteArgs = [], batch = false, extra = [], forceTty = false } = opts;
  const sshArgs = [
    '-o', 'ConnectTimeout=8',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ServerAliveInterval=30',
    '-o', 'ServerAliveCountMax=4',
  ];
  if (batch) sshArgs.push('-o', 'BatchMode=yes');
  if (target.key) sshArgs.push('-i', target.key);
  sshArgs.push(...extra);
  if (forceTty) sshArgs.push('-t');
  sshArgs.push(`${target.user}@${target.host}`);

  if (target.mode === 'failover' && asHermes) {
    if (remoteArgs.length === 0) {
      sshArgs.push('sudo -iu hermes');
    } else {
      const cmdStr = remoteArgs.length === 1 ? remoteArgs[0]! : remoteArgs.map(shellQuote).join(' ');
      sshArgs.push(`sudo -iu hermes bash -lc ${shellQuote(cmdStr)}`);
    }
  } else if (remoteArgs.length > 0) {
    sshArgs.push(...remoteArgs);
  }
  return sshArgs;
}

export function buildNovncUrl(localPort: number, password: string): string {
  const enc = encodeURIComponent(String(password || '').trim());
  return `http://127.0.0.1:${localPort}/vnc.html?autoconnect=1&reconnect=1&resize=remote&path=websockify&password=${enc}`;
}

function tcpProbe(host: string, port: number, timeoutMs = 2000): Promise<boolean> {
  if (!host) return Promise.resolve(false);
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
    sock.connect(port, host);
  });
}

function httpOk(urlStr: string, timeoutMs = 4000): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(urlStr, { timeout: timeoutMs }, (res) => {
      res.resume();
      resolve((res.statusCode ?? 500) >= 200 && (res.statusCode ?? 500) < 400);
    });
    req.once('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.once('error', () => resolve(false));
  });
}

async function queryFailoverFromMcp(cfg: AgentOpsConfig, projectId: string): Promise<unknown> {
  if (!cfg.token || !projectId) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10_000);
  try {
    const res = await fetch(cfg.mcpUrl, {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${cfg.token}`,
        'User-Agent': 'psi-cli/0.2.0',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'psi_query',
          arguments: { collection: 'agent.failover', project_id: projectId },
        },
      }),
    });
    if (!res.ok) return null;
    let raw = await res.text();
    if (raw.startsWith('event:')) {
      for (const line of raw.split(/\r?\n/)) {
        if (line.startsWith('data:')) {
          raw = line.slice(5).trim();
          break;
        }
      }
    }
    const parsed = JSON.parse(raw) as { result?: { structuredContent?: unknown } };
    return parsed?.result?.structuredContent ?? null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function queryFailoverFromAws(agentName: string, region: string): FailoverTarget | null {
  const filters = ['Name=tag:psi-failover,Values=true', 'Name=instance-state-name,Values=running'];
  if (agentName) filters.push(`Name=tag:psi-agent,Values=${agentName}`);
  const res = spawnSync(
    'aws',
    [
      'ec2', 'describe-instances',
      '--region', region,
      '--filters', ...filters,
      '--query', 'Reservations[0].Instances[0].{InstanceId:InstanceId,PublicIpAddress:PublicIpAddress,KeyName:KeyName}',
      '--output', 'json',
    ],
    { encoding: 'utf8', timeout: 8000 },
  );
  if (res.status !== 0 || !res.stdout) return null;
  try {
    const inst = JSON.parse(res.stdout.trim()) as { InstanceId?: string; PublicIpAddress?: string; KeyName?: string } | null;
    if (!inst || !inst.PublicIpAddress) return null;
    return {
      instanceId: String(inst.InstanceId || ''),
      publicIp: String(inst.PublicIpAddress),
      keyName: String(inst.KeyName || ''),
      region,
      status: 'online',
      failoverId: '',
      backupSha: '',
      agentName: agentName || 'agent',
      primaryHost: 'primary',
      primaryOffline: true,
    };
  } catch {
    return null;
  }
}

function resolveFailoverKey(cfg: AgentOpsConfig, keyName?: string): string {
  if (keyName) {
    const candidate = path.join(os.homedir(), '.ssh', `${keyName}.pem`);
    if (fs.existsSync(candidate)) return candidate;
  }
  return cfg.failoverKey;
}

async function resolveContext(opts: AgentOpsArgs, cfg: AgentOpsConfig) {
  const agent = opts.agent || cfg.agent;
  const projectId = opts.projectId || cfg.projectId;
  const port = opts.cmd === 'vnc' ? 5900 : 22;

  const [primaryLanUp, primaryTsUp, mcpPayload] = await Promise.all([
    tcpProbe(cfg.primaryLan, port, 1500),
    tcpProbe(cfg.primaryTs, port, 2500),
    queryFailoverFromMcp(cfg, projectId),
  ]);

  let failover = extractFailoverTarget(mcpPayload, agent);
  let discoverySource = failover ? 'psi-mcp' : 'none';
  if (!failover && (opts.forceMode === 'failover' || (!primaryLanUp && !primaryTsUp))) {
    const awsFallback = queryFailoverFromAws(agent, cfg.region);
    if (awsFallback) {
      failover = awsFallback;
      discoverySource = 'aws-ec2';
    }
  }

  const failoverKey = resolveFailoverKey(cfg, failover?.keyName);
  const target = selectTarget({
    forceMode: opts.forceMode,
    forceNet: opts.forceNet,
    primaryLanUp,
    primaryTsUp,
    primaryLan: cfg.primaryLan,
    primaryTs: cfg.primaryTs,
    primaryUser: cfg.primaryUser,
    primaryKey: cfg.primaryKey,
    failover,
    failoverUser: cfg.failoverUser,
    failoverKey,
  });

  return { agent: agent || failover?.agentName || 'agent', projectId, primaryLanUp, primaryTsUp, failover, discoverySource, target };
}

function sshCapture(target: ResolvedTarget, cmd: string, opts: { asHermes?: boolean; timeout?: number } = {}) {
  const args = buildSshArgs(target, { asHermes: opts.asHermes, remoteArgs: [cmd], batch: true });
  return spawnSync('ssh', args, { encoding: 'utf8', timeout: opts.timeout ?? 15000 });
}

function openBrowserOrApp(urlStr: string): void {
  if (process.platform === 'darwin') {
    if (urlStr.startsWith('vnc://')) {
      const app = '/System/Library/CoreServices/Applications/Screen Sharing.app';
      const args = fs.existsSync(app) ? ['-a', app, urlStr] : ['-a', 'Screen Sharing', urlStr];
      spawnSync('open', args, { stdio: 'ignore' });
      return;
    }
    const chromeApp = '/Applications/Google Chrome.app';
    if (fs.existsSync(chromeApp)) {
      const prof = path.join(os.homedir(), '.psi', 'vnc-chrome-profile');
      fs.mkdirSync(prof, { recursive: true, mode: 0o700 });
      spawnSync('open', ['-na', 'Google Chrome', '--args', `--user-data-dir=${prof}`, `--app=${urlStr}`, '--no-first-run', '--no-default-browser-check'], { stdio: 'ignore' });
      return;
    }
    spawnSync('open', [urlStr], { stdio: 'ignore' });
    return;
  }
  spawnSync('xdg-open', [urlStr], { stdio: 'ignore' });
}

function killLocalTunnel(localPort: number): void {
  spawnSync('pkill', ['-f', `ssh.*-L ${localPort}:127\\.0\\.0\\.1:${DEFAULT_VNC_REMOTE_PORT}`], { stdio: 'ignore' });
}

async function ensureLocalTunnel(target: ResolvedTarget, localPort: number): Promise<boolean> {
  if (await tcpProbe('127.0.0.1', localPort, 400)) return true;
  const args = buildSshArgs(target, {
    batch: true,
    extra: ['-f', '-N', '-o', 'ExitOnForwardFailure=yes', '-L', `${localPort}:127.0.0.1:${DEFAULT_VNC_REMOTE_PORT}`],
  });
  const r = spawnSync('ssh', args, { encoding: 'utf8', timeout: 15000 });
  if (r.status !== 0) return false;
  for (let i = 0; i < 15; i++) {
    if (await tcpProbe('127.0.0.1', localPort, 400)) return true;
    await new Promise((res) => setTimeout(res, 250));
  }
  return false;
}

const OPS_HELP = `Failover-aware agent commands

Usage:
  psi status [--agent <name>] [--project <id>] [--json]
  psi ssh    [--agent <name>] [--primary|--failover] [--lan|--tailnet] [-H|--hermes] [--test|--status] [cmd...]
  psi vnc    [--agent <name>] [--primary|--failover] [--lan|--tailnet] [--test|--status|--url|--stop]
  psi vpn    (alias for psi vnc)
  psi screen (alias for psi vnc)

Configuration (~/.psi/cli.json or environment variables):
  PSI_TOKEN / ~/.psi/dev-token   Member bearer token for PSI MCP failover discovery
  PSI_PROJECT_ID / projectId     PSI Space/Project ID
  PSI_AGENT_NAME / agent         Agent name (optional if one agent per Space)
  PSI_PRIMARY_LAN / primaryLan   Optional primary LAN IP
  PSI_PRIMARY_TS / primaryTs     Optional primary Tailscale host
  PSI_PRIMARY_USER / primaryUser Primary SSH/Screen Sharing user
  PSI_PRIMARY_KEY / primaryKey   Path to primary SSH private key
  PSI_FAILOVER_KEY / failoverKey Path to AWS EC2 failover SSH key (.pem)

Docs: https://privatesuperintelligence.si/developers/mcp/`;

export async function runAgentOpsCommand(argv: string[]): Promise<number> {
  const opts = parseAgentOpsArgs(argv);
  if (opts.help) {
    console.log(OPS_HELP);
    return 0;
  }

  const cfg = loadAgentOpsConfig();

  if (opts.cmd === 'status') {
    const ctx = await resolveContext(opts, cfg);
    const summary = {
      agent: ctx.agent,
      project_id: ctx.projectId || null,
      active_mode: ctx.target?.mode || 'offline',
      active_route: ctx.target?.route || 'none',
      active_host: ctx.target?.host || null,
      active_user: ctx.target?.user || null,
      primary: {
        lan: cfg.primaryLan || null,
        lan_reachable: ctx.primaryLanUp,
        tailnet: cfg.primaryTs || null,
        tailnet_reachable: ctx.primaryTsUp,
      },
      failover: ctx.failover
        ? {
            source: ctx.discoverySource,
            instance_id: ctx.failover.instanceId,
            public_ip: ctx.failover.publicIp,
            region: ctx.failover.region,
            status: ctx.failover.status,
            backup_sha: ctx.failover.backupSha || null,
          }
        : null,
    };

    if (opts.json) {
      console.log(JSON.stringify(summary, null, 2));
      return ctx.target ? 0 : 1;
    }

    console.log(`Agent:     ${summary.agent}${summary.project_id ? ` (${summary.project_id})` : ''}`);
    console.log(`Primary:   LAN ${cfg.primaryLan || 'unset'} (${ctx.primaryLanUp ? 'up' : 'down'}) | Tailnet ${cfg.primaryTs || 'unset'} (${ctx.primaryTsUp ? 'up' : 'down'})`);
    if (ctx.failover) {
      console.log(`Failover:  ${ctx.failover.status} (${ctx.failover.instanceId} @ ${ctx.failover.publicIp}, ${ctx.failover.region}, via ${ctx.discoverySource})`);
    } else {
      console.log('Failover:  none active');
    }
    if (ctx.target) {
      console.log(`Selected:  ${ctx.target.mode} -> ${ctx.target.user}@${ctx.target.host} (${ctx.target.route})`);
      return 0;
    }
    console.error('Selected:  NO REACHABLE TARGET (configure ~/.psi/cli.json or PSI_TOKEN + PSI_PROJECT_ID)');
    return 1;
  }

  if (opts.cmd === 'ssh') {
    const ctx = await resolveContext(opts, cfg);
    const target = ctx.target;
    if (!target) {
      console.error(`psi ssh: no reachable host for ${ctx.agent} (primary offline and no active failover EC2 found)`);
      return 1;
    }

    if (opts.status) {
      const auth = sshCapture(target, 'echo AUTH_OK; whoami; hostname', { asHermes: opts.asHermes });
      const ok = auth.status === 0 && auth.stdout.includes('AUTH_OK');
      console.log(`target:   ${target.mode} (${target.route})`);
      console.log(`host:     ${target.user}@${target.host}${opts.asHermes && target.mode === 'failover' ? ' -> hermes' : ''}`);
      if (target.failover) console.log(`instance: ${target.failover.instanceId} (${target.failover.region})`);
      console.log(`auth:     ${ok ? `ok (${auth.stdout.split(/\r?\n/).slice(1, 3).filter(Boolean).join('@')})` : 'FAILED'}`);
      return ok ? 0 : 1;
    }

    if (opts.test) {
      let fail = 0;
      const tcpOk = await tcpProbe(target.host, 22, 4000);
      console.log(`${tcpOk ? 'PASS' : 'FAIL'} | tcp 22 | ${target.host} (${target.mode}/${target.route})`);
      if (!tcpOk) fail++;

      const auth = sshCapture(target, 'echo AUTH_OK; id -un; hostname', { asHermes: opts.asHermes });
      const authOk = auth.status === 0 && auth.stdout.includes('AUTH_OK');
      console.log(`${authOk ? 'PASS' : 'FAIL'} | ssh auth | ${authOk ? auth.stdout.trim().replace(/\n+/g, ' ') : (auth.stderr || 'failed').trim()}`);
      if (!authOk) fail++;

      const rc = sshCapture(target, 'exit 7', { asHermes: opts.asHermes });
      const rcOk = rc.status === 7;
      console.log(`${rcOk ? 'PASS' : 'FAIL'} | exit code round-trip | got=${rc.status} expected=7`);
      if (!rcOk) fail++;

      if (target.mode === 'failover') {
        const svc = sshCapture(target, 'systemctl is-active psi-agent hermes-gateway 2>&1 || true');
        const lines = (svc.stdout || '').trim().split(/\r?\n/);
        const svcOk = lines[0] === 'active';
        console.log(`${svcOk ? 'PASS' : 'FAIL'} | failover services | psi-agent=${lines[0] || 'unknown'} hermes-gateway=${lines[1] || 'unknown'}`);
        if (!svcOk) fail++;
      }
      return fail === 0 ? 0 : 1;
    }

    const interactive = opts.remoteArgs.length === 0;
    if (interactive) {
      const label = target.mode === 'failover'
        ? `${target.user}@${target.host} (EC2 failover ${target.failover?.instanceId || ''}${opts.asHermes ? ', as hermes' : ''})`
        : `${target.user}@${target.host} (${target.route})`;
      console.error(`-> ${label}`);
    }
    const sshArgs = buildSshArgs(target, { asHermes: opts.asHermes, remoteArgs: opts.remoteArgs, forceTty: interactive });
    const child = spawn('ssh', sshArgs, { stdio: 'inherit' });
    return await new Promise<number>((resolve) => child.on('exit', (code) => resolve(code ?? 1)));
  }

  // vnc / vpn / screen
  const localPort = cfg.vncLocalPort;
  if (opts.stop) {
    killLocalTunnel(localPort);
    console.log(`Stopped local VNC tunnel on 127.0.0.1:${localPort}`);
    return 0;
  }

  const ctx = await resolveContext(opts, cfg);
  const target = ctx.target;
  if (!target) {
    console.error(`psi vnc: no reachable host for ${ctx.agent} (primary offline and no active failover EC2 found)`);
    return 1;
  }

  if (target.mode === 'primary') {
    const vncUrl = `vnc://${target.user}@${target.host}`;
    if (opts.status || opts.test) {
      const p5900 = await tcpProbe(target.host, 5900, 2500);
      console.log(`${p5900 ? 'PASS' : 'FAIL'} | primary screen sharing | ${vncUrl} (${target.route})`);
      return p5900 ? 0 : 1;
    }
    if (opts.urlOnly) {
      console.log(vncUrl);
      return 0;
    }
    openBrowserOrApp(vncUrl);
    console.log(`Opening Apple Screen Sharing -> ${vncUrl}`);
    return 0;
  }

  if (opts.status) {
    const br = sshCapture(target, 'sudo /usr/local/bin/psi-vnc-bridge status 2>&1');
    const tun = await tcpProbe('127.0.0.1', localPort, 400);
    const page = tun ? await httpOk(`http://127.0.0.1:${localPort}/vnc.html`) : false;
    console.log(`target:  ec2-failover (${target.failover?.instanceId || ''} @ ${target.host})`);
    console.log((br.stdout || 'bridge:  unreachable').trim());
    console.log(`tunnel:  ${tun ? `up (127.0.0.1:${localPort} -> 127.0.0.1:${DEFAULT_VNC_REMOTE_PORT})` : 'down'}`);
    console.log(`page:    ${page ? 'reachable' : 'not reachable'}`);
    return br.status === 0 ? 0 : 1;
  }

  const startRes = sshCapture(target, 'sudo /usr/local/bin/psi-vnc-bridge start && sudo /usr/local/bin/psi-vnc-bridge pass', { timeout: 30_000 });
  if (startRes.status !== 0) {
    console.error(`psi vnc: failed to start remote VNC bridge on ${target.host}: ${(startRes.stderr || startRes.stdout || '').trim()}`);
    return 1;
  }
  const lines = startRes.stdout.trim().split(/\r?\n/).filter(Boolean);
  const pass = lines[lines.length - 1] || '';
  if (!pass) {
    console.error('psi vnc: empty VNC password from remote bridge');
    return 1;
  }

  const tunOk = await ensureLocalTunnel(target, localPort);
  if (!tunOk) {
    console.error(`psi vnc: failed to open SSH tunnel 127.0.0.1:${localPort} -> ${target.host}:127.0.0.1:${DEFAULT_VNC_REMOTE_PORT}`);
    return 1;
  }

  let pageUp = false;
  for (let i = 0; i < 12; i++) {
    if (await httpOk(`http://127.0.0.1:${localPort}/vnc.html`)) {
      pageUp = true;
      break;
    }
    await new Promise((res) => setTimeout(res, 250));
  }
  if (!pageUp) {
    console.error(`psi vnc: tunnel is up on 127.0.0.1:${localPort} but noVNC page did not respond`);
    return 1;
  }

  const url = buildNovncUrl(localPort, pass);
  if (opts.test) {
    console.log(`PASS | failover bridge | ${target.failover?.instanceId || ''} @ ${target.host} (127.0.0.1:5901 -> 127.0.0.1:${DEFAULT_VNC_REMOTE_PORT})`);
    console.log(`PASS | ssh tunnel | 127.0.0.1:${localPort} -> ${target.host}:127.0.0.1:${DEFAULT_VNC_REMOTE_PORT}`);
    console.log(`PASS | novnc http | http://127.0.0.1:${localPort}/vnc.html (HTTP 200)`);
    return 0;
  }
  if (opts.urlOnly) {
    console.log(url);
    return 0;
  }

  openBrowserOrApp(url);
  console.log(`Opening ${ctx.agent} EC2 failover desktop (noVNC over SSH tunnel on 127.0.0.1:${localPort}).`);
  console.log('When done: psi vnc --stop');
  return 0;
}
