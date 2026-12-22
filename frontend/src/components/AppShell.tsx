import { X } from 'lucide-react'
import { useReviewAccess } from '../state/useReviewAccess'
import { useJournal } from '../state/journalContext'
import { EntryReader } from './EntryReader'
import { HomeView } from './HomeView'
import { JournalPanel } from './JournalPanel'
import { ReviewView } from './review/ReviewView'
import { NavRail } from './NavRail'
import { PercyPanel } from './PercyPanel'
import { ScheduleModal } from './ScheduleModal'
import { SettingsPanel } from './SettingsPanel'
import { WeeklyPanel } from './WeeklyPanel'
import { WriteView } from './WriteView'

export function AppShell() {
  const { error, setError, notice, setNotice, activePage } = useJournal()
  const canReview = useReviewAccess()

  return (
    <div className="shell">
      <NavRail canReview={canReview} />

      <main className="workspace">
        {activePage === 'write' && <WriteView />}
        {activePage === 'review' && canReview && <ReviewView />}
        {(activePage === 'home' || (activePage === 'review' && !canReview)) && <HomeView />}
      </main>

      <div className="toasts">
        {error && (
          <div className="toast toast-error" role="alert">
            <span>{error}</span>
            <button onClick={() => setError('')} aria-label="Dismiss"><X /></button>
          </div>
        )}
        {notice && (
          <div className="toast" role="status">
            <span>{notice}</span>
            <button onClick={() => setNotice('')} aria-label="Dismiss"><X /></button>
          </div>
        )}
      </div>

      <JournalPanel />
      <WeeklyPanel />
      <PercyPanel />
      <SettingsPanel />
      <EntryReader />
      <ScheduleModal />
    </div>
  )
}
