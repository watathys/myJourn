import { useEffect, useRef, useState } from 'react'
import { Clapperboard, Play, Send, X } from 'lucide-react'
import { getReviewVideo, type DraftFeedback, type ReviewItem } from '../../reviewApi'
import { formatTime, loadUnsent, NO_NOTES, sameNotes, saveUnsent, settle, type Draft } from './draftNotes'
import { MarkablePlayer, type PlayerHandle } from './MarkablePlayer'

type Props = {
  item: ReviewItem
  onSend: (version: number, feedback: DraftFeedback) => Promise<boolean>
  onFinal: (version: number) => Promise<boolean>
}


function useDraftVideo(itemId: string) {
  const [url, setUrl] = useState<string | null>(null)
  const [state, setState] = useState<'idle' | 'loading' | 'failed'>('idle')
  useEffect(() => () => {
    if (url) URL.revokeObjectURL(url)
  }, [url])

  const load = async () => {
    setState('loading')
    try {
      setUrl(URL.createObjectURL(await getReviewVideo(itemId)))
      setState('idle')
    } catch (reason) {
      console.warn('Could not load the draft', reason)
      setState('failed')
    }
  }
  return { url, state, load }
}

function SentNotes({ title, feedback }: { title: string; feedback: DraftFeedback }) {
  return (
    <div className="review-notes">
      <strong>{title}</strong>
      {feedback.marks.length > 0 && (
        <ul>
          {feedback.marks.map((mark, index) => <li key={index}>{formatTime(mark.seconds)} {mark.text}</li>)}
        </ul>
      )}
      {feedback.overall && <p>{feedback.overall}</p>}
    </div>
  )
}

