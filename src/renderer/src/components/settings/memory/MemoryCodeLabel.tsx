import type { Translate } from '@/i18n/use-translate'
import { blockerInfo } from './memory-provider-status-presentation'

export function LocalizedCodeText({
  label,
  code
}: {
  label: string
  code?: string
}): React.JSX.Element {
  return (
    <>
      <span>{label}</span>
      {code ? <span className="sr-only">{code}</span> : null}
    </>
  )
}

export function LocalizedBlockers({
  blockers,
  t
}: {
  blockers: readonly string[]
  t: Translate
}): React.JSX.Element {
  return (
    <>
      {blockers.map((blocker) => {
        const info = blockerInfo(blocker, t)
        return (
          <span key={blocker} title={info.code} className="inline-block">
            <LocalizedCodeText label={info.label} code={info.code} />
          </span>
        )
      })}
    </>
  )
}
