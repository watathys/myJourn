import { request, requestBlob } from './api'

export type ReviewStatus = 'proposed' | 'approved' | 'rejected'
export type ReviewProject = 'market_lore' | 'how_to_human'

export type ReviewHook = { label: string; text: string }
export type ReviewSource = { claim: string; name: string; url: string }

/** Across and down the picture, each from 0 to 1. */
export type DraftPoint = [number, number]
/** Something tapped (one point) or circled (many) on the paused draft. */
export type DraftMark = { seconds: number; points: DraftPoint[]; text: string }
export type DraftFeedback = { marks: DraftMark[]; overall: string }

export type ReviewItem = {
  id: string
  project: ReviewProject
  project_name: string
  kind: string
  title: string
  content: {
    body: string
    why: string
    title_card: string | null
    caption: string | null
    hooks: ReviewHook[]
    sources: ReviewSource[]
    simplifications: string[]
  }
  status: ReviewStatus
  decision_note: string | null
  decided_at: string | null
  created_at: string
  job: {
    kind: 'build_video' | 'revise_video' | 'render_final'
    status: 'queued' | 'running' | 'done' | 'failed'
    error: string | null
  } | null
  video: { notes: string; version: number; feedback: DraftFeedback | null; created_at: string } | null
}

export type ScriptEdits = {
  title?: string
  body?: string
  title_card?: string
  caption?: string
  hooks?: ReviewHook[]
}

export async function getReviewAccess(): Promise<boolean> {
  return (await request<{ enabled: boolean }>('/review/access')).enabled
}

export function getReviewItems(): Promise<ReviewItem[]> {
  return request('/review/items')
}

export function editReviewItem(itemId: string, edits: ScriptEdits): Promise<ReviewItem> {
  return request(`/review/items/${itemId}`, { method: 'PATCH', body: JSON.stringify(edits) })
}

export function approveReviewItem(itemId: string): Promise<ReviewItem> {
  return request(`/review/items/${itemId}/approve`, { method: 'POST' })
}

export function rejectReviewItem(itemId: string, reason: string): Promise<ReviewItem> {
  return request(`/review/items/${itemId}/reject`, {
    method: 'POST',
    body: JSON.stringify({ reason: reason.trim() || null }),
  })
}

export function reopenReviewItem(itemId: string): Promise<ReviewItem> {
  return request(`/review/items/${itemId}/reopen`, { method: 'POST' })
}

export function sendDraftNotes(
  itemId: string, version: number, feedback: DraftFeedback,
): Promise<ReviewItem> {
  return request(`/review/items/${itemId}/notes`, {
    method: 'POST',
    body: JSON.stringify({ version, feedback }),
  })
}

export function requestFinal(itemId: string, version: number): Promise<ReviewItem> {
  return request(`/review/items/${itemId}/final`, { method: 'POST', body: JSON.stringify({ version }) })
}

/** The draft needs the login header, which a plain <video src> can't send. */
export function getReviewVideo(itemId: string): Promise<Blob> {
  return requestBlob(`/review/items/${itemId}/video`)
}
