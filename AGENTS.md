# AGENTS.md - cf_ai_watchdog

attribution: off

## what this is

a site health monitoring agent for the Cloudflare Summer 2026 SWE Internship application.
users paste a URL into a chat, the agent fetches it, analyses response headers for security
and performance issues, explains findings via an LLM, and monitors sites on a schedule.

## required components (all four must be present)

1. **LLM**: Workers AI with `@cf/moonshotai/kimi-k2.5` (Cloudflare starter default, swappable)
2. **Workflow/coordination**: Durable Object alarms via `this.schedule()` for recurring checks
3. **User input via chat**: React frontend with the `useAgentChat` hook
4. **Memory/state**: the DO's built-in SQLite `checks` table. the monitored sites list is
   derived from it, there is no separate watchlist in `this.state`

## cloudflare services in scope

Workers (with static assets for the frontend), Workers AI and Durable Objects with SQLite.
no KV, D1, R2, Vectorize, Workflows-as-a-service, or external APIs.

## file structure

```
src/
  server.ts       agent class, tools, callable dashboard methods, alarm handler, system prompt
  client.tsx      React entry point
  app.tsx         chat UI, narrow-screen chat/dashboard switch, status announcements
  lib/            helpers (stats, header audit), anonymous telemetry (off unless the deployer configures it)
  components/     chat input, dashboard panel, chart, tool cards, theme and privacy controls
tests/            node --test privacy regressions for the telemetry client
docs/privacy.md   what the optional anonymous stats send and when they stay off
```

## key patterns

- `agents` provides `routeAgentRequest`, `callable` and scheduling, `@cloudflare/ai-chat`
  provides `AIChatAgent` and the `useAgentChat` hook
- `workers-ai-provider` wraps Workers AI for the AI SDK's `streamText`
- `@cloudflare/kumo` is the UI component library, its `TimeseriesChart` draws the response-time chart
- SQLite is accessed via the `this.sql` tagged template, which can't add WHERE clauses
  dynamically, so each `since` filter has its own query
- checks that fail to connect are stored with a null status and null headers. uptime
  counts them as down, header and trend queries skip them
- the frontend calls `getDashboardData` and `getResponseTimeSeries` directly and listens
  for `site-check` / `site-check-error` broadcasts

## commands

```bash
pnpm dev          # local dev server (vite + wrangler), AI binding runs remote
pnpm run deploy   # build + deploy to cloudflare
pnpm run check    # format + lint + typecheck
pnpm run types    # regenerate env.d.ts
node --test tests/anonymousTelemetry.test.mjs
```

## prompt logging (CRITICAL)

every prompt sent to any LLM (user prompts, system prompts, agent prompts)
must be logged in PROMPTS.md with a timestamp. this is a hard requirement
from the application rules.

## scope restrictions

do NOT build: DNS lookups, SSL inspection, alerting, multi-region,
auth, subdomain enumeration, crawling, Workflows service, KV/D1/R2/Vectorize,
custom CSS beyond starter template, anything not in "what to build".
