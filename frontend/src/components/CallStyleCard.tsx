import { useEffect, useRef, useState } from 'react'
import { BookOpen, Check, Coffee, Phone, PhoneCall as PhoneCallIcon, Target } from 'lucide-react'
import {
  getCallSettings, saveCallSettings, startPhoneCall, syncPhoneCall,
  type CallMode, type CallSettings, type PhoneCall,
} from '../api'
import { journalDay } from '../lib/day'
import { useJournal } from '../state/journalContext'
import { Card } from './ui/Card'

const MODE_ICONS: Record<CallMode, typeof BookOpen> = {
  journal: BookOpen,
  companion: Coffee,
  coach: Target,
}

const POLL_INTERVAL_MS = 8000
const ACTIVE_STATUSES = new Set(['dialing', 'in_progress'])

const STATUS_TEXT: Record<PhoneCall['status'], string> = {
  dialing: 'Wren is calling you now. Pick up!',
  in_progress: "You're on the call. Your entry will appear here when you hang up.",
  saved: 'Call saved. It\u2019s in your journal for today.',
  no_transcript: 'The call ended before you said anything, so nothing was saved.',
  failed: 'The call didn\u2019t go through.',
}

function messageOf(reason: unknown) {
  return reason instanceof Error ? reason.message : String(reason)
}

/** Lets the user choose what Wren's phone calls are for, and ask Wren to call. */
export function CallStyleCard() {
  const { userId, setError, setNotice, refreshEntries } = useJournal()
  const [settings, setSettings] = useState<CallSettings | null>(null)
  const [saving, setSaving] = useState<CallMode | null>(null)
  const [phoneDraft, setPhoneDraft] = useState('')
  const [savingPhone, setSavingPhone] = useState(false)
  const [call, setCall] = useState<PhoneCall | null>(null)
  const [starting, setStarting] = useState(false)
  const pollTimer = useRef<number | null>(null)

  useEffect(() => {
    if (!userId) return
    let mounted = true
    getCallSettings(userId)
      .then((loaded) => {
        if (!mounted) return
        setSettings(loaded)
        setPhoneDraft(loaded.phone_e164 ?? '')
      })
      .catch((reason: Error) => mounted && setError(`Call settings: ${reason.message}`))
    return () => {
      mounted = false
    }
  }, [userId, setError])

  // Poll an active call until Atonom reports it finished and the entry is saved.
  useEffect(() => {
    if (!call || !ACTIVE_STATUSES.has(call.status)) return
    pollTimer.current = window.setTimeout(async () => {
      try {
        const updated = await syncPhoneCall(userId, call.id, journalDay())
        setCall(updated)
        if (updated.status === 'saved') {
          await refreshEntries()
          setNotice('Your call with Wren is saved as today\u2019s entry.')
        }
      } catch (reason) {
        setError(`Phone call: ${messageOf(reason)}`)
        setCall({ ...call })
      }
    }, POLL_INTERVAL_MS)
    return () => {
      if (pollTimer.current !== null) window.clearTimeout(pollTimer.current)
    }
  }, [call, userId, refreshEntries, setError, setNotice])

  const chooseMode = async (mode: CallMode) => {
    if (!settings || mode === settings.call_mode || saving) return
    setSaving(mode)
    try {
      setSettings(await saveCallSettings(userId, { call_mode: mode }))
    } catch (reason) {
      setError(`Call settings: ${messageOf(reason)}`)
    } finally {
      setSaving(null)
    }
  }

  const savePhone = async () => {
    setSavingPhone(true)
    try {
      const updated = await saveCallSettings(userId, { phone: phoneDraft })
      setSettings(updated)
      setPhoneDraft(updated.phone_e164 ?? '')
    } catch (reason) {
      setError(`Phone number: ${messageOf(reason)}`)
    } finally {
      setSavingPhone(false)
    }
  }

  const callMeNow = async () => {
    setStarting(true)
    try {
      setCall(await startPhoneCall(userId))
    } catch (reason) {
      setError(`Phone call: ${messageOf(reason)}`)
    } finally {
      setStarting(false)
    }
  }

  const selected = settings?.options.find((option) => option.value === settings.call_mode)
  const savedPhone = settings?.phone_e164 ?? ''
  const phoneChanged = phoneDraft.trim() !== savedPhone
  const callActive = call !== null && ACTIVE_STATUSES.has(call.status)
  const canCall = Boolean(settings?.calls_available && savedPhone) && !callActive && !starting

  return (
    <Card title="Phone calls with Wren" eyebrow="Call style" icon={<Phone />}>
      <p className="alignment">
        Wren can call you and turn the conversation into your journal entry. Pick what you want
        the call to be.
      </p>
      {settings ? (
        <>
          <div className="theme-selector" role="radiogroup" aria-label="Call style">
            {settings.options.map((option) => {
              const Icon = MODE_ICONS[option.value]
              const active = option.value === settings.call_mode
              return (
                <button
                  key={option.value}
                  type="button"
                  className={active ? 'theme-option active' : 'theme-option'}
                  onClick={() => chooseMode(option.value)}
                  disabled={saving !== null}
                  role="radio"
                  aria-checked={active}
                >
                  {saving === option.value ? <span className="button-spinner" /> : <Icon />}
                  <span>{option.label}</span>
                </button>
              )
            })}
          </div>
          {selected && <p className="theme-status-note">{selected.description}</p>}

          <label className="card-eyebrow" htmlFor="wren-phone">Your phone number</label>
          <div className="card-actions">
            <input
              id="wren-phone"
              type="tel"
              autoComplete="tel"
              value={phoneDraft}
              onChange={(event) => setPhoneDraft(event.target.value)}
              placeholder="+1 555 123 4567"
            />
            <button
              className="ghost-button"
              disabled={savingPhone || !phoneChanged}
              onClick={savePhone}
            >
              {savingPhone ? <span className="button-spinner" /> : <Check />}
              {phoneChanged ? 'Save number' : 'Saved'}
            </button>
          </div>
          <p className="theme-status-note">
            Wren only ever calls this number, and only when you ask. Calls are recorded into your
            journal, and Wren will tell you it&apos;s an AI.
          </p>

          <div className="card-actions">
            <button className="primary-button" disabled={!canCall} onClick={callMeNow}>
              {starting || callActive ? <span className="button-spinner" /> : <PhoneCallIcon />}
              {callActive ? 'On a call...' : 'Call me now'}
            </button>
          </div>
          {!settings.calls_available && (
            <p className="theme-status-note">Phone calls aren&apos;t switched on for this app yet.</p>
          )}
          {call && (
            <p className="theme-status-note" role="status" aria-live="polite">
              {STATUS_TEXT[call.status]}
              {call.status === 'failed' && call.error ? ` ${call.error}` : ''}
            </p>
          )}
        </>
      ) : (
        <p className="theme-status-note">Loading your call settings...</p>
      )}
    </Card>
  )
}
