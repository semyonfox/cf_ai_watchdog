# ADR-0001 Record unreachable checks

An HTTP or HTTPS check that cannot connect or finish within the timeout still
counts towards uptime. Store the attempt with a null status, response time and
headers. Omitting it would make an unavailable site look healthy.

A malformed URL or a URL with an unsupported scheme is invalid input. It never
becomes a history row. Live and scheduled checks both use the same recording
path.

Uptime includes recorded failures. Timing and header queries only use checks
that produced the corresponding measurements. When no check produced headers,
the analytics leave the header diff and security audit unknown.
