"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Film,
  Home,
  ImagePlus,
  Loader2,
  Pencil,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api, ApiError } from "@/components/api";
import { computeDraftMissingFields, MISSING_FIELD_LABELS } from "../cards";
import type { RentalDraftPayload } from "../domain/draft-extract";
import type { MerchantPropertyItem } from "../domain/merchant-properties";
import { buildMomentsCopy } from "../domain/share";
import { RentalImage } from "./RentalImage";

const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
const MAX_VIDEO_SEC = 180;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

type DraftListItem = {
  id: string;
  providerId: string;
  cityId: string;
  status: "QUEUED" | "EXTRACTING" | "READY" | "FAILED" | "PUBLISHED" | "DISCARDED";
  extractionMode: "TEXT_ONLY" | "ASR" | "ASR_PLUS_NOTE" | "VLM_FALLBACK" | null;
  hasVideo: boolean;
  posterUrl: string;
  titlePreview: string;
  missingCount: number;
  missingFields: string[];
  errorMessage: string | null;
  publishedPropertyId: string | null;
  createdAt: string;
  updatedAt: string;
};

type CommunityOption = {
  id: string;
  districtId: string;
  name: string;
  districtName: string;
};

type DraftDetail = {
  id: string;
  providerId: string;
  cityId: string;
  status: DraftListItem["status"];
  extractionMode: DraftListItem["extractionMode"];
  hasVideo: boolean;
  videoPreviewUrl: string | null;
  posterUrl: string;
  extraImageUrls: string[];
  merchantNote: string | null;
  transcript: string | null;
  draftPayload: RentalDraftPayload;
  errorMessage: string | null;
  publishedPropertyId: string | null;
};

type UploadSignResponse = {
  mode: "oss" | "mock";
  objectKey: string;
  upload: {
    method: "POST";
    url: string;
    fields: Record<string, string>;
    expiresAt: string;
  } | null;
  previewUrl: string | null;
};

type VideoProbe = {
  durationSec: number | null;
  width: number | null;
  height: number | null;
  posterBlob: Blob | null;
};

/** 浏览器端读取视频元信息并用 canvas 抽首帧 JPEG 封面（零服务端 ffmpeg，兼容私有视频 Bucket） */
async function probeVideoAndPoster(file: File): Promise<VideoProbe> {
  if (typeof document === "undefined") {
    return { durationSec: null, width: null, height: null, posterBlob: null };
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    return await new Promise<VideoProbe>((resolve) => {
      const video = document.createElement("video");
      video.preload = "metadata";
      video.muted = true;
      video.playsInline = true;
      let settled = false;
      const done = (res: VideoProbe) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };
      const timer = window.setTimeout(() => done({ durationSec: null, width: null, height: null, posterBlob: null }), 6000);

      video.onerror = () => {
        window.clearTimeout(timer);
        done({ durationSec: null, width: null, height: null, posterBlob: null });
      };

      video.onloadedmetadata = () => {
        const durationSec = Number.isFinite(video.duration) && video.duration > 0 ? Math.round(video.duration) : null;
        const width = video.videoWidth > 0 ? video.videoWidth : null;
        const height = video.videoHeight > 0 ? video.videoHeight : null;
        const seekTo = durationSec && durationSec > 2 ? Math.min(1, durationSec * 0.2) : 0.1;

        video.onseeked = () => {
          window.clearTimeout(timer);
          try {
            const w = video.videoWidth || 750;
            const h = video.videoHeight || 1000;
            const scale = Math.min(1, 750 / Math.max(w, h));
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round(w * scale));
            canvas.height = Math.max(1, Math.round(h * scale));
            const ctx = canvas.getContext("2d");
            if (!ctx) {
              done({ durationSec, width, height, posterBlob: null });
              return;
            }
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            canvas.toBlob(
              (blob) => done({ durationSec, width, height, posterBlob: blob }),
              "image/jpeg",
              0.82,
            );
          } catch {
            done({ durationSec, width, height, posterBlob: null });
          }
        };
        try {
          video.currentTime = seekTo;
        } catch {
          window.clearTimeout(timer);
          done({ durationSec, width, height, posterBlob: null });
        }
      };

      video.src = objectUrl;
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/** 请求直传签名并执行 OSS PostObject 上传（带进度回调）；mock 模式下零网络上传直接返回 key */
async function uploadBlobToStorage(opts: {
  providerId: string;
  kind: "video" | "image";
  blob: Blob;
  mimeType: string;
  filename: string;
  onProgress?: (pct: number) => void;
}): Promise<{ objectKey: string; mode: "oss" | "mock" }> {
  const signed = await api<UploadSignResponse>("/api/rental/uploads/sign", {
    method: "POST",
    body: {
      providerId: opts.providerId,
      kind: opts.kind,
      mimeType: opts.mimeType,
      sizeBytes: Math.max(1, opts.blob.size),
      filename: opts.filename,
    },
  });

  if (signed.mode === "mock" || !signed.upload) {
    opts.onProgress?.(100);
    return { objectKey: signed.objectKey, mode: "mock" };
  }

  const form = new FormData();
  for (const [k, v] of Object.entries(signed.upload.fields)) {
    form.append(k, v);
  }
  form.append("file", opts.blob, opts.filename);

  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(signed.upload!.method, signed.upload!.url, true);
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        opts.onProgress?.(Math.min(99, Math.round((ev.loaded / ev.total) * 100)));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        opts.onProgress?.(100);
        resolve();
      } else {
        reject(new Error(`直传存储失败（HTTP ${xhr.status}），请检查 OSS CORS 配置后重试`));
      }
    };
    xhr.onerror = () => reject(new Error("直传网络异常，请检查网络后重试"));
    xhr.send(form);
  });

  return { objectKey: signed.objectKey, mode: "oss" };
}

