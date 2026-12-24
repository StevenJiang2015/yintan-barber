"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, ExternalLink, MapPin, X } from "lucide-react";
import { buildMapNavLinks, isValidGeoPoint } from "@/core/map";

export type MapNavSheetProps = {
  open: boolean;
  onClose: () => void;
  name: string;
  address: string;
  lat?: number | null;
  lng?: number | null;
};

/** 通用移动端底部地图导航选择器：高德 / 腾讯 / 百度（GCJ-02）+ 复制地址；经 Portal 挂载避免被卡片裁剪 */
export function MapNavSheet({ open, onClose, name, address, lat, lng }: MapNavSheetProps) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;

  const hasCoords = isValidGeoPoint(lat, lng);
  const links = hasCoords ? buildMapNavLinks({ name, address, lat: lat!, lng: lng! }) : null;

  async function copyAddress() {
    const text = address || name;
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
        ok = true;
      } catch {
        ok = false;
      } finally {
        document.body.removeChild(ta);
      }
    }
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  }

  const options = links
    ? [
        { key: "amap", label: "高德地图", hint: "推荐 · 自动唤起 App", href: links.amap },
        { key: "tencent", label: "腾讯地图", hint: "微信内打开顺畅", href: links.tencent },
        { key: "baidu", label: "百度地图", hint: "已按 GCJ-02 校准", href: links.baidu },
      ]
    : [];

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`导航至 ${name}`}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="safe-bottom w-full max-w-md rounded-t-2xl bg-white px-4 pt-3.5 pb-4 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2 border-b border-gray-100 pb-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[15px] font-bold text-gray-900">
              <MapPin className="h-4 w-4 shrink-0 text-teal-700" />
              <span className="truncate">{name}</span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-gray-500">{address || name}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭导航菜单"
            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-gray-100 text-gray-500 hover:bg-gray-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-3 space-y-2">
          {options.map((opt) => (
            <a
              key={opt.key}
              href={opt.href}
              target="_blank"
              rel="noopener noreferrer"
              onClick={onClose}
              className="flex min-h-12 items-center justify-between rounded-xl border border-gray-200 bg-[#FAF8F5] px-3.5 py-2.5 text-sm font-semibold text-gray-900 transition hover:border-teal-300 hover:bg-teal-50/70"
            >
              <div>
                <div>{opt.label}</div>
                <div className="text-[11px] font-normal text-gray-500">{opt.hint}</div>
              </div>
              <ExternalLink className="h-4 w-4 shrink-0 text-teal-700" />
            </a>
          ))}

          {!hasCoords && (
            <div className="rounded-xl border border-amber-200/80 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              该地点暂无精确坐标，可先复制地址到地图 App 搜索前往。
            </div>
          )}

          <button
            type="button"
            onClick={copyAddress}
            className="flex min-h-11 w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-teal-200 bg-teal-50 text-sm font-semibold text-teal-800 transition hover:bg-teal-100"
          >
            {copied ? (
              <>
                <Check className="h-4 w-4" />
                已复制地址
              </>
            ) : (
              <>
                <Copy className="h-4 w-4" />
                复制地址
              </>
            )}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
