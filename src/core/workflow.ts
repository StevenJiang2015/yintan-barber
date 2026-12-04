import { fail } from "./http";

export type Actor = "user" | "merchant" | "system";

export interface TransitionRule<Status extends string, TActor extends string = Actor> {
  readonly from: readonly Status[];
  readonly to: Status;
  readonly actors: readonly TActor[];
}

/**
 * 通用状态机规约：场景只需声明状态转换规则表、可选的业务守卫（guard）以及事务内副作用（effects）。
 * 行锁、权限检查、状态合法性检查与事务编排统一由 runWorkflowTransition 负责。
 */
export interface WorkflowSpec<
  Status extends string,
  Action extends string,
  Entity extends { status: Status },
  Tx,
  Opts = undefined,
  TActor extends string = Actor,
> {
  readonly rules: Record<Action, TransitionRule<Status, TActor>>;
  guard?: (entity: Entity, action: Action, actor: TActor, opts: Opts) => void;
  effects: (tx: Tx, action: Action, entity: Entity, opts: Opts) => Promise<void>;
}

export async function runWorkflowTransition<
  Status extends string,
  Action extends string,
  Entity extends { status: Status },
  Tx,
  Opts = undefined,
  TActor extends string = Actor,
>(
  spec: WorkflowSpec<Status, Action, Entity, Tx, Opts, TActor>,
  params: {
    action: Action;
    actor: TActor;
    opts: Opts;
    notFoundMessage?: string;
    inTransaction: <R>(fn: (tx: Tx) => Promise<R>) => Promise<R>;
    lockAndLoad: (tx: Tx) => Promise<Entity | null>;
    persist: (tx: Tx, from: Status, to: Status, current: Entity, opts: Opts) => Promise<Entity>;
  },
): Promise<Entity> {
  const rule = spec.rules[params.action];
  if (!rule || !rule.actors.includes(params.actor)) {
    throw fail(403, "forbidden", "无权执行该操作");
  }

  return params.inTransaction(async (tx) => {
    const current = await params.lockAndLoad(tx);
    if (!current) throw fail(404, "not_found", params.notFoundMessage ?? "记录不存在");
    if (!rule.from.includes(current.status)) {
      throw fail(409, "bad_state", `当前状态（${current.status}）不能执行该操作`);
    }
    spec.guard?.(current, params.action, params.actor, params.opts);
    const updated = await params.persist(tx, current.status, rule.to, current, params.opts);
    await spec.effects(tx, params.action, updated, params.opts);
    return updated;
  });
}
