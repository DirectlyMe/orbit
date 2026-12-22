import * as Dialog from '@radix-ui/react-dialog'
import { Button, Text } from '@orbit/design-system'
import { ChevronRight } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import type { PluginDetails as Details } from '../../shared/plugins/catalog'
import { pluginKey, type InstalledPlugin, type PluginSettingsBridge } from '../../shared/plugins/install'
import { DialogPortal } from '../DialogPortal'
import dialog from '../dialog.module.css'
import styles from './PluginSettings.module.css'

export function PluginRow({ name, summary, official, action, status, actions, children }: {
  name: string; summary: string; official: boolean; action: ReactNode; status?: ReactNode; actions?: ReactNode; children: ReactNode
}) {
  const [expanded, setExpanded] = useState(false)
  return (
    <section aria-label={name} className={styles.item}>
      <div className={styles.heading}>
        <button type="button" className={styles.disclosure} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <ChevronRight size={15} aria-hidden />
          <span>
            <span className={styles.title}>
              <Text variant="body-emphasis-sm">{name}</Text>
              <Text variant="body-sm" tone="secondary" className={official ? styles.accent : undefined}>{official ? 'Official' : 'Custom'}</Text>
            </span>
            <Text variant="body-sm" tone="secondary" className={styles.summary}>{summary}</Text>
            {status}
          </span>
        </button>
        {action}
      </div>
      {actions && <div className={styles.actions}>{actions}</div>}
      {expanded && <div className={styles.details}>{children}</div>}
    </section>
  )
}

function Preview({ name, image }: { name: string; image: string }) {
  const gif = image.startsWith('data:image/gif;base64,')
  if (!gif && !image.startsWith('data:image/png;base64,')) return null
  return (
    <Dialog.Root>
      <Dialog.Trigger className={styles.preview}>
        {!gif && <img src={image} alt="" />}
        <span>{gif ? 'Play preview' : 'View full size'}</span>
      </Dialog.Trigger>
      <DialogPortal>
        <Dialog.Overlay className={dialog.overlay} />
        <Dialog.Content className={dialog.content + ' ' + styles.modal} aria-describedby={undefined}>
          <div className={styles.heading}>
            <Dialog.Title asChild><Text as="h2" variant="body-emphasis-sm">{name} preview</Text></Dialog.Title>
            <Dialog.Close asChild><Button hierarchy="secondary" size="xs">Close</Button></Dialog.Close>
          </div>
          <div className={styles.full}><img src={image} alt={name + ' preview'} /></div>
        </Dialog.Content>
      </DialogPortal>
    </Dialog.Root>
  )
}

export function PluginDescription({ name, details, image, installed, api }: {
  name: string; details: Details; image?: string; installed?: InstalledPlugin; api: PluginSettingsBridge
}) {
  const [preview, setPreview] = useState<string | null>()
  const key = installed && pluginKey(installed.source)
  const version = installed?.manifest.version
  useEffect(() => {
    if (!key || !version || !details.preview) return
    let active = true
    void api.preview(key, version).then(data => {
      if (active) setPreview(data ?? null)
    }, () => { if (active) setPreview(null) })
    return () => { active = false }
  }, [api, key, version, details.preview])
  const data = image ?? preview
  return (
    <div className={styles.description}>
      <Text as="p" variant="body-sm">{details.description}</Text>
      {data && <Preview name={name} image={data} />}
      {data === null && <Text variant="body-sm" tone="secondary">Preview unavailable</Text>}
    </div>
  )
}
