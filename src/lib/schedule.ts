import type { z } from "zod";
import type { scheduleSchema } from "agents/schedule";

export type ScheduleRequest = z.infer<typeof scheduleSchema>["when"];

// Agent.schedule() picks the trigger from the js type of its first argument:
// Date is one-off, number is a delay in seconds, string is a cron expression
export type ScheduleTrigger = Date | number | string;

export type ScheduleOutcome =
  | { ok: true; id: string }
  | { ok: false; error: string };
export type CancelOutcome =
  | { ok: true }
  | { ok: false; error: "not-found" }
  | { ok: false; error: "failed"; detail: string };

export interface ScheduleStore {
  schedule: (trigger: ScheduleTrigger, url: string) => Promise<{ id: string }>;
  cancelSchedule: (id: string) => Promise<boolean>;
}

export function scheduleTrigger(
  when: ScheduleRequest
): { ok: true; trigger: ScheduleTrigger } | { ok: false; error: string } {
  switch (when.type) {
    case "no-schedule":
      return { ok: false, error: "no schedule was given" };
    case "scheduled": {
      const at = new Date(when.date);
      if (!Number.isFinite(at.getTime()))
        return { ok: false, error: `not a valid date: ${when.date}` };
      return { ok: true, trigger: at };
    }
    case "delayed":
      if (!Number.isFinite(when.delayInSeconds) || when.delayInSeconds <= 0)
        return {
          ok: false,
          error: `delay must be a positive number of seconds, got ${when.delayInSeconds}`
        };
      return { ok: true, trigger: when.delayInSeconds };
    case "cron":
      if (!when.cron.trim())
        return { ok: false, error: "cron expression is empty" };
      return { ok: true, trigger: when.cron };
    default: {
      const unhandled: never = when;
      return {
        ok: false,
        error: `unknown schedule ${JSON.stringify(unhandled)}`
      };
    }
  }
}

export async function scheduleCheck(
  store: ScheduleStore,
  when: ScheduleRequest,
  url: string
): Promise<ScheduleOutcome> {
  const parsed = scheduleTrigger(when);
  if (!parsed.ok) return parsed;
  try {
    const { id } = await store.schedule(parsed.trigger, url);
    return { ok: true, id };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
}

export async function cancelCheck(
  store: ScheduleStore,
  id: string
): Promise<CancelOutcome> {
  try {
    return (await store.cancelSchedule(id))
      ? { ok: true }
      : { ok: false, error: "not-found" };
  } catch (error) {
    return { ok: false, error: "failed", detail: String(error) };
  }
}
