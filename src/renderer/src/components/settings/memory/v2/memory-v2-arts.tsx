export function MemoryHeroArt(): React.JSX.Element {
  return (
    <svg
      className="pointer-events-none absolute top-0 right-[2%] h-full w-[39%] max-w-[340px] @max-[650px]:right-[-2%] @max-[535px]:h-[85%] @max-[535px]:w-[44%] @max-[535px]:opacity-70 @max-[355px]:hidden"
      viewBox="0 0 370 192"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="v2-face" x1=".12" y1=".15" x2=".93" y2=".82">
          <stop stopColor="var(--ai-action-accent)" stopOpacity=".55" />
          <stop offset=".55" stopColor="var(--ai-action-accent)" stopOpacity=".82" />
          <stop offset="1" stopColor="var(--ai-action-accent)" />
        </linearGradient>
        <linearGradient id="v2-side" x1="0" x2="1">
          <stop stopColor="var(--ai-action-accent)" stopOpacity=".32" />
          <stop offset=".5" stopColor="var(--ai-action-accent)" stopOpacity=".62" />
          <stop offset="1" stopColor="var(--ai-action-accent)" stopOpacity=".42" />
        </linearGradient>
        <linearGradient id="v2-glass" x1="0" y1=".1" x2=".9" y2="1">
          <stop stopColor="var(--background)" stopOpacity=".96" />
          <stop offset=".5" stopColor="var(--background)" stopOpacity=".82" />
          <stop offset="1" stopColor="var(--ai-action-accent)" stopOpacity=".3" />
        </linearGradient>
        <linearGradient id="v2-edge" x1="0" x2="1">
          <stop stopColor="var(--ai-action-accent)" stopOpacity=".35" />
          <stop offset=".5" stopColor="var(--background)" stopOpacity=".7" />
          <stop offset="1" stopColor="var(--ai-action-accent)" stopOpacity=".3" />
        </linearGradient>
        <filter id="v2-blur" x="-50%" y="-70%" width="200%" height="250%">
          <feGaussianBlur stdDeviation="8" />
        </filter>
        <path
          id="v2-plate"
          d="M113 59Q103 54 113 48L178 15Q190 9 202 15L267 48Q277 53 267 59L202 93Q190 99 178 93Z"
        />
        <path id="v2-lip" d="M108 53v11q0 3 5 6l65 34q12 6 24 0l65-34q5-3 5-6V53Z" />
        <g id="v2-via">
          <circle
            r="6.5"
            stroke="var(--ai-action-accent)"
            strokeOpacity=".45"
            fill="var(--background)"
          />
          <circle r="3" fill="var(--ai-action-accent)" fillOpacity=".7" />
        </g>
      </defs>
      <g
        stroke="var(--ai-action-accent)"
        strokeOpacity=".3"
        strokeWidth="1.2"
        strokeLinejoin="round"
      >
        <path
          d="m33 62 42 22v18l73 38m83-73 54-28h22m-82 83 43 22h31l44 22"
          strokeDasharray="4 4"
        />
        <path
          d="M3 142h42l47-24 10-5 32-16m128-9 52 27h51M116 20l35 18m-38 124 28-15"
          opacity=".78"
        />
      </g>
      <g>
        <use href="#v2-via" x="33" y="62" />
        <use href="#v2-via" x="307" y="39" />
        <use href="#v2-via" x="299" y="144" />
      </g>
      <g fill="var(--ai-action-accent)" fillOpacity=".5">
        <circle cx="45" cy="142" r="3" />
        <circle cx="314" cy="115" r="3" />
        <circle cx="116" cy="20" r="2.5" />
        <circle cx="113" cy="162" r="2.5" />
      </g>
      <g transform="translate(0 76)" filter="url(#v2-blur)" opacity=".22">
        <use href="#v2-plate" fill="var(--ai-action-accent)" />
      </g>
      <g transform="translate(0 62)">
        <use href="#v2-lip" fill="url(#v2-edge)" />
        <use href="#v2-plate" fill="url(#v2-glass)" stroke="var(--background)" strokeWidth="1.6" />
      </g>
      <g transform="translate(0 46)" filter="url(#v2-blur)" opacity=".2">
        <use href="#v2-plate" fill="var(--ai-action-accent)" />
      </g>
      <g transform="translate(0 34)">
        <use href="#v2-lip" fill="url(#v2-side)" />
        <use
          href="#v2-plate"
          fill="url(#v2-face)"
          stroke="var(--background)"
          strokeOpacity=".5"
          strokeWidth="1.4"
        />
      </g>
      <g transform="translate(0 18)" filter="url(#v2-blur)" opacity=".26">
        <use href="#v2-plate" fill="var(--ai-action-accent)" />
      </g>
      <g transform="translate(0 5)">
        <use href="#v2-lip" fill="url(#v2-side)" />
        <use
          href="#v2-plate"
          fill="url(#v2-face)"
          stroke="var(--background)"
          strokeOpacity=".7"
          strokeWidth="1.6"
        />
        <use
          href="#v2-plate"
          transform="translate(19 5.4) scale(.9)"
          stroke="var(--background)"
          strokeOpacity=".3"
        />
        <path d="m159 48 31-15 31 15-31 15Z" fill="var(--background)" fillOpacity=".92" />
        <path
          d="m159 57 31 15 31-15"
          stroke="var(--background)"
          strokeWidth="4"
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity=".8"
        />
      </g>
      <path
        d="M74 34v12m-6-6h12m203 37v16m-8-8h16M84 133v8m-4-4h8"
        stroke="var(--background)"
        strokeOpacity=".85"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function MemoryProjectArt(): React.JSX.Element {
  return (
    <svg
      className="pointer-events-none absolute top-0 right-[1%] h-full w-[46%] max-w-[420px]"
      viewBox="0 0 420 228"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="v2-proj-back" x2=".9" y2=".7">
          <stop stopColor="var(--ai-action-accent)" stopOpacity=".72" />
          <stop offset="1" stopColor="var(--ai-action-accent)" stopOpacity=".4" />
        </linearGradient>
        <linearGradient id="v2-proj-front" x2="1" y2=".65">
          <stop stopColor="var(--background)" stopOpacity=".9" />
          <stop offset=".56" stopColor="var(--ai-action-accent)" stopOpacity=".5" />
          <stop offset="1" stopColor="var(--ai-action-accent)" stopOpacity=".8" />
        </linearGradient>
        <linearGradient id="v2-proj-edge" x2="0" y2="1">
          <stop stopColor="var(--background)" />
          <stop offset="1" stopColor="var(--ai-action-accent)" stopOpacity=".3" />
        </linearGradient>
        <filter id="v2-proj-halo" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="9" />
        </filter>
        <g id="v2-proj-db">
          <rect width="62" height="57" rx="15" fill="var(--ai-action-accent)" opacity=".14" y="4" />
          <rect
            x="1"
            y="1"
            width="60"
            height="55"
            rx="14"
            fill="var(--background)"
            stroke="var(--background)"
            strokeWidth="2"
          />
          <path
            d="M17 20v18c0 9 28 9 28 0V20"
            fill="var(--ai-action-accent)"
            fillOpacity=".22"
            stroke="var(--ai-action-accent)"
            strokeOpacity=".7"
            strokeWidth="2"
          />
          <ellipse
            cx="31"
            cy="20"
            rx="14"
            ry="6"
            fill="var(--ai-action-accent)"
            fillOpacity=".4"
            stroke="var(--ai-action-accent)"
            strokeOpacity=".7"
            strokeWidth="2"
          />
          <path
            d="M17 29c0 9 28 9 28 0"
            stroke="var(--ai-action-accent)"
            strokeOpacity=".7"
            strokeWidth="2"
          />
        </g>
      </defs>
      <g
        stroke="var(--ai-action-accent)"
        strokeOpacity=".42"
        strokeWidth="1.6"
        strokeDasharray="4 4"
      >
        <path d="M168 112H78V63H44m34 49v54H44M174 112h145v39h35" />
      </g>
      <g fill="var(--ai-action-accent)" stroke="var(--background)" strokeWidth="2">
        <circle cx="78" cy="112" r="5" />
        <circle cx="319" cy="112" r="5" />
      </g>
      <use href="#v2-proj-db" x="13" y="34" />
      <use href="#v2-proj-db" x="13" y="137" />
      <use href="#v2-proj-db" x="334" y="123" />
      <ellipse
        cx="201"
        cy="177"
        rx="86"
        ry="15"
        fill="var(--ai-action-accent)"
        opacity=".16"
        filter="url(#v2-proj-halo)"
      />
      <g transform="rotate(-6 202 113)">
        <path
          d="M125 157V59q0-10 11-10h41q7 0 12 7l10 13h68q10 0 10 10v78q0 12-12 12H137q-12 0-12-12Z"
          fill="url(#v2-proj-back)"
          stroke="var(--ai-action-accent)"
          strokeOpacity=".55"
          strokeWidth="2"
        />
        <g transform="rotate(12 201 88)">
          <rect
            x="161"
            y="40"
            width="103"
            height="95"
            rx="6"
            fill="url(#v2-proj-edge)"
            stroke="var(--ai-action-accent)"
            strokeOpacity=".35"
          />
          <path
            d="M174 55h49m-49 10h61"
            stroke="var(--ai-action-accent)"
            strokeOpacity=".35"
            strokeWidth="4"
            strokeLinecap="round"
          />
        </g>
        <rect
          x="138"
          y="72"
          width="124"
          height="73"
          rx="6"
          fill="url(#v2-proj-edge)"
          stroke="var(--ai-action-accent)"
          strokeOpacity=".35"
        />
        <path
          d="M119 96q-1-10 10-10h145q12 0 10 10l-8 65q-1 11-13 11H139q-11 0-12-11Z"
          fill="url(#v2-proj-front)"
          stroke="var(--background)"
          strokeOpacity=".6"
          strokeWidth="2"
        />
        <path d="m179 121 22-11 22 11-22 11Z" fill="var(--background)" />
        <path
          d="m181 131 20 10 20-10"
          stroke="var(--background)"
          strokeWidth="3.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>
      <path
        d="M300 45h16m-8-8v16M95 182h14m-7-7v14"
        stroke="var(--background)"
        strokeOpacity=".85"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function MemoryPluginLogo({
  size = 36,
  className
}: {
  size?: number
  className?: string
}): React.JSX.Element {
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-[10px] bg-ai-action-accent text-primary-foreground ${
        className ?? ''
      }`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 36 36" width={size} height={size} fill="none">
        <path
          d="M6 18Q18 1 30 18Q18 35 6 18Z"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
        <circle cx="18" cy="18" r="4" fill="currentColor" />
        <path d="m19 6 4 1m-9 22 4 1" stroke="currentColor" strokeWidth="1.6" strokeOpacity=".7" />
      </svg>
    </span>
  )
}

export function MemoryFolderIcon({ size = 16 }: { size?: number }): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden="true">
      <path
        d="M3 7.5q0-1.8 1.8-1.8h4.1q.9 0 1.5.8l1 1.3h6q1.8 0 1.8 1.8v8.2q0 1.8-1.8 1.8H4.8q-1.8 0-1.8-1.8Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  )
}
