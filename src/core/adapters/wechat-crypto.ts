import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * 微信公众号「安全模式」消息加解密（WXBizMsgCrypt 协议，纯函数实现，便于单测）：
 * - AESKey = Base64Decode(EncodingAESKey + "=")，32 字节；IV = AESKey 前 16 字节；AES-256-CBC + PKCS#7（块大小 32）；
 * - 明文 = random(16) + msgLen(4 字节大端) + msg + appid；
 * - msg_signature = sha1(sort([token, timestamp, nonce, encrypt]).join(""))。
 */

const BLOCK = 32;

export function aesKeyFromEncodingKey(encodingAesKey: string): Buffer {
  const key = Buffer.from(`${encodingAesKey}=`, "base64");
  if (key.length !== 32) throw new Error("EncodingAESKey 必须为 43 位");
  return key;
}

export function msgSignature(token: string, timestamp: string, nonce: string, encrypt: string): string {
  return createHash("sha1").update([token, timestamp, nonce, encrypt].sort().join("")).digest("hex");
}

export function verifyMsgSignature(token: string, timestamp: string, nonce: string, encrypt: string, signature: string): boolean {
  const expected = Buffer.from(msgSignature(token, timestamp, nonce, encrypt));
  const got = Buffer.from(signature);
  return expected.length === got.length && timingSafeEqual(expected, got);
}

function pkcs7Pad(buf: Buffer): Buffer {
  const n = BLOCK - (buf.length % BLOCK);
  return Buffer.concat([buf, Buffer.alloc(n, n)]);
}

function pkcs7Unpad(buf: Buffer): Buffer {
  const n = buf[buf.length - 1];
  if (n < 1 || n > BLOCK) throw new Error("非法的 PKCS#7 填充");
  return buf.subarray(0, buf.length - n);
}

export function encryptWechatMessage(xml: string, encodingAesKey: string, appId: string, random16: Buffer = randomBytes(16)): string {
  const key = aesKeyFromEncodingKey(encodingAesKey);
  const msg = Buffer.from(xml, "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(msg.length, 0);
  const plain = pkcs7Pad(Buffer.concat([random16, len, msg, Buffer.from(appId, "utf8")]));
  const cipher = createCipheriv("aes-256-cbc", key, key.subarray(0, 16));
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(plain), cipher.final()]).toString("base64");
}

/** 解密并校验 appid；appid 不匹配直接抛错（防止跨公众号重放） */
export function decryptWechatMessage(encrypt: string, encodingAesKey: string, appId: string): string {
  const key = aesKeyFromEncodingKey(encodingAesKey);
  const decipher = createDecipheriv("aes-256-cbc", key, key.subarray(0, 16));
  decipher.setAutoPadding(false);
  const plain = pkcs7Unpad(Buffer.concat([decipher.update(Buffer.from(encrypt, "base64")), decipher.final()]));
  const len = plain.readUInt32BE(16);
  const msg = plain.subarray(20, 20 + len).toString("utf8");
  const fromAppId = plain.subarray(20 + len).toString("utf8");
  if (fromAppId !== appId) throw new Error("appid 不匹配");
  return msg;
}

/** 生成安全模式被动回复包 */
export function buildEncryptedReply(xml: string, opts: { token: string; encodingAesKey: string; appId: string; timestamp?: string; nonce?: string }): string {
  const timestamp = opts.timestamp ?? String(Math.floor(Date.now() / 1000));
  const nonce = opts.nonce ?? randomBytes(8).toString("hex");
  const encrypt = encryptWechatMessage(xml, opts.encodingAesKey, opts.appId);
  const signature = msgSignature(opts.token, timestamp, nonce, encrypt);
  return `<xml><Encrypt><![CDATA[${encrypt}]]></Encrypt><MsgSignature><![CDATA[${signature}]]></MsgSignature><TimeStamp>${timestamp}</TimeStamp><Nonce><![CDATA[${nonce}]]></Nonce></xml>`;
}
