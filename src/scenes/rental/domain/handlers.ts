import { db } from "@/core/db";
import type { JobHandlerMap } from "@/core/jobs";
import { transitionPropertyOrder } from "../workflow";

export const RENTAL_JOBS = ["notify", "expire_order", "auto_complete"] as const;

/** 房产场景异步任务处理器（由 src/scenes/index.ts 自动加 "rental." 前缀注册） */
export const rentalJobHandlers: JobHandlerMap = {
  async notify(payload) {
    const orderId = String(payload.orderId ?? "");
    const event = String(payload.event ?? "update");
    if (!orderId) return;
    const order = await db.propertyOrder.findUnique({
      where: { id: orderId },
      include: {
        provider: { select: { name: true, phone: true } },
        property: { select: { title: true } },
      },
    });
    if (!order) return;

    await db.notifyLog.create({
      data: {
        channel: "log",
        target: order.provider.phone || order.providerId,
        event: `rental.${event}`,
        content: `[${order.provider.name}] 意向单 #${order.orderNo}（${order.property.title}）触发事件 ${event}`,
        ok: true,
      },
    });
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
};
