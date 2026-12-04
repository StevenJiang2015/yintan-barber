import { cancelJobs, enqueue, type JobPayload } from "@/core/jobs";
import { HAIRCUT_SCENE_ID } from "../cards";

// 理发场景的任务名（存库时带场景前缀，如 haircut.notify）及入队/作废封装。

export const HAIRCUT_JOBS = ["notify", "merchant_reminder", "expire_booking", "remind_user", "auto_complete"] as const;
export type HaircutJob = (typeof HAIRCUT_JOBS)[number];

type Db = Parameters<typeof enqueue>[0];

export const jobType = (name: HaircutJob) => `${HAIRCUT_SCENE_ID}.${name}`;

export function enqueueJob(tx: Db, name: HaircutJob, payload: JobPayload, runAt?: Date) {
  return enqueue(tx, jobType(name), payload, runAt);
}

export function cancelBookingJobs(tx: Db, bookingId: string, names: readonly HaircutJob[]) {
  return cancelJobs(tx, { types: names.map(jobType), payloadKey: "bookingId", value: bookingId });
}
