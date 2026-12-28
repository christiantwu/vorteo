import { create } from "zustand";

/** State for opening All open questions from anywhere in the app, optionally focused on one item. */
interface QuestionFocusState {
  open: boolean;
  requestedKey: string | null;
}

export const useQuestionFocusRequest = create<QuestionFocusState>(() => ({
  open: false,
  requestedKey: null,
}));

export function globalQuestionKey(target: {
  serverId: string;
  agentId: string;
  questionId: string;
}): string {
  return `${target.serverId}:${target.agentId}:${target.questionId}`;
}

/** Opens the global All open questions modal from anywhere in the app. */
export function requestGlobalQuestionsModal(): void {
  useQuestionFocusRequest.setState({ open: true, requestedKey: null });
}

/** Opens All open questions on this question, from anywhere in the app. */
export function requestQuestionFocus(target: {
  serverId: string;
  agentId: string;
  questionId: string;
}): void {
  useQuestionFocusRequest.setState({ open: true, requestedKey: globalQuestionKey(target) });
}

export function clearQuestionFocusRequest(): void {
  useQuestionFocusRequest.setState({ open: false, requestedKey: null });
}
