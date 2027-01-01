import type { Prisma, PropertyOrderStatus } from "@/generated/prisma/client";
import { appendEventForUser } from "@/core/conversation";
import { db } from "@/core/db";
import { fail } from "@/core/http";
import { cancelJobs, enqueue } from "@/core/jobs";
import { runWorkflowTransition, type Actor, type WorkflowSpec } from "@/core/workflow";
import { RENTAL_SCENE_ID, type RentalMessageCard } from "./cards";
import { addIsoDays, formatIsoDateUtc, parseIsoDateUtc } from "./domain/config";
import { orderFullInclude, toRentalOrderView, type PropertyOrderFull } from "./domain/order";

export type RentalOrderAction = "confirm" | "reject" | "cancel" | "check_in" | "complete" | "expire";

export type RentalTransitionOpts = {
  note?: string;
  rejectReason?: string;
  actor?: Actor;
  /** 商户操作时传入当前成员 ProviderMember.id；仅在首次接单/处理时落库，避免后续店长代办覆盖原跟进人 */
  handledByMemberId?: string;
};

const rentalWorkflowSpec: WorkflowSpec<
  PropertyOrderStatus,
  RentalOrderAction,
  PropertyOrderFull,
  Prisma.TransactionClient,
  RentalTransitionOpts,
  Actor
> = {
  rules: {
    confirm: { from: ["PENDING"], to: "CONFIRMED", actors: ["merchant"] },
    reject: { from: ["PENDING"], to: "REJECTED", actors: ["merchant"] },
    expire: { from: ["PENDING"], to: "EXPIRED", actors: ["system"] },
    cancel: { from: ["PENDING", "CONFIRMED"], to: "CANCELLED", actors: ["user", "merchant"] },
    check_in: { from: ["CONFIRMED"], to: "CHECKED_IN", actors: ["merchant"] },
    complete: { from: ["CONFIRMED", "CHECKED_IN"], to: "COMPLETED", actors: ["merchant", "system"] },
  },

  guard(entity, action) {
    if (action === "check_in" && entity.kind !== "STAY") {
      throw fail(409, "bad_state", "看房单不支持标记入住，请直接标记完成");
    }
    if (action === "complete" && entity.kind === "STAY" && entity.status === "CONFIRMED") {
      throw fail(409, "bad_state", "租房单需先标记入住后才能完成退房");
    }
  },

  async effects(tx, action, updated, opts) {
    const noticeByAction: Partial<
      Record<RentalOrderAction, { level: "info" | "success" | "warn"; text: string; replies?: string[] }>
    > = {
      confirm: {
        level: "success",
        text: `商户「${updated.provider.name}」已确认您的${updated.kind === "VIEWING" ? "看房预约" : "租房意向"}（${updated.property.title}）`,
        replies: ["我的看房/租房单"],
      },
      reject: {
        level: "warn",
        text: `很抱歉，商户未能接单${opts.rejectReason ? `（${opts.rejectReason}）` : ""}，您可以换时间或看其他备选房源`,
        replies: ["对比热销好房", "按天/月租房推荐"],
      },
      cancel: {
        level: "info",
        text: `意向单 #${updated.orderNo} 已取消，原占用时段/档期已释放`,
      },
      expire: {
        level: "warn",
        text: `意向单 #${updated.orderNo} 超时未确认已自动释放，如需可重新提交`,
        replies: ["对比热销好房", "按天/月租房推荐"],
      },
      check_in: {
        level: "success",
        text: `您已办理入住「${updated.property.title}」，祝您入住愉快！`,
      },
      complete: {
        level: "success",
        text:
          updated.kind === "VIEWING"
            ? updated.intent === "SALE"
              ? "本次看房已完成！如果满意这套房，随时告诉我“我想约二看或聊细节”，也可以继续对比其他备选好房。"
              : "本次看房已完成！如果满意这套房，随时可以告诉我“这套我想按天租几天”或对比其他备选房。"
            : `本次入住已完成，感谢选择「${updated.provider.name}」，期待再次光临！`,
        replies:
          updated.kind === "VIEWING"
            ? updated.intent === "SALE"
              ? ["我想约二看或聊细节", "对比其他好房"]
              : ["这套我想按天租", "对比其他好房"]
            : undefined,
      },
    };

    const notice = noticeByAction[action];
    if (notice) {
      await appendEventForUser<RentalMessageCard>(
        updated.userId,
        RENTAL_SCENE_ID,
        [{ type: "notice", level: notice.level, text: notice.text, refId: updated.id, replies: notice.replies }],
        tx,
        updated.scopeKey,
      );
    }

    // 清理已不再需要的延时任务，避免无效队列堆积
    if (action === "confirm") {
      await cancelJobs(tx, { types: [`${RENTAL_SCENE_ID}.expire_order`], payloadKey: "orderId", value: updated.id });
    } else if (action === "cancel" || action === "reject" || action === "complete") {
      await cancelJobs(tx, {
        types: [`${RENTAL_SCENE_ID}.expire_order`, `${RENTAL_SCENE_ID}.auto_complete`, `${RENTAL_SCENE_ID}.remind_viewing`],
        payloadKey: "orderId",
        value: updated.id,
      });
    }

    // 确认后排自动完成任务：看房结束 +2h；租房入住后于退房次日自动完成（均至少晚于当前 +2h，防补确认旧单被 after() 秒关）
    if (action === "confirm" && updated.kind === "VIEWING" && updated.endAt) {
      const runAt = new Date(Math.max(updated.endAt.getTime(), Date.now()) + 2 * 3600_000);
      await enqueue(tx, `${RENTAL_SCENE_ID}.auto_complete`, { orderId: updated.id }, runAt);
      if (updated.startAt) {
        const remindAt = new Date(updated.startAt.getTime() - 2 * 3600_000);
        if (remindAt.getTime() > Date.now()) {
          await enqueue(tx, `${RENTAL_SCENE_ID}.remind_viewing`, { orderId: updated.id }, remindAt);
        }
      }
    } else if (action === "check_in" && updated.kind === "STAY" && updated.checkOut) {
      const nextDay = parseIsoDateUtc(addIsoDays(formatIsoDateUtc(updated.checkOut), 1));
      const runAt = new Date(Math.max(nextDay.getTime(), Date.now() + 2 * 3600_000));
      await enqueue(tx, `${RENTAL_SCENE_ID}.auto_complete`, { orderId: updated.id }, runAt);
    }

    if (action === "confirm" || action === "reject" || action === "cancel" || action === "expire") {
      await enqueue(
        tx,
        `${RENTAL_SCENE_ID}.notify`,
        { orderId: updated.id, event: `order_${action}`, actor: opts.actor },
        new Date(),
      );
    }
  },
};

