import { Button, useDropdown } from '@orbit/design-system'
import { ClipboardPaste, Plus } from 'lucide-react'
import { useState } from 'react'
import dialogStyles from '../dialog.module.css'
import { MenuList } from '../MenuList'
import type { MenuItem } from '../MenuList'
import { useFilePicker } from './Attachments'
import { ADD_FOLDER, addFolderRows, type FolderMenu } from './FolderSet'
import { labelled } from './labelled'
import { useScreenshots } from './Screenshots'
import styles from './SessionComposer.module.css'
import type { PendingAttachments } from './useAttachments'

const ATTACH_FILES = 'Attach files'

export interface PlusMenuProps {
  focusBox(): void
  run(work: () => Promise<unknown>): Promise<boolean>
  attachments: PendingAttachments
  /** Where the session can take extra folders (useExtraFolders): the Add folder row's. Absent: no Add folder row. */
  folders?: FolderMenu | undefined
  disabled?: boolean
  /** Names the box this `+` belongs to, where another composer shares the screen (ComposerShell's `label`). */
  label?: string
}

/**
 * An available image takes the first slot. The `+` beside it still opens Attach files, Add folder and
 * the Desktop screenshot preference. Where no folder can be added, `+` opens the file picker at once.
 */
export function PlusMenu({ focusBox, run, attachments, folders, disabled, label }: PlusMenuProps) {
  const picker = useFilePicker(attachments)
  const { open, setOpen, close, rootRef, triggerRef } = useDropdown()
  const [showFolders, setShowFolders] = useState(false)
  const { paste, toggle, other } = useScreenshots()
  const attach = (read: () => Promise<File>) => {
    focusBox()
    void attachments.addImage(read)
  }
  const quickPaste = paste && (
    <Button
      hierarchy="ghost"
      size="sm"
      iconOnly
      startIcon={<ClipboardPaste />}
      aria-label={labelled(paste.label, label)}
      title={paste.title}
      disabled={disabled}
      onClick={() => attach(paste.read)}
    />
  )
  if (!folders) {
    return (
      <>
        {quickPaste}
        <Button hierarchy="ghost" size="sm" iconOnly startIcon={<Plus />} aria-label={labelled(ATTACH_FILES, label)} title={ATTACH_FILES} disabled={disabled} onClick={picker.open} />
        {picker.input}
      </>
    )
  }
  const items: MenuItem[] = showFolders
    ? addFolderRows(folders.recent, folders.onAdd, folders.onChoose)
    : [
        { label: ATTACH_FILES, onSelect: picker.open },
        // The pick closes the menu first; this opens it again on the folder rows.
        {
          label: ADD_FOLDER,
          disabled: folders.disabled,
          onSelect: () => {
            setShowFolders(true)
            setOpen(true)
          },
        },
      ]
  if (!showFolders) {
    if (other) items.push({ label: other.label, tooltip: other.title, onSelect: () => attach(other.read) })
    if (toggle) items.push({
      label: toggle.label,
      tooltip: 'Offer the latest screenshot saved to your Desktop for 10 minutes.',
      onSelect: () => void run(toggle.change),
    })
  }
  return (
    <>
      {quickPaste}
      <div ref={rootRef} className={dialogStyles.menuRoot}>
        <Button
          ref={triggerRef}
          hierarchy="ghost"
          size="sm"
          iconOnly
          startIcon={<Plus />}
          aria-label={labelled('Add', label)}
          title="Attach files or add a folder"
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={disabled}
          onClick={() => {
            if (!open) folders.onOpen?.()
            setShowFolders(false)
            setOpen(!open)
          }}
        />
        {/* Keyed by page, so the folder rows take focus as a menu of their own. */}
        {open && <MenuList key={showFolders ? 'folders' : 'add'} label={showFolders ? ADD_FOLDER : 'Add'} items={items} onClose={close} className={styles.menu} />}
        {picker.input}
      </div>
    </>
  )
}
