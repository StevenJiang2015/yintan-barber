import { createHmac, randomUUID } from "node:crypto";
import { env } from "../env";

/** 阿里云 RPC 风格 percentEncode（RFC 3986：空格 %20、* %2A、~ 保留） */
export function aliyunPercentEncode(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** 纯函数：阿里云 RPC 签名 v1（HMAC-SHA1），返回签名后的完整查询串 */
export function signAliyunRpc(params: Record<string, string>, accessKeySecret: string, method = "GET"): string {
  const canonical = Object.keys(params)
    .sort()
    .map((k) => `${aliyunPercentEncode(k)}=${aliyunPercentEncode(params[k])}`)
    .join("&");
  const stringToSign = `${method}&${aliyunPercentEncode("/")}&${aliyunPercentEncode(canonical)}`;
  const signature = createHmac("sha1", `${accessKeySecret}&`).update(stringToSign).digest("base64");
  return `${canonical}&Signature=${aliyunPercentEncode(signature)}`;
}

export function aliyunConfigured(): boolean {
  const e = env();
  return Boolean(e.ALIYUN_ACCESS_KEY_ID && e.ALIYUN_ACCESS_KEY_SECRET);
}

/** 调用阿里云 RPC 接口（GET + 10s 超时） */
export async function callAliyunRpc<T>(endpoint: string, version: string, action: string, params: Record<string, string>): Promise<T> {
  const e = env();
  if (!aliyunConfigured()) throw new Error("未配置 ALIYUN_ACCESS_KEY_ID / ALIYUN_ACCESS_KEY_SECRET");
  const query = signAliyunRpc(
    {
      Format: "JSON",
      Version: version,
      AccessKeyId: e.ALIYUN_ACCESS_KEY_ID,
      SignatureMethod: "HMAC-SHA1",
      SignatureVersion: "1.0",
      SignatureNonce: randomUUID(),
      Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      Action: action,
      ...params,
    },
    e.ALIYUN_ACCESS_KEY_SECRET,
  );
  const res = await fetch(`https://${endpoint}/?${query}`, { signal: AbortSignal.timeout(10_000) });
  const json = (await res.json()) as T & { Code?: string; Message?: string };
  if (!res.ok) throw new Error(`阿里云 ${action} 失败: ${json.Code ?? res.status} ${json.Message ?? ""}`);
  return json;
}

/** 查询 CDN 加速域名在时间区间内的下行流量（字节） */
export async function cdnDomainTrafficBytes(domain: string, start: Date, end: Date): Promise<number> {
  const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
  const json = await callAliyunRpc<{ UsageDataPerInterval?: { DataModule?: Array<{ Value?: string | number }> } }>(
    "cdn.aliyuncs.com",
    "2018-05-10",
    "DescribeDomainUsageData",
    { DomainName: domain, StartTime: iso(start), EndTime: iso(end), Field: "traf", Area: "CN", Interval: "86400" },
  );
  return (json.UsageDataPerInterval?.DataModule ?? []).reduce((sum, m) => sum + Number(m.Value ?? 0), 0);
}
