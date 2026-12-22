import { useImperativeHandle, useRef, useState, type PointerEvent, type Ref } from 'react'
import { Pause, Play } from 'lucide-react'
import type { DraftMark, DraftPoint } from '../../reviewApi'
import { formatTime, tidyStroke } from './draftNotes'

export type PlayerHandle = { showAt: (seconds: number) => void }

type Props = {
  url: string
  label: string
  marks: DraftMark[]
  /** The mark being written about, or null. */
  pending: Omit<DraftMark, 'text'> | null
  canMark: boolean
  onMark: (seconds: number, points: DraftPoint[]) => void
  /** The owner played on or jumped, so the mark being written about is done with. */
  onMoveOn: () => void
  ref: Ref<PlayerHandle>
}

const WIDTH = 900
const HEIGHT = 1600
const SAME_MOMENT = 0.05

function Shape({ points, label }: { points: DraftPoint[]; label?: string }) {
  const [x, y] = points[0]
  return (
    <g className="mark-shape">
      {points.length === 1
        ? <circle cx={x * WIDTH} cy={y * HEIGHT} r={54} />
        : <polyline points={points.map(([px, py]) => `${px * WIDTH},${py * HEIGHT}`).join(' ')} />}
      {label && <text x={x * WIDTH} y={y * HEIGHT - 70}>{label}</text>}
    </g>
  )
}

/** Plays the draft. While it's paused, a tap or a drawn circle on the picture is a mark. */
export function MarkablePlayer({ url, label, marks, pending, canMark, onMark, onMoveOn, ref }: Props) {
  const video = useRef<HTMLVideoElement>(null)
  const [playing, setPlaying] = useState(false)
  const [started, setStarted] = useState(false)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [stroke, setStroke] = useState<DraftPoint[]>([])

  const seek = (seconds: number) => {
    if (!video.current) return
    video.current.pause()
    video.current.currentTime = seconds
    onMoveOn()
    setStarted(true)
    setTime(seconds)
  }
  useImperativeHandle(ref, () => ({
    showAt: (seconds) => {
      seek(seconds)
      video.current?.scrollIntoView({ block: 'nearest' })
    },
  }))

  const toggle = () => {
    if (playing) video.current?.pause()
    else video.current?.play().catch((reason) => console.warn('The draft did not start', reason))
  }

  const marking = canMark && started && !playing
  const pointAt = (event: PointerEvent<SVGSVGElement>): DraftPoint => {
    const box = event.currentTarget.getBoundingClientRect()
    const within = (value: number) => Math.min(1, Math.max(0, value))
    return [within((event.clientX - box.left) / box.width), within((event.clientY - box.top) / box.height)]
  }
  const finish = () => {
    if (stroke.length > 0 && video.current) onMark(video.current.currentTime, tidyStroke(stroke))
    setStroke([])
  }

  const shown = marks
    .map((mark, index) => ({ ...mark, label: String(index + 1) }))
    .filter((mark) => !playing && Math.abs(mark.seconds - time) < SAME_MOMENT)

  return (
    <div className="review-player">
      <div className="review-screen">
        <video
          ref={video}
          src={url}
          autoPlay
          playsInline
          aria-label={label}
          onLoadedMetadata={(event) => setDuration(event.currentTarget.duration)}
          onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
          onPlay={() => {
            setPlaying(true)
            setStarted(true)
            onMoveOn()
          }}
          onPause={(event) => {
            setPlaying(false)
            setTime(event.currentTarget.currentTime)
          }}
        />
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          className={marking ? 'review-overlay marking' : 'review-overlay'}
          aria-hidden="true"
          onClick={marking ? undefined : toggle}
          onPointerDown={(event) => {
            if (!marking || !event.isPrimary) return
            event.currentTarget.setPointerCapture(event.pointerId)
            setStroke([pointAt(event)])
          }}
          onPointerMove={(event) => {
            if (!event.isPrimary) return
            const point = pointAt(event)
            setStroke((drawn) => (drawn.length > 0 ? [...drawn, point] : drawn))
          }}
          onPointerUp={finish}
          onPointerCancel={() => setStroke([])}
        >
          {shown.map((mark) => <Shape key={mark.label} points={mark.points} label={mark.label} />)}
          {stroke.length === 0 && !playing && pending && <Shape points={pending.points} />}
          {stroke.length > 0 && <Shape points={stroke} />}
        </svg>
      </div>
      <div className="review-controls">
        <button type="button" className="ghost-button" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'}>
          {playing ? <Pause /> : <Play />}
        </button>
        <input
          type="range"
          min={0}
          max={duration || 1}
          step={0.03}
          value={time}
          aria-label="Position in the video"
          aria-valuetext={formatTime(time)}
          onChange={(event) => seek(Number(event.target.value))}
        />
        <span>{formatTime(time)}</span>
      </div>
      {canMark && (
        <p className="review-why">
          {marking ? 'Tap or circle what you want changed.' : 'Pause when you see something to change.'}
        </p>
      )}
    </div>
  )
}
