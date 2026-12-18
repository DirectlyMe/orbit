import { Button, Text } from '@orbit/design-system'
import { ChevronRight } from 'lucide-react'
import { Fragment } from 'react'
import shared from '../shared.module.css'
import styles from './Breadcrumb.module.css'

/** One level of a breadcrumb: its name, as written, and a way there (the last level, the one on screen, needs none). */
export interface Crumb {
  label: string
  onOpen?(): void
}

/**
 * Where the view on screen sits, beside the back and forward buttons: each level above it is a way there, and the last,
 * the one on screen, is plain text. Names show as written (not title-cased), and a long one is cut short with its whole
 * name in its tooltip.
 */
export function Breadcrumb({ levels }: { levels: readonly Crumb[] }) {
  return (
    <nav aria-label="Breadcrumb" className={styles.crumbs}>
      {levels.map(({ label, onOpen }, i) => (
        <Fragment key={i}>
          {i > 0 && <ChevronRight size={12} aria-hidden className={styles.separator} />}
          {i === levels.length - 1 ? (
            <Text variant="body-sm" tone="tertiary" as="span" aria-current="page" title={label} className={styles.current}>
              {label}
            </Text>
          ) : (
            <Button hierarchy="link" size="xs" title={label} className={`${styles.link} ${shared.verbatimControl}`} onClick={onOpen}>
              {label}
            </Button>
          )}
        </Fragment>
      ))}
    </nav>
  )
}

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

/** A Claude Project conversation's place: Home > the project > the thread. */
export function ProjectBreadcrumb({ projectName, threadTitle, onHome, onOpenProjectChat }: ProjectBreadcrumbProps) {
  const project = projectName ?? 'Project chat'
  const home = { label: 'Home', onOpen: onHome }
  return <Breadcrumb levels={threadTitle === null ? [home, { label: project }] : [home, { label: project, onOpen: onOpenProjectChat }, { label: threadTitle }]} />
}
