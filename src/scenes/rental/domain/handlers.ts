import { db } from "@/core/db";
import type { JobHandlerMap } from "@/core/jobs";
import { transitionPropertyOrder } from "../workflow";
import { extractListingDraft } from "./draft-extract";
import { notifyRentalOrder, notifyViewingReminder } from "./notify";

export const RENTAL_JOBS = ["notify", "expire_order", "auto_complete", "remind_viewing", "extract_listing_draft"] as const;

/** 房产场景异步任务处理器（由 src/scenes/index.ts 自动加 "rental." 前缀注册） */
export const rentalJobHandlers: JobHandlerMap = {
  async notify(payload) {
    const orderId = String(payload.orderId ?? "");
    const event = String(payload.event ?? "");
    const actor = typeof payload.actor === "string" ? payload.actor : undefined;
    if (!orderId || !event) return;
    await notifyRentalOrder(event, orderId, actor);
  },

  async expire_order(payload) {
    const orderId = String(payload.orderId ?? "");
    if (!orderId) return;
    const row = await db.propertyOrder.findUnique({ where: { id: orderId }, select: { status: true } });
    if (!row || row.status !== "PENDING") return;
    await transitionPropertyOrder({ orderId, action: "expire", actor: "system", opts: { note: "超时未确认自动释放" } });
  },

  async auto_complete(payload) {
    const orderId = String(payload.orderId ?? "");
    if (!orderId) return;
    const row = await db.propertyOrder.findUnique({ where: { id: orderId }, select: { kind: true, status: true } });
    if (!row) return;
    const eligible =
      (row.kind === "VIEWING" && row.status === "CONFIRMED") ||
      (row.kind === "STAY" && row.status === "CHECKED_IN");
    if (!eligible) return;
    await transitionPropertyOrder({ orderId, action: "complete", actor: "system", opts: { note: "到期自动完成" } });
  },

  async remind_viewing(payload) {
    const orderId = String(payload.orderId ?? "");
    if (!orderId) return;
    await notifyViewingReminder(orderId);
  },

  async extract_listing_draft(payload) {
    const draftId = String(payload.draftId ?? "");
    if (!draftId) return;
    await extractListingDraft(draftId);
  },
};
