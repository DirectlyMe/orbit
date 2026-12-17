import { Button, Text } from '@orbit/design-system'
import { ChevronRight } from 'lucide-react'
import shared from '../shared.module.css'
import styles from './ProjectBreadcrumb.module.css'

export interface ProjectBreadcrumbProps {
  /** The project's name, as written; null until the projects are read. */
  projectName: string | null
  /** The open thread's title; null on the project chat itself. */
  threadTitle: string | null
  /** Goes to the board. */
  onHome(): void
  /** Opens the project's chat (only offered from a thread). */
  onOpenProjectChat(): void
}

/**
 * Where a Claude Project conversation sits, beside the back and forward buttons: Home > the project > the thread. Each
 * level above the one on screen goes there; the one on screen is plain text. Names show as written (not title-cased),
 * and a long one is cut short with its whole name in its tooltip.
 */
export function ProjectBreadcrumb({ projectName, threadTitle, onHome, onOpenProjectChat }: ProjectBreadcrumbProps) {
  const project = projectName ?? 'Project chat'
  const separator = <ChevronRight size={12} aria-hidden className={styles.separator} />
  const current = (label: string) => (
    <Text variant="body-sm" tone="tertiary" as="span" aria-current="page" title={label} className={styles.current}>
      {label}
    </Text>
  )
  return (
    <nav aria-label="Breadcrumb" className={styles.crumbs}>
      <Button hierarchy="link" size="xs" className={styles.link} onClick={onHome}>
        Home
      </Button>
      {separator}
      {threadTitle === null ? (
        current(project)
      ) : (
        <>
          <Button hierarchy="link" size="xs" title={project} className={`${styles.link} ${shared.verbatimControl}`} onClick={onOpenProjectChat}>
            {project}
          </Button>
          {separator}
          {current(threadTitle)}
        </>
      )}
    </nav>
  )
}
