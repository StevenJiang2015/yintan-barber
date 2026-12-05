import { Scissors } from "lucide-react";

export default function Splash() {
  return (
    <div className="flex h-dvh items-center justify-center bg-[#FAF8F5]">
      <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-teal-700 text-white shadow-sm">
        <Scissors className="h-6 w-6" />
      </span>
    </div>
  );
}
