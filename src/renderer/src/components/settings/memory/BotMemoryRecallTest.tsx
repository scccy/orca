import { useState } from 'react'
import { Loader2, Search } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import type { MemoryProviderTestRecallResult } from '../../../../../shared/memory-providers'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { testBotMemoryRecall } from '@/runtime/memory-providers/memory-providers-client'
import { runWithFinally } from './memory-provider-presentation'

type BotMemoryRecallTestProps = {
  target: RuntimeClientTarget
  botId: string
  providerId: string
  disabled?: boolean
}

export function BotMemoryRecallTest({
  target,
  botId,
  providerId,
  disabled = false
}: BotMemoryRecallTestProps): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<MemoryProviderTestRecallResult | null>(null)

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const trimmed = query.trim()
    if (!trimmed) {
      return
    }
    setRunning(true)
    setError(null)
    await runWithFinally(
      async () => {
        try {
          const response = await testBotMemoryRecall(target, {
            botId,
            providerId,
            query: trimmed
          })
          setResult(response)
        } catch (err) {
          setResult(null)
          setError(err instanceof Error ? err.message : String(err))
        }
      },
      () => setRunning(false)
    )
  }

  return (
    <div className="space-y-3">
      <form onSubmit={(event) => void handleSubmit(event)} className="flex items-center gap-2">
        <Input
          type="text"
          density="compact"
          value={query}
          disabled={disabled || running}
          placeholder={t(
            'settings.memory.recallQueryPlaceholder',
            'Enter keywords to test memory recall…'
          )}
          onChange={(event) => setQuery(event.target.value)}
          className="flex-1"
        />
        <Button
          type="submit"
          variant="secondary"
          size="sm"
          disabled={disabled || running || !query.trim()}
        >
          {running ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Search className="size-3.5" />
          )}
          {t('settings.memory.testRecallAction', 'Test recall')}
        </Button>
      </form>

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}

      {result ? (
        <div className="space-y-2 rounded-lg border border-border bg-card/50 p-3">
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              {t('settings.memory.recallHitCount', '{{count}} hits', {
                count: result.items.length,
                defaultValue_one: '{{count}} hit'
              })}
            </span>
            <span className="font-mono">
              {t('settings.memory.latencyMs', '{{ms}} ms', { ms: result.tookMs })}
            </span>
          </div>
          {result.items.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t('settings.memory.recallNoHits', 'No memory entries matched this query.')}
            </p>
          ) : (
            <div className="space-y-2">
              {result.items.map((item) => (
                <div
                  key={item.id ?? item.uri ?? item.content}
                  className="space-y-1 rounded-md border border-border/70 bg-background/60 p-2.5"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    {item.scope ? <Badge variant="compactOutline">{item.scope}</Badge> : null}
                    {typeof item.score === 'number' ? (
                      <Badge variant="compactMuted">
                        {t('settings.memory.recallScore', 'Score {{score}}', {
                          score: item.score.toFixed(2)
                        })}
                      </Badge>
                    ) : null}
                    {item.uri ? (
                      <code className="truncate font-mono text-2xs text-muted-foreground">
                        {item.uri}
                      </code>
                    ) : null}
                  </div>
                  <p className="text-xs leading-relaxed text-foreground">{item.content}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  )
}
