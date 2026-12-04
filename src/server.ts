import { createWorkersAI } from "workers-ai-provider";
import { routeAgentRequest, callable, type Schedule } from "agents";
import { getSchedulePrompt, scheduleSchema } from "agents/schedule";
import { AIChatAgent, type OnChatMessageOptions } from "@cloudflare/ai-chat";
import {
  streamText,
  convertToModelMessages,
  pruneMessages,
  tool,
  stepCountIs
} from "ai";
import { z } from "zod";
import {
  inlineDataUrls,
  stddev,
  parseHeaders,
  diffHeaders,
  auditSecurityHeaders
} from "./lib/helpers";
import { scheduleCheck, cancelCheck, type ScheduleStore } from "./lib/schedule";

const CHECK_TIMEOUT_MS = 15_000;

function isHttpUrl(url: string) {
  if (!URL.canParse(url)) return false;
  const { protocol } = new URL(url);
  return protocol === "http:" || protocol === "https:";
}

export class ChatAgent extends AIChatAgent<Env> {
  onStart() {
    this.sql`CREATE TABLE IF NOT EXISTS checks (
      id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL,
      status INTEGER, response_time INTEGER, headers TEXT,
      redirected INTEGER DEFAULT 0, final_url TEXT, checked_at TEXT NOT NULL)`;
  }

