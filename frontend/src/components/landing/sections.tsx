import { motion } from 'motion/react'
import { ArrowRight, CalendarClock, ListChecks, Lock, PenLine, Sunrise, Target } from 'lucide-react'
import { SPRING } from '../../lib/motion'
import { NotebookPage } from './NotebookPage'

const IN_VIEW = { once: true, amount: 0.4 } as const

/* ---------------------------------------------------------------- p. 2 */

const STEPS = [
  { title: 'Write it down', body: 'Two minutes. Type it or say it.' },
  { title: 'Percy connects the days', body: 'Each entry is read against weeks of others.' },
  { title: 'Get one real change', body: 'Not a vague insight. One thing to do differently.' },
  { title: 'Plan the week', body: 'Goals with numbers, so the change sticks.' },
]

export function HowItWorksPage() {
  return (
    <NotebookPage id="how-it-works" page={2} label="How it works" title="Two minutes in. One change out.">
      <ol className="nb-steps">
        {STEPS.map(({ title, body }, i) => (
          <motion.li
            key={title}
            className="nb-step"
            initial={{ opacity: 0, x: -12 }}
            whileInView={{ opacity: 1, x: 0 }}
            viewport={IN_VIEW}
            transition={{ ...SPRING, delay: i * 0.1 }}
          >
            <span className="nb-step-num">{String(i + 1).padStart(2, '0')}</span>
            <h3>{title}</h3>
            <p>{body}</p>
          </motion.li>
        ))}
      </ol>
    </NotebookPage>
  )
}

/* ---------------------------------------------------------------- p. 3 */

const INSIGHTS = [
  { before: 'Your rough days all start with a ', mark: 'snoozed 6am alarm', after: '.', note: 'Set it for when you actually get up.' },
  { before: 'You meant to call your brother five times. ', mark: 'Every one was a slammed day', after: '.', note: 'Make it a Sunday walk.' },
  { before: 'Every plan you dropped was made for ', mark: 'after 8pm', after: '.', note: 'Do what matters before work.' },
]

export function InsightsPage() {
  return (
    <NotebookPage id="insights" page={3} label="Insights" title="The kind of thing Percy spots" tone="sunk">
      <ol className="nb-excerpts">
        {INSIGHTS.map(({ before, mark, after, note }, i) => (
          <li key={mark} className="nb-excerpt">
            <p className="nb-excerpt-text">
              {before}
              <motion.span
                className="nb-mark"
                initial={{ backgroundSize: '0% 100%' }}
                whileInView={{ backgroundSize: '100% 100%' }}
                viewport={IN_VIEW}
                transition={{ duration: 0.7, ease: [0.2, 0.8, 0.2, 1], delay: 0.2 }}
              >
                {mark}
              </motion.span>
              {after}
            </p>
            <motion.p
              className="nb-margin-note"
              initial={{ opacity: 0, x: -10 }}
              whileInView={{ opacity: 1, x: 0 }}
              viewport={IN_VIEW}
              transition={{ ...SPRING, delay: 0.7 }}
            >
              <span className="nb-note-num" aria-hidden="true">{i + 1}</span>
              <span><strong>Try:</strong> {note}</span>
            </motion.p>
          </li>
        ))}
      </ol>
    </NotebookPage>
  )
}

/* ---------------------------------------------------------------- p. 4 */

const CHECKLIST = [
  { title: 'Read your week back', body: 'What actually happened, written up for you.' },
  { title: 'Pick one or two focuses', body: 'Chosen from your week, not generic advice.' },
  { title: 'Set goals with a count', body: 'Run 3×. Cook 4 nights. Tick them off.' },
  { title: 'Review honestly', body: 'What you said next to what you did.' },
]

const GOALS = [
  { label: 'Gym before work', target: 3, done: 3 },
  { label: 'Cook at home', target: 4, done: 3 },
  { label: 'Call Mum', target: 1, done: 1 },
]