const MODE_LABELS: Record<NonNullable<DraftListItem["extractionMode"]>, string> = {
  TEXT_ONLY: "纯文案",
  ASR: "语音转写",
  ASR_PLUS_NOTE: "语音+说明",
  VLM_FALLBACK: "画面识别",
};

/** 商户工作台「房源」Tab：上半区 AI 极速录房 + 10 秒核对卡，下半区「我的房源」上下架/改价/分享 */
export default function MerchantPropertiesTab({
  providerId,
  initialDraftId,
  onMutated,
}: {
  providerId: string;
  initialDraftId?: string | null;
  onMutated?: () => void;
}) {
  const [drafts, setDrafts] = useState<DraftListItem[]>([]);
  const [properties, setProperties] = useState<MerchantPropertyItem[]>([]);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // ── 极速录房表单 ──
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoMeta, setVideoMeta] = useState<{ durationSec: number | null; width: number | null; height: number | null }>({
    durationSec: null,
    width: null,
    height: null,
  });
  const [posterBlob, setPosterBlob] = useState<Blob | null>(null);
  const [extraImages, setExtraImages] = useState<File[]>([]);
  const [merchantNote, setMerchantNote] = useState("");
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [uploadStage, setUploadStage] = useState("");
  const videoInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);

  // ── 草稿 10 秒核对弹窗/卡片 ──
  const [activeDraft, setActiveDraft] = useState<DraftDetail | null>(null);
  const [communities, setCommunities] = useState<CommunityOption[]>([]);
  const [editPayload, setEditPayload] = useState<RentalDraftPayload | null>(null);
  const [showMoreFields, setShowMoreFields] = useState(false);
  const [showTranscript, setShowTranscript] = useState(false);
  const [retryNote, setRetryNote] = useState("");
  const openedInitialRef = useRef(false);

  // ── 我的房源快捷改价 ──
  const [editingPropId, setEditingPropId] = useState<string | null>(null);
  const [propTitle, setPropTitle] = useState("");
  const [propSaleOn, setPropSaleOn] = useState(false);
  const [propSaleWan, setPropSaleWan] = useState("");
  const [propRentOn, setPropRentOn] = useState(false);
  const [propRentYuan, setPropRentYuan] = useState("");
  const [copiedPropId, setCopiedPropId] = useState<string | null>(null);
  const [copiedMomentsId, setCopiedMomentsId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    if (!providerId) return;
    const [dRes, pRes] = await Promise.all([
      api<{ drafts: DraftListItem[] }>(`/api/rental/drafts?providerId=${encodeURIComponent(providerId)}`),
      api<{ properties: MerchantPropertyItem[] }>(
        `/api/rental/merchant/properties?providerId=${encodeURIComponent(providerId)}`,
      ),
    ]);
    setDrafts(dRes.drafts);
    setProperties(pRes.properties);
  }, [providerId]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        await loadAll();
      } catch (e) {
        if (alive) setError(e instanceof ApiError ? e.message : "加载房源与草稿失败");
      }
    })();
    return () => {
      alive = false;
    };
  }, [loadAll]);

  // 存在解析中的草稿时每 3 秒轻量轮询
  const hasPendingExtraction = drafts.some((d) => d.status === "QUEUED" || d.status === "EXTRACTING");
  useEffect(() => {
    if (!hasPendingExtraction || !providerId) return;
    const timer = window.setInterval(() => {
      void loadAll().catch(() => {});
    }, 3000);
    return () => window.clearInterval(timer);
  }, [hasPendingExtraction, providerId, loadAll]);

  const openDraft = useCallback(async (draftId: string) => {
    setBusy(true);
    setError("");
    try {
      const res = await api<{ draft: DraftDetail; communities: CommunityOption[] }>(`/api/rental/drafts/${draftId}`);
      setActiveDraft(res.draft);
      setCommunities(res.communities);
      setEditPayload(res.draft.draftPayload);
      setRetryNote(res.draft.merchantNote ?? "");
      setShowMoreFields(false);
      setShowTranscript(false);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "加载草稿详情失败");
    } finally {
      setBusy(false);
    }
  }, []);

  // 从通知直达链接 /rental?m=drafts&d=<draftId> 自动打开对应草稿
  useEffect(() => {
    if (!initialDraftId || openedInitialRef.current || !providerId) return;
    openedInitialRef.current = true;
    void openDraft(initialDraftId);
  }, [initialDraftId, providerId, openDraft]);

  async function handlePickVideo(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError("");
    if (file.size > MAX_VIDEO_BYTES) {
      setError("单个视频不能超过 100MB，请压缩或裁剪后重试");
      e.target.value = "";
      return;
    }
    const probe = await probeVideoAndPoster(file);
    if (probe.durationSec && probe.durationSec > MAX_VIDEO_SEC) {
      setError("单个视频时长不能超过 3 分钟");
      e.target.value = "";
      return;
    }
    setVideoFile(file);
    setVideoMeta({ durationSec: probe.durationSec, width: probe.width, height: probe.height });
    setPosterBlob(probe.posterBlob);
  }

  function handlePickImages(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(e.target.files ?? []);
    if (!picked.length) return;
    setError("");
    const merged = [...extraImages, ...picked].slice(0, 9);
    const tooBig = merged.find((f) => f.size > MAX_IMAGE_BYTES);
    if (tooBig) {
      setError(`图片「${tooBig.name}」超过 10MB 上限`);
      e.target.value = "";
      return;
    }
    setExtraImages(merged);
    e.target.value = "";
  }

  async function handleSubmitIngest(e: React.FormEvent) {
    e.preventDefault();
    if (!providerId) return;
    if (!videoFile && !merchantNote.trim()) {
      setError("请至少选择一条实拍视频，或粘贴房源文字说明");
      return;
    }
    setBusy(true);
    setError("");
    setMsg("");
    setUploadPct(0);

    try {
      let videoKey: string | null = null;
      let posterKey: string | null = null;
      const extraImageKeys: string[] = [];
      let usedMock = false;

      if (videoFile) {
        setUploadStage("正在直传实拍视频…");
        const vUp = await uploadBlobToStorage({
          providerId,
          kind: "video",
          blob: videoFile,
          mimeType: videoFile.type || "video/mp4",
          filename: videoFile.name || "walkthrough.mp4",
          onProgress: (p) => setUploadPct(Math.round(p * 0.7)),
        });
        videoKey = vUp.objectKey;
        usedMock = vUp.mode === "mock";

        if (posterBlob) {
          setUploadStage("正在上传视频首帧封面…");
          const pUp = await uploadBlobToStorage({
            providerId,
            kind: "image",
            blob: posterBlob,
            mimeType: "image/jpeg",
            filename: "poster.jpg",
          });
          posterKey = pUp.objectKey;
        }
      }

      if (extraImages.length > 0) {
        setUploadStage(`正在上传附带照片（0/${extraImages.length}）…`);
        for (let i = 0; i < extraImages.length; i++) {
          const img = extraImages[i];
          const up = await uploadBlobToStorage({
            providerId,
            kind: "image",
            blob: img,
            mimeType: img.type || "image/jpeg",
            filename: img.name || `photo-${i + 1}.jpg`,
          });
          extraImageKeys.push(up.objectKey);
          setUploadPct(70 + Math.round(((i + 1) / extraImages.length) * 25));
          setUploadStage(`正在上传附带照片（${i + 1}/${extraImages.length}）…`);
        }
      }

      setUploadStage("正在创建草稿并启动 AI 识别…");
      setUploadPct(98);

      await api("/api/rental/drafts", {
        method: "POST",
        body: {
          providerId,
          videoKey,
          posterKey,
          videoDurationSec: videoMeta.durationSec,
          videoWidth: videoMeta.width,
          videoHeight: videoMeta.height,
          extraImageKeys,
          merchantNote: merchantNote.trim() || null,
          sourceType: "h5",
        },
      });

      setVideoFile(null);
      setPosterBlob(null);
      setVideoMeta({ durationSec: null, width: null, height: null });
      setExtraImages([]);
      setMerchantNote("");
      if (videoInputRef.current) videoInputRef.current.value = "";
      setMsg(
        usedMock
          ? "已提交草稿（当前未配置 OSS，已走本地演示模式），AI 正在识别，几秒后点下方草稿即可 10 秒核对上架。"
          : "已提交 AI 识别，可放心切回微信，识别完成后自动进入下方待确认草稿。",
      );
      await loadAll();
      onMutated?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : "提交录房失败");
    } finally {
      setBusy(false);
      setUploadPct(null);
      setUploadStage("");
    }
  }

  async function handleSaveDraft() {
    if (!activeDraft || !editPayload) return;
    setBusy(true);
    setError("");
    setMsg("");
    try {
      const res = await api<{ draft: { status: DraftDetail["status"]; draftPayload: RentalDraftPayload } }>(
        `/api/rental/drafts/${activeDraft.id}`,
        {
          method: "PATCH",
          body: { draftPayload: editPayload },
        },
      );
      setEditPayload(res.draft.draftPayload);
      setActiveDraft((prev) => (prev ? { ...prev, status: res.draft.status, draftPayload: res.draft.draftPayload } : null));
      setMsg("草稿修改已暂存。");
      await loadAll();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "保存草稿失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleRetryDraft() {
    if (!activeDraft) return;
    setBusy(true);
    setError("");
    setMsg("");
    try {
      await api(`/api/rental/drafts/${activeDraft.id}/retry`, {
        method: "POST",
        body: { merchantNote: retryNote.trim() },
      });
      setActiveDraft(null);
      setEditPayload(null);
      setMsg("已重新提交 AI 解析，稍等片刻将自动刷新状态。");
      await loadAll();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "重试解析失败");
    } finally {
      setBusy(false);
    }
  }

  async function handlePublishDraft() {
    if (!activeDraft || !editPayload) return;
    setBusy(true);
    setError("");
    setMsg("");
    try {
      const res = await api<{ propertyId: string; alreadyPublished: boolean }>(
        `/api/rental/drafts/${activeDraft.id}/publish`,
        {
          method: "POST",
          body: { draftPayload: editPayload },
        },
      );
      setActiveDraft(null);
      setEditPayload(null);
      setMsg(res.alreadyPublished ? "该草稿此前已上架。" : "房源已确认上架并同步进入 AI 选房检索！");
      await loadAll();
      onMutated?.();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "上架失败，请核对必填项");
    } finally {
      setBusy(false);
    }
  }

  async function handleDiscardDraft(draftId: string) {
    setBusy(true);
    setError("");
    try {
      await api(`/api/rental/drafts/${draftId}`, { method: "DELETE" });
      if (activeDraft?.id === draftId) {
        setActiveDraft(null);
        setEditPayload(null);
      }
      setMsg("已废弃该草稿。");
      await loadAll();
      onMutated?.();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "废弃草稿失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleTogglePropertyActive(p: MerchantPropertyItem) {
    setBusy(true);
    setError("");
    setMsg("");
    try {
      await api(`/api/rental/merchant/properties/${p.id}`, {
        method: "PATCH",
        body: { active: !p.active },
      });
      setMsg(p.active ? `已下架「${p.title}」（下架房源不占套餐在架额度）。` : `已重新上架「${p.title}」。`);
      await loadAll();
      onMutated?.();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }

  function startEditProperty(p: MerchantPropertyItem) {
    setEditingPropId(p.id);
    setPropTitle(p.title);
    setPropSaleOn(p.saleEnabled);
    setPropSaleWan(p.saleListPriceWan !== null ? String(p.saleListPriceWan) : "");
    setPropRentOn(p.rentEnabled);
    setPropRentYuan(p.rentBaseDailyYuan !== null ? String(p.rentBaseDailyYuan) : "");
    setError("");
    setMsg("");
  }

  async function savePropertyQuickEdit(propertyId: string) {
    setBusy(true);
    setError("");
    setMsg("");
    try {
      const body: Record<string, unknown> = {
        title: propTitle.trim(),
        saleEnabled: propSaleOn,
        rentEnabled: propRentOn,
      };
      if (propSaleOn && propSaleWan.trim()) body.saleListPriceWan = Number(propSaleWan);
      if (propRentOn && propRentYuan.trim()) body.rentBaseDailyYuan = Number(propRentYuan);
      await api(`/api/rental/merchant/properties/${propertyId}`, { method: "PATCH", body });
      setEditingPropId(null);
      setMsg("房源信息与价格已更新。");
      await loadAll();
      onMutated?.();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "保存房源修改失败");
    } finally {
      setBusy(false);
    }
  }

  async function copyShareLink(p: MerchantPropertyItem) {
    const full =
      typeof window !== "undefined" && window.location.origin ? `${window.location.origin}${p.sharePath}` : p.sharePath;
    try {
      await navigator.clipboard.writeText(full);
      setCopiedPropId(p.id);
      setTimeout(() => setCopiedPropId(null), 2000);
    } catch {
      setMsg(`直达链接：${full}`);
    }
  }

  async function copyMomentsCopy(p: MerchantPropertyItem) {
    const full =
      typeof window !== "undefined" && window.location.origin ? `${window.location.origin}${p.sharePath}` : p.sharePath;
    const text = buildMomentsCopy(p, full);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMomentsId(p.id);
      setTimeout(() => setCopiedMomentsId(null), 2000);
    } catch {
      setMsg(text);
    }
  }

  const liveMissingFields = editPayload ? computeDraftMissingFields(editPayload) : [];
  const missingSet = new Set(liveMissingFields);

  return (
    <section className="m-4 space-y-4">
      {msg && (
        <div className="flex items-start gap-2 rounded-xl border border-teal-200/80 bg-teal-50 px-3.5 py-2.5 text-xs text-teal-900">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-teal-700" />
          <span>{msg}</span>
        </div>
      )}
      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-red-200/80 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
          <span>{error}</span>
        </div>
      )}

      {/* 1. AI 极速录房表单 */}
      <form onSubmit={handleSubmitIngest} className="space-y-3 rounded-2xl border border-gray-200/80 bg-white p-4 shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-sm font-bold text-gray-900">
            <Sparkles className="h-4 w-4 text-teal-700" />
            AI 视频 / 文案极速录房
          </div>
          <span className="text-[11px] text-gray-400">10 秒核对即上架</span>
        </div>
        <p className="text-[11px] leading-relaxed text-gray-500">
          选 1 条实拍口播视频（≤100MB、≤3 分钟，建议 1–2 分钟），或直接粘贴朋友圈文字；AI 自动识别小区、户型、价格并生成检索摘要，你确认后才对外上架。
        </p>

        {/* 视频 + 附带图选择器 */}
        <div className="grid grid-cols-2 gap-2">
          <label className="flex cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-teal-300 bg-teal-50/40 px-3 py-3 text-center transition hover:bg-teal-50">
            <Film className="h-4 w-4 text-teal-700" />
            <span className="truncate text-xs font-semibold text-teal-900">
              {videoFile ? videoFile.name : "选实拍视频"}
            </span>
            <span className="text-[10px] text-gray-500">
              {videoFile
                ? `${(videoFile.size / 1024 / 1024).toFixed(1)}MB${videoMeta.durationSec ? ` · ${videoMeta.durationSec}秒` : ""}`
                : "MP4/MOV · 自动抽封面"}
            </span>
            <input
              ref={videoInputRef}
              type="file"
              accept="video/mp4,video/quicktime,video/webm"
              className="hidden"
              onChange={handlePickVideo}
            />
          </label>

          <label className="flex cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-gray-300 bg-[#FAF8F5] px-3 py-3 text-center transition hover:border-teal-300">
            <ImagePlus className="h-4 w-4 text-gray-600" />
            <span className="text-xs font-semibold text-gray-800">
              {extraImages.length ? `已选 ${extraImages.length} 张照片` : "附带实拍图（可选）"}
            </span>
            <span className="text-[10px] text-gray-500">最多 9 张 · 每张 ≤10MB</span>
            <input
              ref={imageInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/heic"
              multiple
              className="hidden"
              onChange={handlePickImages}
            />
          </label>
        </div>

        {(videoFile || extraImages.length > 0) && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {videoFile && (
              <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 px-2.5 py-0.5 text-teal-800">
                视频已就绪{posterBlob ? "（已抽首帧封面）" : ""}
                <button
                  type="button"
                  onClick={() => {
                    setVideoFile(null);
                    setPosterBlob(null);
                    if (videoInputRef.current) videoInputRef.current.value = "";
                  }}
                  className="cursor-pointer text-teal-600 hover:text-red-600"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}
            {extraImages.length > 0 && (
              <button
                type="button"
                onClick={() => setExtraImages([])}
                className="cursor-pointer rounded-full bg-gray-100 px-2.5 py-0.5 text-gray-600 hover:bg-red-50 hover:text-red-700"
              >
                清空 {extraImages.length} 张图 ×
              </button>
            )}
          </div>
        )}

        <div>
          <textarea
            rows={3}
            maxLength={2000}
            value={merchantNote}
            onChange={(e) => setMerchantNote(e.target.value)}
            placeholder="补充一句或直接粘贴朋友圈文案，例如：海景花园电梯两居82平，南北通透看海，急售24.8万，暑期日租220元"
            className="w-full rounded-xl border border-gray-200 bg-[#FAF8F5] px-3 py-2 text-xs leading-relaxed focus:border-teal-600 focus:outline-none"
          />
        </div>

        {uploadPct !== null && (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] text-teal-800">
              <span>{uploadStage || "正在上传…"}</span>
              <span className="font-mono tabular-nums">{uploadPct}%</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-teal-100">
              <div className="h-full rounded-full bg-teal-700 transition-all" style={{ width: `${uploadPct}%` }} />
            </div>
          </div>
        )}

        <button
          type="submit"
          disabled={busy || (!videoFile && !merchantNote.trim())}
          className="flex min-h-10 w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-teal-700 text-xs font-semibold text-white shadow-xs hover:bg-teal-800 disabled:opacity-50"
        >
          {busy && uploadPct !== null ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
          {videoFile ? "上传并 AI 识别建草稿" : "纯文案 AI 秒出草稿"}
        </button>
      </form>

      {/* 2. 10 秒核对确认卡（选中某条草稿时展示） */}
      {activeDraft && editPayload && (
        <div className="space-y-3 rounded-2xl border-2 border-teal-600/80 bg-white p-4 shadow-md">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-sm font-bold text-gray-900">10 秒核对确认上架</div>
              <div className="text-[11px] text-gray-500">
                {activeDraft.extractionMode ? `识别方式：${MODE_LABELS[activeDraft.extractionMode]}` : "手动核对"}
                {activeDraft.hasVideo ? " · 含实拍视频" : " · 图文/纯文案"}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setActiveDraft(null);
                setEditPayload(null);
              }}
              className="cursor-pointer rounded-full p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {activeDraft.errorMessage && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              解析提示：{activeDraft.errorMessage}（可直接下方手填补全上架，或补一句说明后重跑）
            </div>
          )}

          {/* 顶部红框：缺失必填项提醒与快速补齐 */}
          <div
            className={`space-y-2.5 rounded-xl border p-3 ${
              liveMissingFields.length > 0
                ? "border-red-300 bg-red-50/70"
                : "border-teal-200 bg-teal-50/40"
            }`}
          >
            <div className="flex items-center justify-between text-xs font-bold">
              <span className={liveMissingFields.length > 0 ? "text-red-700" : "text-teal-800"}>
                {liveMissingFields.length > 0
                  ? `待补必填项（${liveMissingFields.length}）`
                  : "必填项已齐全"}
              </span>
              {editPayload.communityMention && !editPayload.communityId && (
                <span className="text-[11px] font-normal text-red-600">AI 听到：{editPayload.communityMention}</span>
              )}
            </div>
            {liveMissingFields.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {liveMissingFields.map((f) => (
                  <span key={f} className="rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-medium text-red-700">
                    缺：{MISSING_FIELD_LABELS[f] ?? f}
                  </span>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 gap-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-gray-700">所属小区 *</label>
                <select
                  value={editPayload.communityId ?? ""}
                  onChange={(e) => setEditPayload({ ...editPayload, communityId: e.target.value || null })}
                  className={`w-full rounded-lg border bg-white px-2.5 py-2 text-xs focus:outline-none ${
                    missingSet.has("communityId") ? "border-red-400" : "border-gray-200 focus:border-teal-600"
                  }`}
                >
                  <option value="">请选择本城小区</option>
                  {communities.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.districtName} · {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-gray-700">房源标题 *</label>
                <input
                  type="text"
                  maxLength={80}
                  value={editPayload.title ?? ""}
                  onChange={(e) => setEditPayload({ ...editPayload, title: e.target.value })}
                  placeholder="例如：海景花园高层南向两居"
                  className={`w-full rounded-lg border bg-white px-2.5 py-2 text-xs focus:outline-none ${
                    missingSet.has("title") ? "border-red-400" : "border-gray-200 focus:border-teal-600"
                  }`}
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-gray-700">户型 *</label>
                  <input
                    type="text"
                    maxLength={30}
                    value={editPayload.layout ?? ""}
                    onChange={(e) => setEditPayload({ ...editPayload, layout: e.target.value })}
                    placeholder="2室1厅1卫"
                    className={`w-full rounded-lg border bg-white px-2.5 py-2 text-xs focus:outline-none ${
                      missingSet.has("layout") ? "border-red-400" : "border-gray-200 focus:border-teal-600"
                    }`}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-gray-700">建筑面积（㎡）*</label>
                  <input
                    type="number"
                    step="0.5"
                    min="10"
                    max="1000"
                    value={editPayload.areaSqm ?? ""}
                    onChange={(e) =>
                      setEditPayload({
                        ...editPayload,
                        areaSqm: e.target.value ? Number(e.target.value) : null,
                      })
                    }
                    placeholder="如 82"
                    className={`w-full rounded-lg border bg-white px-2.5 py-2 text-xs tabular-nums focus:outline-none ${
                      missingSet.has("areaSqm") ? "border-red-400" : "border-gray-200 focus:border-teal-600"
                    }`}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* 顶部黄框：价格强制核对区 + 原话摘录 */}
          <div className="space-y-2.5 rounded-xl border border-amber-300 bg-amber-50/80 p-3">
            <div className="text-xs font-bold text-amber-950">价格核对（请核对数字无误）</div>
            {editPayload.priceQuotes.length > 0 && (
              <div className="rounded-lg bg-white/80 px-2.5 py-1.5 text-[11px] text-amber-900">
                原话摘录：{editPayload.priceQuotes.join(" ｜ ")}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1.5 rounded-lg bg-white/80 p-2.5">
                <label className="flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-gray-800">
                  <input
                    type="checkbox"
                    checked={Boolean(editPayload.saleEnabled)}
                    onChange={(e) =>
                      setEditPayload({
                        ...editPayload,
                        saleEnabled: e.target.checked,
                        saleConfig: e.target.checked
                          ? (editPayload.saleConfig ?? { listPriceWan: null, propertyRights: "70年大产权", negotiable: true })
                          : null,
                      })
                    }
                  />
                  出售（买房）
                </label>
                {editPayload.saleEnabled && (
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      step="0.1"
                      min="1"
                      value={editPayload.saleConfig?.listPriceWan ?? ""}
                      onChange={(e) =>
                        setEditPayload({
                          ...editPayload,
                          saleConfig: {
                            ...(editPayload.saleConfig ?? {}),
                            listPriceWan: e.target.value ? Number(e.target.value) : null,
                          },
                        })
                      }
                      placeholder="售价"
                      className="w-full rounded-md border border-amber-200 bg-white px-2 py-1 text-xs tabular-nums"
                    />
                    <span className="shrink-0 text-[11px] text-gray-600">万</span>
                  </div>
                )}
              </div>

              <div className="space-y-1.5 rounded-lg bg-white/80 p-2.5">
                <label className="flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-gray-800">
                  <input
                    type="checkbox"
                    checked={Boolean(editPayload.rentEnabled)}
                    onChange={(e) =>
                      setEditPayload({
                        ...editPayload,
                        rentEnabled: e.target.checked,
                        rentConfig: e.target.checked
                          ? (editPayload.rentConfig ?? { baseDailyCents: null, minStayDays: 2, depositCents: 50000 })
                          : null,
                      })
                    }
                  />
                  按天/月租
                </label>
                {editPayload.rentEnabled && (
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      step="1"
                      min="10"
                      value={
                        editPayload.rentConfig?.baseDailyCents
                          ? Math.round(editPayload.rentConfig.baseDailyCents / 100)
                          : ""
                      }
                      onChange={(e) =>
                        setEditPayload({
                          ...editPayload,
                          rentConfig: {
                            ...(editPayload.rentConfig ?? {}),
                            baseDailyCents: e.target.value ? Math.round(Number(e.target.value) * 100) : null,
                          },
                        })
                      }
                      placeholder="日租"
                      className="w-full rounded-md border border-amber-200 bg-white px-2 py-1 text-xs tabular-nums"
                    />
                    <span className="shrink-0 text-[11px] text-gray-600">元/晚</span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* 折叠区：视频预览、补充属性与转写全文 */}
          <button
            type="button"
            onClick={() => setShowMoreFields((v) => !v)}
            className="flex w-full cursor-pointer items-center justify-between rounded-xl border border-gray-200 bg-[#FAF8F5] px-3 py-2 text-xs font-medium text-gray-700"
          >
            <span>视频预览、AI 摘要与补充属性</span>
            {showMoreFields ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>

          {showMoreFields && (
            <div className="space-y-2.5 rounded-xl border border-gray-200/80 bg-[#FAF8F5] p-3 text-xs">
              {activeDraft.videoPreviewUrl && (
                <video
                  src={activeDraft.videoPreviewUrl}
                  poster={activeDraft.posterUrl}
                  controls
                  playsInline
                  className="max-h-52 w-full rounded-lg bg-black object-contain"
                />
              )}

              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={editPayload.floorInfo ?? ""}
                  onChange={(e) => setEditPayload({ ...editPayload, floorInfo: e.target.value || null })}
                  placeholder="楼层（如 中楼层/18层）"
                  className="rounded-lg border border-gray-200 bg-white px-2.5 py-1.5 text-xs"
                />
                <input
                  type="text"
                  value={editPayload.orientation ?? ""}
                  onChange={(e) => setEditPayload({ ...editPayload, orientation: e.target.value || null })}
                  placeholder="朝向（如 南北通透）"
                  className="rounded-lg border border-gray-200 bg-white px-2.5 py-1.5 text-xs"
                />
              </div>

              <div className="flex flex-wrap gap-3 text-xs text-gray-700">
                <label className="flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={Boolean(editPayload.hasElevator)}
                    onChange={(e) => setEditPayload({ ...editPayload, hasElevator: e.target.checked })}
                  />
                  有电梯
                </label>
                <label className="flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={Boolean(editPayload.seaView)}
                    onChange={(e) => setEditPayload({ ...editPayload, seaView: e.target.checked })}
                  />
                  可看海
                </label>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-gray-600">房源简介</label>
                <textarea
                  rows={2}
                  value={editPayload.description ?? ""}
                  onChange={(e) => setEditPayload({ ...editPayload, description: e.target.value || null })}
                  className="w-full rounded-lg border border-gray-200 bg-white px-2.5 py-1.5 text-xs"
                />
              </div>

              {activeDraft.hasVideo && (
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-gray-600">
                    AI 视频语义摘要（用于客户选房检索，不含价格）
                  </label>
                  <textarea
                    rows={2}
                    value={editPayload.mediaAiSummary ?? ""}
                    onChange={(e) => setEditPayload({ ...editPayload, mediaAiSummary: e.target.value || null })}
                    className="w-full rounded-lg border border-gray-200 bg-white px-2.5 py-1.5 text-xs"
                  />
                </div>
              )}

              {activeDraft.transcript && (
                <div>
                  <button
                    type="button"
                    onClick={() => setShowTranscript((v) => !v)}
                    className="cursor-pointer text-[11px] font-semibold text-teal-800 underline"
                  >
                    {showTranscript ? "收起原始语音转写" : "查看原始语音转写"}
                  </button>
                  {showTranscript && (
                    <div className="mt-1.5 max-h-32 overflow-y-auto rounded-lg bg-white p-2 text-[11px] leading-relaxed text-gray-600">
                      {activeDraft.transcript}
                    </div>
                  )}
                </div>
              )}

              <div className="space-y-1.5 border-t border-gray-200 pt-2">
                <label className="block text-[11px] font-medium text-gray-600">补充说明后重新识别</label>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={retryNote}
                    onChange={(e) => setRetryNote(e.target.value)}
                    placeholder="如：补一句 建筑面积78平 12楼"
                    className="min-w-0 flex-1 rounded-lg border border-gray-200 bg-white px-2.5 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleRetryDraft}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-teal-200 bg-teal-50 px-2.5 py-1.5 text-[11px] font-semibold text-teal-800 hover:bg-teal-100 disabled:opacity-50"
                  >
                    <RefreshCw className="h-3 w-3" />
                    重跑
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* 底部主操作 */}
          <div className="grid grid-cols-[1fr_2fr] gap-2 pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={handleSaveDraft}
              className="min-h-10 cursor-pointer rounded-xl border border-gray-200 bg-white text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
              暂存草稿
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handlePublishDraft}
              className="min-h-10 cursor-pointer rounded-xl bg-teal-700 text-xs font-semibold text-white shadow-xs hover:bg-teal-800 disabled:opacity-50"
            >
              确认无误，立即上架
            </button>
          </div>
        </div>
      )}

      {/* 3. 待确认草稿列表 */}
      {drafts.length > 0 && (
        <div>
          <div className="mb-2 flex items-center justify-between text-xs font-bold text-gray-700">
            <span>待确认草稿（{drafts.length}）</span>
            {hasPendingExtraction && (
              <span className="inline-flex items-center gap-1 text-[11px] font-normal text-teal-700">
                <Loader2 className="h-3 w-3 animate-spin" />
                AI 识别中…
              </span>
            )}
          </div>
          <div className="space-y-2">
            {drafts.map((d) => {
              const isWorking = d.status === "QUEUED" || d.status === "EXTRACTING";
              const isFailed = d.status === "FAILED";
              return (
                <div
                  key={d.id}
                  className="flex items-center gap-2.5 rounded-xl border border-gray-200/80 bg-white p-2.5 shadow-2xs"
                >
                  <RentalImage
                    src={d.posterUrl}
                    alt={d.titlePreview}
                    className="h-12 w-12 shrink-0 rounded-lg bg-gray-100 object-cover"
                    fallbackClassName="h-12 w-12 shrink-0 rounded-lg"
                    iconClassName="h-4 w-4"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-bold text-gray-900">{d.titlePreview}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px]">
                      {isWorking ? (
                        <span className="rounded-full bg-teal-50 px-2 py-0.5 font-medium text-teal-800">
                          {d.status === "QUEUED" ? "排队中" : "AI 识别中"}
                        </span>
                      ) : isFailed ? (
                        <span className="rounded-full bg-red-50 px-2 py-0.5 font-medium text-red-700">解析失败</span>
                      ) : d.missingCount > 0 ? (
                        <span className="rounded-full bg-amber-50 px-2 py-0.5 font-medium text-amber-800">
                          待补 {d.missingCount} 项
                        </span>
                      ) : (
                        <span className="rounded-full bg-teal-50 px-2 py-0.5 font-medium text-teal-800">可一键上架</span>
                      )}
                      {d.extractionMode && <span className="text-gray-400">{MODE_LABELS[d.extractionMode]}</span>}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {!isWorking && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => openDraft(d.id)}
                        className="cursor-pointer rounded-lg bg-teal-700 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                      >
                        {isFailed ? "手填/重试" : "核对"}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleDiscardDraft(d.id)}
                      title="废弃草稿"
                      className="cursor-pointer rounded-lg border border-gray-200 p-1.5 text-gray-400 hover:border-red-200 hover:bg-red-50 hover:text-red-600"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 4. 我的房源（极简上下架 / 改价 / 复制私域链接） */}
      <div>
        <div className="mb-2 flex items-center gap-1.5 text-xs font-bold text-gray-700">
          <Home className="h-3.5 w-3.5 text-gray-500" />
          我的房源（{properties.length}）
        </div>

        {properties.length === 0 ? (
          <div className="rounded-xl border border-dashed border-gray-200 bg-white/60 py-6 text-center text-xs text-gray-400">
            暂无已上架房源，使用上方 AI 录房快速发布第一套吧
          </div>
        ) : (
          <div className="space-y-2">
            {properties.map((p) => (
              <div key={p.id} className="rounded-xl border border-gray-200/80 bg-white p-3 shadow-2xs">
                {editingPropId === p.id ? (
                  <div className="space-y-2.5">
                    <input
                      type="text"
                      maxLength={80}
                      value={propTitle}
                      onChange={(e) => setPropTitle(e.target.value)}
                      className="w-full rounded-lg border border-gray-200 bg-[#FAF8F5] px-2.5 py-1.5 text-xs focus:border-teal-600 focus:outline-none"
                    />
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <div className="space-y-1 rounded-lg bg-[#FAF8F5] p-2">
                        <label className="flex cursor-pointer items-center gap-1.5 font-medium text-gray-700">
                          <input
                            type="checkbox"
                            checked={propSaleOn}
                            onChange={(e) => setPropSaleOn(e.target.checked)}
                          />
                          出售（万）
                        </label>
                        {propSaleOn && (
                          <input
                            type="number"
                            step="0.1"
                            value={propSaleWan}
                            onChange={(e) => setPropSaleWan(e.target.value)}
                            className="w-full rounded border border-gray-200 bg-white px-2 py-1 text-xs tabular-nums"
                          />
                        )}
                      </div>
                      <div className="space-y-1 rounded-lg bg-[#FAF8F5] p-2">
                        <label className="flex cursor-pointer items-center gap-1.5 font-medium text-gray-700">
                          <input
                            type="checkbox"
                            checked={propRentOn}
                            onChange={(e) => setPropRentOn(e.target.checked)}
                          />
                          日租（元）
                        </label>
                        {propRentOn && (
                          <input
                            type="number"
                            step="1"
                            value={propRentYuan}
                            onChange={(e) => setPropRentYuan(e.target.value)}
                            className="w-full rounded border border-gray-200 bg-white px-2 py-1 text-xs tabular-nums"
                          />
                        )}
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => savePropertyQuickEdit(p.id)}
                        className="flex-1 cursor-pointer rounded-lg bg-teal-700 py-1.5 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                      >
                        保存修改
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingPropId(null)}
                        className="cursor-pointer rounded-lg border border-gray-200 px-3 py-1.5 text-xs text-gray-600"
                      >
                        取消
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="flex items-start gap-2.5">
                      <div className="relative h-14 w-14 shrink-0 overflow-hidden rounded-lg bg-gray-100">
                        <RentalImage
                          src={p.coverUrl}
                          alt={p.title}
                          className="h-full w-full object-cover"
                          fallbackClassName="h-full w-full"
                          iconClassName="h-4 w-4"
                        />
                        {p.hasVideo && (
                          <span className="absolute right-0.5 bottom-0.5 rounded bg-black/65 px-1 text-[9px] font-medium text-white">
                            视频
                          </span>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-bold text-gray-900">{p.title}</span>
                          <span
                            className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                              p.active ? "bg-teal-50 text-teal-800" : "bg-gray-100 text-gray-500"
                            }`}
                          >
                            {p.active ? "在架" : "已下架"}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-gray-500">
                          {p.communityName} · {p.layout} · {p.areaSqm}㎡
                        </div>
                        <div className="mt-1 flex flex-wrap gap-1.5 text-[11px] font-semibold tabular-nums">
                          {p.saleEnabled && p.saleListPriceWan !== null && (
                            <span className="text-amber-800">售 {p.saleListPriceWan} 万</span>
                          )}
                          {p.rentEnabled && p.rentBaseDailyYuan !== null && (
                            <span className="text-teal-800">租 ¥{p.rentBaseDailyYuan}/晚起</span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="mt-2.5 grid grid-cols-2 gap-1.5 border-t border-gray-100 pt-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleTogglePropertyActive(p)}
                        className={`cursor-pointer rounded-lg border py-1.5 text-[11px] font-semibold disabled:opacity-50 ${
                          p.active
                            ? "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100"
                            : "border-teal-200 bg-teal-50 text-teal-800 hover:bg-teal-100"
                        }`}
                      >
                        {p.active ? "下架" : "重新上架"}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => startEditProperty(p)}
                        className="inline-flex cursor-pointer items-center justify-center gap-1 rounded-lg border border-gray-200 bg-white py-1.5 text-[11px] font-medium text-gray-700 hover:bg-gray-50"
                      >
                        <Pencil className="h-3 w-3" />
                        改价
                      </button>
                      <button
                        type="button"
                        onClick={() => copyShareLink(p)}
                        className="inline-flex cursor-pointer items-center justify-center gap-1 rounded-lg border border-gray-200 bg-white py-1.5 text-[11px] font-medium text-gray-700 hover:bg-gray-50"
                      >
                        {copiedPropId === p.id ? <Check className="h-3 w-3 text-teal-700" /> : <Copy className="h-3 w-3" />}
                        {copiedPropId === p.id ? "已复制" : "直达链接"}
                      </button>
                      <button
                        type="button"
                        onClick={() => copyMomentsCopy(p)}
                        className="inline-flex cursor-pointer items-center justify-center gap-1 rounded-lg border border-teal-200 bg-teal-50 py-1.5 text-[11px] font-semibold text-teal-800 hover:bg-teal-100"
                      >
                        {copiedMomentsId === p.id ? <Check className="h-3 w-3 text-teal-700" /> : <Sparkles className="h-3 w-3" />}
                        {copiedMomentsId === p.id ? "已复制" : "朋友圈文案"}
                      </button>
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
