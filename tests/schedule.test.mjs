import assert from "node:assert/strict";
import { test } from "node:test";
import { scheduleCheck, cancelCheck } from "../src/lib/schedule.ts";

// Agent.schedule() treats any string as cron and rejects one it can't parse
function store({ known = [] } = {}) {
  const calls = [];
  return {
    calls,
    async schedule(trigger, url) {
      if (typeof trigger === "string" && trigger.split(" ").length !== 5)
        throw new Error(`invalid cron ${trigger}`);
      calls.push({ trigger, url });
      return { id: `task-${calls.length}` };
    },
    async cancelSchedule(id) {
      return known.includes(id);
    }
  };
}

test("a one-off date is scheduled as a date, not parsed as cron", async () => {
  const s = store();
  const outcome = await scheduleCheck(
    s,
    { type: "scheduled", date: "2026-12-05T09:00:00Z" },
    "https://example.com"
  );
  assert.deepEqual(outcome, { ok: true, id: "task-1" });
  assert.ok(s.calls[0].trigger instanceof Date);
});

test("failed schedules are reported instead of claimed", async () => {
  for (const when of [
    { type: "no-schedule" },
    { type: "scheduled", date: "next tuesday-ish" },
    { type: "delayed", delayInSeconds: 0 },
    { type: "cron", cron: "every five minutes please" }
  ]) {
    const s = store();
    const outcome = await scheduleCheck(s, when, "https://example.com");
    assert.equal(outcome.ok, false, JSON.stringify(when));
    assert.equal(s.calls.length, 0);
  }
});

test("cancelling an unknown task is not reported as cancelled", async () => {
  const s = store({ known: ["abc"] });
  assert.deepEqual(await cancelCheck(s, "abc"), { ok: true });
  assert.deepEqual(await cancelCheck(s, "made-up"), {
    ok: false,
    error: "not-found"
  });
});
