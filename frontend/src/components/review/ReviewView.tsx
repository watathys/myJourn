import { useCallback, useEffect, useState } from 'react'
import {
  approveReviewItem, editReviewItem, getReviewItems, rejectReviewItem, reopenReviewItem, requestFinal,
  sendDraftNotes,
  type ReviewItem,
} from '../../reviewApi'
import { useJournal } from '../../state/journalContext'
import { EmptyNote } from '../ui/Card'
import { ScriptCard, type ScriptActions } from './ScriptCard'
import './review.css'

type Tab = 'proposed' | 'approved' | 'making' | 'finished' | 'rejected'

const TABS: { id: Tab; label: string; empty: string }[] = [
  { id: 'proposed', label: 'To review', empty: 'Nothing is waiting for you.' },
  { id: 'approved', label: 'Approved', empty: 'Approved scripts and drafts to watch show up here.' },
  { id: 'making', label: 'Being made', empty: 'Nothing is being made right now.' },
  { id: 'finished', label: 'Finished', empty: 'Videos with a full-size final show up here.' },
  { id: 'rejected', label: 'Rejected', empty: 'Nothing rejected.' },
]

const NOTES: Partial<Record<Tab, string>> = {
  approved: 'New scripts wait here until a build is started on your Mac.',
  making: 'New versions go back to Approved when they are ready. Finals go to Finished.',
  finished: 'The full-size videos are in the Finals folder on your Mac.',
}
const REFRESH_MS = 30_000

/** A video leaves Approved while it's being worked on, so what's left there needs the owner. */
function tabOf({ status, job }: ReviewItem): Tab {
  if (status !== 'approved' || !job) return status
  // A new script in line still waits for the owner, who starts it by asking.
  if (job.status === 'running' || (job.status === 'queued' && job.kind !== 'build_video')) return 'making'
  return job.kind === 'render_final' && job.status === 'done' ? 'finished' : 'approved'
}

/** The owner's private queue. The server refuses everyone else, whatever the app shows. */
export function ReviewView() {
  const { setError } = useJournal()
  const [items, setItems] = useState<ReviewItem[] | null>(null)
  const [tab, setTab] = useState<Tab>('proposed')

  const showError = useCallback((reason: unknown) => {
    setError(`Review: ${reason instanceof Error ? reason.message : String(reason)}`)
  }, [setError])

  useEffect(() => {
    let mounted = true
    getReviewItems()
      .then((loaded) => mounted && setItems(loaded))
      .catch((reason) => mounted && showError(reason))
    return () => {
      mounted = false
    }
  }, [showError])

  // While something is being made, look for the result, so the new version appears by itself.
  const working = items?.some(({ job }) => job?.status === 'queued' || job?.status === 'running') ?? false
  useEffect(() => {
    if (!working) return
    let mounted = true
    const timer = setInterval(() => {
      getReviewItems()
        .then((loaded) => mounted && setItems(loaded))
        .catch((reason) => console.warn('Could not refresh the review tab', reason))
    }, REFRESH_MS)
    return () => {
      mounted = false
      clearInterval(timer)
    }
  }, [working])

  const save = async (change: Promise<ReviewItem>) => {
    try {
      const updated = await change
      setItems((current) => current?.map((item) => (item.id === updated.id ? updated : item)) ?? null)
      return true
    } catch (reason) {
      showError(reason)
      return false
    }
  }

  const actions: ScriptActions = {
    approve: (item) => save(approveReviewItem(item.id)),
    reject: (item, reason) => save(rejectReviewItem(item.id, reason)),
    reopen: (item) => save(reopenReviewItem(item.id)),
    edit: (item, edits) => save(editReviewItem(item.id, edits)),
    sendNotes: (item, version, feedback) => save(sendDraftNotes(item.id, version, feedback)),
    makeFinal: (item, version) => save(requestFinal(item.id, version)),
  }

  const shown = items?.filter((item) => tabOf(item) === tab) ?? []
  const current = TABS.find(({ id }) => id === tab)

  return (
    <div className="review">
      <header className="review-head">
        <h1>Review</h1>
        <p>Nothing gets made until you approve its script.</p>
      </header>

      <div className="review-tabs" role="group" aria-label="Show scripts">
        {TABS.map(({ id, label }) => (
          <button
            key={id}
            className={id === tab ? 'ghost-button active' : 'ghost-button'}
            aria-pressed={id === tab}
            onClick={() => setTab(id)}
          >
            {label} {items && <span>{items.filter((item) => tabOf(item) === id).length}</span>}
          </button>
        ))}
      </div>

      {NOTES[tab] && shown.length > 0 && <p className="alignment">{NOTES[tab]}</p>}
      {items === null && <div className="skeleton skeleton-card" />}
      {items !== null && shown.length === 0 && <EmptyNote>{current?.empty}</EmptyNote>}
      {shown.map((item) => <ScriptCard key={item.id} item={item} actions={actions} />)}
    </div>
  )
}
