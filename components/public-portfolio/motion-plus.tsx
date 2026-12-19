"use client"

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { animate, useInView, useReducedMotion } from "motion/react"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { ZoomableImage } from "@/components/zoomable-image"
import { cn } from "@/lib/utils"
import { formatAmount } from "./format"

/**
 * A dollar figure that counts up from zero the first time it's seen, built on
 * the free `motion` package (it used Motion+ AnimateNumber until the paid key
 * stopped working). Screen readers and print get the plain final amount.
 */
export function RollingAmount({ value, className }: { value: number; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  const inView = useInView(ref, { once: true, amount: 0.6 })
  const reduceMotion = useReducedMotion()
  const cents = !Number.isInteger(value)
  const [shown, setShown] = useState(0)

  useEffect(() => {
    if (!inView || reduceMotion) return
    const controls = animate(0, value, {
      duration: 0.9,
      ease: [0.16, 1, 0.3, 1],
      onUpdate: (v) => setShown(v),
    })
    return () => controls.stop()
  }, [inView, reduceMotion, value])

  // Whole dollars while counting, so the cents don't flicker; exact at the end.
  // With reduced motion there's no count: the final amount shows at once.
  const display =
    reduceMotion || shown === value ? value : cents ? Math.round(shown * 100) / 100 : Math.round(shown)

  return (
    <span ref={ref} className={cn("inline-block tabular-nums", className)}>
      <span className="sr-only">{formatAmount(value, cents)}</span>
      <span aria-hidden data-count-final className="hidden">
        {formatAmount(value, cents)}
      </span>
      <span aria-hidden data-count-live>
        {formatAmount(display, cents)}
      </span>
    </span>
  )
}

export interface StripImage {
  key: number
  src: string
  /** CSS aspect-ratio from the template's crop; 4:3 when it's free. */
  ratio: string | null
  title: string
  description: string
}

/**
 * Three or more photos in a row as one scrolling strip: swipe, scroll or use
 * the arrows; each photo still opens full screen.
 */
export function ImageStrip({ images }: { images: StripImage[] }) {
  const items = images.map((img) => (
    <figure key={img.key} className="flex shrink-0 snap-start flex-col items-start">
      <div
        className="h-48 overflow-hidden rounded-xl bg-[#eef1f7] outline outline-1 -outline-offset-1 outline-black/10 sm:h-60"
        style={{ aspectRatio: img.ratio ?? "4 / 3" }}
      >
        <ZoomableImage
          src={img.src}
          alt={img.title || img.description || "Student upload"}
          imgClassName="h-full w-full object-cover"
          caption={img.title || img.description}
          draggable={false}
        />
      </div>
      {(img.title || img.description) && (
        // w-0 min-w-full: the caption wraps to the photo's width instead of widening it.
        <figcaption className="mt-2.5 w-0 min-w-full">
          {img.title && (
            <span className="block text-[13px] leading-snug font-medium text-muted-foreground">{img.title}</span>
          )}
          {img.description && (
            <span className="mt-1 block text-xs leading-relaxed text-muted-foreground/75">{img.description}</span>
          )}
        </figcaption>
      )}
    </figure>
  ))

  return <ScrollStrip>{items}</ScrollStrip>
}

/**
 * A horizontal strip that scrolls natively (swipe, trackpad, scrollbar) and
 * snaps to each photo, with page dots and arrows underneath. Replaces the
 * Motion+ Carousel; no paid package needed.
 */
function ScrollStrip({ children }: { children: ReactNode }) {
  const trackRef = useRef<HTMLDivElement>(null)
  const [page, setPage] = useState(0)
  const [pages, setPages] = useState(1)

  const measure = useCallback(() => {
    const el = trackRef.current
    if (!el) return
    const total = el.clientWidth > 0 ? Math.max(1, Math.ceil((el.scrollWidth - 1) / el.clientWidth)) : 1
    const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 2
    setPages(total)
    setPage(atEnd ? total - 1 : Math.min(total - 1, Math.round(el.scrollLeft / Math.max(1, el.clientWidth))))
  }, [])

  useEffect(() => {
    const el = trackRef.current
    if (!el) return
    // ResizeObserver reports once on observe, which takes the first measure.
    el.addEventListener("scroll", measure, { passive: true })
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => {
      el.removeEventListener("scroll", measure)
      ro.disconnect()
    }
  }, [measure])

  const goTo = (i: number) => {
    const el = trackRef.current
    if (!el) return
    el.scrollTo({ left: i * el.clientWidth, behavior: "smooth" })
  }

  return (
    <div className="relative w-full">
      <div
        ref={trackRef}
        className="flex snap-x snap-mandatory gap-4 overflow-x-auto scroll-smooth pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {children}
      </div>
      {pages > 1 && (
        <div className="mt-4 flex items-center justify-between gap-4">
          <div className="-ml-2 flex items-center">
            {Array.from({ length: pages }, (_, i) => (
              <button
                key={i}
                type="button"
                aria-label={`Page ${i + 1} of ${pages}`}
                aria-current={i === page ? "true" : undefined}
                onClick={() => goTo(i)}
                className="group flex h-6 items-center px-1"
              >
                <span
                  className={cn(
                    "block h-1.5 rounded-full transition-[width,background-color] duration-200",
                    i === page ? "w-5 bg-[var(--pf-ink)]" : "w-1.5 bg-[#cfd6e3] group-hover:bg-[#9aa6bb]"
                  )}
                />
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <StripButton label="Previous photos" onClick={() => goTo(page - 1)} disabled={page <= 0}>
              <ChevronLeft className="size-4" strokeWidth={2} />
            </StripButton>
            <StripButton label="Next photos" onClick={() => goTo(page + 1)} disabled={page >= pages - 1}>
              <ChevronRight className="size-4" strokeWidth={2} />
            </StripButton>
          </div>
        </div>
      )}
    </div>
  )
}

function StripButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string
  onClick: () => void
  disabled: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className="flex size-9 items-center justify-center rounded-full bg-white text-foreground ring-1 ring-[#e3e8f1] transition-[background-color,opacity,scale] duration-150 hover:bg-[#f5f7fb] active:scale-[0.96] disabled:pointer-events-none disabled:opacity-40"
    >
      {children}
    </button>
  )
}
