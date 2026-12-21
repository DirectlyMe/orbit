import { HoverTooltip, Text } from '@orbit/design-system'
import { Timer } from 'lucide-react'
import { memo } from 'react'
import type { ScheduledHours } from './useWeekHours'
import { coverage, hoursSummary } from './format'
import styles from './UsageCorner.module.css'

/** Active agent time as a share of the scheduled workweek. */
export const RatioChip = memo(function RatioChip({ hours }: { hours: ScheduledHours }) {
  const { current, periods, totals, previousTotals, detail } = hoursSummary(hours)
  return (
    <HoverTooltip
      inline
      className={styles.item}
      aria-label={[periods, totals, previousTotals, detail].filter(Boolean).join('. ')}
      content={
        <>
          <div>{periods}</div>
          <div>{totals}</div>
          <div>{previousTotals}</div>
          {detail && <div>{detail}</div>}
          <div>{coverage}</div>
        </>
      }
    >
      <Timer size={14} className={styles.mark} aria-hidden />
      <Text as="span" variant="body-emphasis-sm" tone="tertiary" className={styles.value} aria-hidden>
        {current}
      </Text>
    </HoverTooltip>
  )
})
