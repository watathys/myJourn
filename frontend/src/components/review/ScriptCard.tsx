import { useState } from 'react'
import { Check, ExternalLink, Pencil, RotateCcw, X } from 'lucide-react'
import type { DraftFeedback, ReviewItem, ScriptEdits } from '../../reviewApi'
import { Card } from '../ui/Card'
import { DraftReview } from './DraftReview'
import { ScriptEditor } from './ScriptEditor'

export type ScriptActions = {
  approve: (item: ReviewItem) => Promise<boolean>
  reject: (item: ReviewItem, reason: string) => Promise<boolean>
  reopen: (item: ReviewItem) => Promise<boolean>
  edit: (item: ReviewItem, edits: ScriptEdits) => Promise<boolean>
  sendNotes: (item: ReviewItem, version: number, feedback: DraftFeedback) => Promise<boolean>
  makeFinal: (item: ReviewItem, version: number) => Promise<boolean>
}

const JOB_STATUS = {
  build_video: {
    queued: 'In line to be made',
    running: 'Being made now',
    done: 'Draft ready',
    failed: "Couldn't be made",
  },
  revise_video: {
    queued: 'Your notes are in line',
    running: 'The next version is being made now',
    done: 'New version ready',
    failed: "The next version couldn't be made",
  },
  render_final: {
    queued: 'Your final is in line',
    running: 'Your final is being made now',
    done: "Final ready. It's in the Finals folder on your Mac",
    failed: "The final couldn't be made",
  },
}

function Script({ item }: { item: ReviewItem }) {
  const { content } = item
  return (
    <>
      <p className="review-why"><strong>Why this one:</strong> {content.why}</p>

      {content.title_card && (
        <div>
          <h3>Title on screen</h3>
          <p className="review-title-card">{content.title_card}</p>
        </div>
      )}
      {content.hooks.length > 0 && (
        <div>
          <h3>Hooks</h3>
          <ul className="review-hooks">
            {content.hooks.map((hook) => (
              <li key={hook.label}><span className="tag">{hook.label}</span>{hook.text}</li>
            ))}
          </ul>
        </div>
      )}
      <div>
        <h3>Script</h3>
        <div className="review-script">
          {content.body.split(/\n{2,}/).map((paragraph, index) => <p key={index}>{paragraph}</p>)}
        </div>
      </div>
      {content.caption && (
        <div>
          <h3>Caption idea</h3>
          <p className="alignment">{content.caption}</p>
        </div>
      )}
      {content.sources.length > 0 && (
        <details className="review-sources">
          <summary>Sources ({content.sources.length})</summary>
          <ul>
            {content.sources.map((source) => (
              <li key={`${source.url}${source.claim}`}>
                {source.claim}{' '}
                <a href={source.url} target="_blank" rel="noreferrer">
                  {source.name} <ExternalLink />
                </a>
              </li>
            ))}
          </ul>
          {content.simplifications.length > 0 && (
            <>
              <h3>Worth knowing</h3>
              <ul>{content.simplifications.map((note) => <li key={note}>{note}</li>)}</ul>
            </>
          )}
        </details>
      )}
    </>
  )
}

/** One proposed script, with the owner's decision on it. */
export function ScriptCard({ item, actions }: { item: ReviewItem; actions: ScriptActions }) {
  const [mode, setMode] = useState<'read' | 'edit' | 'reject'>('read')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)

  // The card moves to another tab on success, so only a failure needs its buttons back.
  const run = async (action: () => Promise<boolean>) => {
    setBusy(true)
    const succeeded = await action()
    setBusy(false)
    if (succeeded) setMode('read')
  }

  const { job, video } = item
  const waitingBuild = job?.kind === 'build_video' && (job.status === 'queued' || job.status === 'failed')
  const canUndo = item.status === 'rejected' || waitingBuild

  return (
    <Card title={item.title} eyebrow={item.project_name} className="review-card">
      {job && (
        <p className="review-why" role="status">
          <strong>{JOB_STATUS[job.kind][job.status]}{job.error ? ':' : '.'}</strong> {job.error}
          {job.status === 'failed' && waitingBuild && ' To try again, press Undo, then approve it again.'}
        </p>
      )}
      {video && (
        <DraftReview
          key={video.version}
          item={item}
          onSend={(version, feedback) => actions.sendNotes(item, version, feedback)}
          onFinal={(version) => actions.makeFinal(item, version)}
        />
      )}

      {mode === 'edit' ? (
        <ScriptEditor
          item={item}
          busy={busy}
          onCancel={() => setMode('read')}
          onSave={(edits) => run(() => actions.edit(item, edits))}
        />
      ) : (
        <Script item={item} />
      )}

      {item.decision_note && (
        <p className="review-why"><strong>Your reason:</strong> {item.decision_note}</p>
      )}

      {mode === 'reject' && (
        <form
          className="review-form"
          onSubmit={(event) => {
            event.preventDefault()
            run(() => actions.reject(item, reason))
          }}
        >
          <label>
            What&apos;s wrong with it? (optional)
            <textarea
              rows={2}
              maxLength={1000}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          <div className="review-actions">
            <button type="submit" className="ghost-button danger" disabled={busy}>Reject script</button>
            <button type="button" className="text-button" onClick={() => setMode('read')} disabled={busy}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {mode === 'read' && item.status === 'proposed' && (
        <div className="review-actions">
          <button className="primary-button" disabled={busy} onClick={() => run(() => actions.approve(item))}>
            {busy ? <span className="button-spinner" /> : <Check />} Approve
          </button>
          <button className="ghost-button" disabled={busy} onClick={() => setMode('edit')}><Pencil /> Edit</button>
          <button className="ghost-button danger" disabled={busy} onClick={() => setMode('reject')}><X /> Reject</button>
        </div>
      )}
      {item.status !== 'proposed' && canUndo && (
        <div className="review-actions">
          <button className="ghost-button" disabled={busy} onClick={() => run(() => actions.reopen(item))}>
            <RotateCcw /> Undo
          </button>
        </div>
      )}
    </Card>
  )
}
