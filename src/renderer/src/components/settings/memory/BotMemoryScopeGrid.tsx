import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { useTranslate } from '@/i18n/use-translate'
import type { MemoryScopeBinding } from '../../../../../shared/memory-providers'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { describeBotMemoryScopes } from '@/runtime/memory-providers/memory-providers-client'
import { runWithFinally, scopePermissionBadgeInfo } from './memory-provider-presentation'

type BotMemoryScopeGridProps = {
  target: RuntimeClientTarget
  botId: string
  providerId: string
  refreshToken?: number
}

export function BotMemoryScopeGrid({
  target,
  botId,
  providerId,
  refreshToken = 0
}: BotMemoryScopeGridProps): React.JSX.Element {
  const t = useTranslate()
  const [scopes, setScopes] = useState<MemoryScopeBinding[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let canceled = false
    const load = async (): Promise<void> => {
      await runWithFinally(
        async () => {
          try {
            const result = await describeBotMemoryScopes(target, { botId, providerId })
            if (!canceled) {
              setScopes(result.scopes)
              setError(null)
            }
          } catch (err) {
            if (!canceled) {
              setScopes([])
              setError(err instanceof Error ? err.message : String(err))
            }
          }
        },
        () => {
          if (!canceled) {
            setLoading(false)
          }
        }
      )
    }
    void load()
    return () => {
      canceled = true
    }
  }, [botId, providerId, refreshToken, target])

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground" role="status">
        <Loader2 className="size-3.5 animate-spin" />
        <span>{t('settings.memory.scopesLoading', 'Resolving memory scopes…')}</span>
      </div>
    )
  }

  if (error) {
    return (
      <p role="alert" className="text-xs text-destructive">
        {error}
      </p>
    )
  }

  if (scopes.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        {t('settings.memory.scopesEmpty', 'This plugin returned no active memory scopes.')}
      </p>
    )
  }

  return (
    <div data-testid="memory-scope-grid" className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
      {scopes.map((scope) => {
        const permission = scopePermissionBadgeInfo(scope.permission, t)
        return (
          <div
            key={scope.id}
            data-testid="memory-scope-card"
            className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border bg-card/60 p-3"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-[13px] font-medium text-foreground">
                {scope.label}
              </span>
              <Badge variant={permission.variant}>{permission.label}</Badge>
            </div>
            {scope.location ? (
              <code className="truncate rounded bg-muted/40 px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
                {scope.location}
              </code>
            ) : null}
            {scope.description ? (
              <p className="text-xs leading-4 text-muted-foreground">{scope.description}</p>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
