import type { ComponentType, ReactNode } from "react";
import type { CardHandlers } from "../cards/types";
import type { ChatMessage } from "@/scenes/cards";

export type SceneHeaderProps<TData = unknown> = {
  data: TData;
  busy: boolean;
  sendAction: CardHandlers["sendAction"];
  onReset: () => void;
};

export type SceneStatusBannerProps<TData = unknown> = {
  data: TData;
  busy: boolean;
  sendAction: CardHandlers["sendAction"];
};

export type SceneSuggestionContext = {
  sendText: CardHandlers["sendText"];
  sendAction: CardHandlers["sendAction"];
  navigate: CardHandlers["navigate"];
};

/**
 * 场景前端客户端配置契约：
 * ChatApp 通用壳层不感知任何具体行业，通过 sceneId 从注册表取得该配置渲染顶栏、欢迎语与特殊模式。
 */
export interface SceneClientConfig<TData = unknown> {
  readonly id: string;
  readonly defaultSuggestions: readonly string[];
  /** 从当前 URL 查询参数中提取透传给 bootstrap / chat / history 的 scope 对象 */
  parseScope?(params: URLSearchParams): Record<string, string>;
  /** 特殊全屏覆盖模式（如商家审批工作台 ?m=）；返回 null 表示正常进入对话壳层 */
  renderOverlayMode?(params: URLSearchParams): ReactNode | null;
  /** 顶部标题栏组件 */
  readonly Header: ComponentType<SceneHeaderProps<TData>>;
  /** 可选：顶栏下方紧凑状态条组件（如进行中的预约或待确认看房） */
  readonly StatusBanner?: ComponentType<SceneStatusBannerProps<TData>>;
  /** 可选：底部输入框默认占位水印文字；缺省为空字符串 */
  getPlaceholder?(data: TData): string;
  /** 构建对话流开头的欢迎消息及 URL 触发的附加卡片 */
  buildInitialMessages(ctx: { data: TData; params: URLSearchParams; messages: ChatMessage[] }): ChatMessage[];
  /** 可选：拦截快捷指令芯片点击；返回 true 表示已处理，否则默认作为文本发送 */
  handleSuggestion?(label: string, ctx: SceneSuggestionContext): boolean;
  /** 可选：挂载场景专属副作用（如图库选款回传事件监听） */
  useSceneEffects?(ctx: { ready: boolean; sendAction: CardHandlers["sendAction"] }): void;
}
