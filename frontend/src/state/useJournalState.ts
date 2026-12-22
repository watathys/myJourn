import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import {
  acknowledgeTaskSnooze, addToCalendarNaturalLanguage, chatWithPercy, createGoalWithPercy, createPercyReminder, createSavedPercyAdvice,
  createSection, createSpellingCorrection, deleteJournalEntry,
  deletePercyReminder, deleteSavedPercyAdvice, deleteSection, deleteSpellingCorrection, disconnectGoogle, dismissLifeInsight,
  dismissPercyReminder, finishWeeklyPlanning, generateWeeklyReflection, getDailyPlan,
  getEntries, getGoogleAuthorizeUrl, getGoogleStatus, getLifeInsights, getNorthStar, getPercyReminders,
  getSavedPercyAdvice, getSections, pullTaskSnapshot, pushTaskSnapshot, getSpellingCorrections, getWeeklyPlanningSession,
  markLifeInsightRead, processEntry, reorderSections, saveDailyPlan, saveNorthStar,
  startWeeklyPlanning, updateJournalEntry,
  type DailyPlan, type Goal, type GoalUpdate, type GoogleStatus, type JournalEntry, type LifeInsight,
  type PercyChatMessage, type PercyReminder, type SavedPercyAdvice, type SpellingCorrection, type Task,
  type TaskSection, type TaskUpdate, type WeeklyPlanningSession,
} from '../api'
import { supabase } from '../supabase'
import {
  addDaysToIsoDate, combineToRemindAt, currentTime, dayPhase, durationMinutesFromTimes,
  extractInlineDueDate, formatShortDate, isAutoDarkModeTime, journalDay, parseDueDateInput, weekAgo, weekStartOf, type DayPhase,
} from '../lib/day'
import { compareEntries, isMobileViewport, sortWorkingTasks } from '../lib/entries'
import { makeRowId, parseBulkEntries, type ImportRow } from '../lib/import'

const DRAFT_KEY = 'myjourn_entry_draft'
const DRAFT_DATE_KEY = 'myjourn_entry_date'
const VERBATIM_KEY = 'myjourn_save_verbatim'
const THEME_KEY = 'myjourn_theme_mode'

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  if (typeof err === 'string') return err
  return 'Unable to connect to server'
}

const CACHE_SUFFIXES = ['entries', 'tasks', 'sections', 'weekly_goals', 'daily_plan', 'north_star']

const cacheKey = (userId: string, suffix: string) => `myjourn_cache_${userId}_${suffix}`

/**
 * Cache keys used to be global; they are now scoped per user. Without this the
 * previously cached entries and tasks are stranded under the old names and the
 * UI comes up empty for anyone who was already signed in.
 */
function migrateLegacyCache(userId: string): void {
  for (const suffix of CACHE_SUFFIXES) {
    try {
      const legacy = localStorage.getItem(`myjourn_cache_${suffix}`)
      if (legacy !== null && localStorage.getItem(cacheKey(userId, suffix)) === null) {
        localStorage.setItem(cacheKey(userId, suffix), legacy)
      }
      localStorage.removeItem(`myjourn_cache_${suffix}`)
    } catch {
      // Ignore quota or private storage errors
    }
  }
}

function getCached<T>(key: string, fallback: T): T {
  try {
    const item = localStorage.getItem(key)
    return item ? (JSON.parse(item) as T) : fallback
  } catch {
    return fallback
  }
}

function setCached<T>(key: string, value: T): void {
  try {
    if (value === null || value === undefined) {
      localStorage.removeItem(key)
    } else {
      localStorage.setItem(key, JSON.stringify(value))
    }
  } catch {
    // Ignore quota or private storage errors
  }
}

export type PanelId = 'journal' | 'weekly' | 'percy' | 'settings'
export type PageId = 'home' | 'write' | 'review'
export type ThemeMode = 'auto' | 'light' | 'dark'

/** What the day panel on the home screen is asking the user to do right now. */
export type DayState = 'plan' | 'focus' | 'reflect' | 'closed'

export type ScheduleTarget = {
  item: Task | Goal
  targetType: 'task' | 'goal'
  mode: 'reminder' | 'snooze'
}

type SpeechRecognitionLike = {
  continuous: boolean
  interimResults: boolean
  lang: string
  onresult: (event: {
    resultIndex: number
    results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>
  }) => void
  onend: () => void
  start: () => void
  stop: () => void
}

