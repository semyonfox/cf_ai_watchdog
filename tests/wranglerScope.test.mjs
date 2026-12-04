import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { experimental_readRawConfig } from "wrangler";

// ADR-0002
// verify that any new binding or service fits the submission scope before allowing its key
const allowedKeys = new Set([
  "$schema",
  "name",
  "main",
  "compatibility_date",
  "compatibility_flags",
  "ai",
  "assets",
  "durable_objects",
  "migrations"
]);

const { rawConfig } = experimental_readRawConfig({ config: "wrangler.jsonc" });

test("wrangler config only uses the in-scope cloudflare services", () => {
  const extra = Object.keys(rawConfig).filter((key) => !allowedKeys.has(key));
  assert.deepEqual(extra, [], `out-of-scope wrangler keys: ${extra}`);
});

test("workers ai and a sqlite durable object stay bound", () => {
  assert.ok(rawConfig.ai?.binding, "workers ai binding is missing");
  const classes = rawConfig.durable_objects?.bindings?.map((b) => b.class_name);
  assert.ok(
    classes?.includes("ChatAgent"),
    "ChatAgent durable object is missing"
  );
  const sqlite = rawConfig.migrations?.flatMap(
    (m) => m.new_sqlite_classes ?? []
  );
  assert.ok(sqlite?.includes("ChatAgent"), "ChatAgent must be a sqlite class");
});

test("site analytics includes the same checks for equivalent cutoffs", (t) => {
  const server = readFileSync(
    new URL("../src/server.ts", import.meta.url),
    "utf8"
  );
  const aggregate = server.match(
    /const agg = since\s*\? this\.sql`([^`]+)`/
  )?.[1];
  assert.ok(aggregate, "date-filtered analytics query missing");

  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(
    "CREATE TABLE checks (url TEXT, status INTEGER, response_time INTEGER, checked_at TEXT)"
  );
  const insert = db.prepare("INSERT INTO checks VALUES (?, 200, 50, ?)");
  const url = "https://example.test";
  for (const timestamp of [
    "2026-12-04T11:00:00.000Z",
    "2026-12-04T11:30:00.000Z",
    "2026-12-04T11:45:00.000Z",
    "2026-12-04T12:15:00.000Z"
  ]) {
    insert.run(url, timestamp);
  }
  insert.run("https://other.test", "2026-12-04T11:45:00.000Z");

  const query = db.prepare(aggregate.replaceAll(/\$\{(?:url|since)\}/g, "?"));
  const cutoffs = [
    "2026-12-04T11:30:00.000Z",
    "2026-12-04T12:30:00+01:00",
    "2026-12-04T11:30:00Z"
  ];
  assert.deepEqual(
    cutoffs.map((since) => query.get(url, since).total),
    [3, 3, 3]
  );
});
