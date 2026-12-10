import { useState, type FormEvent } from 'react'
import { AnimatePresence, MotionConfig, motion } from 'motion/react'
import { AlertCircle, ArrowLeft, ArrowRight, BookOpen, Loader2, Sparkles } from 'lucide-react'
import { supabase } from './supabase'
import { RISE, SPRING, SPRING_FAST } from './lib/motion'
import './Auth.css'

type AuthMode = 'signIn' | 'signUp'

type AuthProps = {
  onAuthSuccess: () => void
  initialMode?: AuthMode
  onBack?: () => void
}

const COPY: Record<AuthMode, { title: string; subtitle: string; submit: string }> = {
  signIn: {
    title: 'Welcome back',
    subtitle: 'Pick up where you left off.',
    submit: 'Sign in',
  },
  signUp: {
    title: 'Start your journal',
    subtitle: 'Two minutes a day. Percy does the rest.',
    submit: 'Create account',
  },
}

const MODES: { id: AuthMode; label: string }[] = [
  { id: 'signIn', label: 'Sign in' },
  { id: 'signUp', label: 'Create account' },
]

const STAGGER = { hidden: {}, show: { transition: { staggerChildren: 0.06, delayChildren: 0.05 } } }

export function Auth({ onAuthSuccess, initialMode = 'signIn', onBack }: AuthProps) {
  const [mode, setMode] = useState<AuthMode>(initialMode)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const isSignUp = mode === 'signUp'
  const copy = COPY[mode]

  function switchMode(next: AuthMode) {
    setMode(next)
    setError(null)
    setMessage(null)
  }

  async function signIn() {
    const { error: signInError } = await supabase.auth.signInWithPassword({ email, password })
    if (signInError) throw signInError
  }

  async function signUp() {
    const { data, error: signUpError } = await supabase.auth.signUp({ email, password })
    if (signUpError) throw signUpError
    if (data.session) return
    setMessage('Account created. Signing you in…')
    await signIn()
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setMessage(null)
    setLoading(true)
    try {
      await (isSignUp ? signUp() : signIn())
      onAuthSuccess()
    } catch (err: unknown) {
      setError((err as Error).message || 'Something went wrong signing you in.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <MotionConfig reducedMotion="user">
      <div className="auth">
        <AuthAside />

        <main className="auth-main">
          {onBack && (
            <button type="button" className="auth-back" onClick={onBack}>
              <ArrowLeft /> Home
            </button>
          )}

          <motion.div className="auth-panel" variants={STAGGER} initial="hidden" animate="show">
            <motion.a variants={RISE} href="/" className="auth-mobile-brand" aria-label="Bookends">
              <span className="auth-brand-mark"><BookOpen /></span>
              Bookends
            </motion.a>

            <motion.div variants={RISE} className="auth-heading">
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.div
                  key={mode}
                  initial={{ opacity: 0, y: 8, filter: 'blur(4px)' }}
                  animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                  exit={{ opacity: 0, y: -8, filter: 'blur(4px)' }}
                  transition={SPRING_FAST}
                >
                  <h1 className="auth-title">{copy.title}</h1>
                  <p className="auth-lede">{copy.subtitle}</p>
                </motion.div>
              </AnimatePresence>
            </motion.div>

            <motion.div variants={RISE} className="auth-segment" role="tablist" aria-label="Account">
              {MODES.map(({ id, label }) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={mode === id}
                  className="auth-segment-btn"
                  onClick={() => switchMode(id)}
                >
                  {mode === id && (
                    <motion.span layoutId="auth-segment-pill" className="auth-segment-pill" transition={SPRING_FAST} />
                  )}
                  <span className="auth-segment-label">{label}</span>
                </button>
              ))}
            </motion.div>

            <AnimatePresence initial={false}>
              {(error || message) && (
                <motion.div
                  key={error ? 'error' : 'info'}
                  className="auth-banner-wrap"
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={SPRING_FAST}
                >
                  <div
                    className={`auth-banner ${error ? 'auth-banner-error' : 'auth-banner-info'}`}
                    role={error ? 'alert' : 'status'}
                  >
                    {error && <AlertCircle />}
                    <span>{error ?? message}</span>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            <motion.form variants={RISE} onSubmit={handleSubmit} className="auth-form">
              <label className="auth-field">
                <span className="auth-label">Email</span>
                <input
                  className="auth-input"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  autoComplete="email"
                />
              </label>

              <label className="auth-field">
                <span className="auth-label">Password</span>
                <input
                  className="auth-input"
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={isSignUp ? 'At least 6 characters' : 'Your password'}
                  autoComplete={isSignUp ? 'new-password' : 'current-password'}
                />
              </label>

              <motion.button
                type="submit"
                disabled={loading}
                className="auth-submit"
                whileTap={{ scale: 0.97 }}
                transition={SPRING_FAST}
              >
                {loading ? <Loader2 className="auth-spin" /> : <>{copy.submit} <ArrowRight /></>}
              </motion.button>
            </motion.form>

            <motion.p variants={RISE} className="auth-fineprint">
              Your entries are private to your account. Nothing is public, nothing is shared.
            </motion.p>
          </motion.div>
        </main>
      </div>
    </MotionConfig>
  )
}

function AuthAside() {
  return (
    <aside className="auth-aside" aria-hidden="true">
      <div className="auth-aside-brand">
        <span className="auth-brand-mark auth-brand-mark-light"><BookOpen /></span>
        Bookends
      </div>

      <motion.div
        className="auth-aside-body"
        variants={{ hidden: {}, show: { transition: { staggerChildren: 0.12, delayChildren: 0.2 } } }}
        initial="hidden"
        animate="show"
      >
        <motion.p variants={RISE} className="auth-aside-quote">
          “Every plan you dropped this month was one you made for after 8pm. The morning ones
          you kept.”
        </motion.p>

        <motion.div
          className="auth-aside-card"
          variants={{
            hidden: { opacity: 0, y: 18, scale: 0.97, filter: 'blur(6px)' },
            show: { opacity: 1, y: 0, scale: 1, filter: 'blur(0px)', transition: SPRING },
          }}
        >
          <span className="auth-aside-card-label"><Sparkles /> Percy suggests</span>
          <p>Put the thing that matters before work, not after it.</p>
        </motion.div>
      </motion.div>

      <p className="auth-aside-foot">A journal that tells you what to change.</p>
    </aside>
  )
}
