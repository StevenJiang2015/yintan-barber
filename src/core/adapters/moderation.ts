// 内容安全：用户输入与 AI 输出都需要检测（合规要求）。
// TODO(上线前): 接入阿里云内容安全（文本审核增强版）。演示期仅做最基本的长度保护。
export async function moderateText(text: string): Promise<{ ok: boolean; reason?: string }> {
  if (text.length > 500) return { ok: false, reason: "内容过长" };
  return { ok: true };
}
