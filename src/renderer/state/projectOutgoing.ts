import { useSyncExternalStore } from 'react'
import type { ClaudeProjectConversationRef, ClaudeProjectMessage, ClaudeProjectRefusal } from '../../shared/claudeProjects'

/**
 * A message the person sent in a Claude Project conversation that the conversation does not show yet: going out, not
 * sent (with why; `unsure` when it may have landed all the same, `refusal` when claude.ai refused it so sending it again
 * cannot help, `strayed` naming where a reply went when it landed outside its thread, so it exists there and is never
 * sent again), or accepted (`message`, claude.ai's copy, shown among the rest until a read brings it). `id` is its
 * client_message_id, made once when it is sent and reused by Send again, so claude.ai keeps one message however many
 * tries reach it.
 */
export type Outgoing = { id: string; text: string } & (
  | { state: 'sending' }
  | { state: 'failed'; error: string; unsure: boolean; refusal?: ClaudeProjectRefusal; strayed?: ClaudeProjectConversationRef }
  | { state: 'sent'; message: ClaudeProjectMessage }
)

const NONE: readonly Outgoing[] = []
/** By conversation, for this window's life: leaving a conversation keeps what is still going out or was not sent. */
const byConversation = new Map<string, readonly Outgoing[]>()
const listeners = new Set<() => void>()

const keyOf = ({ projectId, threadId }: ClaudeProjectConversationRef): string => `${projectId}:${threadId ?? ''}`

/** Changes one conversation's outgoing messages. */
export function updateOutgoing(ref: ClaudeProjectConversationRef, change: (list: readonly Outgoing[]) => readonly Outgoing[]): void {
  const key = keyOf(ref)
  const next = change(byConversation.get(key) ?? NONE)
  if (next.length === 0) byConversation.delete(key)
  else byConversation.set(key, next)
  for (const l of listeners) l()
}

/** Puts `o` in place of the message with its id, or after the rest. */
export const putOutgoing = (ref: ClaudeProjectConversationRef, o: Outgoing): void =>
  updateOutgoing(ref, (list) => (list.some((x) => x.id === o.id) ? list.map((x) => (x.id === o.id ? o : x)) : [...list, o]))

/** One conversation's outgoing messages, oldest first. */
export function useOutgoing(ref: ClaudeProjectConversationRef): readonly Outgoing[] {
  const key = keyOf(ref)
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => byConversation.get(key) ?? NONE,
  )
}

/** Forgets every conversation's (tests). */
export function resetOutgoing(): void {
  byConversation.clear()
  for (const l of listeners) l()
}
