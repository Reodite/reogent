"use client";

import { createContext, useContext } from "react";

/**
 * Sends a message as the student in the conversation the card was pressed in, once any answer
 * in progress has finished. It is dropped if another conversation is showing by then.
 */
export const ChatReplyContext = createContext<((text: string) => void) | null>(null);

export function useChatReply(): ((text: string) => void) | null {
  return useContext(ChatReplyContext);
}

/**
 * What the student wrote after the assistant message holding a card: null while that message
 * is the newest, so the card still waits for an answer; "" when another assistant message
 * followed it instead.
 */
export const ChatAnswerContext = createContext<string | null>(null);

export function useChatAnswer(): string | null {
  return useContext(ChatAnswerContext);
}
