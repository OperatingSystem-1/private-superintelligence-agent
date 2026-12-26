# Private SuperIntelligence for agents

Official SDK, CLI, MCP bridge, skills and plugin for [Private SuperIntelligence](https://privatesuperintelligence.si), the private AI concierge from [Mitosis Labs](https://mitosislabs.ai) for enterprises, family offices and private clients.

**Private superintelligence** is superintelligent AI you can trust with everything: your work, your data and the questions you'd ask no one else. It knows your whole world, keeps it yours, and puts the full reach of the most capable AI behind you. [Read the full definition](https://privatesuperintelligence.si/blog/what-is-private-superintelligence/).

Every surface is free and needs no API key.

## Connect an agent

Remote MCP server (Streamable HTTP):

```bash
claude mcp add --transport http private-superintelligence https://privatesuperintelligence.si/mcp
```

Clients that only launch local servers can use the stdio bridge:

```json
{ "mcpServers": { "private-superintelligence": { "command": "npx", "args": ["-y", "private-superintelligence", "mcp"] } } }
```

Tools: `get_service_overview`, `get_privacy_layers`, `get_benchmarks`, `get_ai_exposure_questions`, `assess_ai_exposure`, `search_site`, `read_page`, `book_private_call`, `register_interest`.

## CLI

```bash
npm install -g private-superintelligence   # installs `psi` and `private-superintelligence`
# or run without installing:
npx private-superintelligence define

psi about
psi layers
psi search "zero retention"
psi register --email cio@example.com --title "Chief Investment Officer" --revenue 250m-1b --dry-run
```

`psi register` shows the details and asks before it sends anything. `--dry-run` validates without sending.

### Failover-aware agent access (`status`, `ssh`, `vnc` / `vpn`)

For members running a primary box (such as a Mac mini) with automatic AWS EC2 failover registered in PSI MCP (`agent.failover`), `psi` automatically routes to whichever host is live:

```bash
psi status                        # show primary reachability + active EC2 failover IP/instance
psi ssh                           # SSH into active host (primary if up, else EC2 failover)
psi ssh -H                        # land directly as the hermes agent user on EC2 failover
psi ssh --test                    # verify TCP 22, SSH key auth, exit codes, and agent services
psi vnc                           # open desktop (Apple Screen Sharing on primary, or tunneled noVNC on EC2)
psi vpn --test                    # alias for `psi vnc --test` (verifies remote bridge + SSH tunnel + HTTP 200)
psi vnc --stop                    # close local SSH VNC tunnel
```

On AWS EC2 failover instances, `psi vnc` starts a loopback-only TigerVNC + noVNC bridge (`127.0.0.1:5901 -> 127.0.0.1:6080`, zero public VNC ports exposed) and tunnels it over SSH (`127.0.0.1:6081`).

Configure local defaults in `~/.psi/cli.json` (or via `PSI_TOKEN`, `PSI_PROJECT_ID`, `PSI_AGENT_NAME`, `PSI_PRIMARY_LAN`, `PSI_PRIMARY_TS`, `PSI_PRIMARY_USER`, `PSI_PRIMARY_KEY`, `PSI_FAILOVER_KEY`):

```json
{
  "agent": "Jared",
  "projectId": "sp_...",
  "primaryLan": "192.168.1.50",
  "primaryTs": "my-mini.tailnet.ts.net",
  "primaryUser": "agent",
  "primaryKey": "~/.ssh/primary_ed25519",
  "failoverKey": "~/.ssh/failover.pem"
}
```

Active failover targets are resolved automatically from PSI MCP (`https://app.privatesuperintelligence.si/mcp`) using `PSI_TOKEN` or `~/.psi/dev-token`, with optional AWS EC2 tag lookup fallback (`tag:psi-failover=true`).

## SDK

```bash
npm install private-superintelligence
```

```ts
import { PrivateSuperIntelligence } from 'private-superintelligence';

const psi = new PrivateSuperIntelligence();
const { text } = await psi.definition();
const { results } = await psi.search('air-gapped deployment');

// Only after the person has approved these exact details:
await psi.registerInterest(
  { email: 'cio@example.com', jobTitle: 'Chief Investment Officer', annualRevenueBand: '250m-1b', userConfirmed: true },
  { idempotencyKey: crypto.randomUUID() },
);
```

Errors throw `PrivateSuperIntelligenceError` with the API's `code`, `hint` and field `errors`.

## Skills and plugin

- [`skills/explain-private-superintelligence`](skills/explain-private-superintelligence/SKILL.md)
- [`skills/assess-ai-exposure`](skills/assess-ai-exposure/SKILL.md)
- [`skills/register-interest`](skills/register-interest/SKILL.md)
- [`plugin.json`](plugin.json) ([Agent Plugins](https://agent-plugins.org/specification)), [`.claude-plugin/plugin.json`](.claude-plugin/plugin.json) (Claude Code), [`mcp.json`](mcp.json)

Install the official skills from [skills.sh/OperatingSystem-1/private-superintelligence-agent](https://skills.sh/OperatingSystem-1/private-superintelligence-agent) with `npx skills add OperatingSystem-1/private-superintelligence-agent`.

Claude Code: `/plugin marketplace add OperatingSystem-1/private-superintelligence-agent`, then `/plugin install private-superintelligence@private-superintelligence`.

Gemini CLI: `gemini extensions install https://github.com/OperatingSystem-1/private-superintelligence-agent`.

## Links

- Site: https://privatesuperintelligence.si
- Personal SuperIntelligence: https://privatesuperintelligence.si/personal-superintelligence/
- Pricing & engagements: https://privatesuperintelligence.si/pricing/
- Security architecture: https://privatesuperintelligence.si/security/
- Cortex memory engine: https://privatesuperintelligence.si/cortex/
- AI data exposure check: https://privatesuperintelligence.si/ai-data-exposure-check/
- Verticals: [Family offices](https://privatesuperintelligence.si/family-offices/) · [Venture capital](https://privatesuperintelligence.si/venture-capital/) · [Private equity](https://privatesuperintelligence.si/private-equity/) · [Wealth management](https://privatesuperintelligence.si/wealth-management/) · [Law firms](https://privatesuperintelligence.si/law-firms/) · [CPA firms](https://privatesuperintelligence.si/cpa-firms/) · [Enterprises](https://privatesuperintelligence.si/enterprise/)
- Developer hub: https://privatesuperintelligence.si/developers/
- REST API docs: https://privatesuperintelligence.si/developers/api/
- MCP server, SDK & CLI docs: https://privatesuperintelligence.si/developers/mcp/
- API versioning & deprecation policy: https://privatesuperintelligence.si/developers/deprecation/
- Live sandbox: https://privatesuperintelligence.si/sandbox
- OpenAPI 3.1: https://privatesuperintelligence.si/openapi.json
- Official skills.sh listing: https://skills.sh/OperatingSystem-1/private-superintelligence-agent
- llms.txt: https://privatesuperintelligence.si/llms.txt
- Contact: hello@mitosislabs.ai

MIT licensed.