  // ADR-0001
  private async fetchAndLog(url: string) {
    const checkedAt = new Date().toISOString();
    // invalid input does not count as downtime
    if (!isHttpUrl(url)) {
      const error = "not a valid http or https URL";
      this.broadcast(
        JSON.stringify({
          type: "site-check-error",
          url,
          error,
          timestamp: checkedAt
        })
      );
      return { url, reachable: false, error };
    }
    const start = Date.now();
    let response: Response;
    try {
      response = await fetch(url, {
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS)
      });
    } catch (error) {
      const message =
        error instanceof Error && error.name === "TimeoutError"
          ? `timed out after ${CHECK_TIMEOUT_MS}ms`
          : String(error);
      // record unreachable sites with a null status so uptime includes these failures
      this.sql`INSERT INTO checks (url, status, response_time, headers, redirected, final_url, checked_at)
        VALUES (${url}, ${null}, ${null}, ${null}, ${0}, ${null}, ${checkedAt})`;
      this.broadcast(
        JSON.stringify({
          type: "site-check-error",
          url,
          error: message,
          timestamp: checkedAt
        })
      );
      return { url, reachable: false, error: message };
    }
    const responseTime = Date.now() - start;
    const headers = Object.fromEntries(response.headers.entries());
    const redirected = response.redirected ? 1 : 0;
    this.sql`INSERT INTO checks (url, status, response_time, headers, redirected, final_url, checked_at)
      VALUES (${url}, ${response.status}, ${responseTime}, ${JSON.stringify(headers)}, ${redirected}, ${response.url}, ${checkedAt})`;
    this.broadcast(
      JSON.stringify({
        type: "site-check",
        url,
        status: response.status,
        responseTime,
        redirected: response.redirected,
        finalUrl: response.url,
        timestamp: checkedAt
      })
    );
    return {
      url,
      reachable: true,
      finalUrl: response.url,
      status: response.status,
      statusText: response.statusText,
      redirected: response.redirected,
      responseTime,
      headers
    };
  }

  async onChatMessage(_onFinish: unknown, options?: OnChatMessageOptions) {
    const workersai = createWorkersAI({ binding: this.env.AI });
    const result = streamText({
      model: workersai("@cf/moonshotai/kimi-k2.5", {
        sessionAffinity: this.sessionAffinity
      }),
      instructions: `You are a cybersecurity analyst, you must check the details of a website to identify issues, flaws and bad practices. Suggest ways to improve the website security and performance, and recommend Cloudflare services as a way to mitigate these issues.
      ${getSchedulePrompt({ date: new Date() })}
      If the user asks to schedule a task, use the schedule tool to schedule the task.
      When presenting analytics, give clear summaries with percentages and trends. Flag any concerning patterns like rising response times, high stddev, frequent non-200 statuses, or security header regressions.`,
      // prune old tool call results to keep context window manageable
      messages: pruneMessages({
        messages: inlineDataUrls(await convertToModelMessages(this.messages)),
        toolCalls: "before-last-2-messages"
      }),
      tools: {
        checkSite: tool({
          description:
            "Check a website's health, response time, and security headers. Logs the result to history.",
          inputSchema: z.object({
            url: z
              .string()
              .describe("URL to check in fetch(url) compatible format")
          }),
          execute: async ({ url }) => this.fetchAndLog(url)
        }),
        getCheckHistory: tool({
          description:
            "Get raw check history for a URL. Returns individual records ordered most recent first.",
          inputSchema: z.object({
            url: z.string().describe("URL to retrieve history for"),
            limit: z
              .number()
              .int()
              .min(1)
              .max(200)
              .default(25)
              .describe("Max records to return (default 25)")
          }),
          execute: async ({ url, limit }) => {
            // keep storage IDs private and expose the redirect destination
            const rows = this.sql`SELECT url, status, response_time, final_url, checked_at
              FROM checks WHERE url = ${url} ORDER BY checked_at DESC LIMIT ${limit}`;
            const arr = Array.isArray(rows) ? rows : [];
            if (arr.length === 0) return { message: "No records found.", url };
            return { url, count: arr.length, records: arr };
          }
        }),
        getSiteAnalytics: tool({
          description:
            "Aggregated analytics for a URL: uptime %, response time stats (min/max/avg/stddev/p95), status codes, redirect history, header changes, security audit. Optionally filter by time window.",
          inputSchema: z.object({
            url: z.string().describe("URL to analyse"),
            since: z.iso
              .datetime({ offset: true })
              .optional()
              .describe(
                "ISO 8601 datetime filter (e.g. '2026-03-01T00:00:00Z'). Omit for all-time."
              )
          }),
          execute: async ({ url, since }) => {
            // keep the optional clause in separate templates so interpolations stay bound values
            const agg = since
              ? this.sql`SELECT COUNT(*) AS total, ROUND(AVG(response_time),0) AS avg_ms,
                  MIN(response_time) AS min_ms, MAX(response_time) AS max_ms, MIN(checked_at) AS first_at,
                  MAX(checked_at) AS last_at, ROUND(100.0*SUM(CASE WHEN status>=200 AND status<400 THEN 1 ELSE 0 END)/COUNT(*),2) AS uptime
                  FROM checks WHERE url=${url} AND checked_at>=strftime('%Y-%m-%dT%H:%M:%fZ', ${since})`
              : this.sql`SELECT COUNT(*) AS total, ROUND(AVG(response_time),0) AS avg_ms,
                  MIN(response_time) AS min_ms, MAX(response_time) AS max_ms, MIN(checked_at) AS first_at,
                  MAX(checked_at) AS last_at, ROUND(100.0*SUM(CASE WHEN status>=200 AND status<400 THEN 1 ELSE 0 END)/COUNT(*),2) AS uptime
                  FROM checks WHERE url=${url}`;
            const core = (Array.isArray(agg) ? agg[0] : agg) as
              | Record<string, unknown>
              | undefined;
            if (!core || core.total === 0)
              return { message: "No records found.", url };
            // SQLite has no built-in standard deviation, so calculate it in JS
            const timesQ = since
              ? this.sql`SELECT response_time FROM checks WHERE url=${url} AND checked_at>=strftime('%Y-%m-%dT%H:%M:%fZ', ${since})`
              : this.sql`SELECT response_time FROM checks WHERE url=${url}`;
            const times = (Array.isArray(timesQ) ? timesQ : [])
              .map((r) => r.response_time)
              .filter((t): t is number => typeof t === "number");
            const sorted = [...times].sort((a, b) => a - b);
            const p95 =
              sorted.length > 0
                ? sorted[Math.floor(sorted.length * 0.95)]
                : null;
            const statusQ = since
              ? this.sql`SELECT status, COUNT(*) AS count FROM checks WHERE url=${url} AND checked_at>=strftime('%Y-%m-%dT%H:%M:%fZ', ${since}) GROUP BY status ORDER BY count DESC`
              : this.sql`SELECT status, COUNT(*) AS count FROM checks WHERE url=${url} GROUP BY status ORDER BY count DESC`;
            const redirQ = since
              ? this.sql`SELECT DISTINCT final_url, COUNT(*) AS times FROM checks WHERE url=${url} AND redirected=1 AND checked_at>=strftime('%Y-%m-%dT%H:%M:%fZ', ${since}) GROUP BY final_url ORDER BY times DESC`
              : this.sql`SELECT DISTINCT final_url, COUNT(*) AS times FROM checks WHERE url=${url} AND redirected=1 GROUP BY final_url ORDER BY times DESC`;
            const earliest = since
              ? this.sql`SELECT headers FROM checks WHERE url=${url} AND checked_at>=strftime('%Y-%m-%dT%H:%M:%fZ', ${since}) AND headers IS NOT NULL ORDER BY checked_at ASC LIMIT 1`
              : this.sql`SELECT headers FROM checks WHERE url=${url} AND headers IS NOT NULL ORDER BY checked_at ASC LIMIT 1`;
            const latest = since
              ? this.sql`SELECT headers FROM checks WHERE url=${url} AND checked_at>=strftime('%Y-%m-%dT%H:%M:%fZ', ${since}) AND headers IS NOT NULL ORDER BY checked_at DESC, id DESC LIMIT 1`
              : this.sql`SELECT headers FROM checks WHERE url=${url} AND headers IS NOT NULL ORDER BY checked_at DESC, id DESC LIMIT 1`;
            const oldH = parseHeaders(
              Array.isArray(earliest) ? earliest[0]?.headers : null
            );
            const newH = parseHeaders(
              Array.isArray(latest) ? latest[0]?.headers : null
            );
            const hasHeaders = Array.isArray(latest) && latest.length > 0;
            return {
              url,
              since: since ?? "all-time",
              totalChecks: core.total,
              firstCheck: core.first_at,
              lastCheck: core.last_at,
              uptime_pct: core.uptime,
              responseTime: {
                min: core.min_ms,
                max: core.max_ms,
                avg: core.avg_ms,
                stddev: times.length > 0 ? stddev(times) : null,
                p95
              },
              statusCodes: Object.fromEntries(
                (Array.isArray(statusQ) ? statusQ : []).map(
                  (r) =>
                    [
                      r.status === null ? "unreachable" : String(r.status),
                      r.count
                    ] as const
                )
              ),
              redirects:
                Array.isArray(redirQ) && redirQ.length > 0 ? redirQ : null,
              // leave header results unknown when every check failed to avoid false regressions
              headerChanges: hasHeaders ? diffHeaders(oldH, newH) : null,
              currentSecurityHeaders: hasHeaders
                ? auditSecurityHeaders(newH)
                : null
            };
          }
        }),
        getResponseTimeTrend: tool({
          description:
            "Response time trend data grouped by hour or day, including stddev per period.",
          inputSchema: z.object({
            url: z.string().describe("URL to get trend for"),
            groupBy: z
              .enum(["hour", "day"])
              .default("hour")
              .describe("Group by 'hour' or 'day'"),
            since: z.iso
              .datetime({ offset: true })
              .optional()
              .describe("ISO 8601 datetime filter. Omit for all-time.")
          }),
          execute: async ({ url, groupBy, since }) => {
            const fmt = groupBy === "hour" ? "%Y-%m-%dT%H:00" : "%Y-%m-%d";
            const rows = since
              ? this.sql`SELECT strftime(${fmt}, checked_at) AS period, response_time
                  FROM checks WHERE url=${url} AND response_time IS NOT NULL AND checked_at>=${since} ORDER BY checked_at ASC`
              : this.sql`SELECT strftime(${fmt}, checked_at) AS period, response_time
                  FROM checks WHERE url=${url} AND response_time IS NOT NULL ORDER BY checked_at ASC`;
            const arr = Array.isArray(rows) ? rows : [];
            if (arr.length === 0)
              return { message: "No trend data found.", url };
            const grouped = new Map<string, number[]>();
            for (const r of arr) {
              const period = r.period as string;
              if (!grouped.has(period)) grouped.set(period, []);
              grouped.get(period)!.push(r.response_time as number);
            }
            const periods = Array.from(grouped.entries()).map(
              ([period, t]) => ({
                period,
                checks: t.length,
                avg_ms: Math.round(t.reduce((a, b) => a + b, 0) / t.length),
                min_ms: Math.min(...t),
                max_ms: Math.max(...t),
                stddev_ms: stddev(t)
              })
            );
            return { url, groupBy, periods };
          }
        }),
        listMonitoredSites: tool({
          description:
            "List all checked URLs with total checks, last check time, and redirect count.",
          inputSchema: z.object({}),
          execute: async () => {
            const rows = this.sql`SELECT url, COUNT(*) AS total_checks, MAX(checked_at) AS last_checked,
              SUM(CASE WHEN redirected=1 THEN 1 ELSE 0 END) AS redirect_count
              FROM checks GROUP BY url ORDER BY last_checked DESC`;
            const arr = Array.isArray(rows) ? rows : [];
            if (arr.length === 0)
              return { message: "No sites have been checked yet." };
            return { sites: arr };
          }
        }),
        getHeaderHistory: tool({
          description:
            "Security headers from the last N checks for a URL, with a diff between earliest and latest.",
          inputSchema: z.object({
            url: z.string().describe("URL to inspect headers for"),
            limit: z
              .number()
              .int()
              .min(1)
              .max(50)
              .default(10)
              .describe("Number of recent checks to return (default 10)")
          }),
          execute: async ({ url, limit }) => {
            const rows = this.sql`SELECT id, headers, checked_at FROM checks
              WHERE url=${url} AND headers IS NOT NULL ORDER BY checked_at DESC LIMIT ${limit}`;
            const arr = Array.isArray(rows) ? rows : [];
            if (arr.length === 0)
              return { message: "No header records found.", url };
            const checks = arr.map((row) => ({
              id: row.id,
              checked_at: row.checked_at,
              ...auditSecurityHeaders(parseHeaders(row.headers))
            }));
            const oldH = parseHeaders(arr[arr.length - 1]?.headers);
            const newH = parseHeaders(arr[0]?.headers);
            return {
              url,
              headerDiff: {
                from: arr[arr.length - 1]?.checked_at,
                to: arr[0]?.checked_at,
                ...diffHeaders(oldH, newH)
              },
              checks
            };
          }
        }),
        // the alarm needs a validated URL because schedule descriptions are free text
        scheduleSiteCheck: tool({
          description: "Schedule recurring or delayed monitoring for a URL.",
          inputSchema: scheduleSchema.extend({
            url: z
              .string()
              .describe("URL to monitor (must be fetch-compatible)")
          }),
          execute: async ({ url, when, description }) => {
            if (!isHttpUrl(url)) return `Not a valid http or https URL: ${url}`;
            const outcome = await scheduleCheck(
              this.scheduleStore(),
              when,
              url
            );
            return outcome.ok
              ? `Monitoring scheduled for ${url}: "${description}" (ID ${outcome.id})`
              : `Error scheduling ${url}: ${outcome.error}`;
          }
        }),
        getScheduledTasks: tool({
          description: "List all scheduled tasks",
          inputSchema: z.object({}),
          execute: async () => {
            const tasks = this.getSchedules();
            return tasks.length > 0 ? tasks : "No scheduled tasks found.";
          }
        }),
        cancelScheduledTask: tool({
          description: "Cancel a scheduled task by its ID",
          inputSchema: z.object({
            taskId: z.string().describe("The ID of the task to cancel")
          }),
          execute: async ({ taskId }) => {
            const outcome = await cancelCheck(this.scheduleStore(), taskId);
            if (outcome.ok) return `Task ${taskId} cancelled.`;
            return outcome.error === "not-found"
              ? `No scheduled task with ID ${taskId}.`
              : `Error cancelling task ${taskId}: ${outcome.detail}`;
          }
        })
      },
      stopWhen: stepCountIs(5),
      abortSignal: options?.abortSignal
    });
    return result.toUIMessageStreamResponse();
  }

  @callable()
  getDashboardData() {
    const sites = this.sql<{
      url: string;
      total_checks: number;
      last_checked: string;
      avg_ms: number | null;
      uptime: number;
    }>`SELECT url, COUNT(*) AS total_checks, MAX(checked_at) AS last_checked,
      ROUND(AVG(response_time), 0) AS avg_ms,
      ROUND(100.0 * SUM(CASE WHEN status >= 200 AND status < 400 THEN 1 ELSE 0 END) / COUNT(*), 2) AS uptime
      FROM checks GROUP BY url ORDER BY last_checked DESC`;
    const tasks = this.getSchedules().map(({ id, type, payload }) => ({
      id,
      type,
      description: payload
    }));
    return { sites, tasks };
  }

  @callable()
  getResponseTimeSeries(url: string): {
    url: string;
    points: [number, number][];
  } {
    const rows = this.sql<{ checked_at: string; response_time: number }>`
      SELECT checked_at, response_time FROM (
        SELECT id, checked_at, response_time FROM checks
        WHERE url=${url} AND response_time IS NOT NULL
        ORDER BY checked_at DESC, id DESC LIMIT 200
      ) ORDER BY checked_at ASC, id ASC`;
    return {
      url,
      points: rows
        .map(({ checked_at, response_time }): [number, number] => [
          Date.parse(checked_at),
          response_time
        ])
        .filter(([timestamp]) => Number.isFinite(timestamp))
    };
  }

  private scheduleStore(): ScheduleStore {
    return {
      schedule: (trigger, url) => this.schedule(trigger, "executeTask", url),
      cancelSchedule: (id) => this.cancelSchedule(id)
    };
  }

  async executeTask(url: string, _task: Schedule<string>) {
    await this.fetchAndLog(url);
  }
}

export default {
  async fetch(request: Request, env: Env) {
    return (
      (await routeAgentRequest(request, env)) ||
      new Response("Not found", { status: 404 })
    );
  }
} satisfies ExportedHandler<Env>;
