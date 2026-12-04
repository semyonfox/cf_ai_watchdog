import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  isNotNull,
  max,
  min,
  sql
} from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import {
  auditSecurityHeaders,
  diffHeaders,
  parseHeaders,
  stddev
} from "./helpers";

const checks = sqliteTable("checks", {
  id: integer().primaryKey({ autoIncrement: true }),
  url: text().notNull(),
  status: integer(),
  responseTime: integer("response_time"),
  headers: text(),
  redirected: integer().default(0),
  finalUrl: text("final_url"),
  checkedAt: text("checked_at").notNull()
});

export function getSiteAnalytics(
  storage: DurableObjectStorage,
  { url, since }: { url: string; since?: string }
) {
  const db = drizzle(storage);
  const scope = and(
    eq(checks.url, url),
    since
      ? gte(checks.checkedAt, sql`strftime('%Y-%m-%dT%H:%M:%fZ', ${since})`)
      : undefined
  );
  const core = db
    .select({
      total: count(),
      avg_ms: sql<number | null>`round(avg(${checks.responseTime}), 0)`,
      min_ms: min(checks.responseTime),
      max_ms: max(checks.responseTime),
      first_at: min(checks.checkedAt),
      last_at: max(checks.checkedAt),
      uptime: sql<
        number | null
      >`round(100.0 * sum(case when ${checks.status} >= 200 and ${checks.status} < 400 then 1 else 0 end) / count(*), 2)`
    })
    .from(checks)
    .where(scope)
    .get();
  if (!core || core.total === 0) return { message: "No records found.", url };

  // SQLite has no built-in standard deviation, so calculate it in JS
  const times = db
    .select({ responseTime: checks.responseTime })
    .from(checks)
    .where(scope)
    .all()
    .map(({ responseTime }) => responseTime)
    .filter((time): time is number => typeof time === "number");
  const sorted = [...times].sort((a, b) => a - b);
  const p95 =
    sorted.length > 0 ? sorted[Math.floor(sorted.length * 0.95)] : null;

  const statusCount = count();
  const statuses = db
    .select({ status: checks.status, count: statusCount })
    .from(checks)
    .where(scope)
    .groupBy(checks.status)
    .orderBy(desc(statusCount))
    .all();

  const redirectCount = count();
  const redirects = db
    .select({ final_url: checks.finalUrl, times: redirectCount })
    .from(checks)
    .where(and(scope, eq(checks.redirected, 1)))
    .groupBy(checks.finalUrl)
    .orderBy(desc(redirectCount))
    .all();

  const headerScope = and(scope, isNotNull(checks.headers));
  const earliest = db
    .select({ headers: checks.headers })
    .from(checks)
    .where(headerScope)
    .orderBy(asc(checks.checkedAt))
    .limit(1)
    .get();
  const latest = db
    .select({ headers: checks.headers })
    .from(checks)
    .where(headerScope)
    .orderBy(desc(checks.checkedAt), desc(checks.id))
    .limit(1)
    .get();
  const oldHeaders = parseHeaders(earliest?.headers);
  const newHeaders = parseHeaders(latest?.headers);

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
      statuses.map(({ status, count }) => [
        status === null ? "unreachable" : String(status),
        count
      ])
    ),
    redirects: redirects.length > 0 ? redirects : null,
    // leave header results unknown when every check failed to avoid false regressions
    headerChanges: latest ? diffHeaders(oldHeaders, newHeaders) : null,
    currentSecurityHeaders: latest ? auditSecurityHeaders(newHeaders) : null
  };
}
