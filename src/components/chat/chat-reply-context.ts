"use client";

import { createContext, useContext } from "react";

/** Sends a message as the student in the open conversation, once any answer in progress has finished. */
export const ChatReplyContext = createContext<((text: string) => void) | null>(null);

export function useChatReply(): ((text: string) => void) | null {
  return useContext(ChatReplyContext);
}
