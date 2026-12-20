import { GROUNDS } from '../../../shared/themes'
import { applyVars, colorBytes, isBuiltIn, registerLevel, registerThemes, type ThemeDef } from '../core'
import { defaultColor } from './default'
import { EDITOR_DARK, EDITOR_LIGHT } from './editors'
import { light } from './light'
import { slate } from './slate'

/** A color theme: design-system token overrides (CSS custom properties) put on :root over theme.css. */
export type ColorTheme = ThemeDef<Record<string, string>>

/**
 * The built-in color themes, in the order the picker lists them, darks then lights: Orbit's own first in each, then
 * the editor themes (editors.ts). `default` is theme.css as it is.
 */
export const COLOR_THEMES: readonly ColorTheme[] = [defaultColor, slate, ...EDITOR_DARK, light, ...EDITOR_LIGHT]

/**
 * The color level: a theme's tokens go on :root, and the page's native controls and scrollbars take its light or
 * dark. A theme file for this level has the same shape (its kind is required).
 */
export function register(): void {
  registerThemes(COLOR_THEMES)
  registerLevel<Record<string, string>>({
    level: 'color',
    label: 'Color',
    defaultId: defaultColor.id,
    apply: (def) => {
      applyVars('color', def.data)
      const root = document.documentElement
      const kind = def.kind ?? 'dark'
      root.style.colorScheme = kind
      // The ground other levels key off (the icon hues pick their steps by it).
      root.dataset.themeKind = kind
      root.style.removeProperty('--footer-base')
      if (isBuiltIn(def)) return

      // File themes can be translucent. The page paints its base four times over the window
      // (html, body, #root and .shell), each leaving the same fraction of the ground visible.
      const [r, g, b, alpha] = colorBytes(getComputedStyle(document.body).backgroundColor) ?? [0, 0, 0, 0]
      if (alpha < 255) {
        const visible = (100 * (1 - alpha / 255) ** 4).toFixed(2)
        root.style.setProperty('--footer-base', `color-mix(in srgb, ${GROUNDS[kind].background} ${visible}%, rgb(${r}, ${g}, ${b}))`)
      }
    },
  })
}
