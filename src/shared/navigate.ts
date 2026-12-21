/** Main to renderer: an orbit:// link arrived, so the page takes it with NAVIGATE_PENDING_CHANNEL. Carries nothing. */
export const NAVIGATE_CHANNEL = 'orbit:navigate'
/**
 * Renderer to main: what waits to be shown, cleared as it is taken: a link's session key (`outside:<id>` or `run:<id>`),
 * or RELEASE_NOTES_PLACE.
 */
export const NAVIGATE_PENDING_CHANNEL = 'orbit:navigate:pending'

/** The pending place that opens Settings > Release notes (the menu bar's release notifications), not a session. */
export const RELEASE_NOTES_PLACE = 'settings:releases'

export const HISTORY_SWIPE_CHANNEL = 'orbit:history-swipe'
export type HistorySwipe = 'right' | 'left'

export const HISTORY_COMMAND_CHANNEL = 'orbit:history'
export const HISTORY_AVAILABILITY_CHANNEL = 'orbit:historyAvailability'
export type HistoryDirection = 'back' | 'forward'
export type HistoryMenuState = Record<HistoryDirection, { enabled: boolean; shortcut: string }>
