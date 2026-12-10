import type { ReactNode } from 'react'

type NotebookPageProps = {
  id: string
  page: number
  label: string
  title: ReactNode
  lead?: string
  tone?: 'paper' | 'sunk'
  children: ReactNode
}

/**
 * One page of the landing "notebook": page number and label in the margin,
 * content to the right of the margin line, faint rules behind it all.
 */
export function NotebookPage({ id, page, label, title, lead, tone = 'paper', children }: NotebookPageProps) {
  const headingId = `${id}-title`

  return (
    <section id={id} className={`nb-page nb-tone-${tone}`} aria-labelledby={headingId}>
      <div className="landing-container nb-sheet">
        <aside className="nb-margin" aria-hidden="true">
          <span className="nb-pageno">p. {page}</span>
          <span className="nb-label">{label}</span>
        </aside>
        <div className="nb-body">
          <h2 className="nb-title" id={headingId}>{title}</h2>
          {lead && <p className="nb-lead">{lead}</p>}
          {children}
        </div>
      </div>
    </section>
  )
}
