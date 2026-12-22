import { useEffect, useState } from 'react'
import { Play } from 'lucide-react'
import { getReviewVideo } from '../../reviewApi'

/** The draft, downloaded only when asked for, with what Claude fixed before showing it. */
export function DraftVideo({ itemId, notes }: { itemId: string; notes: string }) {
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

  return (
    <div className="review-draft">
      {url ? (
        <video src={url} controls autoPlay playsInline aria-label="Draft video" />
      ) : (
        <button className="primary-button" onClick={load} disabled={state === 'loading'}>
          {state === 'loading' ? <span className="button-spinner" /> : <Play />} Watch the draft
        </button>
      )}
      {state === 'failed' && <p className="review-why" role="alert">The draft didn&apos;t load. Try again.</p>}
      {notes && (
        <details className="review-sources">
          <summary>What Claude checked and fixed</summary>
          <p className="review-notes">{notes}</p>
        </details>
      )}
    </div>
  )
}
