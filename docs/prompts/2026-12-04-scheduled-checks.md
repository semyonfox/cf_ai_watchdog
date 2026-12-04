# Scheduled check outcomes

### 2026-12-04T09:51:00Z - implicit state machines: scheduled checks

**prompt (lead agent → claude):**

> Your brief is batch2-brief.md. Read it and follow it exactly. PROMPT=P1. REPO=semyonfox/cf_ai_watchdog, PATH=/home/semyon/code/owned/tools/cf_ai_watchdog. Note: no wrangler deploy. Other threads have PRs #21, #27 and #28 open, so don't touch them.

the brief (kept outside the repo, quoted here in part):

> Find every implicit state machine in the app. [...] For each one, give: its location (file:line), its states and transitions, which illegal states it can reach, with a concrete path to each, the bugs already seen there (git log, issues), how much risk it carries. Then pick the worst one, judged by real bug risk, and open a draft PR that makes it explicit. Use the repo's own idioms [...] Don't add a new library [...] Prove it by showing an illegal transition the old code allowed being rejected now.

**actions taken:**

- mapped the state machines in the worker and the client and picked the scheduled-check lifecycle in `scheduleSiteCheck` and `cancelScheduledTask`
- moved the request to trigger mapping and the schedule and cancel outcomes into `src/lib/schedule.ts` as typed unions, and awaited both SDK calls
- ran the old tool bodies against the real cron parser: a one-off date and a bad cron both reported "Monitoring scheduled" with no row written, and a made-up task ID reported "cancelled". the new code schedules the date and reports the other two as failures

### 2026-12-04T18:12:00Z - PR rebase

> Rebase PRs #29 and #21 onto origin/master in separate worktrees. Keep the newer master behaviour and each PR’s intent. Run the tests and typecheck, force-push with lease, and check CI and automated reviews. Address real findings. Do not merge. Recommend closing #21 if master already has its dependency bumps. Run P5 steps 1 to 4 only.
