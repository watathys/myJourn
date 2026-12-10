import { useEffect, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { ArrowRight } from 'lucide-react'
import { SPRING, SPRING_SLOW } from '../lib/motion'

type LandingHeroProps = {
  onGetStarted: () => void
}

/** One ordinary entry. Segments with a `note` are the phrases Percy marks up. */
type Segment = { text: string; note?: string }

const ENTRY: Segment[] = [
  { text: 'Work ran long again', note: '3rd late night this month.' },
  { text: ', so I skipped the gym. Ordered in. Told myself I’d ' },
  { text: 'start fresh tomorrow', note: 'You wrote this on the 2nd and the 14th too.' },
  { text: '.' },
]

const VERDICT = 'Try: gym before work, Thursday 7am.'

const TYPE_MS = 32
const TOTAL_CHARS = ENTRY.reduce((n, s) => n + s.text.length, 0)

function useTypedCount(skip: boolean): number {
  const [count, setCount] = useState(0)

  useEffect(() => {
    if (skip) return
    const id = window.setInterval(() => {
      setCount((c) => {
        if (c >= TOTAL_CHARS) {
          window.clearInterval(id)
          return c
        }
        return c + 1
      })
    }, TYPE_MS)
    return () => window.clearInterval(id)
  }, [skip])

  return skip ? TOTAL_CHARS : count
}

export function LandingHero({ onGetStarted }: LandingHeroProps) {
  const reduceMotion = useReducedMotion() === true
  const typed = useTypedCount(reduceMotion)
  const isDone = typed >= TOTAL_CHARS
  const today = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })

  return (
    <section className="hero">
      <div className="landing-container hero-page">
        <div className="hero-spread" aria-hidden="true">
          <p className="hero-date">{today}</p>

          <p className="hero-entry">
            <EntryText typed={typed} isDone={isDone} />
          </p>

          <ol className="hero-notes">
            {ENTRY.filter((s) => s.note).map((s, i) => (
              <motion.li
                key={s.text}
                className="hero-note"
                initial={{ opacity: 0, x: -14 }}
                animate={isDone ? { opacity: 1, x: 0 } : undefined}
                transition={{ ...SPRING, delay: 0.5 + i * 0.45 }}
              >
                <span className="hero-note-num">{i + 1}</span>
                {s.note}
              </motion.li>
            ))}
            <motion.li
              className="hero-note hero-verdict"
              initial={{ opacity: 0, scale: 0.9, rotate: -3 }}
              animate={isDone ? { opacity: 1, scale: 1, rotate: -1.5 } : undefined}
              transition={{ type: 'spring', bounce: 0.4, duration: 0.6, delay: 1.6 }}
            >
              <span className="hero-verdict-by">— Percy</span>
              {VERDICT}
            </motion.li>
          </ol>
        </div>

        <motion.div
          className="hero-pitch"
          initial={{ opacity: 0, y: 18 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ ...SPRING_SLOW, delay: 0.3 }}
        >
          <h1 className="hero-title">
            You write.
            <br />
            Percy reads <span className="hero-title-em">between the lines.</span>
          </h1>
          <div className="hero-actions">
            <motion.button
              type="button"
              className="hero-primary"
              onClick={onGetStarted}
              whileTap={{ scale: 0.97 }}
            >
              Write your first entry <ArrowRight />
            </motion.button>
            <a href="#how-it-works" className="hero-secondary">How it works</a>
          </div>
        </motion.div>
      </div>
    </section>
  )
}

function EntryText({ typed, isDone }: { typed: number; isDone: boolean }) {
  let start = 0
  let noteIndex = 0

  return (
    <>
      {ENTRY.map((segment) => {
        const shown = Math.max(0, Math.min(segment.text.length, typed - start))
        const hasCaret = !isDone && typed >= start && typed < start + segment.text.length
        const number = segment.note ? ++noteIndex : 0
        start += segment.text.length

        const content = (
          <>
            {segment.text.slice(0, shown)}
            {hasCaret && <span className="hero-caret" />}
            <span className="hero-ghost">{segment.text.slice(shown)}</span>
          </>
        )

        if (!segment.note) return <span key={segment.text}>{content}</span>
        return (
          <span
            key={segment.text}
            className={`hero-mark${isDone ? ' is-marked' : ''}`}
            style={{ transitionDelay: `${0.15 + (number - 1) * 0.45}s` }}
          >
            {content}
            <sup className="hero-mark-num">{number}</sup>
          </span>
        )
      })}
      {isDone && <span className="hero-caret is-resting" />}
    </>
  )
}
