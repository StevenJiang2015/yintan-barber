import type { Prisma } from "@/generated/prisma/client";
import { db } from "./db";
import { fail } from "./http";

export type ProviderRole = "OWNER" | "STAFF";

export type AuditActorRole = "user" | "merchant" | "admin" | "system";

export type AuditEntry = {
  providerId?: string | null;
  actorId?: string | null;
  actorRole: AuditActorRole;
  action: string;
  targetType: string;
  targetId: string;
  result: "allow" | "deny";
  diff?: Record<string, unknown>;
  ip?: string | null;
};

/** 写入敏感操作与越权审计日志（不因日志写入异常阻断业务主路径） */
export async function writeAuditLog(entry: AuditEntry): Promise<void> {
  try {
    await db.auditLog.create({
      data: {
        providerId: entry.providerId ?? null,
        actorId: entry.actorId ?? null,
        actorRole: entry.actorRole,
        action: entry.action,
        targetType: entry.targetType,
        targetId: entry.targetId,
        result: entry.result,
        diff: entry.diff ? (entry.diff as Prisma.InputJsonValue) : undefined,
        ip: entry.ip ?? null,
      },
    });
  } catch (err) {
    console.warn("[audit] failed to write AuditLog", err);
  }
}

export type ProviderAccessEvalInput = {
  providerStatus: string | null | undefined;
  membership: { active: boolean; role: ProviderRole } | null | undefined;
  allowedRoles?: readonly ProviderRole[];
};

/** 纯函数：判定用户对目标商户资源的访问权限（便于零数据库单元测试） */
export function evaluateProviderAccess(input: ProviderAccessEvalInput): { ok: boolean; reason?: string } {
  if (input.providerStatus !== "ACTIVE") {
    return { ok: false, reason: "provider_inactive" };
  }
  if (!input.membership || !input.membership.active) {
    return { ok: false, reason: "not_member" };
  }
  if (input.allowedRoles?.length && !input.allowedRoles.includes(input.membership.role)) {
    return { ok: false, reason: "role_denied" };
  }
  return { ok: true };
}

/** 查询用户在指定商户下的有效成员身份 */
export async function getProviderMembership(providerId: string, userId: string) {
  return db.providerMember.findUnique({
    where: { providerId_userId: { providerId, userId } },
    include: { provider: { select: { id: true, status: true, sceneId: true, name: true } } },
  });
}

/** 列出用户所属的所有有效商户（用于商家入口显示与工作台切店） */
export async function listUserProviders(userId: string, sceneId?: string) {
  return db.providerMember.findMany({
    where: {
      userId,
      active: true,
      provider: {
        status: "ACTIVE",
        ...(sceneId ? { sceneId } : {}),
      },
    },
    include: { provider: true },
    orderBy: { createdAt: "asc" },
  });
}

/**
 * 强校验用户对目标商户资源的管理权限：
 * 权限永远先读资源拿到 providerId 再判成员归属；越权时先记入 AuditLog 再抛 403。
 */
export async function assertProviderAccess(opts: {
  providerId: string;
  userId: string;
  roles?: readonly ProviderRole[];
  targetType: string;
  targetId: string;
  action: string;
  ip?: string | null;
}) {
  const membership = await getProviderMembership(opts.providerId, opts.userId);
  const decision = evaluateProviderAccess({
    providerStatus: membership?.provider.status,
    membership: membership ? { active: membership.active, role: membership.role } : null,
    allowedRoles: opts.roles,
  });

  if (!decision.ok) {
    await writeAuditLog({
      providerId: opts.providerId,
      actorId: opts.userId,
      actorRole: "merchant",
      action: "auth.cross_provider_denied",
      targetType: opts.targetType,
      targetId: opts.targetId,
      result: "deny",
      diff: { attemptedAction: opts.action, reason: decision.reason },
      ip: opts.ip,
    });
    throw fail(403, "forbidden", "无权操作该商户资源");
  }

  return membership!;
}
