import { HoverTooltip, Text } from '@orbit/design-system'
import { Timer } from 'lucide-react'
import { memo } from 'react'
import type { WeekHours } from '../../shared/schedule'
import { coverage, formatRatio, hoursSummary } from './format'
import styles from './UsageCorner.module.css'

/** Active agent time as a share of week-to-date capacity. */
export const RatioChip = memo(function RatioChip({ hours }: { hours: WeekHours }) {
  const ratio = formatRatio(hours.ratio)
  return (
    <HoverTooltip
      inline
      className={styles.item}
      aria-label={hours.ratio === null ? `No weekly capacity. ${hoursSummary(hours)}` : `Agents worked ${ratio} of weekly capacity so far. ${hoursSummary(hours)}`}
      content={
        <>
          <div>{`This week ${ratio} · Last week ${formatRatio(hours.previousRatio)}`}</div>
          <div>{hoursSummary(hours)}</div>
          <div>Each weekday counts from midnight Eastern.</div>
          {hours.ratio === null && <div>No eligible hours after planned leave.</div>}
          {hours.partial && <div>Some execution records are incomplete.</div>}
          <div>{coverage}</div>
        </>
      }
    >
      <Timer size={14} className={styles.mark} aria-hidden />
      <Text as="span" variant="body-emphasis-sm" tone="tertiary" className={styles.value} aria-hidden>
        {ratio}{hours.partial && '*'}
      </Text>
    </HoverTooltip>
  )
})
