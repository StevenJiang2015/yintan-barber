"use client";

import { useState } from "react";
import { Clock, MapPin, Navigation, Phone, Scissors } from "lucide-react";
import { MapNavSheet } from "@/components/MapNavSheet";
import type { HaircutCard } from "../cards";

export function ShopCard({ card }: { card: Extract<HaircutCard, { type: "shop" }> }) {
  const s = card.shop;
  const [navOpen, setNavOpen] = useState(false);
  return (
    <div className="w-full max-w-[320px] rounded-2xl border border-gray-200/80 bg-white p-4 shadow-sm">
      <div className="flex items-center gap-2">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-teal-700 text-white">
          <Scissors className="h-3.5 w-3.5" />
        </span>
        <span className="text-[15px] font-bold text-gray-900">{s.name}</span>
      </div>
      <div className="mt-3 space-y-1.5 text-xs text-gray-600">
        <div className="flex items-start gap-1.5">
          <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-teal-700" />
          <span>{s.address}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <Clock className="h-3.5 w-3.5 shrink-0 text-teal-700" />
          <span className="tabular-nums">{s.hoursText}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <Phone className="h-3.5 w-3.5 shrink-0 text-teal-700" />
          <span className="tabular-nums">{s.phone}</span>
        </div>
      </div>
      <div className="mt-3.5 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => setNavOpen(true)}
          className="flex min-h-10 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-teal-700 text-xs font-semibold text-white shadow-xs transition hover:bg-teal-800 active:scale-[0.98]"
        >
          <Navigation className="h-3.5 w-3.5" />
          一键导航
        </button>
        <a
          href={`tel:${s.phone}`}
          className="flex min-h-10 items-center justify-center gap-1.5 rounded-xl border border-gray-200 bg-gray-50 text-xs font-semibold text-gray-800 transition hover:bg-gray-100 active:scale-[0.98]"
        >
          <Phone className="h-3.5 w-3.5 text-teal-700" />
          一键拨号
        </a>
      </div>
      <MapNavSheet
        open={navOpen}
        onClose={() => setNavOpen(false)}
        name={s.name}
        address={s.address}
        lat={s.lat}
        lng={s.lng}
      />
    </div>
  );
}
