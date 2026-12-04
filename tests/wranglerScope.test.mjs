import assert from "node:assert/strict";
import { test } from "node:test";
import { experimental_readRawConfig } from "wrangler";

// the internship brief limits this app to Workers, static assets, Workers AI
// and SQLite-backed Durable Objects. a new top-level key means a new binding
// or service, so it has to be a deliberate change to this list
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