export function useJournalState() {
  const [sessionUser, setSessionUser] = useState<{ id: string; email?: string } | null>(null)
  const [authChecking, setAuthChecking] = useState(true)
  const [userId, setUserId] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [taskSyncBusy, setTaskSyncBusy] = useState<'push' | 'pull' | null>(null)

  // Navigation: main page (home/write), panels and reader overlays.
  const [activePage, setActivePage] = useState<PageId>('home')
  const [panel, setPanel] = useState<PanelId | null>(null)
  const [composerOpen, setComposerOpen] = useState(false)
  const [activeEntry, setActiveEntry] = useState<JournalEntry | null>(null)

  // Journal data
  const [entries, setEntries] = useState<JournalEntry[]>([])
  const [tasks, setTasks] = useState<Task[]>([])
  const [sections, setSections] = useState<TaskSection[]>([])
  const [weeklyGoals, setWeeklyGoals] = useState<Goal[]>([])
  const [percyReminders, setPercyReminders] = useState<PercyReminder[]>([])
  const [lifeInsights, setLifeInsights] = useState<LifeInsight[]>([])
  const [savedPercyAdvice, setSavedPercyAdvice] = useState<SavedPercyAdvice[]>([])
  const [spellingCorrections, setSpellingCorrections] = useState<SpellingCorrection[]>([])
  const [dailyPlan, setDailyPlan] = useState<DailyPlan | null>(null)
  const [northStar, setNorthStar] = useState('')
  const [savedNorthStar, setSavedNorthStar] = useState('')
  const [googleStatus, setGoogleStatus] = useState<GoogleStatus | null>(null)

  // Theme
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem(THEME_KEY)
    if (saved === 'light' || saved === 'dark' || saved === 'auto') return saved
    return 'auto'
  })

  // Composer
  const [draft, setDraft] = useState(() => localStorage.getItem(DRAFT_KEY) ?? '')
  const [entryDate, setEntryDate] = useState(
    () => (localStorage.getItem(DRAFT_KEY) ? localStorage.getItem(DRAFT_DATE_KEY) ?? journalDay() : journalDay()),
  )
  const [saveVerbatim, setSaveVerbatim] = useState(() => localStorage.getItem(VERBATIM_KEY) !== '0')
  const [appendTarget, setAppendTarget] = useState<{ id: string; date: string } | null>(null)
  const [generating, setGenerating] = useState(false)
  const [listening, setListening] = useState(false)

  // Entry reader
  const [editingNarrative, setEditingNarrative] = useState(false)
  const [narrativeDraft, setNarrativeDraft] = useState('')
  const [savingNarrative, setSavingNarrative] = useState(false)
  const [editingDate, setEditingDate] = useState(false)
  const [dateDraft, setDateDraft] = useState('')
  const [savingDate, setSavingDate] = useState(false)
  const [deletingEntry, setDeletingEntry] = useState(false)
  const [search, setSearch] = useState('')

  // Day panel
  const [clockMs, setClockMs] = useState(() => Date.now())
  const [morningSelectedIds, setMorningSelectedIds] = useState<string[]>([])
  const [savingMorningPlan, setSavingMorningPlan] = useState(false)
  const [planEditing, setPlanEditing] = useState(false)
  const [dayPanelCollapsed, setDayPanelCollapsed] = useState(false)

  // Tasks
  const [newTaskDraft, setNewTaskDraft] = useState('')
  const [newTaskSectionId, setNewTaskSectionId] = useState('')
  const [newTaskDueDate, setNewTaskDueDate] = useState('')
  const [addingTask, setAddingTask] = useState(false)
  const [taskFormOpen, setTaskFormOpen] = useState(false)
  const [snoozedOpen, setSnoozedOpen] = useState(false)
  const [updatingTaskId, setUpdatingTaskId] = useState<string | null>(null)
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null)
  const [editTaskText, setEditTaskText] = useState('')
  const [editTaskDueDate, setEditTaskDueDate] = useState('')
  const [draggedTaskId, setDraggedTaskId] = useState<string | null>(null)
  const [taskDropTarget, setTaskDropTarget] = useState<{ id: string; position: 'before' | 'after' } | null>(null)

  // Task sections
  const [sectionFormOpen, setSectionFormOpen] = useState(false)
  const [addingSection, setAddingSection] = useState(false)
  const [sectionDropTarget, setSectionDropTarget] = useState<string | 'unsectioned' | null>(null)
  const [draggedSectionId, setDraggedSectionId] = useState<string | null>(null)
  const [sectionReorderTarget, setSectionReorderTarget] = useState<{ id: string; position: 'before' | 'after' } | null>(null)
  const [collapsedSectionIds, setCollapsedSectionIds] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('myjourn_collapsed_sections')
      return saved ? (JSON.parse(saved) as string[]) : []
    } catch {
      return []
    }
  })

  // Goals
  const [newGoalDraft, setNewGoalDraft] = useState('')
  const [newGoalTargetCount, setNewGoalTargetCount] = useState(1)
  const [addingGoal, setAddingGoal] = useState(false)
  const [goalFormOpen, setGoalFormOpen] = useState(false)
  const [updatingGoalId, setUpdatingGoalId] = useState<string | null>(null)
  const [editingGoalId, setEditingGoalId] = useState<string | null>(null)
  const [editGoalText, setEditGoalText] = useState('')
  const [editGoalTarget, setEditGoalTarget] = useState(1)
  const [draggedGoalId, setDraggedGoalId] = useState<string | null>(null)
  const [goalDropTarget, setGoalDropTarget] = useState<{ id: string; position: 'before' | 'after' } | null>(null)

  // Reminders
  const [newReminderDraft, setNewReminderDraft] = useState('')
  const [addingReminder, setAddingReminder] = useState(false)
  const [dismissingReminderId, setDismissingReminderId] = useState<string | null>(null)

  // Scheduling
  const [scheduleTarget, setScheduleTarget] = useState<ScheduleTarget | null>(null)
  const [savingSchedule, setSavingSchedule] = useState(false)
  const [connectingGoogle, setConnectingGoogle] = useState(false)
  const [addingCalendarBatch, setAddingCalendarBatch] = useState(false)

  // Weekly planning
  const [weeklySession, setWeeklySession] = useState<WeeklyPlanningSession | null>(null)
  const [weeklySessionChecked, setWeeklySessionChecked] = useState(false)
  const [weeklyLoading, setWeeklyLoading] = useState(false)
  const [startingWeeklyPlanning, setStartingWeeklyPlanning] = useState(false)
  const [finishingWeeklyPlanning, setFinishingWeeklyPlanning] = useState(false)
  const [generatingReflection, setGeneratingReflection] = useState(false)

  // Wren
  const [chatMessages, setChatMessages] = useState<PercyChatMessage[]>([])
  const [chatInput, setChatInput] = useState('')
  const [chatLoading, setChatLoading] = useState(false)
  const [savingAdviceIndex, setSavingAdviceIndex] = useState<number | null>(null)
  const [deletingAdviceId, setDeletingAdviceId] = useState<string | null>(null)
  const [activeChatInsight, setActiveChatInsight] = useState<{ id?: string; text: string } | null>(null)
  const [activeChatThread, setActiveChatThread] = useState<{ question: string; date: string; entryId?: string } | null>(null)
  const [percyGoalQuery, setPercyGoalQuery] = useState('')
  const [creatingPercyGoal, setCreatingPercyGoal] = useState(false)
  const [percyGoalReply, setPercyGoalReply] = useState('')

  // Settings
  const [savingSettings, setSavingSettings] = useState(false)
  const [newIncorrectDraft, setNewIncorrectDraft] = useState('')
  const [newCorrectDraft, setNewCorrectDraft] = useState('')
  const [addingCorrection, setAddingCorrection] = useState(false)
  const [deletingCorrectionId, setDeletingCorrectionId] = useState<string | null>(null)

  // Import
  const [importRows, setImportRows] = useState<ImportRow[]>([{ id: makeRowId(), date: '', text: '' }])
  const [importBulkText, setImportBulkText] = useState('')
  const [importing, setImporting] = useState(false)
  const [importProgress, setImportProgress] = useState<{ done: number; total: number } | null>(null)

  const editorRef = useRef<HTMLTextAreaElement>(null)
  const entryListRef = useRef<HTMLDivElement>(null)
  const percyChatRef = useRef<HTMLDivElement>(null)
  const percyInputRef = useRef<HTMLInputElement>(null)
  const speechRef = useRef<SpeechRecognitionLike | null>(null)
  const lastLoadedUserIdRef = useRef<string | null>(null)

  /* ---------------------------------------------------------------- derived */

  const clockDate = useMemo(() => currentTime(new Date(clockMs)), [clockMs])
  const todayIso = useMemo(() => journalDay(clockDate), [clockDate])
  const phase: DayPhase = useMemo(() => dayPhase(clockDate), [clockDate])
  const weekStart = useMemo(() => weekStartOf(todayIso), [todayIso])
  const isNightTime = useMemo(() => isAutoDarkModeTime(clockDate), [clockDate])

  const isDarkMode = useMemo(() => {
    if (themeMode === 'dark') return true
    if (themeMode === 'light') return false
    return isNightTime
  }, [themeMode, isNightTime])

  const visibleTasks = useMemo(
    () => sortWorkingTasks(tasks.filter((task) => !task.is_snoozed)),
    [tasks],
  )
  const snoozedTasks = useMemo(
    () => tasks.filter((task) => task.is_snoozed && task.status !== 'abandoned'),
    [tasks],
  )
  const openGoals = useMemo(
    () => weeklyGoals.filter((goal) => goal.status !== 'abandoned'),
    [weeklyGoals],
  )
  const lastWeekGoals = useMemo(() => {
    const lastWeekDate = addDaysToIsoDate(weekStart, -7)
    return weeklyGoals.filter((goal) => goal.week_start_date === lastWeekDate && goal.status !== 'abandoned')
  }, [weeklyGoals, weekStart])

  // Lookup for every task/goal the user could have planned, used to tell which
  // planned ids still resolve to a live item. An id that no longer resolves was
  // archived — the UI only offers archiving after a task is checked off, so the
  // item was completed and should keep counting toward the day's progress.
  const plannedById = useMemo(() => {
    const byId = new Map<string, Task>()
    for (const item of [...tasks, ...(weeklyGoals as unknown as Task[])]) {
      if (!byId.has(item.id)) byId.set(item.id, item)
    }
    return byId
  }, [tasks, weeklyGoals])

  const plannedTasks = useMemo(() => {
    if (!dailyPlan?.selected_task_ids.length) return []
    return dailyPlan.selected_task_ids
      .map((id) => plannedById.get(id))
      .filter((task): task is Task => task !== undefined && task.status !== 'abandoned')
  }, [dailyPlan, plannedById])

  const plannedIds = useMemo(() => new Set(plannedTasks.map((task) => task.id)), [plannedTasks])
  const backlogTasks = useMemo(
    () => visibleTasks.filter((task) => !plannedIds.has(task.id)),
    [visibleTasks, plannedIds],
  )

  // How many things the user picked for today. Unlike the "Today" list above,
  // this keeps counting items that were completed and then archived: archiving
  // only removes them from the working lists, not from the day's plan.
  const plannedTodayCount =
    dailyPlan && dailyPlan.date === todayIso ? dailyPlan.selected_task_ids.length : 0

  const planCompleted = Boolean(dailyPlan?.morning_completed_at && dailyPlan.date === todayIso)

  const todayEntry = useMemo(
    () => entries.find((entry) => entry.date === todayIso) ?? null,
    [entries, todayIso],
  )

  const dayState: DayState = useMemo(() => {
    if (phase === 'day') return planEditing || !planCompleted ? 'plan' : 'focus'
    if (planEditing) return 'plan'
    return todayEntry ? 'closed' : 'reflect'
  }, [phase, planEditing, planCompleted, todayEntry])

  const filteredEntries = useMemo(() => {
    const term = search.trim().toLowerCase()
    if (!term) return entries
    return entries.filter((entry) =>
      `${entry.raw_transcript} ${entry.formatted_narrative} ${entry.date}`.toLowerCase().includes(term),
    )
  }, [entries, search])

  const weeklyEntries = useMemo(() => {
    const cutoff = weekAgo()
    return entries.filter((entry) => entry.date >= cutoff)
  }, [entries])

  const weeklyWins = useMemo(() => {
    const seen = new Set<string>()
    const wins: Task[] = []
    for (const entry of weeklyEntries) {
      for (const goal of entry.completed_goals ?? []) {
        if (seen.has(goal.id)) continue
        seen.add(goal.id)
        wins.push(goal)
      }
    }
    return wins
  }, [weeklyEntries])

  const unreadInsightCount = useMemo(
    () => lifeInsights.filter((insight) => !insight.is_read).length,
    [lifeInsights],
  )

  const doneTodayCount = useMemo(() => {
    if (!dailyPlan || dailyPlan.date !== todayIso) return 0
    let done = 0
    for (const id of dailyPlan.selected_task_ids) {
      const item = plannedById.get(id)
      // If the planned item is gone from the working lists it was archived,
      // which is only offered after it has been checked off — count it as done.
      if (!item || item.status === 'completed' || item.status === 'abandoned') done += 1
    }
    return done
  }, [dailyPlan, todayIso, plannedById])

  /* ------------------------------------------------------------ data loading */

  const loadUserData = async (id: string, force = false) => {
    if (!force && lastLoadedUserIdRef.current === id) return
    lastLoadedUserIdRef.current = id
    setUserId(id)
    migrateLegacyCache(id)

    // Hydrate user-scoped cache if current state is empty
    const cachedTasks = getCached<Task[]>(cacheKey(id, 'tasks'), [])
    const cachedEntries = getCached<JournalEntry[]>(cacheKey(id, 'entries'), [])
    const cachedSections = getCached<TaskSection[]>(cacheKey(id, 'sections'), [])
    const cachedPlan = getCached<DailyPlan | null>(cacheKey(id, 'daily_plan'), null)
    const cachedGoals = getCached<Goal[]>(cacheKey(id, 'weekly_goals'), [])
    const cachedNorthStar = getCached<string>(cacheKey(id, 'north_star'), '')

    if (tasks.length === 0 && cachedTasks.length > 0) setTasks(cachedTasks)
    if (entries.length === 0 && cachedEntries.length > 0) setEntries(cachedEntries)
    if (sections.length === 0 && cachedSections.length > 0) setSections(cachedSections)
    // Only hydrate a cached plan if it belongs to the current journal day.
    // Otherwise yesterday's picks would linger as "picked for today" and get
    // sent back to the server when the user saves today's plan.
    if (!dailyPlan && cachedPlan && cachedPlan.date === journalDay()) {
      setDailyPlan(cachedPlan)
      setMorningSelectedIds(cachedPlan.selected_task_ids ?? [])
    }
    if (weeklyGoals.length === 0 && cachedGoals.length > 0) setWeeklyGoals(cachedGoals)
    if (!northStar && cachedNorthStar) {
      setNorthStar(cachedNorthStar)
      setSavedNorthStar(cachedNorthStar)
    }

    const hasData = Boolean(
      tasks.length > 0 || cachedTasks.length > 0 ||
      dailyPlan !== null || cachedPlan !== null ||
      sections.length > 0 || cachedSections.length > 0 ||
      entries.length > 0 || cachedEntries.length > 0
    )

    if (!hasData) {
      setLoading(true)
    }

    try {
      const day = journalDay()
      const results = await Promise.allSettled([
        getEntries(id),
        getNorthStar(id),
        getLifeInsights(id),
        getSpellingCorrections(id),
        getPercyReminders(id),
        getDailyPlan(id, day),
        getSavedPercyAdvice(id),
        getSections(id),
      ])

      const [
        historyRes,
        missionRes,
        insightsRes,
        correctionsRes,
        remindersRes,
        planRes,
        adviceRes,
        sectionsRes,
      ] = results

      const errors: string[] = []

      if (historyRes.status === 'fulfilled') {
        setEntries(historyRes.value)
      } else {
        errors.push(`Journal Entries: ${getErrorMessage(historyRes.reason)}`)
      }

      if (missionRes.status === 'fulfilled') {
        setNorthStar(missionRes.value)
        setSavedNorthStar(missionRes.value)
      }

      if (insightsRes.status === 'fulfilled') setLifeInsights(insightsRes.value)
      if (correctionsRes.status === 'fulfilled') setSpellingCorrections(correctionsRes.value)
      if (remindersRes.status === 'fulfilled') setPercyReminders(remindersRes.value)

      if (planRes.status === 'fulfilled' && planRes.value) {
        setDailyPlan(planRes.value)
        setMorningSelectedIds(planRes.value.selected_task_ids ?? [])
      }

      if (adviceRes.status === 'fulfilled') setSavedPercyAdvice(adviceRes.value)
      if (sectionsRes.status === 'fulfilled') setSections(sectionsRes.value)

      getGoogleStatus(id).then(setGoogleStatus).catch(() => {})

      if (errors.length > 0 && !hasData) {
        setError(errors[0])
      } else if (results.every((r) => r.status === 'fulfilled')) {
        setError('')
      }
    } catch (reason: unknown) {
      if (!hasData) {
        setError(getErrorMessage(reason))
      }
    } finally {
      setLoading(false)
    }
  }

  async function refreshBackgroundState() {
    if (!userId) return
    try {
      const results = await Promise.allSettled([
        getPercyReminders(userId),
        getLifeInsights(userId),
        getDailyPlan(userId, journalDay()),
        getSections(userId),
      ])
      if (results[0].status === 'fulfilled') setPercyReminders(results[0].value)
      if (results[1].status === 'fulfilled') setLifeInsights(results[1].value)
      if (results[2].status === 'fulfilled' && results[2].value) setDailyPlan(results[2].value)
      if (results[3].status === 'fulfilled') setSections(results[3].value)
    } catch {
      // Best-effort background refresh; everything reappears on the next visit.
    }
  }

  useEffect(() => {
    let mounted = true

    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!mounted) return
      if (session?.user) {
        setSessionUser({ id: session.user.id, email: session.user.email })
        setUserId(session.user.id)
        loadUserData(session.user.id)
      } else {
        setSessionUser(null)
        setUserId('')
        setLoading(false)
      }
      setAuthChecking(false)
    })

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!mounted) return
      if (session?.user) {
        setSessionUser({ id: session.user.id, email: session.user.email })
        setUserId(session.user.id)
        loadUserData(session.user.id)
      } else {
        setSessionUser(null)
        setUserId('')
        lastLoadedUserIdRef.current = null
        setLoading(false)
      }
      setAuthChecking(false)
    })

    return () => {
      mounted = false
      subscription.unsubscribe()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const connected = params.get('google')
    const googleError = params.get('google_error')
    if (connected || googleError) {
      if (connected && userId) {
        getGoogleStatus(userId).then(setGoogleStatus).catch(() => {})
      }
      setNotice(
        connected
          ? 'Google Calendar connected. Scheduled reminders will now appear on your calendar.'
          : 'Could not connect Google Calendar. Please try again.',
      )
      params.delete('google')
      params.delete('google_error')
      const rest = params.toString()
      window.history.replaceState({}, '', rest ? `${window.location.pathname}?${rest}` : window.location.pathname)
    }
  }, [userId])

  // The clock drives the day phase, so keep it fresh while the tab sits open.
  useEffect(() => {
    const tick = () => setClockMs(Date.now())
    const interval = window.setInterval(tick, 60_000)
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  // Reload the plan when the journal day rolls over at 5am.
  useEffect(() => {
    if (!userId) return
    if (dailyPlan && dailyPlan.date === todayIso) return
    // The journal day changed (or we have no plan for today yet). Clear any
    // stale selections synchronously so yesterday's picks can never be shown
    // or saved for today, even if the fetch below is slow or fails.
    setMorningSelectedIds([])
    setPlanEditing(false)
    let mounted = true
    getDailyPlan(userId, todayIso)
      .then((plan) => {
        if (!mounted) return
        setDailyPlan(plan)
        setMorningSelectedIds(plan?.selected_task_ids ?? [])
      })
      .catch(() => {})
    return () => { mounted = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, todayIso])

  useEffect(() => {
    if (panel !== 'percy' || !userId || unreadInsightCount === 0) return
    const unread = lifeInsights.filter((insight) => !insight.is_read)
    setLifeInsights((current) => current.map((insight) => ({ ...insight, is_read: true })))
    Promise.all(unread.map((insight) => markLifeInsightRead(userId, insight.id))).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel, userId])

  useEffect(() => {
    if (panel !== 'weekly' || !userId) return
    let mounted = true
    setWeeklyLoading(true)
    setWeeklySessionChecked(false)
    getWeeklyPlanningSession(userId, weekStart)
      .then((existingSession) => {
        if (!mounted) return
        setWeeklySession(existingSession)
        setWeeklySessionChecked(true)
        if (!existingSession) return
        getPercyReminders(userId).then((reminders) => {
          if (!mounted) return
          setPercyReminders(reminders)
        }).catch(() => {})
      })
      .catch((reason: Error) => mounted && setError(reason.message))
      .finally(() => mounted && setWeeklyLoading(false))
    return () => { mounted = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel, userId, weekStart])

  useEffect(() => {
    if (draft) {
      localStorage.setItem(DRAFT_KEY, draft)
      localStorage.setItem(DRAFT_DATE_KEY, entryDate)
    } else {
      localStorage.removeItem(DRAFT_KEY)
      localStorage.removeItem(DRAFT_DATE_KEY)
    }
  }, [draft, entryDate])

  useEffect(() => {
    localStorage.setItem(VERBATIM_KEY, saveVerbatim ? '1' : '0')
  }, [saveVerbatim])

  useEffect(() => {
    localStorage.setItem(THEME_KEY, themeMode)
  }, [themeMode])

  useEffect(() => {
    localStorage.setItem('myjourn_collapsed_sections', JSON.stringify(collapsedSectionIds))
  }, [collapsedSectionIds])

  // Sync data state to LocalStorage cache (user-scoped)
  useEffect(() => { if (userId && entries.length > 0) setCached(cacheKey(userId, 'entries'), entries) }, [userId, entries])
  useEffect(() => { if (userId && tasks.length > 0) setCached(cacheKey(userId, 'tasks'), tasks) }, [userId, tasks])
  useEffect(() => { if (userId && sections.length > 0) setCached(cacheKey(userId, 'sections'), sections) }, [userId, sections])
  useEffect(() => { if (userId && weeklyGoals.length > 0) setCached(cacheKey(userId, 'weekly_goals'), weeklyGoals) }, [userId, weeklyGoals])
  useEffect(() => { if (userId && dailyPlan) setCached(cacheKey(userId, 'daily_plan'), dailyPlan) }, [userId, dailyPlan])
  useEffect(() => { if (userId && northStar) setCached(cacheKey(userId, 'north_star'), northStar) }, [userId, northStar])

  useEffect(() => {
    const root = document.documentElement
    if (isDarkMode) {
      root.setAttribute('data-theme', 'dark')
      root.classList.add('dark')
    } else {
      root.setAttribute('data-theme', 'light')
      root.classList.remove('dark')
    }
  }, [isDarkMode])

  function toggleThemeMode() {
    if (themeMode === 'auto') {
      setThemeMode(isDarkMode ? 'light' : 'dark')
    } else if (themeMode === 'dark') {
      setThemeMode('light')
    } else {
      setThemeMode('dark')
    }
  }

  /* -------------------------------------------------------------- navigation */

  function goHome() {
    setActivePage('home')
    setPanel(null)
    setActiveEntry(null)
    setEditingNarrative(false)
    setEditingDate(false)
  }

  function openReview() {
    goHome()
    setActivePage('review')
  }

  function openPanel(id: PanelId) {
    setPanel(id)
  }

  function closePanel() {
    setPanel(null)
  }

  function openComposer(options: { prefill?: string; date?: string; append?: { id: string; date: string } } = {}) {
    setActiveEntry(null)
    setEditingNarrative(false)
    setEditingDate(false)
    setPanel(null)
    setError('')
    if (options.prefill !== undefined) setDraft(options.prefill)
    setEntryDate(options.date ?? options.append?.date ?? journalDay())
    setAppendTarget(options.append ?? null)
    setComposerOpen(true)
    setActivePage('write')
    requestAnimationFrame(() => editorRef.current?.focus())
  }

  function closeComposer() {
    setComposerOpen(false)
    setAppendTarget(null)
    if (listening) {
      speechRef.current?.stop()
      setListening(false)
    }
  }

  function openEntry(entry: JournalEntry) {
    setActiveEntry(entry)
    setNarrativeDraft(entry.formatted_narrative)
    setEditingNarrative(false)
    setEditingDate(false)
    setComposerOpen(false)
    if (isMobileViewport()) setPanel(null)
  }

  function closeEntry() {
    setActiveEntry(null)
    setEditingNarrative(false)
    setEditingDate(false)
  }

  function continueThread(entry: JournalEntry, question: string) {
    closeEntry()
    setActiveChatInsight(null)
    setActiveChatThread({ question, date: entry.date, entryId: entry.id })
    setChatMessages([{ role: 'assistant', content: question }])
    setPanel('percy')
    setTimeout(() => {
      percyChatRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      percyInputRef.current?.focus()
    }, 60)
  }

  /* ------------------------------------------------------------- day planning */

  function toggleMorningTask(taskId: string) {
    setMorningSelectedIds((current) =>
      current.includes(taskId) ? current.filter((id) => id !== taskId) : [...current, taskId],
    )
  }

  async function saveDayPlan(selectedIds: string[]) {
    if (!userId || savingMorningPlan) return
    setSavingMorningPlan(true)
    setError('')
    const localPlan: DailyPlan = {
      id: dailyPlan?.id || `plan-${todayIso}`,
      date: todayIso,
      selected_task_ids: selectedIds,
      morning_completed_at: dailyPlan?.morning_completed_at || new Date().toISOString(),
      created_at: dailyPlan?.created_at || new Date().toISOString(),
    }
    setDailyPlan(localPlan)
    setCached(cacheKey(userId, 'daily_plan'), localPlan)
    setMorningSelectedIds(selectedIds)
    setPlanEditing(false)
    try {
      await saveDailyPlan(userId, todayIso, selectedIds, true)
    } catch {
      // Best-effort background save; local state is maintained
    } finally {
      setSavingMorningPlan(false)
    }
  }

  function startEditingPlan() {
    setMorningSelectedIds(dailyPlan?.selected_task_ids ?? [])
    setPlanEditing(true)
  }

  /* -------------------------------------------------------------- journaling */

  async function submitEntry() {
    if (!draft.trim() || !userId || generating) return
    setGenerating(true)
    setError('')
    // Captured so the catch block can tell, after the fact, whether this
    // specific submission actually landed on the server — see the comment
    // there for why that check is needed.
    const submittedDate = entryDate
    const submittedAppendTarget = appendTarget
    const priorEntryIds = new Set(entries.map((entry) => entry.id))
    const priorAppendTarget = submittedAppendTarget
      ? entries.find((entry) => entry.id === submittedAppendTarget.id)
      : undefined
    try {
      const pendingTasksForAi = visibleTasks.map((t) => ({ id: t.id, goal_text: t.goal_text }))
      const created = await processEntry(
        userId, entryDate, draft.trim(), false, appendTarget?.id, saveVerbatim, pendingTasksForAi,
      )
      const refreshedEntries = await getEntries(userId)
      const savedEntry = refreshedEntries.find((entry) => entry.id === created.id) ?? created

      // Handle completed goals matched by AI
      if (created.completed_goals && created.completed_goals.length > 0) {
        const completedIds = new Set(created.completed_goals.map((g) => g.id))
        setTasks((current) => {
          const next = current.map((t) => (completedIds.has(t.id) ? { ...t, status: 'completed' as const } : t))
          setCached(cacheKey(userId, 'tasks'), next)
          return next
        })
      }

      // Handle new tasks extracted/requested
      if (created.goals && created.goals.length > 0) {
        const newTasksWithIds: Task[] = created.goals.map((g) => ({
          ...g,
          id: g.id || crypto.randomUUID(),
          status: g.status || 'pending',
          target_count: g.target_count || 1,
          current_count: g.current_count || 0,
        }))
        setTasks((current) => {
          const next = [...current, ...newTasksWithIds]
          setCached(cacheKey(userId, 'tasks'), next)
          return next
        })
      }

      // Handle new weekly goals extracted/requested
      if (created.new_weekly_goals && created.new_weekly_goals.length > 0) {
        const newWeeklyGoalsWithIds: Goal[] = created.new_weekly_goals.map((g) => ({
          ...g,
          id: g.id || crypto.randomUUID(),
          status: g.status || 'pending',
          target_count: g.target_count || 1,
          current_count: g.current_count || 0,
          week_start_date: g.week_start_date || weekStart,
        }))
        setWeeklyGoals((current) => {
          const next = [...current, ...newWeeklyGoalsWithIds]
          setCached(cacheKey(userId, 'weekly_goals'), next)
          return next
        })
      }

      setEntries(refreshedEntries)
      setDraft('')
      setAppendTarget(null)
      setComposerOpen(false)
      setActiveEntry(savedEntry)
      setNarrativeDraft(savedEntry.formatted_narrative)
      setEditingNarrative(false)
      refreshBackgroundState()
    } catch (reason) {
      // The hosted backend can be cold-starting (e.g. Render's free tier
      // waking up), which makes requests slow enough that the connection
      // drops or times out client-side before the response arrives — even
      // though the server keeps running and finishes saving the entry. That
      // makes the raw error misleading: it reports "failed" for an entry
      // that did save. Before surfacing an error, check whether this
      // submission actually went through.
      try {
        const refreshedEntries = await getEntries(userId)
        const savedEntry = submittedAppendTarget
          ? refreshedEntries.find(
              (entry) =>
                entry.id === submittedAppendTarget.id &&
                entry.raw_transcript.length > (priorAppendTarget?.raw_transcript.length ?? 0),
            )
          : refreshedEntries.find(
              (entry) => entry.date === submittedDate && !priorEntryIds.has(entry.id),
            )
        if (savedEntry) {
          setEntries(refreshedEntries)
          setDraft('')
          setAppendTarget(null)
          setComposerOpen(false)
          setActiveEntry(savedEntry)
          setNarrativeDraft(savedEntry.formatted_narrative)
          setEditingNarrative(false)
          refreshBackgroundState()
          return
        }
      } catch {
        // Confirmation check failed too; fall through to reporting the
        // original error below.
      }
      setError(reason instanceof Error ? reason.message : 'Unable to create your entry.')
    } finally {
      setGenerating(false)
    }
  }

  function toggleVoice() {
    if (listening) {
      speechRef.current?.stop()
      setListening(false)
      return
    }
    const speechWindow = window as typeof window & {
      SpeechRecognition?: new () => SpeechRecognitionLike
      webkitSpeechRecognition?: new () => SpeechRecognitionLike
    }
    const Recognition = speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition
    if (!Recognition) {
      setError('Voice input is not supported in this browser.')
      return
    }
    const recognition = new Recognition()
    recognition.continuous = true
    recognition.interimResults = false
    recognition.lang = 'en-US'
    recognition.onresult = (event) => {
      let words = ''
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        if (event.results[i].isFinal) words += event.results[i][0].transcript
      }
      if (words) setDraft((current) => `${current}${current ? ' ' : ''}${words.trim()}`)
    }
    recognition.onend = () => setListening(false)
    speechRef.current = recognition
    recognition.start()
    setListening(true)
  }

  function beginNarrativeEdit() {
    if (!activeEntry) return
    setNarrativeDraft(activeEntry.formatted_narrative)
    setEditingNarrative(true)
    setError('')
  }

  function cancelNarrativeEdit() {
    setEditingNarrative(false)
    setNarrativeDraft(activeEntry?.formatted_narrative ?? '')
  }

  async function saveNarrativeEdit() {
    if (!userId || !activeEntry || savingNarrative) return
    const clean = narrativeDraft.trim()
    if (!clean) {
      setError('Your reflection needs at least a little text.')
      return
    }
    setSavingNarrative(true)
    setError('')
    try {
      const updated = await updateJournalEntry(userId, activeEntry.id, { formatted_narrative: clean })
      const nextEntry = { ...activeEntry, formatted_narrative: updated.formatted_narrative }
      setActiveEntry(nextEntry)
      setEntries((current) => current.map((entry) => (entry.id === nextEntry.id ? { ...entry, ...nextEntry } : entry)))
      setEditingNarrative(false)
      setNarrativeDraft(updated.formatted_narrative)
      refreshSpellingCorrections()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to save your edits.')
    } finally {
      setSavingNarrative(false)
    }
  }

  function beginDateEdit() {
    if (!activeEntry) return
    setDateDraft(activeEntry.date)
    setEditingDate(true)
    setError('')
  }

  function cancelDateEdit() {
    setEditingDate(false)
    setDateDraft(activeEntry?.date ?? '')
  }

  async function saveDateEdit() {
    if (!userId || !activeEntry || savingDate || !dateDraft) return
    if (dateDraft === activeEntry.date) {
      setEditingDate(false)
      return
    }
    setSavingDate(true)
    setError('')
    try {
      const updated = await updateJournalEntry(userId, activeEntry.id, { date: dateDraft })
      const nextEntry = { ...activeEntry, date: updated.date }
      setActiveEntry(nextEntry)
      setEntries((current) =>
        current
          .map((entry) => (entry.id === nextEntry.id ? { ...entry, ...nextEntry } : entry))
          .sort(compareEntries),
      )
      setEditingDate(false)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to change the date.')
    } finally {
      setSavingDate(false)
    }
  }

  async function removeActiveEntry() {
    if (!userId || !activeEntry || deletingEntry) return
    if (!window.confirm('Delete this journal entry permanently?')) return
    setDeletingEntry(true)
    setError('')
    try {
      await deleteJournalEntry(userId, activeEntry.id)
      const refreshedEntries = await getEntries(userId)
      setEntries(refreshedEntries)
      setActiveEntry(null)
      setNarrativeDraft('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to delete that entry.')
    } finally {
      setDeletingEntry(false)
    }
  }

  /* ------------------------------------------------------------------- tasks */

  async function addManualTask(): Promise<Task | undefined> {
    const clean = newTaskDraft.trim()
    if (!userId || !clean) return undefined
    setAddingTask(true)
    setError('')
    try {
      const sectionId = newTaskSectionId.trim() || null
      let dueDate = parseDueDateInput(newTaskDueDate) || null
      let taskText = clean
      if (!dueDate && !newTaskDueDate.trim()) {
        const inline = extractInlineDueDate(clean)
        if (inline) {
          taskText = inline.text
          dueDate = inline.dueDate
        }
      }
      const task: Task = {
        id: crypto.randomUUID(),
        goal_text: taskText,
        status: 'pending',
        sort_order: tasks.length + 1,
        target_count: 1,
        current_count: 0,
        remind_at: null,
        snoozed_until: null,
        is_snoozed: false,
        just_resurfaced: false,
        has_calendar_reminder: false,
        section_id: sectionId,
        due_date: dueDate,
      }
      const updated = sortWorkingTasks([...tasks, task])
      setTasks(updated)
      setCached(cacheKey(userId, 'tasks'), updated)
      if (planEditing) {
        setMorningSelectedIds((current) => (current.includes(task.id) ? current : [...current, task.id]))
      }
      setNewTaskDraft('')
      setNewTaskSectionId('')
      setNewTaskDueDate('')
      return task
    } finally {
      setAddingTask(false)
    }
  }

  /** Quick-add a task straight into a specific section (category). */
  async function addTaskToSection(sectionId: string, text: string, dueDate?: string): Promise<Task | undefined> {
    const clean = text.trim()
    if (!userId || !clean) return undefined
    setAddingTask(true)
    setError('')
    try {
      let parsedDue = parseDueDateInput(dueDate ?? '') || null
      let taskText = clean
      if (!parsedDue && !(dueDate ?? '').trim()) {
        const inline = extractInlineDueDate(clean)
        if (inline) {
          taskText = inline.text
          parsedDue = inline.dueDate
        }
      }
      const task: Task = {
        id: crypto.randomUUID(),
        goal_text: taskText,
        status: 'pending',
        sort_order: tasks.length + 1,
        target_count: 1,
        current_count: 0,
        remind_at: null,
        snoozed_until: null,
        is_snoozed: false,
        just_resurfaced: false,
        has_calendar_reminder: false,
        section_id: sectionId,
        due_date: parsedDue,
      }
      const updated = sortWorkingTasks([...tasks, task])
      setTasks(updated)
      setCached(cacheKey(userId, 'tasks'), updated)
      if (planEditing) {
        setMorningSelectedIds((current) => (current.includes(task.id) ? current : [...current, task.id]))
      }
      return task
    } finally {
      setAddingTask(false)
    }
  }

  async function patchTask(task: Task, updates: TaskUpdate): Promise<Task | undefined> {
    if (!userId) return undefined
    setUpdatingTaskId(task.id)
    setError('')
    try {
      let updatedStatus = updates.status ?? task.status
      let updatedTarget = updates.target_count ?? task.target_count ?? 1
      if (updates.target_count !== undefined) updatedTarget = Math.max(1, updates.target_count)

      let updatedCurrent = updates.current_count ?? task.current_count ?? 0
      if (updates.current_count !== undefined) {
        updatedCurrent = Math.max(0, Math.min(updatedTarget, updates.current_count))
        if (updatedCurrent >= updatedTarget) {
          updatedStatus = 'completed'
        } else if (!updates.status) {
          updatedStatus = 'pending'
        }
      }

      if (updates.status === 'completed') {
        updatedCurrent = updatedTarget
      } else if (updates.status === 'pending' && updatedCurrent >= updatedTarget) {
        updatedCurrent = Math.max(0, updatedTarget - 1)
      }

      const archived = updatedStatus === 'abandoned'

      const updated: Task = {
        ...task,
        goal_text: updates.goal_text?.trim() || task.goal_text,
        status: updatedStatus,
        target_count: updatedTarget,
        current_count: updatedCurrent,
        remind_at: 'remind_at' in updates ? (updates.remind_at ?? null) : task.remind_at,
        snoozed_until: 'snoozed_until' in updates ? (updates.snoozed_until ?? null) : task.snoozed_until,
        section_id: 'section_id' in updates ? (updates.section_id ?? null) : task.section_id,
        due_date: 'due_date' in updates ? (updates.due_date ?? null) : task.due_date,
        archived_at: archived ? new Date().toISOString() : task.archived_at,
      }

      setTasks((current) => {
        const next = archived ? current.filter((item) => item.id !== task.id) : current.map((item) => (item.id === task.id ? updated : item))
        setCached(cacheKey(userId, 'tasks'), next)
        return sortWorkingTasks(next)
      })

      const touchesJournalFields = 'status' in updates || 'remind_at' in updates || 'snoozed_until' in updates
      if (touchesJournalFields || archived) {
        setEntries((current) => current.map((entry) => ({
          ...entry,
          goals: archived
            ? entry.goals.filter((item) => item.id !== task.id)
            : entry.goals.map((item) => (item.id === task.id ? updated : item)),
          completed_goals: archived
            ? (entry.completed_goals ?? []).filter((item) => item.id !== task.id)
            : (entry.completed_goals ?? []).map((item) => (item.id === task.id ? updated : item)),
        })))
        if (activeEntry) {
          setActiveEntry((current) => current ? {
            ...current,
            goals: archived
              ? current.goals.filter((item) => item.id !== task.id)
              : current.goals.map((item) => (item.id === task.id ? updated : item)),
            completed_goals: archived
              ? (current.completed_goals ?? []).filter((item) => item.id !== task.id)
              : (current.completed_goals ?? []).map((item) => (item.id === task.id ? updated : item)),
          } : current)
        }
      }
      return updated
    } finally {
      setUpdatingTaskId(null)
    }
  }

  function startEditingTask(task: Task) {
    setEditingTaskId(task.id)
    setEditTaskText(task.goal_text)
    setEditTaskDueDate(task.due_date ? formatShortDate(task.due_date) : '')
  }

  async function saveTaskEdit(task: Task) {
    const cleanText = editTaskText.trim()
    if (!cleanText) return
    const parsedDue = editTaskDueDate.trim() ? parseDueDateInput(editTaskDueDate) : null
    const textChanged = cleanText !== task.goal_text
    const dueChanged = (parsedDue ?? null) !== (task.due_date ?? null)
    if (!textChanged && !dueChanged) {
      setEditingTaskId(null)
      return
    }
    const updates: TaskUpdate = {}
    if (textChanged) updates.goal_text = cleanText
    if (dueChanged) updates.due_date = parsedDue
    const updated = await patchTask(task, updates)
    if (updated) setEditingTaskId(null)
  }

  async function acknowledgeHighlight(task: Task) {
    if (!userId) return
    try {
      const updated = await acknowledgeTaskSnooze(userId, task.id)
      setTasks((current) => current.map((item) => (item.id === task.id ? updated : item)))
    } catch {
      // Non-fatal: the highlight clears next time the task list refreshes.
    }
  }

  function clearTaskDrag() {
    setDraggedTaskId(null)
    setTaskDropTarget(null)
    setSectionDropTarget(null)
    setSectionReorderTarget(null)
  }

  function handleTaskDragStart(event: DragEvent, taskId: string) {
    // A section (category) reorder is in flight; leave its drag events to the
    // section groups instead of treating them as task drags.
    if (draggedSectionId) return
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', taskId)
    setDraggedTaskId(taskId)
    setDraggedSectionId(null)
    setTaskDropTarget(null)
    setSectionDropTarget(null)
    setSectionReorderTarget(null)
  }

  function handleTaskDragOver(event: DragEvent, taskId: string) {
    // While a section reorder is active, task rows must not swallow the drag
    // events (stopPropagation / clearing the reorder target). Let them bubble
    // up to the section group so the drop indicator keeps tracking the cursor.
    if (draggedSectionId) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    setSectionDropTarget(null)
    setSectionReorderTarget(null)
    if (!draggedTaskId || draggedTaskId === taskId) {
      setTaskDropTarget(null)
      return
    }
    const rect = event.currentTarget.getBoundingClientRect()
    const position = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
    setTaskDropTarget((current) => (
      current?.id === taskId && current.position === position ? current : { id: taskId, position }
    ))
  }

  async function handleTaskDrop(targetId: string, position: 'before' | 'after') {
    if (!userId || !draggedTaskId || draggedTaskId === targetId) {
      clearTaskDrag()
      return
    }
    const target = tasks.find((task) => task.id === targetId)
    const dragged = tasks.find((task) => task.id === draggedTaskId)
    if (!target || !dragged) {
      clearTaskDrag()
      return
    }
    const sectionKey = target.section_id ?? null
    const order = visibleTasks
      .filter((task) => (task.section_id ?? null) === sectionKey && task.id !== draggedTaskId)
      .map((task) => task.id)
    const targetIndex = order.indexOf(targetId)
    if (targetIndex === -1) {
      clearTaskDrag()
      return
    }
    order.splice(targetIndex + (position === 'after' ? 1 : 0), 0, draggedTaskId)
    clearTaskDrag()

    setTasks((current) => {
      const byId = new Map(current.map((task) => [task.id, task]))
      const moved = byId.get(draggedTaskId)
      if (moved) moved.section_id = sectionKey
      const reordered = order.map((id) => byId.get(id)).filter((task): task is Task => Boolean(task))
      const rest = current.filter((task) => !order.includes(task.id))
      const next = [...reordered, ...rest]
      setCached(cacheKey(userId, 'tasks'), next)
      return next
    })
  }

  /* ---------------------------------------------------------- task sections */

  function toggleSectionCollapsed(sectionId: string) {
    setCollapsedSectionIds((current) => (
      current.includes(sectionId)
        ? current.filter((id) => id !== sectionId)
        : [...current, sectionId]
    ))
  }

  function openSectionForm() {
    setSectionFormOpen(true)
  }

  async function addSection(name: string, color: string) {
    const clean = name.trim()
    if (!userId || !clean || addingSection) return
    setAddingSection(true)
    setError('')
    try {
      const created = await createSection(userId, clean, color)
      setSections((current) => [...current, created])
      setSectionFormOpen(false)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to add that section.')
    } finally {
      setAddingSection(false)
    }
  }

  async function removeSection(sectionId: string) {
    if (!userId) return
    setError('')
    try {
      await deleteSection(userId, sectionId)
      setSections((current) => current.filter((section) => section.id !== sectionId))
      // Tasks in the deleted section fall back to the unsectioned group.
      setTasks((current) => current.map((task) => (
        task.section_id === sectionId ? { ...task, section_id: null } : task
      )))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to delete that section.')
    }
  }

  function clearSectionReorderDrag() {
    setDraggedSectionId(null)
    setSectionReorderTarget(null)
  }

  function handleSectionReorderDragStart(event: DragEvent, sectionId: string) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', `section:${sectionId}`)
    setDraggedSectionId(sectionId)
    setDraggedTaskId(null)
    setSectionReorderTarget(null)
    setTaskDropTarget(null)
    setSectionDropTarget(null)
  }

  function handleSectionDragOver(event: DragEvent, key: string | 'unsectioned') {
    // Reordering a section: the whole group under the cursor is the drop zone
    // (header, rows and all). The top half means "insert above this group",
    // the bottom half means "insert below". The "Everything else" group is a
    // shorthand for "move to the end of the category list".
    if (draggedSectionId) {
      if (draggedSectionId === key) {
        // Hovering the section being dragged: no move, no indicator.
        setSectionReorderTarget(null)
        return
      }
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      setTaskDropTarget(null)
      setSectionDropTarget(null)
      if (key === 'unsectioned') {
        setSectionReorderTarget((current) => (
          current?.id === 'unsectioned' ? current : { id: 'unsectioned', position: 'before' }
        ))
        return
      }
      const rect = event.currentTarget.getBoundingClientRect()
      const position = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
      setSectionReorderTarget((current) => (
        current?.id === key && current.position === position ? current : { id: key, position }
      ))
      return
    }
    // Dropping a task into a section.
    if (!draggedTaskId) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    setTaskDropTarget(null)
    setSectionReorderTarget(null)
    setSectionDropTarget((current) => (current === key ? current : key))
  }

  function handleSectionDrop(key: string | 'unsectioned') {
    if (draggedSectionId) {
      if (sectionReorderTarget && sectionReorderTarget.id === key) {
        void handleSectionReorderDrop(key, sectionReorderTarget.position)
      } else {
        clearSectionReorderDrag()
      }
      return
    }
    if (!draggedTaskId || sectionDropTarget !== key) {
      clearTaskDrag()
      return
    }
    const taskId = draggedTaskId
    const sectionId = key === 'unsectioned' ? null : key
    clearTaskDrag()
    void moveTaskToSection(taskId, sectionId)
  }

  async function handleSectionReorderDrop(targetId: string, position: 'before' | 'after') {
    if (!userId || !draggedSectionId) {
      clearSectionReorderDrag()
      return
    }
    const original = sections.map((section) => section.id)
    const fromIndex = original.indexOf(draggedSectionId)
    if (fromIndex === -1) {
      clearSectionReorderDrag()
      return
    }
    const order = [...original]
    order.splice(fromIndex, 1)
    // targetId 'unsectioned' is set when dropping onto the "Everything else"
    // group, which always sits at the bottom → move the section to the end.
    if (targetId === 'unsectioned') {
      order.push(draggedSectionId)
    } else {
      const targetIndex = order.indexOf(targetId)
      if (targetIndex === -1) {
        clearSectionReorderDrag()
        return
      }
      order.splice(targetIndex + (position === 'after' ? 1 : 0), 0, draggedSectionId)
    }
    clearSectionReorderDrag()

    // Dropped back where it already was: nothing to save.
    if (original.join('\u0000') === order.join('\u0000')) return

    const byId = new Map(sections.map((section) => [section.id, section]))
    setSections(order.map((id) => byId.get(id)).filter((section): section is TaskSection => Boolean(section)))
    try {
      const updated = await reorderSections(userId, order)
      setSections(updated)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to reorder your sections.')
      setSections(sections)
    }
  }

  async function moveTaskToSection(taskId: string, sectionId: string | null) {
    if (!userId) return
    const task = tasks.find((item) => item.id === taskId)
    if (!task || (task.section_id ?? null) === sectionId) return
    void patchTask(task, { section_id: sectionId })
  }

  /* ------------------------------------------------------------------- goals */

  async function addWeeklyGoal() {
    const clean = newGoalDraft.trim()
    if (!userId || !clean) return
    setAddingGoal(true)
    setError('')
    try {
      const goal: Goal = {
        id: crypto.randomUUID(),
        goal_text: clean,
        status: 'pending',
        sort_order: weeklyGoals.length + 1,
        target_count: newGoalTargetCount || 1,
        current_count: 0,
        week_start_date: weekStart,
        remind_at: null,
        snoozed_until: null,
        is_snoozed: false,
        just_resurfaced: false,
        has_calendar_reminder: false,
      }
      const updated = [...weeklyGoals, goal]
      setWeeklyGoals(updated)
      setCached(cacheKey(userId, 'weekly_goals'), updated)
      setNewGoalDraft('')
      setNewGoalTargetCount(1)
    } finally {
      setAddingGoal(false)
    }
  }

  async function patchGoal(goal: Goal, updates: GoalUpdate): Promise<Goal | undefined> {
    if (!userId) return undefined
    setUpdatingGoalId(goal.id)
    setError('')
    try {
      let updatedStatus = updates.status ?? goal.status
      let updatedTarget = updates.target_count ?? goal.target_count ?? 1
      if (updates.target_count !== undefined) updatedTarget = Math.max(1, updates.target_count)

      let updatedCurrent = updates.current_count ?? goal.current_count ?? 0
      if (updates.current_count !== undefined) {
        updatedCurrent = Math.max(0, Math.min(updatedTarget, updates.current_count))
        if (updatedCurrent >= updatedTarget) {
          updatedStatus = 'completed'
        } else if (!updates.status) {
          updatedStatus = 'pending'
        }
      }

      if (updates.status === 'completed') {
        updatedCurrent = updatedTarget
      } else if (updates.status === 'pending' && updatedCurrent >= updatedTarget) {
        updatedCurrent = Math.max(0, updatedTarget - 1)
      }

      const archived = updatedStatus === 'abandoned'

      const updated: Goal = {
        ...goal,
        goal_text: updates.goal_text?.trim() || goal.goal_text,
        status: updatedStatus,
        target_count: updatedTarget,
        current_count: updatedCurrent,
        remind_at: 'remind_at' in updates ? (updates.remind_at ?? null) : (goal.remind_at ?? null),
        snoozed_until: 'snoozed_until' in updates ? (updates.snoozed_until ?? null) : (goal.snoozed_until ?? null),
        archived_at: archived ? new Date().toISOString() : goal.archived_at,
      }

      const apply = (goalsList: Goal[]) => {
        const next = archived
          ? goalsList.filter((item) => item.id !== goal.id)
          : goalsList.map((item) => (item.id === goal.id ? updated : item))
        setCached(cacheKey(userId, 'weekly_goals'), next)
        return next
      }
      setWeeklyGoals(apply)
      return updated
    } finally {
      setUpdatingGoalId(null)
    }
  }

  async function updateGoalProgress(goal: Goal, newCount: number) {
    if (!userId) return
    const target = goal.target_count ?? 1
    const current_count = Math.max(0, Math.min(target, newCount))
    void patchGoal(goal, { current_count, status: current_count >= target ? 'completed' : 'pending' })
  }

  async function changeGoalStatus(goal: Goal, status: Goal['status']) {
    if (!userId) return
    void patchGoal(goal, { status })
  }

  function startEditingGoal(goal: Goal) {
    setEditingGoalId(goal.id)
    setEditGoalText(goal.goal_text)
    setEditGoalTarget(goal.target_count ?? 1)
  }

  async function saveGoalEdit(goal: Goal) {
    const cleanText = editGoalText.trim()
    if (!userId || !cleanText) return
    const target = Math.min(1000, Math.max(1, Math.floor(editGoalTarget) || 1))
    void patchGoal(goal, { goal_text: cleanText, target_count: target })
    setEditingGoalId(null)
  }

  function clearGoalDrag() {
    setDraggedGoalId(null)
    setGoalDropTarget(null)
  }

  function handleGoalDragStart(event: DragEvent, goalId: string) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', goalId)
    setDraggedGoalId(goalId)
    setGoalDropTarget(null)
  }

  function handleGoalDragOver(event: DragEvent, goalId: string) {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    if (!draggedGoalId || draggedGoalId === goalId) {
      setGoalDropTarget(null)
      return
    }
    const rect = event.currentTarget.getBoundingClientRect()
    const position = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
    setGoalDropTarget((current) => (
      current?.id === goalId && current.position === position ? current : { id: goalId, position }
    ))
  }

  async function handleGoalDrop(targetId: string, position: 'before' | 'after') {
    if (!userId || !draggedGoalId || draggedGoalId === targetId) {
      clearGoalDrag()
      return
    }
    const order = weeklyGoals.map((goal) => goal.id)
    const fromIndex = order.indexOf(draggedGoalId)
    if (fromIndex === -1 || !order.includes(targetId)) {
      clearGoalDrag()
      return
    }
    order.splice(fromIndex, 1)
    let insertIndex = order.indexOf(targetId)
    if (position === 'after') insertIndex += 1
    order.splice(insertIndex, 0, draggedGoalId)
    clearGoalDrag()
    const byId = new Map(weeklyGoals.map((goal) => [goal.id, goal]))
    const reordered = order.map((id) => byId.get(id)).filter((goal): goal is Goal => Boolean(goal))
    const rest = weeklyGoals.filter((goal) => !order.includes(goal.id))
    const next = [...reordered, ...rest]
    setWeeklyGoals(next)
    setCached(cacheKey(userId, 'weekly_goals'), next)
  }

  /* --------------------------------------------------------------- reminders */

  async function addReminder() {
    const clean = newReminderDraft.trim()
    if (!userId || !clean || addingReminder) return
    setAddingReminder(true)
    setError('')
    try {
      const created = await createPercyReminder(userId, clean)
      setPercyReminders((current) => [...current, created])
      setNewReminderDraft('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to add that reminder.')
    } finally {
      setAddingReminder(false)
    }
  }

  async function removeReminder(reminderId: string) {
    if (!userId) return
    try {
      await deletePercyReminder(userId, reminderId)
      setPercyReminders((current) => current.filter((item) => item.id !== reminderId))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to delete that reminder.')
    }
  }

  async function dismissReminder(reminderId: string) {
    if (!userId || dismissingReminderId) return
    setDismissingReminderId(reminderId)
    try {
      await dismissPercyReminder(userId, reminderId)
      setPercyReminders((current) => current.filter((item) => item.id !== reminderId))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to dismiss that reminder.')
    } finally {
      setDismissingReminderId(null)
    }
  }

  /* -------------------------------------------------------------- scheduling */

  function openScheduleModal(item: Task | Goal, targetType: 'task' | 'goal' = 'task') {
    setScheduleTarget({ item, targetType, mode: 'reminder' })
  }

  function openSnoozeModal(item: Task | Goal, targetType: 'task' | 'goal' = 'task') {
    setScheduleTarget({ item, targetType, mode: 'snooze' })
  }

  async function saveScheduleModal(date: string, time: string, endTime: string) {
    if (!scheduleTarget) return
    setSavingSchedule(true)
    const remindAt = combineToRemindAt(date, time)
    const duration = scheduleTarget.mode === 'reminder' && endTime
      ? durationMinutesFromTimes(time || '09:00', endTime)
      : null
    const wantsCalendar = scheduleTarget.mode === 'reminder'
    try {
      let updated: Task | Goal | undefined
      const schedulePatch = {
        remind_at: remindAt,
        ...(duration != null ? { duration_minutes: duration } : {}),
      }
      if (scheduleTarget.targetType === 'task') {
        const task = scheduleTarget.item as Task
        updated = scheduleTarget.mode === 'reminder'
          ? await patchTask(task, schedulePatch)
          : await patchTask(task, { remind_at: remindAt, snoozed_until: date })
      } else {
        const goal = scheduleTarget.item as Goal
        updated = scheduleTarget.mode === 'reminder'
          ? await patchGoal(goal, schedulePatch)
          : await patchGoal(goal, { remind_at: remindAt, snoozed_until: date })
      }
      if (!updated) return
      if (wantsCalendar && updated.remind_at) {
        if (!googleStatus?.connected) {
          setNotice('Reminder saved — connect Google Calendar so it shows up with a notification.')
        } else if (!updated.has_calendar_reminder) {
          setError('Reminder saved, but it couldn’t be added to Google Calendar. Try reconnecting Google in Settings.')
        } else {
          setNotice('Added to your Google Calendar.')
        }
      }
      setScheduleTarget(null)
    } finally {
      setSavingSchedule(false)
    }
  }

  async function clearScheduleModal() {
    if (!scheduleTarget) return
    setSavingSchedule(true)
    try {
      if (scheduleTarget.targetType === 'task') {
        const task = scheduleTarget.item as Task
        await patchTask(task, scheduleTarget.mode === 'reminder'
          ? { remind_at: null }
          : { remind_at: null, snoozed_until: null })
      } else {
        const goal = scheduleTarget.item as Goal
        await patchGoal(goal, scheduleTarget.mode === 'reminder'
          ? { remind_at: null }
          : { remind_at: null, snoozed_until: null })
      }
      setScheduleTarget(null)
    } finally {
      setSavingSchedule(false)
    }
  }

  async function connectGoogle() {
    if (!userId || connectingGoogle) return
    setConnectingGoogle(true)
    setError('')
    try {
      const url = await getGoogleAuthorizeUrl(userId)
      window.location.href = url
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to connect Google Calendar.')
      setConnectingGoogle(false)
    }
  }

  async function disconnectGoogleAccount() {
    if (!userId) return
    setConnectingGoogle(true)
    setError('')
    try {
      setGoogleStatus(await disconnectGoogle(userId))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to disconnect Google Calendar.')
    } finally {
      setConnectingGoogle(false)
    }
  }

  async function addCalendarPrompt(promptText: string) {
    const clean = promptText.trim()
    if (!userId || !clean || addingCalendarBatch) return
    setAddingCalendarBatch(true)
    setError('')
    try {
      const res = await addToCalendarNaturalLanguage(userId, clean)
      // Calendar additions only create Google Calendar events — never tasks —
      // so there is no task list to refresh here.
      const count = res.created_count ?? 0
      setNotice(
        res.summary_message ||
          `Added ${count} reminder${count === 1 ? '' : 's'} to Google Calendar.`,
      )
      return res
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to add items to calendar.')
      throw reason
    } finally {
      setAddingCalendarBatch(false)
    }
  }

  /* ---------------------------------------------------------------- weekly */

  async function beginStartWeeklyPlanning() {
    if (!userId || startingWeeklyPlanning) return
    setStartingWeeklyPlanning(true)
    setError('')
    try {
      setWeeklySession(await startWeeklyPlanning(userId, weekStart))
      const reminders = await getPercyReminders(userId)
      setPercyReminders(reminders)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to start weekly planning.')
    } finally {
      setStartingWeeklyPlanning(false)
    }
  }

  async function finishWeeklySession() {
    if (!userId || !weeklySession || finishingWeeklyPlanning) return
    setFinishingWeeklyPlanning(true)
    setError('')
    try {
      setWeeklySession(await finishWeeklyPlanning(userId, weekStart))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to finish weekly planning.')
    } finally {
      setFinishingWeeklyPlanning(false)
    }
  }

  async function reopenWeeklySession() {
    if (!userId || startingWeeklyPlanning) return
    setStartingWeeklyPlanning(true)
    setError('')
    try {
      setWeeklySession(await startWeeklyPlanning(userId, weekStart))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to re-open weekly planning.')
    } finally {
      setStartingWeeklyPlanning(false)
    }
  }

  async function handleGenerateWeeklyReflection() {
    if (!userId || generatingReflection) return
    setGeneratingReflection(true)
    setError('')
    try {
      setWeeklySession(await generateWeeklyReflection(userId, weekStart))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to generate weekly reflection.')
    } finally {
      setGeneratingReflection(false)
    }
  }

  /* ------------------------------------------------------------------- percy */

  function findContextQuestion(messageIndex: number): string | undefined {
    for (let i = messageIndex - 1; i >= 0; i -= 1) {
      if (chatMessages[i].role === 'user') return chatMessages[i].content
    }
    return undefined
  }

  function isAdviceSaved(adviceText: string): boolean {
    return savedPercyAdvice.some((item) => item.advice_text === adviceText)
  }

  async function sendPercyMessage(promptText?: string, insightOverride?: { id?: string; text: string }) {
    const textToSend = promptText ?? chatInput.trim()
    if (!userId || !textToSend || chatLoading) return

    const targetInsight = insightOverride ?? activeChatInsight
    const newHistory: PercyChatMessage[] = [...chatMessages, { role: 'user', content: textToSend }]

    setChatMessages(newHistory)
    if (!promptText) setChatInput('')
    setChatLoading(true)
    setError('')

    try {
      const res = await chatWithPercy(
        userId,
        textToSend,
        chatMessages,
        targetInsight?.id,
        targetInsight?.text,
        activeChatThread?.question,
      )
      setChatMessages([...newHistory, { role: 'assistant', content: res.reply }])
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to chat with Wren right now.')
    } finally {
      setChatLoading(false)
    }
  }

  async function savePercyAdvice(messageIndex: number) {
    if (!userId || savingAdviceIndex !== null) return
    const message = chatMessages[messageIndex]
    if (!message || message.role !== 'assistant' || isAdviceSaved(message.content)) return

    setSavingAdviceIndex(messageIndex)
    setError('')
    try {
      const saved = await createSavedPercyAdvice(userId, message.content, findContextQuestion(messageIndex))
      setSavedPercyAdvice((current) => [saved, ...current])
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to save that advice.')
    } finally {
      setSavingAdviceIndex(null)
    }
  }

  async function removeSavedAdvice(adviceId: string) {
    if (!userId) return
    setDeletingAdviceId(adviceId)
    setError('')
    try {
      await deleteSavedPercyAdvice(userId, adviceId)
      setSavedPercyAdvice((current) => current.filter((item) => item.id !== adviceId))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to remove saved advice.')
    } finally {
      setDeletingAdviceId(null)
    }
  }

  async function dismissInsight(insightId: string) {
    if (!userId) return
    try {
      await dismissLifeInsight(userId, insightId)
      setLifeInsights((current) => current.filter((insight) => insight.id !== insightId))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to dismiss that insight.')
    }
  }

  function askPercyAboutInsight(insight: LifeInsight) {
    setActiveChatThread(null)
    setActiveChatInsight({ id: insight.id, text: insight.insight_text })
    setChatInput(`Can you tell me more about this insight and how you reached this conclusion: "${insight.insight_text}"?`)
    setPanel('percy')
    setTimeout(() => {
      percyChatRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      percyInputRef.current?.focus()
    }, 60)
  }

  async function handlePercyCreateGoal() {
    if (!userId || !percyGoalQuery.trim() || creatingPercyGoal) return
    setCreatingPercyGoal(true)
    setError('')
    setPercyGoalReply('')
    try {
      const res = await createGoalWithPercy(userId, percyGoalQuery.trim(), weekStart)
      setWeeklyGoals((current) => [...current, res.goal])
      setPercyGoalReply(res.reply)
      setPercyGoalQuery('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to create goal with Wren right now.')
    } finally {
      setCreatingPercyGoal(false)
    }
  }

  /* ---------------------------------------------------------------- settings */

  async function updateNorthStar() {
    if (!userId || savingSettings) return
    setSavingSettings(true)
    setError('')
    try {
      const clean = northStar.trim()
      await saveNorthStar(userId, clean)
      setNorthStar(clean)
      setSavedNorthStar(clean)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to save your settings.')
    } finally {
      setSavingSettings(false)
    }
  }

  async function refreshSpellingCorrections() {
    if (!userId) return
    try {
      setSpellingCorrections(await getSpellingCorrections(userId))
    } catch {
      // Quiet background refresh.
    }
  }

  async function addSpellingCorrection() {
    const incorrect = newIncorrectDraft.trim()
    const correct = newCorrectDraft.trim()
    if (!userId || !incorrect || !correct || addingCorrection) return
    setAddingCorrection(true)
    setError('')
    try {
      const created = await createSpellingCorrection(userId, incorrect, correct)
      setSpellingCorrections((current) => [
        created,
        ...current.filter((item) => item.incorrect_word.toLowerCase() !== incorrect.toLowerCase()),
      ])
      setNewIncorrectDraft('')
      setNewCorrectDraft('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to save that spelling correction.')
    } finally {
      setAddingCorrection(false)
    }
  }

  async function removeSpellingCorrection(correctionId: string) {
    if (!userId || deletingCorrectionId) return
    setDeletingCorrectionId(correctionId)
    setError('')
    try {
      await deleteSpellingCorrection(userId, correctionId)
      setSpellingCorrections((current) => current.filter((item) => item.id !== correctionId))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to remove that spelling correction.')
    } finally {
      setDeletingCorrectionId(null)
    }
  }

  /* ------------------------------------------------------------------ import */

  function addImportRow() {
    setImportRows((current) => [...current, { id: makeRowId(), date: '', text: '' }])
  }

  function removeImportRow(id: string) {
    setImportRows((current) => (current.length > 1 ? current.filter((row) => row.id !== id) : current))
  }

  function updateImportRow(id: string, field: 'date' | 'text', value: string) {
    setImportRows((current) => current.map((row) => (row.id === id ? { ...row, [field]: value } : row)))
  }

  function parseBulkImport() {
    const parsed = parseBulkEntries(importBulkText)
    if (!parsed.length) {
      setError('We couldn’t find any dated entries in that text. Start each entry with its date on its own line, like 2024-01-15.')
      return
    }
    setImportRows((current) => {
      const blankOnly = current.length === 1 && !current[0].date && !current[0].text.trim()
      return blankOnly ? parsed : [...current, ...parsed]
    })
    setImportBulkText('')
    setError('')
  }

  async function startImport() {
    const readyRows = importRows.filter((row) => row.date && row.text.trim())
    if (!readyRows.length || !userId || importing) {
      if (!readyRows.length) setError('Add at least one entry with a date and some text.')
      return
    }
    const ordered = [...readyRows].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    setImporting(true)
    setError('')
    setImportProgress({ done: 0, total: ordered.length })
    const importedIds = new Set<string>()
    let lastImported: JournalEntry | null = null
    try {
      for (const row of ordered) {
        lastImported = await processEntry(userId, row.date, row.text.trim(), true)
        importedIds.add(row.id)
        setImportProgress((current) => (current ? { ...current, done: current.done + 1 } : current))
      }
      const refreshed = await getEntries(userId)
      setEntries(refreshed)
      setImportRows([{ id: makeRowId(), date: '', text: '' }])
      const reopened = refreshed.find((entry) => entry.id === lastImported?.id) ?? null
      if (reopened) {
        setPanel(null)
        openEntry(reopened)
      }
      refreshBackgroundState()
    } catch (reason) {
      setImportRows((current) => current.filter((row) => !importedIds.has(row.id)))
      setError(
        reason instanceof Error
          ? `Import stopped: ${reason.message} Entries before this one were saved.`
          : 'Something interrupted the import. Entries before this one were saved.',
      )
    } finally {
      setImporting(false)
      setImportProgress(null)
    }
  }

  function signOut() {
    if (userId) {
      for (const suffix of CACHE_SUFFIXES) {
        try {
          localStorage.removeItem(cacheKey(userId, suffix))
        } catch {
          // Ignore
        }
      }
    }
    lastLoadedUserIdRef.current = null
    setUserId('')
    setEntries([])
    setTasks([])
    setSections([])
    setDailyPlan(null)
    setWeeklyGoals([])
    setNorthStar('')
    supabase.auth.signOut()
  }

  /** Upload this device's tasks and weekly goals so another device can pull them. */
  async function pushTasks() {
    if (!userId || taskSyncBusy) return
    setTaskSyncBusy('push')
    setError('')
    try {
      const todayPlan = dailyPlan && dailyPlan.date === todayIso ? dailyPlan : null
      const result = await pushTaskSnapshot(userId, tasks, weeklyGoals, todayPlan)
      setNotice(`Pushed ${result.tasks.length} ${result.tasks.length === 1 ? 'task' : 'tasks'}. Pull them on your other device.`)
    } catch (reason: unknown) {
      setError(`Could not push tasks: ${getErrorMessage(reason)}`)
    } finally {
      setTaskSyncBusy(null)
    }
  }

  /** Replace this device's tasks and weekly goals with the last pushed copy. */
  async function pullTasks() {
    if (!userId || taskSyncBusy) return
    if (!window.confirm('Pulling replaces the tasks on this device with the last pushed copy. Continue?')) return
    setTaskSyncBusy('pull')
    setError('')
    try {
      const snapshot = await pullTaskSnapshot(userId)
      setTasks(sortWorkingTasks(snapshot.tasks))
      setWeeklyGoals(snapshot.weekly_goals)
      setCached(cacheKey(userId, 'tasks'), snapshot.tasks)
      setCached(cacheKey(userId, 'weekly_goals'), snapshot.weekly_goals)

      // Today's focus is part of the snapshot: its task ids only resolve after
      // the tasks above are in place, so it has to be applied from the push,
      // not re-read from the server (the server copy can point at another
      // device's stale task ids).
      let plan = snapshot.daily_plan && snapshot.daily_plan.date === journalDay()
        ? snapshot.daily_plan
        : null
      const pulledFromSnapshot = Boolean(plan)
      if (!plan) {
        try {
          plan = await getDailyPlan(userId, journalDay())
        } catch {
          // Nothing picked for today on the server either.
        }
      }
      if (plan) {
        setDailyPlan(plan)
        setMorningSelectedIds(plan.selected_task_ids ?? [])
        setCached(cacheKey(userId, 'daily_plan'), plan)
      }
      if (pulledFromSnapshot && plan) {
        try {
          // Keep the server copy in step so the next visit to this device
          // restores the same focus.
          await saveDailyPlan(userId, plan.date, plan.selected_task_ids, Boolean(plan.morning_completed_at))
        } catch {
          // Best-effort; local state is already correct.
        }
      }
      setNotice(`Pulled ${snapshot.tasks.length} ${snapshot.tasks.length === 1 ? 'task' : 'tasks'}.`)
    } catch (reason: unknown) {
      const message = getErrorMessage(reason)
      setError(/nothing has been pushed/i.test(message)
        ? 'Nothing to pull yet. Push your tasks from your other device first.'
        : `Could not pull tasks: ${message}`)
    } finally {
      setTaskSyncBusy(null)
    }
  }

  /** Reload entries from the server, e.g. after a phone call was saved as an entry. */
  const refreshEntries = async () => {
    if (!userId) return
    setEntries(await getEntries(userId))
  }

  return {
    taskSyncBusy, pushTasks, pullTasks, refreshEntries,
    // session
    sessionUser, authChecking, userId, loading, error, setError, notice, setNotice, signOut,

    // navigation
    activePage, setActivePage, goHome, openReview, panel, openPanel, closePanel, composerOpen, openComposer, closeComposer,
    activeEntry, openEntry, closeEntry, continueThread,

    // clock + day
    phase, todayIso, weekStart, dayState, planCompleted, dayPanelCollapsed, setDayPanelCollapsed,
    morningSelectedIds, toggleMorningTask, saveDayPlan, savingMorningPlan, planEditing, setPlanEditing,
    startEditingPlan, todayEntry, doneTodayCount, plannedTodayCount,

    // data
    entries, filteredEntries, search, setSearch, tasks, visibleTasks, snoozedTasks, plannedTasks,
    backlogTasks, weeklyGoals, openGoals, lastWeekGoals, percyReminders, lifeInsights, unreadInsightCount,
    savedPercyAdvice, spellingCorrections, dailyPlan, weeklyWins, weeklyEntries,
    northStar, setNorthStar, savedNorthStar, googleStatus,

    // composer
    draft, setDraft, entryDate, setEntryDate, saveVerbatim, setSaveVerbatim, appendTarget,
    generating, submitEntry, listening, toggleVoice, editorRef,

    // entry reader
    editingNarrative, beginNarrativeEdit, cancelNarrativeEdit, narrativeDraft, setNarrativeDraft,
    savingNarrative, saveNarrativeEdit, editingDate, beginDateEdit, cancelDateEdit, dateDraft,
    setDateDraft, savingDate, saveDateEdit, deletingEntry, removeActiveEntry, entryListRef,

    // tasks
    newTaskDraft, setNewTaskDraft, newTaskSectionId, setNewTaskSectionId, newTaskDueDate,
    setNewTaskDueDate, addingTask, addManualTask, addTaskToSection,
    taskFormOpen, setTaskFormOpen, snoozedOpen, setSnoozedOpen, updatingTaskId, patchTask,
    editingTaskId, setEditingTaskId, editTaskText, setEditTaskText, editTaskDueDate, setEditTaskDueDate, startEditingTask, saveTaskEdit,
    acknowledgeHighlight, draggedTaskId, taskDropTarget, handleTaskDragStart, handleTaskDragOver,
    handleTaskDrop, clearTaskDrag,

    // task sections
    sections, sectionFormOpen, setSectionFormOpen, openSectionForm,
    addingSection, addSection, removeSection,
    collapsedSectionIds, toggleSectionCollapsed, sectionDropTarget, handleSectionDragOver,
    handleSectionDrop, moveTaskToSection, draggedSectionId, sectionReorderTarget,
    handleSectionReorderDragStart, handleSectionReorderDrop, clearSectionReorderDrag,

    // goals
    newGoalDraft, setNewGoalDraft, newGoalTargetCount, setNewGoalTargetCount, addingGoal, addWeeklyGoal,
    goalFormOpen, setGoalFormOpen, updatingGoalId, updateGoalProgress, changeGoalStatus, editingGoalId,
    setEditingGoalId, editGoalText, setEditGoalText, editGoalTarget, setEditGoalTarget, startEditingGoal,
    saveGoalEdit, draggedGoalId, goalDropTarget, handleGoalDragStart, handleGoalDragOver, handleGoalDrop,
    clearGoalDrag,

    // reminders
    newReminderDraft, setNewReminderDraft, addingReminder, addReminder, removeReminder,
    dismissReminder, dismissingReminderId,

    // scheduling
    scheduleTarget, setScheduleTarget, savingSchedule, saveScheduleModal, clearScheduleModal,
    openScheduleModal, openSnoozeModal, connectGoogle, disconnectGoogleAccount, connectingGoogle,
    addingCalendarBatch, addCalendarPrompt,

    // weekly
    weeklySession, weeklySessionChecked, weeklyLoading, startingWeeklyPlanning, beginStartWeeklyPlanning,
    finishingWeeklyPlanning, finishWeeklySession, reopenWeeklySession, generatingReflection,
    handleGenerateWeeklyReflection,

    // percy
    chatMessages, chatInput, setChatInput, chatLoading, sendPercyMessage, savingAdviceIndex,
    savePercyAdvice, isAdviceSaved, deletingAdviceId, removeSavedAdvice, activeChatInsight,
    setActiveChatInsight, activeChatThread, setActiveChatThread, askPercyAboutInsight, dismissInsight,
    percyChatRef, percyInputRef, percyGoalQuery, setPercyGoalQuery, creatingPercyGoal,
    handlePercyCreateGoal, percyGoalReply, setPercyGoalReply,

    // settings & theme
    themeMode, setThemeMode, isNightTime, isDarkMode, toggleThemeMode,
    savingSettings, updateNorthStar, newIncorrectDraft, setNewIncorrectDraft, newCorrectDraft,
    setNewCorrectDraft, addingCorrection, addSpellingCorrection, deletingCorrectionId,
    removeSpellingCorrection,

    // import
    importRows, addImportRow, removeImportRow, updateImportRow, importBulkText, setImportBulkText,
    parseBulkImport, importing, importProgress, startImport,
  }
}

export type JournalState = ReturnType<typeof useJournalState>
