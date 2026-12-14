import { HoverTooltip, Text } from '@orbit/design-system'
import { Timer } from 'lucide-react'
import { memo } from 'react'
import type { WeekHours } from '../../shared/schedule'
import { formatMoment, formatRatio, hoursSummary } from './format'
import styles from './UsageCorner.module.css'

/** This week's agent-to-human hours ratio, with the hours and last week's ratio on hover. */
export const RatioChip = memo(function RatioChip({ hours }: { hours: WeekHours }) {
  const ratio = formatRatio(hours.ratio)
  return (
    <HoverTooltip
      inline
      className={styles.item}
      aria-label={hours.ratio === null ? 'Agents and your hours this week: no ratio yet' : `Agents worked ${ratio} your hours this week`}
      content={
        <>
          <div>{`This week ${ratio} · Last week ${formatRatio(hours.previousRatio)}`}</div>
          <div>
            {hoursSummary(hours)} since <span style={{ whiteSpace: 'nowrap' }}>{formatMoment(hours.weekStart, Date.now())}</span>
          </div>
          {hours.ratio === null && <div>None of your scheduled work time has passed yet this week.</div>}
        </>
      }
    >
      <Timer size={14} className={styles.mark} aria-hidden />
      <Text as="span" variant="body-emphasis-sm" tone="tertiary" className={styles.value} aria-hidden>
        {ratio}
      </Text>
    </HoverTooltip>
  )
})
