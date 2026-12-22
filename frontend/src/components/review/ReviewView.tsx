import { useCallback, useEffect, useState } from 'react'
import {
  approveReviewItem, editReviewItem, getReviewItems, rejectReviewItem, reopenReviewItem,
  type ReviewItem, type ReviewStatus,
} from '../../reviewApi'
import { useJournal } from '../../state/journalContext'
import { EmptyNote } from '../ui/Card'
import { ScriptCard, type ScriptActions } from './ScriptCard'
import './review.css'

const TABS: { status: ReviewStatus; label: string; empty: string }[] = [
  { status: 'proposed', label: 'To review', empty: 'Nothing is waiting for you.' },
  { status: 'approved', label: 'Approved', empty: 'Scripts you approve show up here, in line to be made.' },
  { status: 'rejected', label: 'Rejected', empty: 'Nothing rejected.' },
]

const APPROVED_NOTE = 'These are saved in line. Nothing makes the videos automatically yet.'

/** The owner's private queue. The server refuses everyone else, whatever the app shows. */
export function ReviewView() {
  const { setError } = useJournal()
  const [items, setItems] = useState<ReviewItem[] | null>(null)
  const [tab, setTab] = useState<ReviewStatus>('proposed')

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
  }

  const shown = items?.filter((item) => item.status === tab) ?? []
  const current = TABS.find(({ status }) => status === tab)

  return (
    <div className="review">
      <header className="review-head">
        <h1>Review</h1>
        <p>Nothing gets made until you approve its script.</p>
      </header>

      <div className="review-tabs" role="group" aria-label="Show scripts">
        {TABS.map(({ status, label }) => (
          <button
            key={status}
            className={status === tab ? 'ghost-button active' : 'ghost-button'}
            aria-pressed={status === tab}
            onClick={() => setTab(status)}
          >
            {label} {items && <span>{items.filter((item) => item.status === status).length}</span>}
          </button>
        ))}
      </div>

      {tab === 'approved' && shown.length > 0 && <p className="alignment">{APPROVED_NOTE}</p>}
      {items === null && <div className="skeleton skeleton-card" />}
      {items !== null && shown.length === 0 && <EmptyNote>{current?.empty}</EmptyNote>}
      {shown.map((item) => <ScriptCard key={item.id} item={item} actions={actions} />)}
    </div>
  )
}
