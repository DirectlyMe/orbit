import { Button, HStack, Text } from '@orbit/design-system'
import { ArrowUp } from 'lucide-react'
import type { KeyboardEvent } from 'react'
import { CLAUDE_PROJECT_MESSAGE_MAX, CLAUDE_PROJECT_MESSAGE_TOO_LONG } from '../../shared/claudeProjects'
import { useDraft, useDraftHolder, type Draft } from '../composer/drafts'
import { composing } from '../composer/keys'
import styles from '../composer/SessionComposer.module.css'

/**
 * The message box of a Claude Project's conversation: words only (no files, pickers, commands or voice), in the look
 * of Orbit's own composer. Enter or Send hands the text to `onSend` and empties the box; Shift+Enter breaks the line,
 * and Enter while an input method composes never sends. Only the person's own key press or click reaches `onSend`:
 * nothing else in Orbit can make this box send.
 */
export function ProjectComposer({ draft, placeholder, onSend }: { draft?: Draft; placeholder: string; onSend(text: string): void }) {
  const [text, setText] = useDraft(useDraftHolder(draft))
  const message = text.trim()
  const tooLong = message.length > CLAUDE_PROJECT_MESSAGE_MAX
  const canSend = message.length > 0 && !tooLong

  const send = () => {
    if (!canSend) return
    onSend(message)
    setText('')
  }
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.shiftKey || composing(e)) return
    e.preventDefault()
    send()
  }

  return (
    <div className={styles.wrap}>
      <div className={styles.surface}>
        <textarea aria-label="Message" rows={1} className={styles.input} placeholder={placeholder} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKeyDown} />
        <div className={styles.row}>
          <span />
          <HStack gap="gap-sm" align="center" className={styles.actions}>
            <Button hierarchy="primary" size="sm" iconOnly startIcon={<ArrowUp />} aria-label="Send" className={styles.round} disabled={!canSend} onClick={send} />
          </HStack>
        </div>
      </div>
      {tooLong && (
        <Text variant="body-xs" tone="system-destructive" className={styles.line}>
          {CLAUDE_PROJECT_MESSAGE_TOO_LONG}
        </Text>
      )}
    </div>
  )
}
