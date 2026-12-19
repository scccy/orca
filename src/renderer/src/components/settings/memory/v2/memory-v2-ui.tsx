import { X, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle
} from '@/components/ui/dialog'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'

export type V2TagTone = 'ok' | 'wait' | 'neutral' | 'brand' | 'danger'

const TAG_CLASS: Record<V2TagTone, string> = {
  ok: 'border-status-success-border bg-status-success-background text-status-success',
  wait: 'border-status-warning-border bg-status-warning-background text-status-warning-text',
  neutral: 'border-border bg-muted/60 text-muted-foreground',
  brand: 'border-ai-action-accent/30 bg-ai-action-accent/10 v2-accent-ink',
  danger: 'border-destructive/30 bg-destructive/10 text-destructive'
}

export function V2Tag({
  tone = 'neutral',
  children,
  className
}: {
  tone?: V2TagTone
  children: React.ReactNode
  className?: string
}): React.JSX.Element {
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-md border px-2 py-0.5 text-[12px] leading-4 font-medium ${
        TAG_CLASS[tone]
      }${className ? ` ${className}` : ''}`}
    >
      {children}
    </span>
  )
}

export function V2RoleTag({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <span className="inline-flex shrink-0 items-center rounded border border-border bg-muted/60 px-1.5 py-px text-[11px] leading-4 font-medium text-muted-foreground">
      {children}
    </span>
  )
}

export function V2Info({
  tone = 'default',
  children,
  className,
  ...rest
}: {
  tone?: 'default' | 'tint' | 'warn'
  children: React.ReactNode
  className?: string
} & Omit<React.HTMLAttributes<HTMLDivElement>, 'children' | 'className'>): React.JSX.Element {
  const toneClass =
    tone === 'tint'
      ? 'border-ai-action-accent/25 bg-ai-action-accent/8 text-foreground'
      : tone === 'warn'
        ? 'border-status-warning-border bg-status-warning-background text-status-warning-text'
        : 'border-border bg-muted/40 text-muted-foreground'
  return (
    <div
      {...rest}
      className={`rounded-[10px] border px-4 py-3.5 text-[13px] leading-5 ${
        toneClass
      }${className ? ` ${className}` : ''}`}
    >
      {children}
    </div>
  )
}

export function V2SectionHead({
  title,
  subtitle,
  action
}: {
  title: React.ReactNode
  subtitle?: React.ReactNode
  action?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="mb-3.5 flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
      <div className="min-w-0">
        <h2 className="text-[17px] leading-6 font-semibold tracking-[-0.01em] text-foreground">
          {title}
        </h2>
        {subtitle ? (
          <p className="mt-1 text-[13px] leading-5 text-muted-foreground">{subtitle}</p>
        ) : null}
      </div>
      {action ? <div className="flex flex-wrap items-center gap-2">{action}</div> : null}
    </div>
  )
}

export function V2ToggleRow({
  id,
  label,
  description,
  checked,
  disabled,
  onChange
}: {
  id: string
  label: React.ReactNode
  description?: React.ReactNode
  checked: boolean
  disabled?: boolean
  onChange: (next: boolean) => void
}): React.JSX.Element {
  return (
    <div className="flex items-start justify-between gap-4 py-3">
      <div className="min-w-0">
        <label htmlFor={id} className="text-[13.5px] leading-5 font-medium text-foreground">
          {label}
        </label>
        {description ? (
          <p className="mt-1 text-[12.5px] leading-4.5 text-muted-foreground">{description}</p>
        ) : null}
      </div>
      <Switch
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        className="mt-0.5"
      />
    </div>
  )
}

export function V2Panel({
  children,
  className,
  ...rest
}: {
  children: React.ReactNode
  className?: string
} & Omit<React.HTMLAttributes<HTMLDivElement>, 'children' | 'className'>): React.JSX.Element {
  return (
    <div
      {...rest}
      className={`rounded-[13px] border border-border bg-card shadow-xs ${className ?? ''}`}
    >
      {children}
    </div>
  )
}

export function V2Modal({
  open,
  onOpenChange,
  title,
  titleHint,
  footer,
  widthClass = 'sm:max-w-[456px]',
  children,
  busy,
  description
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  titleHint?: React.ReactNode
  footer?: React.ReactNode
  widthClass?: string
  children: React.ReactNode
  busy?: boolean
  description?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && busy) {
          return
        }
        onOpenChange(next)
      }}
    >
      <DialogContent
        size="flush"
        showCloseButton={false}
        busy={Boolean(busy)}
        className={`flex max-h-[min(88vh,760px)] flex-col overflow-hidden ${widthClass}`}
      >
        <div className="v2-memory contents">
          <div className="flex items-start justify-between gap-3 px-6 pt-5">
            <div className="min-w-0">
              <DialogTitle asChild>
                <h2 className="text-[18px] leading-6 font-semibold text-foreground">{title}</h2>
              </DialogTitle>
              {description ? (
                <DialogDescription asChild>
                  <p className="mt-1.5 text-[13px] leading-5 text-muted-foreground">
                    {description}
                  </p>
                </DialogDescription>
              ) : null}
              {titleHint ? (
                <div className="mt-1.5 text-[13px] text-muted-foreground">{titleHint}</div>
              ) : null}
            </div>
            <DialogClose asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={busy}
                aria-label={t('common.close', 'Close')}
              >
                <X className="size-4" />
              </Button>
            </DialogClose>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-4 pb-5 scrollbar-sleek">
            {children}
          </div>
          {footer ? (
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-6 py-4">
              {footer}
            </div>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function V2Field({
  label,
  htmlFor,
  hint,
  children
}: {
  label: React.ReactNode
  htmlFor?: string
  hint?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="space-y-1.5">
      <label
        htmlFor={htmlFor}
        className="block text-[13px] leading-4.5 font-medium text-foreground"
      >
        {label}
      </label>
      {children}
      {hint ? <p className="text-[12px] leading-4 text-muted-foreground">{hint}</p> : null}
    </div>
  )
}

export function V2Details({
  summary,
  children
}: {
  summary: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <details className="group border-t border-border pt-4">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[13px] text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50 marker:hidden">
        <span>{summary}</span>
        <ChevronRight
          aria-hidden="true"
          className="size-3.5 shrink-0 transition-transform group-open:rotate-90"
        />
      </summary>
      <div className="mt-3 text-[12.5px] leading-5 text-muted-foreground">{children}</div>
    </details>
  )
}

export function V2StatusDot({ tone }: { tone: 'ok' | 'wait' | 'muted' }): React.JSX.Element {
  const toneClass =
    tone === 'ok'
      ? 'bg-status-success'
      : tone === 'wait'
        ? 'bg-status-warning-text'
        : 'bg-muted-foreground/60'
  return (
    <span
      aria-hidden="true"
      className={`inline-block size-1.5 shrink-0 rounded-full ${toneClass}`}
    />
  )
}

export function V2KeyBadge({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <span className="inline-flex max-w-full items-center truncate rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11.5px] font-normal text-muted-foreground">
      {children}
    </span>
  )
}
