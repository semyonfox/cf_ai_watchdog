# Site Watchdog

A conversational site health monitoring agent built on the Cloudflare Agents SDK.
Paste a URL into the chat, get back a security and performance breakdown, and
optionally schedule recurring checks. All running on Workers and Durable Objects.

Built for the Cloudflare Summer 2026 SWE Internship application.

---

## Why this exists

I wanted to build something that actually uses the parts of Cloudflare's stack
that interest me most (Durable Objects, Workers AI, and the Agents SDK) rather
than stitching together a generic CRUD app. Site monitoring felt like a natural
fit: it needs persistent state, scheduled work, and there's a real opportunity
for an LLM to explain what `Strict-Transport-Security: max-age=0` actually means
to someone who isn't reading RFCs for fun.

The agent fetches sites, logs response times and headers into the DO's built-in
SQLite, audits nine security headers, tracks changes over time, and explains
everything through the chat. The dashboard beside the chat (or behind a
Dashboard tab on narrow screens) shows response time charts and scheduled tasks. It's a single Durable Object doing coordination,
storage, and real-time sync. No external databases, no queues, no extra services.

## What it does

- **Live site checks**: fetches a URL, measures response time, captures all
  response headers, logs everything to SQLite, and returns a structured result
  for the LLM to interpret. A site that can't be reached within 15 seconds is
  logged as a failed check, so it counts against uptime
- **Security header auditing**: checks for HSTS, CSP, X-Frame-Options,
  Referrer-Policy, Permissions-Policy, and four others, flagging what's missing
  or misconfigured
- **History and analytics**: uptime percentage, response time stats (min, max,
  avg, p95, stddev), status code distribution, redirect tracking, header diffs
  between checks
- **Scheduled monitoring**: set up recurring checks via DO alarms, get
  broadcast notifications in the chat when they run
- **Dashboard**: response time charts, monitored sites list, scheduled tasks,
  all synced from the DO in real time

## Architecture

```
browser (React + Kumo)
    |
    |  WebSocket
    v
Cloudflare Worker
    |
    |  routeAgentRequest
    v
ChatAgent (Durable Object)
    |-- Workers AI (@cf/moonshotai/kimi-k2.5)
    |-- SQLite (checks table)
    |-- DO alarms (scheduled monitoring)
    |-- fetch() (site checks)
```

One Worker, one Durable Object class, no other Cloudflare services. The DO handles
chat state, tool execution, SQLite reads/writes, alarm scheduling, and WebSocket
broadcasts. The frontend connects over a single WebSocket and calls DO methods
directly via the Agents SDK's `callable` pattern.

## Stack

| Layer           | Tech                                                 |
| --------------- | ---------------------------------------------------- |
| Runtime         | Cloudflare Workers + Durable Objects                 |
| AI              | Workers AI via `workers-ai-provider` + Vercel AI SDK |
| Agent framework | `agents` (Cloudflare Agents SDK)                     |
| Frontend        | React 19, `@cloudflare/kumo`, Tailwind CSS v4        |
| Storage         | DO built-in SQLite                                   |
| Charts          | ECharts via Kumo's `TimeseriesChart`                 |
| Tooling         | Vite 8, TypeScript 7, oxlint, oxfmt                  |

## Setup

Prerequisites: Node.js 22.18+ and pnpm.

```bash
git clone https://github.com/semyonfox/cf_ai_watchdog.git
cd cf_ai_watchdog
pnpm install
```

### Local development

```bash
pnpm dev
```

This starts Vite + Wrangler in dev mode. The AI binding runs in remote mode,
so you'll need to be authenticated with Cloudflare (`npx wrangler login`).

Open `http://localhost:5173` in your browser.

### Deploy

```bash
pnpm run deploy
```

Builds the frontend with Vite and deploys the Worker via Wrangler.

### Other commands

```bash
pnpm run check    # format check + lint + typecheck
pnpm run types    # regenerate env.d.ts from wrangler config
pnpm run format   # auto-format with oxfmt
pnpm run lint     # lint with oxlint
pnpm test         # node tests: telemetry privacy, wrangler scope, file size
pnpm check:size   # every tracked file under 5,000 tokens
```

### File size limit

`pnpm install` points git at `.githooks/`, whose pre-commit hook blocks any
staged file over 5,000 tokens (bytes / 4). Lockfiles, generated files,
binaries and vendored code are skipped. CI runs the same check on every file.

`src/app.tsx` and `src/server.ts` were already over the limit, so
`.token-size-baseline.json` records their size. You can edit them as long as
they don't grow. The baseline may only shrink: CI fails if it gains a file or
a ceiling goes up. After shrinking a file, run
`node scripts/token-size.mjs --shrink` to lower its ceiling, and the entry
drops out once the file is under the limit.

### Anonymous statistics

Off by default and off in this repo. They only send anything when both
`VITE_ANONYMOUS_TELEMETRY_ENABLED=true` and `VITE_ANONYMOUS_TELEMETRY_ENDPOINT`
are set at build time. Once a deployer turns them on, visitors are counted
unless Do Not Track, Global Privacy Control or the in-app Privacy switch turns
them off. See [docs/privacy.md](docs/privacy.md) for exactly what would be sent.

## Project structure

```
src/
  server.ts              agent class, 9 tools, dashboard methods, alarm handler, system prompt
  client.tsx             React entry point
  app.tsx                chat UI, dashboard layout, status announcements
  lib/
    helpers.ts           stddev, header parsing, security audit, data URI handling
    telemetry.ts         anonymous stats wiring (off unless the deployer configures it)
    anonymousTelemetry.ts  the rate-limited, allowlisted stats client
  components/
    ChatInput.tsx        message input with image attachments and draft recovery
    DashboardPanel.tsx   charts, sites list, scheduled tasks, refresh and retry
    ResponseTimeChart.tsx  ECharts line chart with a text summary and sample table
    PrivacyControl.tsx   in-app switch for anonymous stats
    ThemeToggle.tsx      dark/light mode toggle
    ToolPartView.tsx     tool call status cards (running, done, failed, approval)
tests/
  anonymousTelemetry.test.mjs  privacy regressions for the stats client
  wranglerScope.test.mjs       keeps wrangler to the in-scope cloudflare services
docs/
  privacy.md             what anonymous stats would send
```

## Tools the agent has access to

| Tool                                        | What it does                                |
| ------------------------------------------- | ------------------------------------------- |
| `checkSite`                                 | Fetch + time + log to SQLite                |
| `getSiteAnalytics`                          | Aggregated stats, uptime %, security audit  |
| `getCheckHistory`                           | Raw check records for a URL                 |
| `getResponseTimeTrend`                      | Time-bucketed response time data            |
| `listMonitoredSites`                        | All checked URLs with counts                |
| `getHeaderHistory`                          | Security header changes over time           |
| `scheduleSiteCheck`                         | Create recurring/delayed check via DO alarm |
| `getScheduledTasks` / `cancelScheduledTask` | Manage scheduled work                       |

## License

MIT