export function WeeklyPage({ onGetStarted }: { onGetStarted: () => void }) {
  return (
    <NotebookPage
      id="weekly"
      page={4}
      label="Sunday"
      title="Thirty minutes that make the week work"
      lead="Look back, plan ahead, leave with a short list you'll finish."
    >
      <div className="nb-weekly">
        <ul className="nb-checklist">
          {CHECKLIST.map(({ title, body }, i) => (
            <li key={title}>
              <svg className="nb-check" viewBox="0 0 24 24" aria-hidden="true">
                <rect x="2" y="2" width="20" height="20" rx="4" />
                <motion.path
                  d="M6.5 12.5l3.5 3.5 7.5-8"
                  initial={{ pathLength: 0 }}
                  whileInView={{ pathLength: 1 }}
                  viewport={IN_VIEW}
                  transition={{ duration: 0.35, ease: 'easeOut', delay: 0.3 + i * 0.35 }}
                />
              </svg>
              <div>
                <h3>{title}</h3>
                <p>{body}</p>
              </div>
            </li>
          ))}
        </ul>

        <div className="nb-goals">
          <p className="nb-goals-head">This week</p>
          <ul>
            {GOALS.map((goal, g) => (
              <li key={goal.label}>
                <span className="nb-goal-label">{goal.label}</span>
                <Tally done={goal.done} target={goal.target} delay={0.4 + g * 0.3} />
                <span className="nb-goal-count">{goal.done}/{goal.target}</span>
              </li>
            ))}
          </ul>
          <button type="button" className="nb-button" onClick={onGetStarted}>
            Plan your first week <ArrowRight />
          </button>
        </div>
      </div>
    </NotebookPage>
  )
}

function Tally({ done, target, delay }: { done: number; target: number; delay: number }) {
  return (
    <svg className="nb-tally" viewBox={`0 0 ${target * 12 + 4} 24`} aria-hidden="true">
      {Array.from({ length: target }, (_, i) => (
        <motion.line
          key={i}
          x1={6 + i * 12}
          y1="3"
          x2={4 + i * 12}
          y2="21"
          className={i < done ? 'is-done' : 'is-open'}
          initial={{ pathLength: 0 }}
          whileInView={{ pathLength: 1 }}
          viewport={IN_VIEW}
          transition={{ duration: 0.2, delay: delay + i * 0.12 }}
        />
      ))}
    </svg>
  )
}

/* ---------------------------------------------------------------- p. 5 */

const CONTENTS = [
  { icon: PenLine, title: 'Type or talk', body: 'No prompts. Saved word for word.' },
  { icon: ListChecks, title: 'Tasks find themselves', body: 'Mention a to-do and it lands on your list.' },
  { icon: Sunrise, title: 'Bookend the day', body: 'Plan in the morning, reflect at night.' },
  { icon: Target, title: 'A north star', body: 'Entries held gently against your aim.' },
  { icon: CalendarClock, title: 'Real reminders', body: '“Remind me Thursday at 9” hits Google Calendar.' },
  { icon: Lock, title: 'Yours only', body: 'Private to your account. Never shared.' },
]

export function ContentsPage() {
  return (
    <NotebookPage id="features" page={5} label="Contents" title="Everything else stays out of the way" tone="sunk">
      <ul className="nb-contents">
        {CONTENTS.map(({ icon: Icon, title, body }) => (
          <li key={title}>
            <Icon aria-hidden="true" />
            <h3>{title}</h3>
            <span className="nb-leader" aria-hidden="true" />
            <p>{body}</p>
          </li>
        ))}
      </ul>
    </NotebookPage>
  )
}

/* ---------------------------------------------------------------- p. 6 */

export function AskPercyPage() {
  return (
    <NotebookPage
      id="percy"
      page={6}
      label="Ask Percy"
      title="Or just ask"
      lead="Percy has read every entry. Ask it anything about your life."
    >
      <div className="nb-exchange" aria-label="Example question and answer">
        <motion.p
          className="nb-question"
          initial={{ opacity: 0, y: 10 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={IN_VIEW}
          transition={SPRING}
        >
          Why do I keep bailing on my own plans?
        </motion.p>
        <motion.blockquote
          className="nb-reply"
          initial={{ opacity: 0, y: 10 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={IN_VIEW}
          transition={{ ...SPRING, delay: 0.5 }}
        >
          <p>
            Every plan you dropped was made for after 8pm. The morning ones you kept.
            Maybe the plan is fine and the hour isn't?
          </p>
          <footer>Percy</footer>
        </motion.blockquote>
      </div>
    </NotebookPage>
  )
}

/* ---------------------------------------------------------------- back cover */

export function ClosingPage({ onGetStarted, onSignIn }: { onGetStarted: () => void; onSignIn: () => void }) {
  return (
    <section className="nb-closing" id="get-started" aria-labelledby="closing-title">
      <div className="landing-container nb-closing-inner">
        <p className="hero-date">Tonight</p>
        <h2 className="nb-closing-title" id="closing-title">
          Your next page is still blank<span className="hero-caret is-resting" aria-hidden="true" />
        </h2>
        <p className="nb-closing-lead">Write a few lines. Give it a week. Percy will tell you what to change.</p>
        <div className="hero-actions">
          <button type="button" className="hero-primary" onClick={onGetStarted}>
            Write your first entry <ArrowRight />
          </button>
          <button type="button" className="hero-secondary nb-closing-signin" onClick={onSignIn}>
            I already have an account
          </button>
        </div>
      </div>
    </section>
  )
}
