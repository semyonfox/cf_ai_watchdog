export function stddev(values: number[]): number {
  if (values.length === 0) return 0;
  const avg = values.reduce((a, b) => a + b, 0) / values.length;
  const variance =
    values.reduce((sum, v) => sum + (v - avg) ** 2, 0) / values.length;
  return Math.round(Math.sqrt(variance) * 100) / 100;
}

export function parseHeaders(raw: unknown): Record<string, string> {
  if (typeof raw === "object" && raw !== null)
    return raw as Record<string, string>;
  if (typeof raw !== "string") return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

export function diffHeaders(
  older: Record<string, string>,
  newer: Record<string, string>
) {
  const added: Record<string, string> = {};
  const removed: Record<string, string> = {};
  const changed: { header: string; from: string; to: string }[] = [];
  const allKeys = new Set([...Object.keys(older), ...Object.keys(newer)]);
  for (const key of allKeys) {
    const inOld = key in older;
    const inNew = key in newer;
    if (!inOld && inNew) added[key] = newer[key];
    else if (inOld && !inNew) removed[key] = older[key];
    else if (inOld && inNew && older[key] !== newer[key])
      changed.push({ header: key, from: older[key], to: newer[key] });
  }
  return { added, removed, changed };
}

export function auditSecurityHeaders(headers: Record<string, string>) {
  const present: Record<string, string> = {};
  const missing: string[] = [];
  function check(name: string) {
    if (headers[name]) present[name] = headers[name];
    else missing.push(name);
  }
  check("strict-transport-security");
  check("content-security-policy");
  check("x-content-type-options");
  check("x-frame-options");
  check("x-xss-protection");
  check("referrer-policy");
  check("permissions-policy");
  check("cross-origin-opener-policy");
  check("cross-origin-resource-policy");
  return { present, missing };
}