/** 统一行锁状态机流转（SELECT ... FOR UPDATE + 审计流水 + 事务内事件回写原 scopeKey） */
export async function transitionPropertyOrder(params: {
  orderId: string;
  action: RentalOrderAction;
  actor: Actor;
  opts?: RentalTransitionOpts;
}) {
  const updated = await runWorkflowTransition(rentalWorkflowSpec, {
    action: params.action,
    actor: params.actor,
    opts: { ...(params.opts ?? {}), actor: params.actor },
    notFoundMessage: "意向单不存在",
    inTransaction: (fn) => db.$transaction(fn),
    async lockAndLoad(tx) {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "PropertyOrder" WHERE "id" = ${params.orderId} FOR UPDATE
      `;
      if (!locked.length) return null;
      return tx.propertyOrder.findUnique({ where: { id: params.orderId }, include: orderFullInclude });
    },
    async persist(tx, from, to, current, opts) {
      const claimHandler = params.actor === "merchant" && Boolean(opts.handledByMemberId) && !current.handledByMemberId;
      const next = await tx.propertyOrder.update({
        where: { id: current.id },
        data: {
          status: to,
          ...(params.action === "reject" && opts.rejectReason ? { rejectReason: opts.rejectReason } : {}),
          ...(claimHandler ? { handledByMemberId: opts.handledByMemberId } : {}),
        },
        include: orderFullInclude,
      });
      await tx.propertyOrderEvent.create({
        data: {
          orderId: current.id,
          fromStatus: from,
          toStatus: to,
          actor: params.actor,
          note: opts.note ?? opts.rejectReason ?? null,
        },
      });
      return next;
    },
  });

  return toRentalOrderView(updated, { forMerchant: params.actor === "merchant" });
}