/** Watch the latest draft, mark what's wrong on the picture, and ask for the next version. */
export function DraftReview({ item, onSend, onFinal }: Props) {
  const { id, job, video } = item
  const version = video?.version ?? 1
  // Notes that haven't become a new version yet stay here, to change or send again.
  const sent = job?.kind === 'revise_video' && job.status !== 'done' ? video?.feedback : null
  const [draft, setDraft] = useState<Draft>(() => ({
    notes: loadUnsent(id, version) ?? sent ?? NO_NOTES,
    pending: null,
  }))
  // Always the newest, so two quick events can't save the same note twice.
  const latest = useRef(draft)
  const [busy, setBusy] = useState(false)
  const player = useRef<PlayerHandle>(null)
  const { url, state, load } = useDraftVideo(id)
  if (!video || !job) return null

  const { notes, pending } = draft
  const update = (step: (current: Draft) => Draft) => {
    const before = latest.current
    latest.current = step(before)
    setDraft(latest.current)
    if (latest.current.notes !== before.notes) saveUnsent(id, version, latest.current.notes)
  }
  const changeNotes = (next: DraftFeedback) => update((current) => ({ ...current, notes: next }))
  const setText = (text: string) => update(({ notes: kept, pending: mark }) => (
    { notes: kept, pending: mark && { ...mark, text } }
  ))
  const send = async () => {
    setBusy(true)
    update(settle)
    const { notes: ready } = latest.current
    const succeeded = await onSend(version, { ...ready, overall: ready.overall.trim() })
    if (succeeded) saveUnsent(id, version, null)
    setBusy(false)
  }

  const makeFinal = async () => {
    setBusy(true)
    await onFinal(version)
    setBusy(false)
  }

  const isFinal = job.kind === 'render_final'
  const working = job.status === 'running' || (isFinal && job.status === 'queued')
  const sendLabel = !sent ? 'Send notes' : job.status === 'queued' ? 'Update notes' : 'Try again'
  const canFinish = !working && job.status !== 'queued' && !(isFinal && job.status === 'done')
  const complete = settle(draft).notes
  const empty = complete.marks.length === 0 && !complete.overall.trim()
  const unfinished = pending !== null && !pending.text.trim()
  const unchanged = job.status === 'queued' && !!sent && sameNotes(complete, sent)

  return (
    <div className="review-draft">
      {url ? (
        <MarkablePlayer
          ref={player}
          url={url}
          label={`Draft video, version ${version}`}
          marks={working ? [] : notes.marks}
          pending={pending}
          canMark={!working}
          onMark={(seconds, points) => update((current) => (
            { ...settle(current), pending: { text: '', seconds, points } }
          ))}
          onMoveOn={() => update(settle)}
        />
      ) : (
        <button className="primary-button" onClick={load} disabled={state === 'loading'}>
          {state === 'loading' ? <span className="button-spinner" /> : <Play />}{' '}
          {version > 1 ? `Watch version ${version}` : 'Watch the draft'}
        </button>
      )}
      {!url && !working && (
        <p className="review-why">While you watch, pause and tap or circle anything you&apos;d change.</p>
      )}
      {state === 'failed' && <p className="review-why" role="alert">The draft didn&apos;t load. Try again.</p>}

      {pending && (
        <form
          className="review-form review-pending"
          onSubmit={(event) => {
            event.preventDefault()
            update(settle)
          }}
        >
          <label>
            What&apos;s wrong at {formatTime(pending.seconds)}?
            <input
              key={`${pending.seconds}-${pending.points[0].join()}`}
              type="text"
              autoFocus
              maxLength={500}
              value={pending.text}
              onChange={(event) => setText(event.target.value)}
            />
          </label>
          <div className="review-actions">
            <button type="submit" className="primary-button" disabled={!pending.text.trim()}>Add note</button>
            <button type="button" className="text-button" onClick={() => update((current) => ({ ...current, pending: null }))}>Cancel</button>
          </div>
        </form>
      )}

      {video.notes && (
        <details className="review-sources">
          <summary>{version > 1 ? 'What Claude changed' : 'What Claude checked and fixed'}</summary>
          <p className="review-notes">{video.notes}</p>
        </details>
      )}
      {version > 1 && job.status === 'done' && video.feedback && (
        <SentNotes title="You asked for:" feedback={video.feedback} />
      )}
      {working && video.feedback && job.kind === 'revise_video' && (
        <SentNotes title="Your notes:" feedback={video.feedback} />
      )}

      {!working && (
        <form
          className="review-form review-draft-notes"
          onSubmit={(event) => {
            event.preventDefault()
            void send()
          }}
        >
          {notes.marks.length > 0 && (
            <ol className="review-marks" aria-label="Your notes">
              {notes.marks.map((mark, index) => (
                <li key={`${mark.seconds}-${index}`}>
                  <button
                    type="button"
                    className="text-button"
                    disabled={!url}
                    onClick={() => player.current?.showAt(mark.seconds)}
                  >
                    {index + 1}. {formatTime(mark.seconds)}
                  </button>
                  <span>{mark.text}</span>
                  <button
                    type="button"
                    className="text-button"
                    aria-label={`Remove note ${index + 1}`}
                    onClick={() => changeNotes({ ...notes, marks: notes.marks.filter((_, at) => at !== index) })}
                  >
                    <X />
                  </button>
                </li>
              ))}
            </ol>
          )}
          <label>
            Anything about the whole video?
            <textarea
              rows={2}
              maxLength={4000}
              value={notes.overall}
              placeholder="The music is too loud."
              onChange={(event) => changeNotes({ ...notes, overall: event.target.value })}
            />
          </label>
          <div className="review-actions">
            <button type="submit" className="primary-button" disabled={busy || empty || unchanged || unfinished}>
              {busy ? <span className="button-spinner" /> : <Send />} {sendLabel}
            </button>
            <span className="review-why">
              {unfinished ? 'Say what\'s wrong with the circled part, or cancel it.' : `Claude will make version ${version + 1} from this.`}
            </span>
          </div>
        </form>
      )}

      {canFinish && (
        <div className="review-final">
          <button type="button" className="ghost-button" disabled={busy || !empty || unfinished} onClick={makeFinal}>
            <Clapperboard /> Make the final
          </button>
          <p className="review-why">
            {empty && !unfinished
              ? `Happy with it? Your Mac renders version ${version} at full size.`
              : 'Send your notes first, or remove them to finish this version.'}
          </p>
        </div>
      )}
    </div>
  )
}
