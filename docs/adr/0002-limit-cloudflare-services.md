# ADR-0002 Limit Cloudflare services

The internship submission uses one Worker with static assets, Workers AI and
one SQLite-backed Durable Object. The Durable Object holds the monitoring data
and schedules. The Worker serves the app and routes agent requests.

The Wrangler scope test checks which top-level settings can appear and requires
the Workers AI binding and the SQLite-backed class. Adding a binding or service
means revisiting the submission scope and updating the test deliberately.
