import { useState } from 'react'
import type { ReviewItem, ScriptEdits } from '../../reviewApi'

export function ScriptEditor({ item, busy, onSave, onCancel }: {
  item: ReviewItem
  busy: boolean
  onSave: (edits: ScriptEdits) => void
  onCancel: () => void
}) {
  const { content } = item
  const [title, setTitle] = useState(item.title)
  const [body, setBody] = useState(content.body)
  const [titleCard, setTitleCard] = useState(content.title_card)
  const [caption, setCaption] = useState(content.caption)
  const [hooks, setHooks] = useState(content.hooks)

  const required = [title, body, titleCard, caption, ...hooks.map((hook) => hook.text)]
  const complete = required.every((text) => text === null || text.trim())

  return (
    <form
      className="review-form"
      onSubmit={(event) => {
        event.preventDefault()
        onSave({
          title,
          body,
          ...(titleCard === null ? {} : { title_card: titleCard }),
          ...(caption === null ? {} : { caption }),
          ...(hooks.length ? { hooks } : {}),
        })
      }}
    >
      <label>
        Title
        <input type="text" maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} />
      </label>
      {titleCard !== null && (
        <label>
          Title on screen
          <input type="text" maxLength={200} value={titleCard} onChange={(event) => setTitleCard(event.target.value)} />
        </label>
      )}
      {hooks.map((hook, index) => (
        <label key={hook.label}>
          Hook {hook.label}
          <textarea
            rows={2}
            maxLength={400}
            value={hook.text}
            onChange={(event) => setHooks(
              hooks.map((other, i) => (i === index ? { ...other, text: event.target.value } : other)),
            )}
          />
        </label>
      ))}
      <label>
        Script
        <textarea rows={12} maxLength={5000} value={body} onChange={(event) => setBody(event.target.value)} />
      </label>
      {caption !== null && (
        <label>
          Caption idea
          <input type="text" maxLength={400} value={caption} onChange={(event) => setCaption(event.target.value)} />
        </label>
      )}
      <div className="review-actions">
        <button type="submit" className="primary-button" disabled={busy || !complete}>Save changes</button>
        <button type="button" className="text-button" onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </form>
  )
}
