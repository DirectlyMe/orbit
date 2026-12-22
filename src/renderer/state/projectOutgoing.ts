import type { OrbitBridge } from '../../shared/types'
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

type Projects = NonNullable<OrbitBridge['claudeProjects']>
type Messages = readonly Outgoing[]

function conversationStore() {
  const listeners = new Set<() => void>()
  let messages: Messages = []
  const update = (change: (list: Messages) => Messages) => {
    messages = change(messages)
    for (const listener of listeners) listener()
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    snapshot: () => messages,
    update,
    put: (message: Outgoing) => update((list) => list.some((o) => o.id === message.id)
      ? list.map((o) => o.id === message.id ? message : o)
      : [...list, message]),
  }
}

// A completion holds only the store it started in. After access ends it cannot repopulate a new store.
const stores = new WeakMap<Projects, Map<string, ReturnType<typeof conversationStore>>>()

export const projectKey = ({ projectId, threadId }: ClaudeProjectConversationRef) => JSON.stringify([projectId, threadId])

export function retainOutgoing(api: Projects, keys: Set<string>) {
  const conversations = stores.get(api)
  if (!conversations) return
  for (const key of conversations.keys()) if (!keys.has(key)) conversations.delete(key)
}

export function useOutgoing(api: Projects, ref: ClaudeProjectConversationRef) {
  let conversations = stores.get(api)
  if (!conversations) stores.set(api, conversations = new Map())
  const key = projectKey(ref)
  let store = conversations.get(key)
  if (!store) conversations.set(key, store = conversationStore())
  const outgoing = useSyncExternalStore(store.subscribe, store.snapshot)
  return { outgoing, put: store.put, update: store.update }
}
