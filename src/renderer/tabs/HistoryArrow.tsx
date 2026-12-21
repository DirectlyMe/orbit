import { Button, DropdownMenu, DropdownMenuList, MenuOption, useDropdown } from '@orbit/design-system'
import { useEffect, useRef, type ComponentProps } from 'react'
import styles from './HistoryButtons.module.css'

export interface HistoryItem {
  index: number
  label: string
  jump(): void
}

export function HistoryArrow({ items = [], blocked, onClick, ...button }: ComponentProps<typeof Button> & {
  items?: HistoryItem[]
  blocked: boolean
}) {
  const menu = useDropdown()
  const timer = useRef<number>()
  const cancel = () => window.clearTimeout(timer.current)
  useEffect(() => cancel, [])
  const enabled = !blocked && !button.disabled && items.length > 0
  useEffect(() => {
    if (!enabled) {
      cancel()
      menu.setOpen(false)
    }
  }, [enabled, menu.setOpen])
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (menu.open) list.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus()
  }, [menu.open])
  return (
    <div className={styles.anchor} ref={menu.rootRef}>
      <Button {...button} ref={menu.triggerRef} aria-haspopup="menu" aria-expanded={menu.open}
        onContextMenu={event => {
          event.preventDefault()
          cancel()
          if (enabled) menu.show()
        }}
        onPointerDown={event => {
          cancel()
          if (enabled && event.button === 0) timer.current = window.setTimeout(menu.show, 450)
        }}
        onPointerLeave={cancel} onPointerUp={cancel} onPointerCancel={cancel}
        onKeyDown={event => {
          if (enabled && (['ArrowDown', 'ArrowUp', 'ContextMenu'].includes(event.key) || (event.shiftKey && event.key === 'F10'))) {
            event.preventDefault()
            menu.show()
          }
        }}
        onClick={event => { if (!menu.open) onClick?.(event) }}
      />
      {menu.open && enabled && (
        <DropdownMenu className={styles.menu} onKeyDown={menu.onMenuKeyDown}>
          <DropdownMenuList role="menu" aria-label={button['aria-label']} ref={list}
            onBlur={event => {
              if (!event.currentTarget.contains(event.relatedTarget)) menu.setOpen(false)
            }}>
            {items.map(({ index, label, jump }, i) => {
              const choose = () => { menu.close(); jump() }
              return <MenuOption key={index} role="menuitem" tabIndex={-1} label={label} onClick={choose}
                onKeyDown={event => {
                  const rows = list.current!.querySelectorAll<HTMLElement>('[role=menuitem]')
                  switch (event.key) {
                    case 'Enter': case ' ': choose(); break
                    case 'ArrowDown': rows[(i + 1) % rows.length].focus(); break
                    case 'ArrowUp': rows[(i + rows.length - 1) % rows.length].focus(); break
                    case 'Home': rows[0].focus(); break
                    case 'End': rows[rows.length - 1].focus(); break
                    default: return
                  }
                  event.preventDefault()
                  event.stopPropagation()
                }} />
            })}
          </DropdownMenuList>
        </DropdownMenu>
      )}
    </div>
  )
}
