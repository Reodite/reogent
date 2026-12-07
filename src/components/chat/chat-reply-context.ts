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

/**
 * How many plan-change cards the assistant message holding a card shows. With more than one,
 * a card's reply names the changes it answers, so the assistant can tell them apart.
 */
export const ChatPlanCardsContext = createContext(1);

export function useChatPlanCards(): number {
  return useContext(ChatPlanCardsContext);
}

/**
 * The names of the plan-change cards in the assistant message holding a card, by the card's
 * call key. A name stays the same when the conversation loads again, so the card's press can
 * be remembered across reloads. Empty until the conversation has a saved session.
 */
export const ChatPlanCardIdsContext = createContext<ReadonlyMap<string, string> | null>(null);

export function useChatPlanCardId(callKey: string | undefined): string | null {
  const ids = useContext(ChatPlanCardIdsContext);
  return (callKey && ids?.get(callKey)) || null;
}
