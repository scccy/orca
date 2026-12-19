import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { MemoryProjectArt } from './memory-v2-arts'
import { V2SectionHead } from './memory-v2-ui'

export function ProjectEmptyHero({
  providerUsable,
  onCreate
}: {
  providerUsable: boolean
  onCreate: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const steps = [
    {
      title: t('settings.memory.v2.guideStep1Title', 'Create shared knowledge base'),
      desc: t(
        'settings.memory.v2.guideStep1Desc',
        'Choose a project and create a shared L3 knowledge base.'
      )
    },
    {
      title: t('settings.memory.v2.guideStep2Title', 'Link bot memory banks'),
      desc: t(
        'settings.memory.v2.guideStep2Desc',
        'Select connected memory banks so their bots can read project knowledge read-only.'
      )
    },
    {
      title: t('settings.memory.v2.guideStep3Title', 'Designate manager PRBot'),
      desc: t(
        'settings.memory.v2.guideStep3Desc',
        'Choose a PRBot to manage the project. Each PRBot can manage only one project.'
      )
    }
  ]
  return (
    <>
      <section className="v2-kb-intro relative isolate flex min-h-[210px] items-center overflow-hidden rounded-2xl border px-8 py-8 @max-[650px]:min-h-[191px] @max-[650px]:px-5 @max-[650px]:py-6">
        <div className="relative z-[1] w-[55%] max-w-full @max-[650px]:w-[64%] @max-[500px]:w-[60%] @max-[370px]:w-full">
          <h2 className="text-[22px] leading-tight font-semibold tracking-[-0.01em] text-foreground">
            {t('settings.memory.v2.projectHeroTitle', 'Shared project knowledge base')}
          </h2>
          <p className="mt-2 mb-5 text-[13.5px] leading-5.5 text-muted-foreground">
            {t(
              'settings.memory.v2.projectHeroDesc',
              'The same project knowledge can be read by multiple bots. A PRBot manages the project.'
            )}
          </p>
          <Button
            type="button"
            variant="theme-accent"
            size="sm"
            disabled={!providerUsable}
            data-testid="v2-project-create"
            onClick={onCreate}
          >
            <Plus className="size-4" />
            {t('settings.memory.v2.createKbAction', 'Create shared knowledge base')}
          </Button>
        </div>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-0 right-[1%] h-full w-[46%] @max-[650px]:w-[45%] @max-[500px]:right-[-2%] @max-[370px]:hidden"
        >
          <MemoryProjectArt />
        </div>
      </section>
      <div className="mt-6">
        <V2SectionHead title={t('settings.memory.v2.flowGuideTitle', 'Setup flow')} />
        <section
          className="grid grid-cols-3 overflow-hidden rounded-[14px] border border-border bg-card px-0 py-5 shadow-xs @max-[650px]:grid-cols-1 @max-[650px]:px-4 @max-[650px]:py-0"
          aria-label={t('settings.memory.v2.flowGuideTitle', 'Setup flow')}
        >
          {steps.map((item, index) => (
            <article
              key={item.title}
              className={`min-w-0 px-6 @max-[650px]:px-0 @max-[650px]:py-3.5 ${
                index > 0
                  ? 'border-l border-border @max-[650px]:border-t @max-[650px]:border-l-0'
                  : ''
              }`}
            >
              <div className="flex items-center gap-2.5">
                <span
                  className={`inline-flex size-[22px] shrink-0 items-center justify-center rounded-full text-[12px] font-semibold ${
                    index === 0
                      ? 'bg-ai-action-accent text-primary-foreground'
                      : 'bg-ai-action-accent/10 v2-accent-ink'
                  }`}
                >
                  {index + 1}
                </span>
                <h3 className="text-[14px] leading-5 font-semibold text-foreground">
                  {item.title}
                </h3>
              </div>
              <p className="mt-2 text-[12.8px] leading-5 text-muted-foreground">{item.desc}</p>
            </article>
          ))}
        </section>
      </div>
    </>
  )
}
