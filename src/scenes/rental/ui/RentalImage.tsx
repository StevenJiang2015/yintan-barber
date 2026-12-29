"use client";

import { useState } from "react";
import { ImageOff } from "lucide-react";

type RentalImageProps = {
  src: string | null | undefined;
  alt: string;
  className?: string;
  fallbackClassName?: string;
  iconClassName?: string;
  loading?: "lazy" | "eager";
  draggable?: boolean;
};

/** 租房场景统一图片组件：直连 OSS 分级缩放地址，加载失败时优雅降级为占位底板（杜绝裂图图标） */
export function RentalImage({
  src,
  alt,
  className = "",
  fallbackClassName = "",
  iconClassName = "h-5 w-5",
  loading,
  draggable,
}: RentalImageProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const failed = !src || failedSrc === src;

  if (failed) {
    return (
      <div
        role="img"
        aria-label={alt}
        className={`flex items-center justify-center bg-gradient-to-br from-slate-700 to-slate-900 text-white/45 ${fallbackClassName || className}`}
      >
        <ImageOff className={iconClassName} />
      </div>
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element -- 图片走 OSS 分级缩放直链，不经过 Next 图片优化代理
    <img
      src={src}
      alt={alt}
      loading={loading}
      draggable={draggable}
      onError={() => setFailedSrc(src)}
      className={className}
    />
  );
}
