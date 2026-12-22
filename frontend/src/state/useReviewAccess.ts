import { useEffect, useState } from 'react'
import { getReviewAccess } from '../reviewApi'
import { useJournal } from './journalContext'

/** Whether to show the private review tab. Any failure means no, so other users never notice it. */
export function useReviewAccess(): boolean {
  const { userId } = useJournal()
  const [allowedUserId, setAllowedUserId] = useState<string | null>(null)

  useEffect(() => {
    if (!userId) return
    let mounted = true
    getReviewAccess()
      .then((enabled) => mounted && setAllowedUserId(enabled ? userId : null))
      .catch((reason) => console.warn('Could not check review access', reason))
    return () => {
      mounted = false
    }
  }, [userId])

  return allowedUserId !== null && allowedUserId === userId
}
