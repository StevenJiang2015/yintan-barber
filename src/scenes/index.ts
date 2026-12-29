import { fail } from "@/core/http";
import { buildJobHandlers, processDueJobs, type JobHandlerMap } from "@/core/jobs";
import type { Scene } from "@/core/scene";
import { haircutScene } from "./haircut";
import { rentalScene } from "./rental";

// 服务端场景注册表：新增场景只需在 entries 中加一行。
// 核心层（src/core）不得引用本目录；路由（src/app）通过这里按 id 取场景、执行任务。

type SceneVisitor<R> = <Ctx extends { slots: S }, S extends Record<string, unknown>, A, C>(scene: Scene<Ctx, S, A, C>) => R;

type SceneEntry = {
  readonly id: string;
  readonly name: string;
  readonly jobHandlers?: JobHandlerMap;
  visit<R>(fn: SceneVisitor<R>): R;
};

function entry<Ctx extends { slots: S }, S extends Record<string, unknown>, A, C>(scene: Scene<Ctx, S, A, C>): SceneEntry {
  return { id: scene.id, name: scene.name, jobHandlers: scene.jobHandlers, visit: <R>(fn: SceneVisitor<R>) => fn(scene) };
}

const entries: readonly SceneEntry[] = [entry(haircutScene), entry(rentalScene)];

const byId = new Map<string, SceneEntry>();
for (const e of entries) {
  if (byId.has(e.id)) throw new Error(`重复的场景 id: ${e.id}`);
  byId.set(e.id, e);
}

export const DEFAULT_SCENE_ID = haircutScene.id;

export function sceneIds(): string[] {
  return [...byId.keys()];
}

/** 校验并返回场景 id；未传时使用默认场景 */
export function resolveSceneId(id?: string | null): string {
  const sceneId = id || DEFAULT_SCENE_ID;
  if (!byId.has(sceneId)) throw fail(400, "unknown_scene", `未知场景: ${sceneId}`);
  return sceneId;
}

/** 以类型安全的方式对指定场景执行通用逻辑（如对话管线） */
export function withScene<R>(id: string | null | undefined, fn: SceneVisitor<R>): R {
  return byId.get(resolveSceneId(id))!.visit(fn);
}

/** 全部场景的任务处理器（键名为 "<sceneId>.<name>"） */
export const jobHandlers: JobHandlerMap = buildJobHandlers(entries);

export function runDueJobs(limit?: number) {
  return processDueJobs(jobHandlers, limit);
}
