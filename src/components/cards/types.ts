import type { ChatMessage, StyleItem } from "@/lib/cards";
import type { Session } from "../api";

export type CardHandlers = {
  session: Session | null;
  busy: boolean;
  onPick: (style: StyleItem) => void;
  onReply: (text: string) => void;
  onBooked: (messages: ChatMessage[]) => void;
  refresh: () => void;
  openGallery: (gender?: string) => void;
};
