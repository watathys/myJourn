import type { DraftFeedback, DraftMark, DraftPoint } from '../../reviewApi'

export const NO_NOTES: DraftFeedback = { marks: [], overall: '' }

/** The notes so far, and the mark still being written about. */
export type Draft = { notes: DraftFeedback; pending: DraftMark | null }

/** Finish the mark being written about: keep it if it says something, drop it if it doesn't. */
export function settle(draft: Draft): Draft {
  const { notes, pending } = draft
  if (!pending) return draft
  const text = pending.text.trim()
  if (!text) return { notes, pending: null }
  const marks = [...notes.marks, { ...pending, text }].sort((a, b) => a.seconds - b.seconds)
  return { notes: { ...notes, marks }, pending: null }
}

/** A finger wobbles, so a stroke shorter than this counts as a tap. */
const TAP_SIZE = 0.025
const MAX_POINTS = 120

export function formatTime(seconds: number): string {
  const tenths = Math.floor(seconds * 10 + 0.01)
  const rest = ((tenths % 600) / 10).toFixed(1).padStart(4, '0')
  return `${Math.floor(tenths / 600)}:${rest}`
}

/** Turn a raw stroke into one point for a tap, or a line short enough to send. */
export function tidyStroke(stroke: DraftPoint[]): DraftPoint[] {
  const round = ([x, y]: DraftPoint): DraftPoint => [Number(x.toFixed(3)), Number(y.toFixed(3))]
  const [startX, startY] = stroke[0]
  if (stroke.every(([x, y]) => Math.hypot(x - startX, y - startY) < TAP_SIZE)) return [round(stroke[0])]
  const step = Math.ceil(stroke.length / MAX_POINTS)
  return stroke.filter((_, index) => index % step === 0 || index === stroke.length - 1).map(round)
}

export function sameNotes(a: DraftFeedback, b: DraftFeedback): boolean {
  const essence = ({ marks, overall }: DraftFeedback) =>
    JSON.stringify([overall.trim(), marks.map(({ seconds, points, text }) => [seconds, points, text])])
  return essence(a) === essence(b)
}

const storageKey = (itemId: string, version: number) => `review-notes:${itemId}:${version}`

/** Unsent notes survive a reload or a closed app. */
export function loadUnsent(itemId: string, version: number): DraftFeedback | null {
  try {
    return JSON.parse(localStorage.getItem(storageKey(itemId, version)) ?? 'null')
  } catch (reason) {
    console.warn('Could not read the saved notes', reason)
    return null
  }
}

export function saveUnsent(itemId: string, version: number, notes: DraftFeedback | null) {
  try {
    if (notes) localStorage.setItem(storageKey(itemId, version), JSON.stringify(notes))
    else localStorage.removeItem(storageKey(itemId, version))
  } catch (reason) {
    console.warn('Could not save the notes on this device', reason)
  }
}
