import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import {
  mergeMessages,
  type ClaudeProjectConversationRef,
  type ClaudeProjectMessage,
  type ClaudeProjectSendResult,
} from '../../shared/claudeProjects'
import { errorMessage } from '../../shared/errors'
import type { OrbitBridge } from '../../shared/types'
import { useOutgoing, type Outgoing } from './projectOutgoing'

type Projects = NonNullable<OrbitBridge['claudeProjects']>
type Attempt = Pick<Outgoing, 'id' | 'text'>

const uncertain = (error: string): ClaudeProjectSendResult => ({ ok: false, unsure: true, error })

function isConfirmation(message: ClaudeProjectMessage): boolean {
  return !!message && message.from === 'person' && typeof message.id === 'string' && !!message.id.trim()
    && typeof message.text === 'string' && (message.at === null || typeof message.at === 'string')
    && Array.isArray(message.files) && message.files.every((file) => typeof file === 'string')
    && Array.isArray(message.links) && message.links.every((link) => typeof link?.title === 'string' && typeof link.url === 'string')
}

// A rejected transport or incomplete acknowledgement cannot prove that a write failed.
async function sendOnce(api: Projects, ref: ClaudeProjectConversationRef, { id, text }: Attempt): Promise<ClaudeProjectSendResult> {
  try {
    const result = await api.send(ref, id, text)
    if (result?.ok === false && typeof result.error === 'string') {
      if (result.strayed || result.refusal) return result
      return result.statusCode && result.statusCode >= 500 ? uncertain(result.error) : result
    }
    if (result?.ok === true && isConfirmation(result.message)) return result
    return uncertain('Orbit did not receive a valid delivery confirmation.')
  } catch (error) {
    return uncertain(errorMessage(error))
  }
}

export function useProjectDelivery(
  api: Projects,
  conversation: ClaudeProjectConversationRef,
  readMessages: ClaudeProjectMessage[] | null,
  archived: boolean | null,
  onPossibleDelivery: () => void,
) {
  const { projectId, threadId } = conversation
  const { outgoing, put, update } = useOutgoing(api, conversation)
  const refusedArchived = outgoing.some((o) => o.state === 'failed' && o.refusal === 'archived')
  const canSend = archived === false && !refusedArchived && !!projectId && (threadId === null || !!threadId)

  // Equal text is common. Only the provider's confirmed message ID retires a send.
  const ids = useMemo(() => new Set(readMessages?.map((m) => m.id)), [readMessages])
  const messages = useMemo(() => {
    const sent = outgoing.flatMap((o) => o.state === 'sent' && !ids.has(o.message.id) ? [o.message] : [])
    return sent.length ? mergeMessages(sent, readMessages ?? []) : readMessages
  }, [outgoing, readMessages, ids])
  useEffect(() => {
    const shown = (o: Outgoing) => o.state === 'sent' && ids.has(o.message.id)
    if (outgoing.some(shown)) update((list) => list.filter((o) => !shown(o)))
  }, [ids, outgoing, update])

  // The originating store keeps the result across navigation. Only a still-open view may start a read.
  const active = useRef(0)
  useLayoutEffect(() => () => { active.current++ }, [api, projectId, threadId, canSend])
  const deliver = useCallback(async ({ id, text }: Attempt) => {
    if (!canSend) return
    const started = active.current
    put({ id, text, state: 'sending' })
    const result = await sendOnce(api, { projectId, threadId }, { id, text })
    if (result.ok) {
      put({ id, text, state: 'sent', message: result.message })
    } else {
      const { error, refusal, strayed, unsure } = result
      put({ id, text, state: 'failed', error, refusal, strayed, unsure: !!unsure && !strayed && !refusal })
      if (!unsure || strayed || refusal) return
    }
    if (started === active.current) onPossibleDelivery()
  }, [api, canSend, projectId, threadId, put, onPossibleDelivery])

  const retryable = (o: Outgoing) => canSend && o.state === 'failed' && !o.refusal && !o.strayed
  const retry = async (o: Outgoing) => {
    if (retryable(o)) await deliver(o)
  }
  const dismiss = (id: string) => update((list) => list.filter((o) => o.id !== id))
  const send = (text: string) => void deliver({ id: crypto.randomUUID(), text })
  return { messages, outgoing, canSend, refusedArchived, retryable, retry, dismiss, send }
}
