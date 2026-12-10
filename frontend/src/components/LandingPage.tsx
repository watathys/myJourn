import { BookOpen } from 'lucide-react'
import { MotionConfig } from 'motion/react'
import { LandingHero } from './LandingHero'
import {
  AskPercyPage,
  ClosingPage,
  ContentsPage,
  HowItWorksPage,
  InsightsPage,
  WeeklyPage,
} from './landing/sections'
import './LandingHero.css'
import './LandingPage.css'

type LandingPageProps = {
  onSignIn: () => void
  onGetStarted: () => void
}

const NAV_LINKS = [
  { href: '#how-it-works', label: 'How it works' },
  { href: '#insights', label: 'Insights' },
  { href: '#weekly', label: 'Weekly planning' },
]

function Brand() {
  return (
    <a href="#top" className="landing-brand" aria-label="Bookends home">
      <span className="landing-brand-mark"><BookOpen /></span>
      <span className="landing-brand-name">Bookends</span>
    </a>
  )
}

function NavLinks({ label }: { label: string }) {
  return (
    <nav className="landing-nav" aria-label={label}>
      {NAV_LINKS.map(({ href, label: text }) => <a key={href} href={href}>{text}</a>)}
    </nav>
  )
}

export function LandingPage({ onSignIn, onGetStarted }: LandingPageProps) {
  return (
    <MotionConfig reducedMotion="user">
      <div className="landing" id="top">
        <header className="landing-header">
          <div className="landing-container landing-header-inner">
            <Brand />
            <NavLinks label="Primary" />
            <div className="landing-header-actions">
              <button type="button" className="landing-link-button" onClick={onSignIn}>
                Sign in
              </button>
              <button type="button" className="landing-primary" onClick={onGetStarted}>
                Get started
              </button>
            </div>
          </div>
        </header>

        <main>
          <LandingHero onGetStarted={onGetStarted} />
          <HowItWorksPage />
          <InsightsPage />
          <WeeklyPage onGetStarted={onGetStarted} />
          <ContentsPage />
          <AskPercyPage />
          <ClosingPage onGetStarted={onGetStarted} onSignIn={onSignIn} />
        </main>

        <footer className="landing-footer">
          <div className="landing-container landing-footer-inner">
            <Brand />
            <NavLinks label="Footer" />
            <p className="landing-footer-note">A private journal that tells you what to change. © 2026 Bookends.</p>
          </div>
        </footer>
      </div>
    </MotionConfig>
  )
}
