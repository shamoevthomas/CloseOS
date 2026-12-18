import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { CampaignConfirmationPage } from '../components/CampaignConfirmationPage'
import { createFunnelTracker, type FunnelTracker } from '../lib/funnelTracker'
import { type ConfirmationPageConfig, type PreMeetingAnswer, normalizeConfirmationPage } from '../lib/confirmationPage'
import { useParams, useSearchParams } from 'react-router-dom'
import { Loader2, CheckCircle2, Calendar, ChevronLeft, ChevronRight, Lock, ArrowRight, ChevronDown, XCircle, Globe } from 'lucide-react'
import { toUTC, fromUTC, getTimezoneLabel } from '../lib/timezone'
import { captureTranslations, detectCaptureLang } from './captureFormI18n'
import type { CaptureFormLang } from './captureFormI18n'
import { sanitizeRichHtml } from '../business/components/RichTextEditor'
import { InlineStripePaymentModal } from '../components/InlineStripePayment'
import { computeVisibleQuestionIds, type ConditionalRule } from '../lib/questionnaireConditions'
import {
  filterCountries,
  flagForCode,
  formatPhoneByCountry,
  phonePlaceholder,
  PHONE_FORMATS,
} from '../lib/phone'

interface CustomField {
  label: string
  type: 'text' | 'email' | 'phone' | 'number' | 'select'
  required: boolean
  options?: string[]
}

interface Campaign {
  id: string
  name: string
  description: string | null
  custom_fields: CustomField[]
  slug: string
  landing_title: string | null
  landing_subtitle: string | null
  landing_text: string | null
  landing_video_url: string | null
  email_required: boolean
  phone_required: boolean
  redirect_url: string | null
  confirmation_page?: ConfirmationPageConfig | null
  capture_type: 'with_rdv' | 'without_rdv'
  stripe_enabled?: boolean
  stripe_price?: number
  stripe_currency?: string
}

const API_URL = '/api/business'

// Convert any YouTube URL to embed format
function toEmbedUrl(url: string): string {
  if (!url) return url
  // Already an embed URL
  if (url.includes('/embed/')) return url
  // youtube.com/watch?v=VIDEO_ID
  const watchMatch = url.match(/youtube\.com\/watch\?v=([a-zA-Z0-9_-]+)/)
  if (watchMatch) return `https://www.youtube.com/embed/${watchMatch[1]}`
  // youtu.be/VIDEO_ID
  const shortMatch = url.match(/youtu\.be\/([a-zA-Z0-9_-]+)/)
  if (shortMatch) return `https://www.youtube.com/embed/${shortMatch[1]}`
  // youtube.com/VIDEO_ID (rare)
  const directMatch = url.match(/youtube\.com\/([a-zA-Z0-9_-]{11})$/)
  if (directMatch) return `https://www.youtube.com/embed/${directMatch[1]}`
  // Loom
  if (url.includes('loom.com/share/')) return url.replace('/share/', '/embed/')
  return url
}

function generateTimeSlots() {
  const slots: string[] = []
  for (let h = 9; h < 18; h++) {
    slots.push(`${String(h).padStart(2, '0')}:00`)
    slots.push(`${String(h).padStart(2, '0')}:30`)
  }
  return slots
}

function getCalendarDays(year: number, month: number) {
  const firstDay = new Date(year, month, 1)
  const lastDay = new Date(year, month + 1, 0)
  const startPad = (firstDay.getDay() + 6) % 7
  const days: (Date | null)[] = []
  for (let i = 0; i < startPad; i++) days.push(null)
  for (let d = 1; d <= lastDay.getDate(); d++) days.push(new Date(year, month, d))
  return days
}

const TIME_SLOTS = generateTimeSlots()

const isValidEmail = (e: string) => /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(e)


export function CaptureForm() {
  const { slug } = useParams<{ slug: string }>()
  // Tracking du parcours (étapes, questions, vidéos de confirmation)
  const funnelRef = useRef<FunnelTracker | null>(null)
  if (!funnelRef.current && slug && typeof window !== 'undefined') {
    const p = new URLSearchParams(window.location.search)
    funnelRef.current = createFunnelTracker(slug, p.get('payment_intent_return') === 'true', p.get('src'))
  }
  const funnel = funnelRef.current
  const [searchParams] = useSearchParams()
  const isEmbed = searchParams.get('embed') === 'true'
  // Source de la campagne (lien par source : ?src=<clé>) ; absente = source principale
  const srcKey = searchParams.get('src') || undefined

  // ─── Tracking « temps sur page » : si arrivée via un lien de tracking CloseOS (?_tk=eventId) ───
  useEffect(() => {
    const eventId = searchParams.get('_tk')
    if (!eventId) return
    const start = Date.now()
    let sent = false
    const send = () => {
      if (sent) return
      sent = true
      const duration = Math.round((Date.now() - start) / 1000)
      try {
        const payload = JSON.stringify({ event_id: eventId, duration })
        const blob = new Blob([payload], { type: 'application/json' })
        navigator.sendBeacon('/api/track?action=beacon', blob)
      } catch {
        /* no-op */
      }
    }
    const onHidden = () => { if (document.visibilityState === 'hidden') send() }
    document.addEventListener('visibilitychange', onHidden)
    window.addEventListener('pagehide', send)
    return () => {
      document.removeEventListener('visibilitychange', onHidden)
      window.removeEventListener('pagehide', send)
      send()
    }
  }, [searchParams])

  // Style customization from URL params
  const paramPc = searchParams.get('pc')
  const paramBg = searchParams.get('bg')
  const paramTc = searchParams.get('tc')
  const paramBr = searchParams.get('br')
  const paramFont = searchParams.get('font')
  const paramLayout = searchParams.get('layout')
  const isHorizontal = paramLayout === 'horizontal'

  const primaryColor = paramPc ? `#${paramPc}` : '#2563eb'
  const bgColor = paramBg ? `#${paramBg}` : '#ffffff'
  const textColor = paramTc ? `#${paramTc}` : '#0f172a'
  const borderRadius = paramBr ? `${paramBr}px` : '12px'
  const fontFamily = paramFont ? `${paramFont}, system-ui, sans-serif` : undefined

  const hasCustomStyle = !!(paramPc || paramBg || paramTc || paramBr || paramFont)

  const [lang] = useState<CaptureFormLang>(() => detectCaptureLang(searchParams))
  const t = captureTranslations[lang]

  const [campaign, setCampaign] = useState<Campaign | null>(null)
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [redirectUrl, setRedirectUrl] = useState<string | null>(null)
  // Autorise l'envoi du questionnaire de la page de confirmation pour ce prospect
  const [confirmationAuth, setConfirmationAuth] = useState<{ prospect_id: string; token: string } | null>(null)
  const rememberConfirmationAuth = (data: any) => {
    if (data?.prospect?.id && data?.confirmation_token) setConfirmationAuth({ prospect_id: data.prospect.id, token: data.confirmation_token })
  }

  // Payment states
  const [paymentProcessing, setPaymentProcessing] = useState(false)
  const [paymentFailed, setPaymentFailed] = useState(false)
  // Paid on Stripe but our backend couldn't confirm synchronously — webhook will finish.
  const [paymentPendingSync, setPaymentPendingSync] = useState(false)
  const [paymentSessionId, setPaymentSessionId] = useState<string | null>(null)
  // Inline Stripe Elements state
  const [inlinePayment, setInlinePayment] = useState<{ client_secret: string; payment_intent_id: string } | null>(null)

  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  // E-mail pré-rempli par le lien (?email=…), ex. depuis une page qui l'a déjà demandé.
  const [email, setEmail] = useState(() => { const e = (searchParams.get('email') || '').trim(); return isValidEmail(e) ? e : '' })
  const [phone, setPhone] = useState('')
  const [countryCode, setCountryCode] = useState('+33')
  const [showCountryPicker, setShowCountryPicker] = useState(false)
  const [countrySearch, setCountrySearch] = useState('')
  const countryPickerRef = useRef<HTMLDivElement>(null)
  const [customData, setCustomData] = useState<Record<string, string>>({})

  // Close country picker on outside click
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (countryPickerRef.current && !countryPickerRef.current.contains(e.target as Node)) {
        setShowCountryPicker(false)
        setCountrySearch('')
      }
    }
    if (showCountryPicker) document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [showCountryPicker])

  // Override dark body background and remove min-height in embed mode
  useEffect(() => {
    if (isEmbed) {
      document.body.style.background = bgColor
      document.body.style.minHeight = '0'
      document.body.style.margin = '0'
      document.body.style.overflow = 'visible'
      document.body.style.height = 'auto'
      document.documentElement.style.minHeight = '0'
      document.documentElement.style.overflow = 'visible'
      document.documentElement.style.height = 'auto'
    }
    return () => { document.body.style.background = '' }
  }, [isEmbed, bgColor])

  const formRef = useRef<HTMLDivElement>(null)

  const today = new Date()
  const [calMonth, setCalMonth] = useState(today.getMonth())
  const [calYear, setCalYear] = useState(today.getFullYear())
  const [selectedDate, setSelectedDate] = useState<Date | null>(null)
  const [selectedTime, setSelectedTime] = useState<string | null>(null)

  const [currentStep, setCurrentStep] = useState<1 | 2 | 3>(1)

  // Questionnaire state
  const [questionnaire, setQuestionnaire] = useState<{ id: string; enabled: boolean; required: boolean; qualifying?: boolean; max_eliminatory: number } | null>(null)
  const [captureQuestions, setCaptureQuestions] = useState<{ id: string; question_text: string; question_type: string; is_required: boolean; options: string[]; sort_order: number; conditional?: ConditionalRule | null }[]>([])
  const [answers, setAnswers] = useState<Record<string, any>>({})
  const [disqualifiedMsg, setDisqualifiedMsg] = useState(false)

  const hasQuestionnaire = !!(questionnaire?.enabled && captureQuestions.length > 0)
  const bookingStep: 2 | 3 = hasQuestionnaire ? 3 : 2
  // Backward compatibility alias
  const infoCollapsed = currentStep > 1

  // Send height to parent iframe for dynamic resize
  useEffect(() => {
    if (!isEmbed) return
    let lastHeight = 0
    const sendHeight = () => {
      // Use offsetHeight of the form ref (reflects actual rendered size including CSS transitions)
      // scrollHeight stays large during max-h collapse animations, offsetHeight tracks the real size
      const h = formRef.current ? formRef.current.offsetHeight : document.documentElement.scrollHeight
      if (h > 0 && h !== lastHeight) {
        lastHeight = h
        window.parent.postMessage({ type: 'closeos-capture-resize', height: h }, '*')
      }
    }
    // Poll frequently during CSS transitions (600ms), then slow poll
    const fast = setInterval(sendHeight, 20)
    const timeout = setTimeout(() => clearInterval(fast), 700)
    const slow = setInterval(sendHeight, 300)
    sendHeight()
    // ResizeObserver for layout changes (responsive breakpoints, content reflow)
    if (formRef.current) {
      const ro = new ResizeObserver(() => sendHeight())
      ro.observe(formRef.current)
      // Also recalculate on window resize
      window.addEventListener('resize', sendHeight)
      return () => { clearInterval(fast); clearInterval(slow); clearTimeout(timeout); ro.disconnect(); window.removeEventListener('resize', sendHeight) }
    }
    window.addEventListener('resize', sendHeight)
    return () => { clearInterval(fast); clearInterval(slow); clearTimeout(timeout); window.removeEventListener('resize', sendHeight) }
  }, [isEmbed, selectedDate, selectedTime, currentStep])
  const prospectTimezone = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone, [])

  // Real availability slots from API
  const [realSlots, setRealSlots] = useState<{ date: string; time: string; member_ids: string[]; datetime_utc?: string }[]>([])
  const [slotsLoading, setSlotsLoading] = useState(false)
  const [freeMode, setFreeMode] = useState(true)

  useEffect(() => {
    const fetchCampaign = async () => {
      try {
        const res = await fetch(`${API_URL}?action=capture-info&slug=${slug}`)
        if (!res.ok) { setNotFound(true); return }
        const data = await res.json()
        if (data.campaign) {
          setCampaign(data.campaign)
          if (data.questionnaire) setQuestionnaire(data.questionnaire)
          if (data.questions) setCaptureQuestions(data.questions)
          funnel?.reach('view')
          // Track page view (fire-and-forget)
          fetch(`${API_URL}?action=capture-view`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ slug, src: srcKey }),
          }).catch(() => {})
        }
        else setNotFound(true)
      } catch { setNotFound(true) }
      finally { setLoading(false) }
    }
    fetchCampaign()
  }, [slug])

  // Handle payment return from Stripe (3DS redirect for inline payment)
  useEffect(() => {
    const piReturn = searchParams.get('payment_intent_return')
    const paymentIntentParam = searchParams.get('payment_intent')
    const redirectStatus = searchParams.get('redirect_status')
    const paymentCancelled = searchParams.get('payment_cancelled')

    if (paymentCancelled === 'true') {
      setPaymentFailed(true)
      return
    }

    // Inline 3DS return: confirm + display success
    if (piReturn === 'true' && paymentIntentParam && redirectStatus === 'succeeded') {
      setPaymentProcessing(true)
      const confirmWithRetry = async (attempts = 4): Promise<any> => {
        for (let i = 0; i < attempts; i++) {
          try {
            const r = await fetch(`${API_URL}?action=capture-confirm-payment`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ payment_intent_id: paymentIntentParam }),
            })
            const d = await r.json()
            if (d.success || d.already_completed) return d
          } catch { /* transient — retry */ }
          if (i < attempts - 1) await new Promise(res => setTimeout(res, (i + 1) * 1500))
        }
        return null
      }
      confirmWithRetry()
        .then(data => {
          if (data) {
            rememberConfirmationAuth(data)
            setSubmitted(true)
            if (window.parent !== window) window.parent.postMessage('closeos-capture-done', '*')
            const rUrl = data.redirect_url || campaign?.redirect_url
            if (rUrl) setRedirectUrl(rUrl)
            window.history.replaceState({}, '', window.location.pathname)
          } else {
            setPaymentPendingSync(true)
            window.history.replaceState({}, '', window.location.pathname)
          }
        })
        .finally(() => setPaymentProcessing(false))
    }
  }, [searchParams, campaign])

  // Fetch real availability slots
  useEffect(() => {
    if (!campaign || campaign.capture_type === 'without_rdv') return
    setSlotsLoading(true)
    fetch(`${API_URL}?action=capture-slots&slug=${slug}`)
      .then(r => r.json())
      .then(data => {
        if (data.freeMode) {
          setFreeMode(true)
        } else {
          setFreeMode(false)
          setRealSlots(data.slots || [])
        }
      })
      .catch(() => setFreeMode(true))
      .finally(() => setSlotsLoading(false))
  }, [campaign, slug])

  // Convert API slots (in member's timezone) to prospect's timezone for display
  const prospectSlots = useMemo(() => {
    if (freeMode || !realSlots.length) return realSlots
    return realSlots.map(slot => {
      if (!slot.datetime_utc) return slot
      const local = fromUTC(slot.datetime_utc, prospectTimezone)
      return { ...slot, date: local.date, time: local.time }
    })
  }, [realSlots, freeMode, prospectTimezone])

  // Available dates and time slots based on real availability
  const availableDates = useMemo(() => {
    if (freeMode) return null // null = all dates available
    return new Set(prospectSlots.map(s => s.date))
  }, [prospectSlots, freeMode])

  const availableTimesForDate = useMemo(() => {
    if (!selectedDate || freeMode) return null // null = all times available
    const dateStr = `${selectedDate.getFullYear()}-${String(selectedDate.getMonth() + 1).padStart(2, '0')}-${String(selectedDate.getDate()).padStart(2, '0')}`
    return prospectSlots.filter(s => s.date === dateStr)
  }, [selectedDate, prospectSlots, freeMode])

  const isInfoComplete = useMemo(() => {
    if (!firstName.trim()) return false
    if (campaign?.email_required) {
      if (!email.trim() || !isValidEmail(email.trim())) return false
    } else if (email.trim() && !isValidEmail(email.trim())) {
      return false // If email is optional but entered, still validate format
    }
    if (campaign?.phone_required) {
      const digits = phone.replace(/\D/g, '')
      const fmt = PHONE_FORMATS[countryCode]
      const requiredDigits = fmt ? fmt.maxDigits : 7
      if (digits.length < requiredDigits) return false
    }
    for (const field of (campaign?.custom_fields || [])) {
      if (field.required && !customData[field.label]?.trim()) return false
    }
    return true
  }, [firstName, email, phone, countryCode, customData, campaign])

  const fullPhone = phone.trim() ? `${countryCode} ${phone.trim()}` : ''

  // Re-expand form if user deletes required fields while collapsed
  useEffect(() => {
    if (!isInfoComplete && currentStep > 1 && !paymentSessionId) setCurrentStep(1)
  }, [isInfoComplete, currentStep])

  // Passive lead tracking: save partial prospect when email or phone is entered
  const partialSavedRef = useRef(false)
  const partialTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const savePartialLead = useCallback(async () => {
    if (!slug || partialSavedRef.current) return
    if (!email.trim() && !phone.trim()) return
    partialSavedRef.current = true
    try {
      const name = `${firstName} ${lastName}`.trim()
      const pPhone = phone.trim() ? `${countryCode} ${phone.trim()}` : ''
      await fetch(`${API_URL}?action=capture-partial`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug, name, email, phone: pPhone, custom_data: customData, funnel_session_id: funnel?.sessionId, src: srcKey }),
      })
    } catch { /* fire-and-forget */ }
  }, [slug, firstName, lastName, email, phone, countryCode, customData])

  useEffect(() => {
    if (submitted || partialSavedRef.current) return
    if (!email.trim() && !phone.trim()) return
    if (partialTimerRef.current) clearTimeout(partialTimerRef.current)
    partialTimerRef.current = setTimeout(() => savePartialLead(), 3000)
    return () => { if (partialTimerRef.current) clearTimeout(partialTimerRef.current) }
  }, [email, phone, submitted, savePartialLead])

  const isInscriptionMode = campaign?.capture_type === 'without_rdv'

  const visibleQuestionIds = useMemo(() => {
    return computeVisibleQuestionIds(
      captureQuestions.map((q, i) => ({
        client_id: q.id,
        question_type: q.question_type as 'text' | 'select' | 'multiple_choice' | 'number',
        sort_order: q.sort_order ?? i,
        conditional: q.conditional ?? null,
      })),
      answers,
    )
  }, [captureQuestions, answers])

  // Réponses de qualification partielles : enregistrées au fil de l'eau sur le
  // lead « Incomplet », pour ne rien perdre si le prospect quitte la page avant
  // de réserver. La soumission finale les remplace.
  const partialAnswersPayload = useMemo(() => {
    if (!slug || !hasQuestionnaire) return null
    const list = Object.entries(answers)
      .filter(([question_id, v]) => visibleQuestionIds.has(question_id) && !(v === '' || v == null || (Array.isArray(v) && v.length === 0)))
      .map(([question_id, answer_value]) => ({ question_id, answer_value }))
    if (list.length === 0 || (!email.trim() && !phone.trim())) return null
    return JSON.stringify({ slug, email: email.trim(), phone: phone.trim() ? `${countryCode} ${phone.trim()}` : '', answers: list })
  }, [slug, hasQuestionnaire, answers, visibleQuestionIds, email, phone, countryCode])
  const pendingPartialAnswersRef = useRef<string | null>(null)
  const lastSentPartialAnswersRef = useRef<string | null>(null)

  const flushPartialAnswers = useCallback(async () => {
    const body = pendingPartialAnswersRef.current
    if (!body || body === lastSentPartialAnswersRef.current) return
    lastSentPartialAnswersRef.current = body
    try {
      if (!partialSavedRef.current) await savePartialLead()
      await fetch(`${API_URL}?action=capture-partial-answers`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true })
    } catch { /* fire-and-forget */ }
  }, [savePartialLead])

  useEffect(() => {
    if (submitted) { pendingPartialAnswersRef.current = null; return }
    pendingPartialAnswersRef.current = partialAnswersPayload
    if (!partialAnswersPayload) return
    const timer = setTimeout(() => { flushPartialAnswers() }, 1500)
    return () => clearTimeout(timer)
  }, [partialAnswersPayload, submitted, flushPartialAnswers])

  // Fermeture / changement d'onglet : dernier envoi sans attendre le délai
  useEffect(() => {
    const onHide = () => {
      const body = pendingPartialAnswersRef.current
      if (!body || body === lastSentPartialAnswersRef.current) return
      lastSentPartialAnswersRef.current = body
      try { navigator.sendBeacon(`${API_URL}?action=capture-partial-answers`, body) } catch { /* ignore */ }
    }
    const onVisibility = () => { if (document.visibilityState === 'hidden') onHide() }
    window.addEventListener('pagehide', onHide)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', onHide)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])

  // Clear answers for hidden questions (so reappearing starts fresh + nothing stale is submitted/scored)
  useEffect(() => {
    setAnswers(prev => {
      let changed = false
      const next = { ...prev }
      for (const q of captureQuestions) {
        if (!visibleQuestionIds.has(q.id) && next[q.id] !== undefined) {
          delete next[q.id]
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [visibleQuestionIds, captureQuestions])

  // Questionnaire completeness check
  const isQuestionnaireComplete = useMemo(() => {
    if (!hasQuestionnaire) return true
    if (!questionnaire?.required) return true
    for (const q of captureQuestions) {
      if (!visibleQuestionIds.has(q.id)) continue
      if (q.is_required) {
        const ans = answers[q.id]
        if (ans === undefined || ans === null || ans === '') return false
        if (Array.isArray(ans) && ans.length === 0) return false
      }
    }
    return true
  }, [hasQuestionnaire, questionnaire, captureQuestions, answers, visibleQuestionIds])

  // ─── Tracking du parcours ───
  useEffect(() => {
    if (firstName || lastName || email || phone || Object.keys(customData).length) funnel?.reach('info_started')
  }, [firstName, lastName, email, phone, customData, funnel])
  useEffect(() => { if (isInfoComplete) funnel?.reach('info_done') }, [isInfoComplete, funnel])
  useEffect(() => {
    if (!hasQuestionnaire || submitted) return
    const answeredIds = captureQuestions
      .filter(q => visibleQuestionIds.has(q.id))
      .filter(q => { const v = answers[q.id]; return !(v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)) })
      .map(q => q.id)
    const started = answeredIds.length > 0 || (!isInscriptionMode && currentStep === 2)
    if (!started) return
    funnel?.reach('questionnaire_started')
    // Question où le visiteur s'est arrêté : la première question visible sans réponse
    const stuck = captureQuestions.find(q => visibleQuestionIds.has(q.id) && !answeredIds.includes(q.id))
    funnel?.update({ answered_question_ids: answeredIds, stuck_question_id: stuck?.id ?? null })
  }, [answers, visibleQuestionIds, captureQuestions, hasQuestionnaire, isInscriptionMode, currentStep, submitted, funnel])
  useEffect(() => {
    if (isInscriptionMode || currentStep < bookingStep) return
    if (hasQuestionnaire) funnel?.reach('questionnaire_done')
    funnel?.reach('booking')
  }, [currentStep, bookingStep, hasQuestionnaire, isInscriptionMode, funnel])
  useEffect(() => { if (selectedDate && selectedTime) funnel?.reach('slot_selected') }, [selectedDate, selectedTime, funnel])
  useEffect(() => { if (inlinePayment) funnel?.reach('payment') }, [inlinePayment, funnel])
  useEffect(() => {
    if (!submitted) return
    if (hasQuestionnaire) funnel?.reach('questionnaire_done')
    funnel?.reach('done')
  }, [submitted, hasQuestionnaire, funnel])
  useEffect(() => { if (disqualifiedMsg) funnel?.update({ disqualified: true }) }, [disqualifiedMsg, funnel])

  // Auto-advance when info is complete (vertical + horizontal)
  useEffect(() => {
    if (!isInscriptionMode && isInfoComplete && currentStep === 1) {
      if (hasQuestionnaire) {
        setCurrentStep(2)
      } else {
        setCurrentStep(bookingStep as 2 | 3)
      }
    }
  }, [isInscriptionMode, isInfoComplete, currentStep, hasQuestionnaire, bookingStep])

  const buildSubmitPayload = () => {
    const name = `${firstName} ${lastName}`.trim()
    const payload: any = { slug, name, email, phone: fullPhone, custom_data: customData, funnel_session_id: funnel?.sessionId, src: srcKey }
    if (hasQuestionnaire && Object.keys(answers).length > 0) {
      payload.answers = Object.entries(answers)
        .filter(([question_id]) => visibleQuestionIds.has(question_id))
        .map(([question_id, answer_value]) => ({ question_id, answer_value }))
    }
    if (!isInscriptionMode && selectedDate && selectedTime) {
      const dateStr = `${selectedDate.getFullYear()}-${String(selectedDate.getMonth() + 1).padStart(2, '0')}-${String(selectedDate.getDate()).padStart(2, '0')}`
      payload.date = dateStr
      payload.time = selectedTime
      payload.prospect_timezone = prospectTimezone
      if (!freeMode) {
        const matchSlot = prospectSlots.find(s => s.date === dateStr && s.time === selectedTime)
        payload.datetime_utc = matchSlot?.datetime_utc || toUTC(dateStr, selectedTime, prospectTimezone).toISOString()
        if (matchSlot && matchSlot.member_ids.length > 0) {
          payload.available_member_ids = matchSlot.member_ids
        }
      } else {
        payload.datetime_utc = toUTC(dateStr, selectedTime, prospectTimezone).toISOString()
      }
    }
    return payload
  }

  const handleSubmit = async () => {
    if (!isInfoComplete) return
    if (!isInscriptionMode && (!selectedDate || !selectedTime)) return
    setSubmitting(true)
    try {
      const payload = buildSubmitPayload()

      // Stripe inline flow: init the PaymentIntent and reveal the Stripe Elements widget
      const stripeRequired = !!campaign?.stripe_enabled && !!campaign?.stripe_price && campaign.stripe_price > 0
      if (stripeRequired && !paymentSessionId) {
        const initRes = await fetch(`${API_URL}?action=capture-init-payment`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
        const initData = await initRes.json()
        if (initData.client_secret && initData.payment_intent_id) {
          setInlinePayment({ client_secret: initData.client_secret, payment_intent_id: initData.payment_intent_id })
        } else {
          alert(initData.error || t.error_generic)
        }
        return
      }

      // No-payment flow (or post-payment internal call): create everything synchronously
      const res = await fetch(`${API_URL}?action=capture-submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, ...(paymentSessionId ? { payment_session_id: paymentSessionId } : {}) }),
      })
      const data = await res.json()
      if (data.prospect) {
        if (data.disqualified && questionnaire?.qualifying !== false) {
          setDisqualifiedMsg(true)
          if (window.parent !== window) window.parent.postMessage('closeos-capture-done', '*')
        } else {
          rememberConfirmationAuth(data)
          setSubmitted(true)
          if (window.parent !== window) window.parent.postMessage('closeos-capture-done', '*')
          const rUrl = data.redirect_url || campaign?.redirect_url
          if (rUrl) setRedirectUrl(rUrl)
        }
      } else alert(data.error || t.error_generic)
    } catch { alert(t.error_network) }
    finally { setSubmitting(false) }
  }

  const calendarDays = getCalendarDays(calYear, calMonth)
  const isDatePast = (date: Date) => { const now = new Date(); now.setHours(0, 0, 0, 0); return date < now }
  const isWeekend = (date: Date) => date.getDay() === 0 || date.getDay() === 6
  const isSameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
  const prevMonth = () => { if (calMonth === 0) { setCalMonth(11); setCalYear(calYear - 1) } else setCalMonth(calMonth - 1) }
  const nextMonth = () => { if (calMonth === 11) { setCalMonth(0); setCalYear(calYear + 1) } else setCalMonth(calMonth + 1) }

  if (loading || paymentProcessing) {
    return (
      <div className={`min-h-screen flex items-center justify-center ${isEmbed ? 'bg-white' : 'bg-[#fbf9f8]'}`}>
        <div className="text-center">
          <Loader2 className="h-8 w-8 text-[#006c49] animate-spin mx-auto mb-4" />
          {paymentProcessing && <p className="text-sm text-[#444748]">{t.payment_processing}</p>}
        </div>
      </div>
    )
  }

  if (paymentPendingSync) {
    return (
      <div className={`min-h-screen flex items-center justify-center ${isEmbed ? 'bg-white' : 'bg-[#fbf9f8]'}`}>
        <div className="max-w-md mx-auto text-center p-8">
          <div className="flex justify-center mb-6">
            <div className="flex h-20 w-20 items-center justify-center rounded-full bg-[#006c49]/10">
              <CheckCircle2 className="h-10 w-10 text-[#006c49]" />
            </div>
          </div>
          <h1 className="text-2xl font-extrabold text-[#1b1c1b] mb-3" style={{ fontFamily: 'Manrope, sans-serif' }}>
            {lang === 'fr' ? 'Paiement reçu' : 'Payment received'}
          </h1>
          <p className="text-sm text-[#444748] leading-relaxed">
            {lang === 'fr'
              ? "Votre paiement a bien été reçu. Nous finalisons votre inscription — vous recevrez un email de confirmation dans quelques instants."
              : "Your payment was received. We're finalizing your booking — you'll receive a confirmation email shortly."}
          </p>
        </div>
      </div>
    )
  }

  if (paymentFailed) {
    return (
      <div className={`min-h-screen flex items-center justify-center ${isEmbed ? 'bg-white' : 'bg-[#fbf9f8]'}`}>
        <div className="max-w-md mx-auto text-center p-8">
          <div className="flex justify-center mb-6">
            <div className="flex h-20 w-20 items-center justify-center rounded-full bg-red-50">
              <XCircle className="h-10 w-10 text-red-500" />
            </div>
          </div>
          <h1 className="text-2xl font-extrabold text-[#1b1c1b] mb-3" style={{ fontFamily: 'Manrope, sans-serif' }}>
            {searchParams.get('payment_cancelled') === 'true' ? t.payment_cancelled : t.payment_failed}
          </h1>
          <button
            onClick={() => { setPaymentFailed(false); window.history.replaceState({}, '', window.location.pathname) }}
            className="mt-4 px-6 py-3 rounded-full bg-[#006c49] text-white font-bold text-sm hover:bg-[#005a3d] transition-all"
            style={{ fontFamily: 'Manrope, sans-serif' }}
          >
            {lang === 'fr' ? 'Réessayer' : 'Try again'}
          </button>
        </div>
      </div>
    )
  }

  if (notFound) {
    return (
      <div className={`min-h-screen flex items-center justify-center ${isEmbed ? 'bg-white' : 'bg-[#fbf9f8]'}`}>
        <div className="text-center">
          <div className="w-20 h-20 rounded-full bg-[#f5f3f2] flex items-center justify-center mx-auto mb-6">
            <svg className="w-8 h-8 text-[#444748]" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 9v2m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
          </div>
          <h1 className="text-2xl font-extrabold text-[#1b1c1b] mb-2" style={{ fontFamily: 'Manrope, sans-serif' }}>{t.not_found_title}</h1>
          <p className="text-[#444748]">{t.not_found_text}</p>
        </div>
      </div>
    )
  }

  if (disqualifiedMsg) {
    return (
      <div className={`min-h-screen flex items-center justify-center ${isEmbed ? 'bg-white' : 'bg-[#fbf9f8]'}`}>
        <div className="max-w-md mx-auto text-center p-8">
          <div className="flex justify-center mb-6">
            <div className="flex h-20 w-20 items-center justify-center rounded-full bg-[#f5f3f2]">
              <svg className="w-8 h-8 text-[#444748]" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 9v2m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
            </div>
          </div>
          <h1 className="text-2xl font-extrabold text-[#1b1c1b] mb-3" style={{ fontFamily: 'Manrope, sans-serif' }}>
            {t.disqualified_title || 'Merci pour vos réponses'}
          </h1>
          <p className="text-[#444748] leading-relaxed">
            {t.disqualified_text || 'Malheureusement, votre profil ne correspond pas à nos critères actuels. Nous vous souhaitons bonne chance dans vos démarches.'}
          </p>
        </div>
      </div>
    )
  }

  const confirmationConfig = campaign?.confirmation_page ? normalizeConfirmationPage(campaign.confirmation_page) : null
  if (submitted && confirmationConfig?.enabled) {
    const paid = campaign?.stripe_enabled && campaign.stripe_price && campaign.stripe_price > 0
    const submitAnswers = confirmationAuth && slug
      ? async (list: PreMeetingAnswer[]) => {
          const r = await fetch(`${API_URL}?action=capture-confirmation-answers`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ slug, prospect_id: confirmationAuth.prospect_id, token: confirmationAuth.token, answers: list }),
          })
          return r.ok
        }
      : undefined
    return (
      <CampaignConfirmationPage
        config={confirmationConfig}
        lang={lang === 'en' ? 'en' : 'fr'}
        inscription={isInscriptionMode}
        embed={isEmbed}
        defaultTitle={t.success_title}
        defaultMessage={isInscriptionMode ? t.success_inscription : t.success_rdv}
        recap={selectedDate && selectedTime ? {
          label: t.success_confirmed,
          detail: `${selectedDate.toLocaleDateString(t.date_locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} ${t.at_time} ${selectedTime}`,
          extra: paid ? `${lang === 'fr' ? 'Paiement reçu' : 'Payment received'} — ${((campaign!.stripe_price || 0) / 100).toFixed(2).replace('.00', '')}€` : undefined,
        } : null}
        footnotes={[isInscriptionMode ? t.success_email : t.success_email_rdv, t.success_spam]}
        onSubmitAnswers={submitAnswers}
        onTrack={p => funnel?.confirmation(p)}
      />
    )
  }

  if (submitted) {
    return (
      <div className={`min-h-screen flex items-center justify-center ${isEmbed ? 'bg-white' : 'bg-[#fbf9f8]'}`}>
        <div className="max-w-md mx-auto text-center p-8">
          <div className="flex justify-center mb-6">
            <div className="flex h-20 w-20 items-center justify-center rounded-full bg-[#006c49]/10">
              <CheckCircle2 className="h-10 w-10 text-[#006c49]" />
            </div>
          </div>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-[#1b1c1b] mb-3" style={{ fontFamily: 'Manrope, sans-serif' }}>{t.success_title}</h2>
          <p className="text-[#444748] mb-4">{isInscriptionMode ? t.success_inscription : t.success_rdv}</p>
          {!isInscriptionMode && selectedDate && selectedTime && (
            <div className="rounded-2xl bg-[#f5f3f2] p-5 mb-4">
              <p className="text-sm font-bold text-[#1b1c1b]">{t.success_confirmed}</p>
              <p className="text-sm text-[#444748] mt-1">
                {selectedDate.toLocaleDateString(t.date_locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} {t.at_time} {selectedTime}
              </p>
              {campaign?.stripe_enabled && campaign.stripe_price && campaign.stripe_price > 0 && (
                <p className="text-xs text-[#006c49] font-bold mt-2">
                  {lang === 'fr' ? 'Paiement reçu' : 'Payment received'} — {(campaign.stripe_price / 100).toFixed(2).replace('.00', '')}€
                </p>
              )}
            </div>
          )}
          <p className="text-xs text-[#444748]/60 mb-1">{isInscriptionMode ? t.success_email : t.success_email_rdv}</p>
          <p className="text-xs text-[#444748]/45 mb-6">{t.success_spam}</p>
          {redirectUrl && (
            <a
              href={redirectUrl}
              className="inline-flex items-center justify-center gap-2 rounded-full bg-[#1b1c1b] px-6 py-3 text-sm font-extrabold text-white hover:scale-[1.02] active:scale-95 transition-all"
              style={{ fontFamily: 'Manrope, sans-serif' }}
            >
              <span>{t.continue_btn}</span>
              <ArrowRight className="h-4 w-4" />
            </a>
          )}
        </div>
      </div>
    )
  }

  // Points de bascule responsive. En intégration (iframe sur le site du client), le rendu d'origine revient
  // dès sm/md : une iframe de bureau fait rarement ≥ 1280px. En page pleine, la mise en page compacte
  // (calendrier puis créneaux, libellés lisibles) reste jusqu'au bureau (lg/xl), iPad compris.
  const rx = isEmbed
    ? {
        qLabel: 'block text-sm font-bold leading-snug text-[#1b1c1b] sm:inline sm:text-[10px] sm:leading-normal sm:uppercase sm:tracking-widest sm:text-[#444748]/60 sm:ml-1',
        calGrid: 'grid gap-10 grid-cols-1 md:grid-cols-2',
        dayBtn: 'h-10 w-full max-w-[2.75rem] mx-auto md:h-auto md:max-w-none md:mx-0 md:p-2.5',
        slotsTitle: 'mb-3 md:mb-4',
        slotsWrap: 'md:max-h-72 md:overflow-y-auto md:pr-1',
        slotsGrid: 'grid-cols-3 sm:grid-cols-4 md:grid-cols-2',
        slotBtn: 'px-2 md:px-4 gap-1.5 md:gap-2',
        hDateBtn: 'gap-2.5 md:gap-3',
        hDate: 'max-md:truncate',
        hChange: 'hidden md:inline',
        hSlotsGrid: 'grid-cols-3 sm:grid-cols-4 md:grid-cols-5',
      }
    : {
        qLabel: 'block text-sm font-bold leading-snug text-[#1b1c1b] lg:inline lg:text-[10px] lg:leading-normal lg:uppercase lg:tracking-widest lg:text-[#444748]/60 lg:ml-1',
        calGrid: 'grid gap-6 xl:gap-10 grid-cols-1 xl:grid-cols-2',
        dayBtn: 'h-10 w-full max-w-[2.75rem] mx-auto xl:h-auto xl:max-w-none xl:mx-0 xl:p-2.5',
        slotsTitle: 'mb-3 xl:mb-4',
        slotsWrap: 'xl:max-h-72 xl:overflow-y-auto xl:pr-1',
        slotsGrid: 'grid-cols-3 sm:grid-cols-4 xl:grid-cols-2',
        slotBtn: 'px-2 xl:px-4 gap-1.5 xl:gap-2',
        hDateBtn: 'gap-2.5 xl:gap-3',
        hDate: 'max-xl:truncate',
        hChange: 'hidden xl:inline',
        hSlotsGrid: 'grid-cols-3 sm:grid-cols-4 md:grid-cols-3 xl:grid-cols-5',
      }

  const inputCls = "w-full bg-transparent border-b-2 border-[#c4c7c7]/30 py-3 text-sm text-[#1b1c1b] placeholder:text-[#444748]/40 focus:border-[#006c49] focus:ring-0 transition-colors outline-none font-medium"
  const videoEmbedUrl = campaign?.landing_video_url ? toEmbedUrl(campaign.landing_video_url) : null

  const customStyle: React.CSSProperties = hasCustomStyle ? {
    '--co-primary': primaryColor,
    '--co-bg': bgColor,
    '--co-text': textColor,
    '--co-radius': borderRadius,
    fontFamily,
    backgroundColor: bgColor,
    color: textColor,
  } as React.CSSProperties : {}

  const inputStyle: React.CSSProperties = hasCustomStyle ? {
    borderRadius: 0,
    color: textColor,
    borderColor: `${primaryColor}33`,
  } : {}

  const btnStyle: React.CSSProperties = hasCustomStyle ? {
    backgroundColor: primaryColor,
    borderRadius: '9999px',
    color: '#fff',
  } : {}

  return (
    <div ref={formRef} className={`${isEmbed ? '' : 'min-h-screen'} ${isEmbed ? 'bg-white' : 'bg-[#fbf9f8]'}`} style={{ ...customStyle, ...(isEmbed ? { overflow: 'visible', height: 'auto' } : {}) }}>
      <div className={`mx-auto flex flex-col lg:flex-row ${isEmbed ? '' : 'min-h-screen max-w-screen-2xl'}`}>

        {/* LEFT SIDE - Marketing */}
        {!isEmbed && (
          <div className="hidden lg:flex lg:w-[42%] flex-col justify-center px-10 xl:px-16 py-16">
            {campaign?.landing_subtitle && (
              <div className="mb-6">
                <span className="inline-block px-4 py-1.5 rounded-full bg-[#eae8e7] text-[#444748] text-[10px] font-bold tracking-widest uppercase">
                  {campaign.landing_subtitle}
                </span>
              </div>
            )}

            <h1 className="text-5xl xl:text-6xl font-extrabold tracking-tighter leading-[0.9] text-[#1b1c1b] mb-6" style={{ fontFamily: 'Manrope, sans-serif' }}>
              {campaign?.landing_title || campaign?.name || t.fallback_title}
            </h1>

            {campaign?.landing_text && (
              <div
                className="rte-content text-lg text-[#444748] leading-relaxed mb-8 max-w-lg whitespace-pre-wrap"
                dangerouslySetInnerHTML={{ __html: sanitizeRichHtml(campaign.landing_text) }}
              />
            )}

            {videoEmbedUrl && (
              <div className="relative group aspect-video rounded-2xl overflow-hidden bg-[#f5f3f2] shadow-[0_20px_40px_rgba(27,28,27,0.04)]">
                <iframe
                  src={videoEmbedUrl}
                  className="w-full h-full"
                  allowFullScreen
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                />
              </div>
            )}

            <div className="mt-auto pt-8">
              <p className="text-[10px] tracking-widest uppercase text-[#444748]/40 font-bold">
                {t.powered_by} <span className="text-[#444748]/60">CloseOS Business</span>
              </p>
            </div>
          </div>
        )}

        {/* RIGHT SIDE - Form + Calendar */}
        <div className={`flex-1 flex items-start justify-center ${isEmbed ? (isHorizontal ? 'p-2 sm:p-3' : 'p-4') : 'px-4 sm:px-8 lg:px-12 py-4 sm:py-8 lg:py-12'}`}>
          <div className={`w-full ${isHorizontal ? 'max-w-full' : 'max-w-xl'} ${isEmbed ? '' : 'bg-white rounded-3xl sm:rounded-2xl p-5 sm:p-8 md:p-12 shadow-[0_20px_40px_rgba(27,28,27,0.04)]'}`} style={{ boxShadow: isEmbed ? undefined : 'inset 0 0 0 1px rgba(196,199,199,0.1), 0 20px 40px rgba(27,28,27,0.04)' }}>

            {/* Mobile header */}
            {!isEmbed && (
              <div className="lg:hidden mb-6 pb-6 border-b border-[#c4c7c7]/15">
                {campaign?.landing_subtitle && (
                  <span className="inline-block max-w-full truncate px-3 py-1 rounded-full bg-[#eae8e7] text-[#444748] text-[10px] font-bold tracking-wider uppercase mb-3">
                    {campaign.landing_subtitle}
                  </span>
                )}
                <h1 className="text-2xl font-extrabold leading-tight text-[#1b1c1b] mb-2" style={{ fontFamily: 'Manrope, sans-serif' }}>
                  {campaign?.landing_title || campaign?.name || t.fallback_title}
                </h1>
                {campaign?.landing_text && (
                  <div
                    className="rte-content text-sm leading-relaxed text-[#444748] whitespace-pre-wrap"
                    dangerouslySetInnerHTML={{ __html: sanitizeRichHtml(campaign.landing_text) }}
                  />
                )}
                {/* La vidéo de la landing n'était visible qu'au bureau (colonne gauche lg:) : on l'affiche aussi sur mobile/iPad portrait */}
                {videoEmbedUrl && (
                  <div className="mt-4 aspect-video rounded-xl overflow-hidden bg-[#f5f3f2]">
                    <iframe
                      src={videoEmbedUrl}
                      className="w-full h-full"
                      allowFullScreen
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    />
                  </div>
                )}
              </div>
            )}

            {/* Horizontal layout wrapper */}
            {/* Intégration horizontale dans une iframe de téléphone (< 480px) : colonnes empilées */}
            <div className={isHorizontal && !isInscriptionMode ? (isEmbed ? 'flex flex-col min-[480px]:flex-row gap-6' : 'flex flex-col md:flex-row gap-6') : ''}>
            {/* Left column in horizontal mode */}
            <div className={isHorizontal && !isInscriptionMode ? 'flex-1 min-w-0 flex flex-col' : ''}>

            {/* INFO SECTION - collapsible */}
            <div className={`transition-all duration-500 ease-in-out ${infoCollapsed ? 'max-h-16 overflow-hidden' : 'max-h-[2000px]'}`}>
              {infoCollapsed && (
                <button
                  onClick={() => setCurrentStep(1)}
                  className="w-full flex items-center justify-between rounded-full border border-[#006c49]/20 bg-[#006c49]/5 px-4 sm:px-5 py-3 mb-4 sm:mb-6 text-left transition-colors hover:bg-[#006c49]/10 active:scale-[0.99]"
                >
                  <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
                    <CheckCircle2 className="h-5 w-5 text-[#006c49] flex-shrink-0" />
                    <span className={`text-sm font-bold text-[#1b1c1b] truncate ${isEmbed ? '' : 'max-xl:shrink-0 max-xl:max-w-[65%]'}`}>{firstName} {lastName}</span>
                    {email && <span className="text-xs text-[#006c49] truncate hidden sm:inline">{email}</span>}
                  </div>
                  <span className="text-xs text-[#006c49] font-bold flex-shrink-0 ml-2 sm:uppercase sm:tracking-wider">{t.modify}</span>
                </button>
              )}

              {!infoCollapsed && (
                <div className={`${isHorizontal ? 'space-y-4 mb-4' : 'space-y-6 mb-6 sm:space-y-8 sm:mb-8'}`}>
                  {/* Step 1 header */}
                  <div className="flex items-center gap-3">
                    <div className={`${isHorizontal ? 'w-8 h-8 text-xs' : 'w-8 h-8 text-xs sm:w-10 sm:h-10 sm:text-sm'} rounded-full bg-[#1b1c1b] flex items-center justify-center text-white font-bold flex-shrink-0`}>1</div>
                    <h2 className={`${isHorizontal ? 'text-lg' : 'text-lg sm:text-2xl'} font-bold text-[#1b1c1b]`} style={{ fontFamily: 'Manrope, sans-serif' }}>{t.step1_title}</h2>
                  </div>

                  {/* Prénom / Nom côte à côte */}
                  <div className={`flex gap-4 ${isHorizontal ? 'mb-2' : 'mb-0'}`}>
                    <div className="flex-1 space-y-2">
                      <label className="text-[10px] font-bold uppercase tracking-widest text-[#444748]/60 ml-1">{t.label_firstname} *</label>
                      <input type="text" value={firstName} onChange={(e) => setFirstName(e.target.value)} placeholder={t.placeholder_firstname} className={inputCls} style={inputStyle} />
                    </div>
                    <div className="flex-1 space-y-2">
                      <label className="text-[10px] font-bold uppercase tracking-widest text-[#444748]/60 ml-1">{t.label_lastname}</label>
                      <input type="text" value={lastName} onChange={(e) => setLastName(e.target.value)} placeholder={t.placeholder_lastname} className={inputCls} style={inputStyle} />
                    </div>
                  </div>

                  {/* Email */}
                  <div className={`space-y-2 ${isHorizontal ? 'mb-2' : ''}`}>
                    <label className="text-[10px] font-bold uppercase tracking-widest text-[#444748]/60 ml-1">{t.label_email} {campaign?.email_required ? '*' : ''}</label>
                    <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="jean@example.com" className={`${inputCls} ${email.trim() && !isValidEmail(email.trim()) ? 'border-red-400 focus:border-red-400' : ''}`} style={inputStyle} />
                    {email.trim() && !isValidEmail(email.trim()) && (
                      <p className="text-xs text-red-500 mt-1">{t.email_invalid}</p>
                    )}
                  </div>

                  {/* Téléphone */}
                  <div className="space-y-2">
                    <label className="text-[10px] font-bold uppercase tracking-widest text-[#444748]/60 ml-1">{t.label_phone} {campaign?.phone_required ? '*' : ''}</label>
                    <div className="relative flex gap-0 z-20" ref={countryPickerRef}>
                      <button
                        type="button"
                        onClick={() => { setShowCountryPicker(!showCountryPicker); setCountrySearch('') }}
                        className="flex items-center gap-1.5 border-b-2 border-[#c4c7c7]/30 py-3 pr-3 hover:border-[#006c49] transition-colors flex-shrink-0"
                      >
                        <span className="text-base">{flagForCode(countryCode)}</span>
                        <span className="text-sm text-[#1b1c1b] font-medium">{countryCode}</span>
                        <ChevronDown className="h-3 w-3 text-[#444748]/40" />
                      </button>
                      {showCountryPicker && (
                        <div className="absolute top-full left-0 z-50 mt-1 w-64 max-h-60 overflow-y-auto rounded-2xl border border-[#c4c7c7]/10 bg-white shadow-xl">
                          <div className="sticky top-0 bg-white border-b border-[#c4c7c7]/10 p-3">
                            <input
                              type="text"
                              value={countrySearch}
                              onChange={(e) => setCountrySearch(e.target.value)}
                              placeholder={t.search_country}
                              className="w-full rounded-full border border-[#c4c7c7]/20 bg-[#f5f3f2] px-3.5 py-2 text-sm text-[#1b1c1b] placeholder:text-[#444748]/40 focus:outline-none focus:ring-1 focus:ring-[#006c49]"
                              autoFocus
                            />
                          </div>
                          {filterCountries(countrySearch).map((c, i) => (
                            <button
                              key={`${c.code}-${c.name}-${i}`}
                              type="button"
                              onClick={() => { setCountryCode(c.code); setPhone(''); setShowCountryPicker(false); setCountrySearch('') }}
                              className={`w-full flex items-center gap-2.5 px-4 py-2.5 text-sm text-left hover:bg-[#f5f3f2] transition-colors ${countryCode === c.code ? 'bg-[#006c49]/5 text-[#006c49]' : 'text-[#1b1c1b]'}`}
                            >
                              <span className="text-base">{c.flag}</span>
                              <span className="flex-1 truncate">{c.name}</span>
                              <span className="text-xs text-[#444748]/40 font-medium">{c.code}</span>
                            </button>
                          ))}
                        </div>
                      )}
                      <input
                        type="tel"
                        value={phone}
                        onChange={(e) => setPhone(formatPhoneByCountry(e.target.value, countryCode))}
                        placeholder={phonePlaceholder(countryCode)}
                        className="flex-1 bg-transparent border-b-2 border-[#c4c7c7]/30 py-3 pl-3 text-sm text-[#1b1c1b] placeholder:text-[#444748]/40 focus:border-[#006c49] focus:ring-0 transition-colors outline-none font-medium"
                        style={hasCustomStyle ? { color: textColor, borderColor: `${primaryColor}33` } : {}}
                      />
                    </div>
                  </div>

                  {(campaign?.custom_fields || []).map((field, idx) => (
                    <div key={idx} className="space-y-2">
                      <label className="text-[10px] font-bold uppercase tracking-widest text-[#444748]/60 ml-1">{field.label} {field.required ? '*' : ''}</label>
                      {field.type === 'select' ? (
                        <select value={customData[field.label] || ''} onChange={(e) => setCustomData({ ...customData, [field.label]: e.target.value })} className="w-full bg-transparent border-b-2 border-[#c4c7c7]/30 py-3 text-sm text-[#1b1c1b] focus:border-[#006c49] focus:ring-0 transition-colors outline-none font-medium appearance-none cursor-pointer" style={inputStyle}>
                          <option value="">{t.select_placeholder}</option>
                          {(field.options || []).map(opt => <option key={opt} value={opt}>{opt}</option>)}
                        </select>
                      ) : (
                        <input type={field.type} value={customData[field.label] || ''} onChange={(e) => setCustomData({ ...customData, [field.label]: e.target.value })} placeholder={field.label} className={inputCls} style={inputStyle} />
                      )}
                    </div>
                  ))}

                  {/* Continue button → advance to questionnaire or booking */}
                  {(!isInscriptionMode || hasQuestionnaire) && !isHorizontal && (
                    <button
                      onClick={() => setCurrentStep(hasQuestionnaire ? 2 : (bookingStep as 2 | 3))}
                      disabled={!isInfoComplete || submitting}
                      className="w-full flex items-center justify-center gap-3 rounded-full bg-[#1b1c1b] py-4 sm:py-5 text-base font-extrabold text-white hover:scale-[1.02] active:scale-95 disabled:opacity-30 disabled:cursor-not-allowed transition-all shadow-xl"
                      style={{ ...btnStyle, fontFamily: 'Manrope, sans-serif' }}
                    >
                      {submitting ? <Loader2 className="h-5 w-5 animate-spin" /> : (
                        <>
                          <span>{t.continue_btn}</span>
                          <ArrowRight className="h-5 w-5" />
                        </>
                      )}
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* QUESTIONNAIRE STEP */}
            {hasQuestionnaire && (
              <div className={`transition-all duration-[600ms] ease-in-out overflow-hidden ${currentStep === 2 ? 'max-h-[4000px] opacity-100' : currentStep > 2 ? 'max-h-16' : 'max-h-0'}`}>
                {currentStep > 2 && (
                  <button
                    onClick={() => setCurrentStep(2)}
                    className="w-full flex items-center justify-between rounded-full border border-[#006c49]/20 bg-[#006c49]/5 px-4 sm:px-5 py-3 mb-4 sm:mb-6 text-left transition-colors hover:bg-[#006c49]/10 active:scale-[0.99]"
                  >
                    <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
                      <CheckCircle2 className="h-5 w-5 text-[#006c49] flex-shrink-0" />
                      <span className="text-sm font-bold text-[#1b1c1b] truncate">{t.questionnaire_complete || 'Questionnaire complété'}</span>
                    </div>
                    <span className="text-xs text-[#006c49] font-bold flex-shrink-0 ml-2 sm:uppercase sm:tracking-wider">{t.modify}</span>
                  </button>
                )}
                {currentStep === 2 && (
                  <div className="space-y-5 sm:space-y-6 mb-6">
                    {/* Step header */}
                    <div className="flex items-center gap-3">
                      <div className={`${isHorizontal ? 'w-8 h-8 text-xs' : 'w-8 h-8 text-xs sm:w-10 sm:h-10 sm:text-sm'} rounded-full bg-[#1b1c1b] flex items-center justify-center text-white font-bold flex-shrink-0`}>2</div>
                      <h2 className={`${isHorizontal ? 'text-lg' : 'text-lg sm:text-2xl'} font-bold text-[#1b1c1b]`} style={{ fontFamily: 'Manrope, sans-serif' }}>{t.questionnaire_title || 'Quelques questions'}</h2>
                    </div>

                    {/* Questions */}
                    {captureQuestions.filter(q => visibleQuestionIds.has(q.id)).map((q) => (
                      <div key={q.id} className="space-y-2">
                        {/* Sur téléphone/iPad portrait : question lisible (pas de petites capitales sur 3 lignes) */}
                        <label className={rx.qLabel}>
                          {q.question_text} {q.is_required ? '*' : ''}
                        </label>

                        {q.question_type === 'text' && (
                          <input
                            type="text"
                            value={answers[q.id] || ''}
                            onChange={(e) => setAnswers(prev => ({ ...prev, [q.id]: e.target.value }))}
                            placeholder="Votre réponse..."
                            className={inputCls}
                            style={inputStyle}
                          />
                        )}

                        {q.question_type === 'number' && (
                          <input
                            type="number"
                            value={answers[q.id] ?? ''}
                            onChange={(e) => setAnswers(prev => ({ ...prev, [q.id]: e.target.value }))}
                            placeholder="0"
                            className={inputCls}
                            style={inputStyle}
                          />
                        )}

                        {q.question_type === 'select' && (
                          <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap">
                            {(q.options || []).map((opt, i) => (
                              <button
                                key={i}
                                type="button"
                                onClick={() => setAnswers(prev => ({ ...prev, [q.id]: opt }))}
                                className={`w-full sm:w-auto text-left sm:text-center px-4 py-3 sm:py-2.5 rounded-full text-sm font-bold transition-all active:scale-[0.98] ${answers[q.id] === opt ? 'bg-[#1b1c1b] text-white sm:scale-[1.02]' : 'bg-[#f5f3f2] text-[#444748] hover:bg-[#eae8e7]'}`}
                                style={answers[q.id] === opt ? btnStyle : undefined}
                              >
                                {opt}
                              </button>
                            ))}
                          </div>
                        )}

                        {q.question_type === 'multiple_choice' && (
                          <div className="flex flex-wrap gap-2">
                            {(q.options || []).map((opt, i) => {
                              const selected = Array.isArray(answers[q.id]) ? answers[q.id] : []
                              const isSelected = selected.includes(opt)
                              return (
                                <button
                                  key={i}
                                  type="button"
                                  onClick={() => {
                                    const newSel = isSelected ? selected.filter((s: string) => s !== opt) : [...selected, opt]
                                    setAnswers(prev => ({ ...prev, [q.id]: newSel }))
                                  }}
                                  className={`px-4 py-2.5 rounded-full text-sm font-bold transition-all active:scale-[0.98] ${isSelected ? 'bg-[#1b1c1b] text-white scale-[1.02]' : 'bg-[#f5f3f2] text-[#444748] hover:bg-[#eae8e7]'}`}
                                  style={isSelected ? btnStyle : undefined}
                                >
                                  {opt}
                                </button>
                              )
                            })}
                          </div>
                        )}
                      </div>
                    ))}

                    {/* Continue / Skip buttons */}
                    {!isInscriptionMode && (
                      <div className="space-y-3">
                        <button
                          onClick={() => setCurrentStep(bookingStep as 2 | 3)}
                          disabled={(questionnaire?.required && !isQuestionnaireComplete) || submitting}
                          className="w-full flex items-center justify-center gap-3 rounded-full bg-[#1b1c1b] py-4 sm:py-5 text-base font-extrabold text-white hover:scale-[1.02] active:scale-95 disabled:opacity-30 disabled:cursor-not-allowed transition-all shadow-xl"
                          style={{ ...btnStyle, fontFamily: 'Manrope, sans-serif' }}
                        >
                          {submitting ? <Loader2 className="h-5 w-5 animate-spin" /> : (
                            <>
                              <span>{t.continue_btn}</span>
                              <ArrowRight className="h-5 w-5" />
                            </>
                          )}
                        </button>
                        {!questionnaire?.required && (
                          <button
                            onClick={() => setCurrentStep(bookingStep as 2 | 3)}
                            disabled={submitting}
                            className="w-full text-center text-xs text-[#006c49] font-bold py-2 hover:underline"
                          >
                            {t.questionnaire_skip || 'Passer et choisir un créneau'}
                          </button>
                        )}
                      </div>
                    )}

                    {/* Inscription mode: submit after questionnaire */}
                    {isInscriptionMode && (
                      <div className="space-y-3">
                        <button
                          onClick={handleSubmit}
                          disabled={(!isQuestionnaireComplete && questionnaire?.required) || submitting}
                          className="w-full flex items-center justify-center gap-3 rounded-full bg-[#1b1c1b] py-4 sm:py-5 text-base font-extrabold text-white hover:scale-[1.02] active:scale-95 disabled:opacity-30 disabled:cursor-not-allowed transition-all shadow-xl"
                          style={{ ...btnStyle, fontFamily: 'Manrope, sans-serif' }}
                        >
                          {submitting ? <Loader2 className="h-5 w-5 animate-spin" /> : <><span>{t.inscribe_btn}</span><ArrowRight className="h-5 w-5" /></>}
                        </button>
                        {!questionnaire?.required && (
                          <button
                            onClick={handleSubmit}
                            disabled={submitting}
                            className="w-full text-center text-xs text-[#006c49] font-bold py-2 hover:underline"
                          >
                            {t.questionnaire_skip || "Passer et s'inscrire"}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* INSCRIPTION MODE - Submit button (only when no questionnaire) */}
            {isInscriptionMode && !hasQuestionnaire && (
              <div className="pt-8 border-t border-[#c4c7c7]/10">
                <button
                  onClick={handleSubmit}
                  disabled={!isInfoComplete || submitting}
                  className="w-full flex items-center justify-center gap-3 rounded-full bg-[#1b1c1b] py-4 sm:py-5 text-base font-extrabold text-white hover:scale-[1.02] active:scale-95 disabled:opacity-30 disabled:cursor-not-allowed transition-all shadow-xl"
                  style={{ ...btnStyle, fontFamily: 'Manrope, sans-serif' }}
                >
                  {submitting ? <Loader2 className="h-5 w-5 animate-spin" /> : <><span>{t.inscribe_btn}</span><ArrowRight className="h-5 w-5" /></>}
                </button>
                <p className="text-center text-[10px] text-[#444748]/40 mt-6 font-medium leading-relaxed">
                  {t.consent_text}
                </p>
              </div>
            )}

            {/* Powered by CloseOS - in left column */}
            {isEmbed && (
              <div className="mt-auto pt-6">
                <p className="text-[10px] tracking-widest uppercase text-[#444748]/40 font-bold">
                  {t.powered_by} <span className="text-[#444748]/60">CloseOS</span>
                </p>
              </div>
            )}

            </div>{/* End left column */}

            {/* CALENDAR SECTION - RDV mode only */}
            {!isInscriptionMode && <div className={`relative ${isHorizontal ? 'flex-1 min-w-0' : 'mt-4'}`}>
              {/* Overlay — lock until booking step is reached */}
              {currentStep < bookingStep && (
                <div className="absolute inset-0 z-10 bg-white/60 backdrop-blur-[2px] rounded-2xl flex items-center justify-center cursor-not-allowed">
                  <div className="mx-4 bg-white px-4 py-3.5 sm:p-5 rounded-2xl shadow-xl flex items-center gap-3 border border-[#c4c7c7]/10">
                    <Lock className="h-5 w-5 shrink-0 text-[#006c49]" />
                    <p className="text-[13px] leading-snug sm:text-sm font-bold text-[#444748]">{t.fill_info}</p>
                  </div>
                </div>
              )}

              <div className={`transition-opacity duration-300 ${currentStep >= bookingStep ? 'opacity-100' : 'opacity-30 grayscale pointer-events-none'}`}>
                {/* Booking step header */}
                <div className={`flex items-center gap-3 ${isHorizontal ? 'mb-4' : 'mb-6'}`}>
                  <div className={`${isHorizontal ? 'w-8 h-8 text-xs' : 'w-8 h-8 text-xs sm:w-10 sm:h-10 sm:text-sm'} rounded-full flex items-center justify-center font-bold flex-shrink-0 ${currentStep >= bookingStep ? 'bg-[#1b1c1b] text-white' : 'border-2 border-[#c4c7c7] text-[#c4c7c7]'}`}>{bookingStep}</div>
                  <h2 className={`${isHorizontal ? 'text-lg' : 'text-lg sm:text-2xl'} font-bold ${currentStep >= bookingStep ? 'text-[#1b1c1b]' : 'text-[#1b1c1b]/40'}`} style={{ fontFamily: 'Manrope, sans-serif' }}>{t.step2_title}</h2>
                </div>

                {/* Compact horizontal layout: calendar swaps with time slots */}
                {isHorizontal ? (
                  <div>
                    {/* Calendar - collapses smoothly when date is selected */}
                    <div className={`transition-all duration-500 ease-in-out overflow-hidden ${selectedDate ? 'max-h-0 opacity-0' : 'max-h-[500px] opacity-100'}`}>
                      <div>
                        <div className="flex items-center justify-between mb-3 px-1">
                          <span className="text-lg font-bold text-[#1b1c1b]">{t.months[calMonth]} {calYear}</span>
                          <div className="flex gap-1">
                            <button onClick={prevMonth} className="p-2 hover:bg-[#f5f3f2] rounded-full transition-colors">
                              <ChevronLeft className="h-5 w-5 text-[#1b1c1b]" />
                            </button>
                            <button onClick={nextMonth} className="p-2 hover:bg-[#f5f3f2] rounded-full transition-colors">
                              <ChevronRight className="h-5 w-5 text-[#1b1c1b]" />
                            </button>
                          </div>
                        </div>
                        <div className="grid grid-cols-7 gap-1 text-center mb-2">
                          {t.days.map((d, i) => (
                            <div key={i} className="py-1 text-[10px] font-bold text-[#444748]/40 uppercase tracking-widest">{d}</div>
                          ))}
                        </div>
                        <div className="grid grid-cols-7 gap-1">
                          {calendarDays.map((day, i) => {
                            if (!day) return <div key={`empty-${i}`} />
                            const past = isDatePast(day)
                            const weekend = freeMode ? isWeekend(day) : false
                            const dayStr = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
                            const noAvailability = !freeMode && availableDates && !availableDates.has(dayStr)
                            const disabled = past || weekend || noAvailability || !isInfoComplete
                            const selected = selectedDate && isSameDay(day, selectedDate)
                            const isToday = isSameDay(day, today)
                            return (
                              <button
                                key={i}
                                disabled={disabled}
                                onClick={() => { setSelectedDate(day); setSelectedTime(null) }}
                                className={`aspect-square flex items-center justify-center rounded-full text-sm font-medium transition-all ${
                                  selected ? 'bg-[#006c49] text-white shadow-lg shadow-[#006c49]/20'
                                    : isToday && !disabled ? 'bg-[#006c49]/10 text-[#006c49] hover:bg-[#006c49]/20'
                                    : disabled ? 'text-[#c4c7c7] cursor-not-allowed'
                                    : 'text-[#1b1c1b] hover:bg-[#eae8e7]'
                                }`}
                              >
                                {day.getDate()}
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    </div>

                    {/* Time slots - appears smoothly when date is selected */}
                    <div className={`transition-all duration-500 ease-in-out overflow-hidden ${selectedDate ? 'max-h-[500px] opacity-100' : 'max-h-0 opacity-0'}`}>
                      {selectedDate && (
                        <div>
                          {/* Back button with selected date */}
                          <button
                            onClick={() => { setSelectedDate(null); setSelectedTime(null) }}
                            className={`flex max-w-full items-center ${rx.hDateBtn} mb-5 px-4 py-2.5 rounded-full bg-[#006c49]/8 hover:bg-[#006c49]/15 transition-colors group`}
                          >
                            <ChevronLeft className="h-4 w-4 shrink-0 text-[#006c49] group-hover:-translate-x-0.5 transition-transform" />
                            <Calendar className="h-4 w-4 shrink-0 text-[#006c49]" />
                            <span className={`min-w-0 ${rx.hDate} text-sm font-bold text-[#006c49]`}>
                              {selectedDate.toLocaleDateString(t.date_locale, { weekday: 'long', day: 'numeric', month: 'long' })}
                            </span>
                            {/* Colonne étroite (mobile / iPad) : le chevron suffit, le libellé « Changer de date » revient au bureau */}
                            <span className={`${rx.hChange} text-xs text-[#006c49]/60 font-medium`}>— {t.change_date}</span>
                          </button>

                          {/* Time slots in wide grid */}
                          <div>
                            <h3 className="text-[10px] font-bold uppercase tracking-widest text-[#444748]/60 mb-3">{t.available_slots}</h3>
                            <div className={`grid ${rx.hSlotsGrid} gap-2`}>
                              {(freeMode ? TIME_SLOTS : (availableTimesForDate || []).map(s => s.time)).map(slot => (
                                <button
                                  key={slot}
                                  onClick={() => setSelectedTime(slot)}
                                  className={`py-2.5 px-3 rounded-full text-sm font-bold transition-all flex items-center justify-center gap-1.5 ${
                                    selectedTime === slot
                                      ? 'bg-[#1b1c1b] text-white shadow-lg'
                                      : 'border border-[#c4c7c7]/30 text-[#1b1c1b] hover:border-[#006c49]'
                                  }`}
                                >
                                  <span>{slot}</span>
                                  {selectedTime === slot && <CheckCircle2 className="h-3.5 w-3.5" />}
                                </button>
                              ))}
                            </div>
                            {!freeMode && availableTimesForDate && availableTimesForDate.length === 0 && (
                              <p className="text-xs text-[#444748]/40 mt-2">{t.no_slots}</p>
                            )}
                            <p className="mt-3 flex items-center gap-1.5 text-[11px] text-[#444748]/50">
                              <Globe className="h-3 w-3 shrink-0" />
                              {t.timezone_note(getTimezoneLabel(prospectTimezone))}
                            </p>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  /* Vertical layout: standard side-by-side grid */
                  <div className={rx.calGrid}>
                    {/* Calendar */}
                    <div>
                      <div className="flex items-center justify-between mb-2 sm:mb-4 px-1">
                        <span className="text-base sm:text-lg font-bold text-[#1b1c1b]">{t.months[calMonth]} {calYear}</span>
                        <div className="flex gap-1">
                          <button onClick={prevMonth} className="p-2 hover:bg-[#f5f3f2] rounded-full transition-colors">
                            <ChevronLeft className="h-5 w-5 text-[#1b1c1b]" />
                          </button>
                          <button onClick={nextMonth} className="p-2 hover:bg-[#f5f3f2] rounded-full transition-colors">
                            <ChevronRight className="h-5 w-5 text-[#1b1c1b]" />
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-7 gap-1 text-center mb-2">
                        {t.days.map((d, i) => (
                          <div key={i} className="py-1 text-[10px] font-bold text-[#444748]/40 uppercase tracking-widest">{d}</div>
                        ))}
                      </div>
                      <div className="grid grid-cols-7 gap-1">
                        {calendarDays.map((day, i) => {
                          if (!day) return <div key={`empty-${i}`} />
                          const past = isDatePast(day)
                          const weekend = freeMode ? isWeekend(day) : false
                          const dayStr = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
                          const noAvailability = !freeMode && availableDates && !availableDates.has(dayStr)
                          const disabled = past || weekend || noAvailability || !isInfoComplete
                          const selected = selectedDate && isSameDay(day, selectedDate)
                          const isToday = isSameDay(day, today)
                          return (
                            <button
                              key={i}
                              disabled={disabled}
                              onClick={() => { setSelectedDate(day); setSelectedTime(null) }}
                              className={`${rx.dayBtn} rounded-full text-sm font-medium transition-all ${
                                selected ? 'bg-[#006c49] text-white shadow-lg shadow-[#006c49]/20'
                                  : isToday && !disabled ? 'bg-[#006c49]/10 text-[#006c49] hover:bg-[#006c49]/20'
                                  : disabled ? 'text-[#c4c7c7] cursor-not-allowed'
                                  : 'text-[#1b1c1b] hover:bg-[#eae8e7]'
                              }`}
                            >
                              {day.getDate()}
                            </button>
                          )
                        })}
                      </div>
                    </div>

                    {/* Time slots */}
                    <div>
                      <h3 className={`text-[10px] font-bold uppercase tracking-widest text-[#444748]/60 ${rx.slotsTitle}`}>{t.available_slots}</h3>
                      {selectedDate ? (
                        <div className={rx.slotsWrap}>
                          <div className={`grid ${rx.slotsGrid} gap-2`}>
                            {(freeMode ? TIME_SLOTS : (availableTimesForDate || []).map(s => s.time)).map(slot => (
                              <button
                                key={slot}
                                onClick={() => setSelectedTime(slot)}
                                className={`py-3 ${rx.slotBtn} rounded-full text-sm font-bold transition-all flex items-center justify-center active:scale-[0.97] ${
                                  selectedTime === slot
                                    ? 'bg-[#1b1c1b] text-white shadow-lg'
                                    : 'border border-[#c4c7c7]/30 text-[#1b1c1b] hover:border-[#006c49]'
                                }`}
                              >
                                <span>{slot}</span>
                                {selectedTime === slot && <CheckCircle2 className="h-4 w-4" />}
                              </button>
                            ))}
                          </div>
                          {!freeMode && availableTimesForDate && availableTimesForDate.length === 0 && (
                            <p className="text-xs text-[#444748]/40 mt-2">{t.no_slots}</p>
                          )}
                          <p className="mt-3 flex items-center gap-1.5 text-[11px] text-[#444748]/50">
                            <Globe className="h-3 w-3 shrink-0" />
                            {t.timezone_note(getTimezoneLabel(prospectTimezone))}
                          </p>
                        </div>
                      ) : (
                        <p className="text-sm text-[#444748]/40">{t.select_date}</p>
                      )}
                    </div>
                  </div>
                )}

                {slotsLoading && (
                  <div className="flex items-center justify-center py-6">
                    <Loader2 className="h-5 w-5 text-[#006c49] animate-spin" />
                    <span className="text-sm text-[#444748] ml-2">{t.loading_slots}</span>
                  </div>
                )}

                {/* Submit */}
                <div className={`${isHorizontal ? 'pt-4 mt-4' : 'pt-6 mt-6'} border-t border-[#c4c7c7]/10`}>
                  {campaign?.stripe_enabled && campaign.stripe_price && campaign.stripe_price > 0 && (
                    <div className="flex items-center justify-center gap-2 mb-4 py-3 rounded-xl bg-[#006c49]/8">
                      {paymentSessionId ? (
                        <>
                          <CheckCircle2 className="h-5 w-5 text-[#006c49]" />
                          <span className="text-sm font-bold text-[#006c49]">
                            {lang === 'fr' ? 'Paiement effectué' : 'Payment completed'} — {(campaign.stripe_price / 100).toFixed(2).replace('.00', '')}€
                          </span>
                        </>
                      ) : (
                        <>
                          <span className="text-2xl font-extrabold text-[#1b1c1b]" style={{ fontFamily: 'Manrope, sans-serif' }}>
                            {(campaign.stripe_price / 100).toFixed(2).replace('.00', '')}€
                          </span>
                          <span className="text-xs text-[#444748] font-medium">
                            {lang === 'fr' ? 'à payer après confirmation' : 'to pay after confirmation'}
                          </span>
                        </>
                      )}
                    </div>
                  )}
                  <button
                    onClick={handleSubmit}
                    disabled={!isInfoComplete || !selectedDate || !selectedTime || submitting}
                    className={`w-full flex items-center justify-center gap-3 rounded-full bg-[#1b1c1b] ${isHorizontal ? 'py-3.5 text-sm' : 'py-4 sm:py-5 text-base'} font-extrabold text-white hover:scale-[1.02] active:scale-95 disabled:opacity-30 disabled:cursor-not-allowed transition-all shadow-2xl group`}
                    style={{ ...btnStyle, fontFamily: 'Manrope, sans-serif' }}
                  >
                    {submitting ? <Loader2 className="h-5 w-5 animate-spin" /> : <><span>{campaign?.stripe_enabled && campaign.stripe_price && campaign.stripe_price > 0 && !paymentSessionId ? (lang === 'fr' ? `Payer ${(campaign.stripe_price / 100).toFixed(2).replace('.00', '')}€ et confirmer` : `Pay ${(campaign.stripe_price / 100).toFixed(2).replace('.00', '')}€ and confirm`) : t.confirm_rdv}</span><ArrowRight className="h-5 w-5 group-hover:translate-x-1 transition-transform" /></>}
                  </button>

                  <p className={`text-center text-[10px] text-[#444748]/40 ${isHorizontal ? 'mt-3' : 'mt-6'} font-medium leading-relaxed`}>
                    {t.consent_text}
                  </p>
                </div>
              </div>
            </div>}

            </div>{/* End horizontal layout wrapper */}

          </div>
        </div>
      </div>

      {/* Footer */}
      {!isEmbed && (
        <footer className="bg-[#fbf9f8] w-full py-6 sm:py-10 px-4 sm:px-8">
          <div className="flex flex-col md:flex-row justify-between items-center max-w-screen-2xl mx-auto w-full gap-1.5 md:gap-6">
            <div className="font-bold text-[#1b1c1b] text-lg" style={{ fontFamily: 'Manrope, sans-serif' }}>CloseOS</div>
            <div className="text-[10px] tracking-widest uppercase text-[#444748]/40 font-bold">
              {t.powered_by_footer}
            </div>
          </div>
        </footer>
      )}

      {/* Inline Stripe payment overlay */}
      {inlinePayment && campaign && (
        <InlineStripePaymentModal
          amount={campaign.stripe_price || 0}
          currency={campaign.stripe_currency || 'eur'}
          lang={lang}
          paymentIntentId={inlinePayment.payment_intent_id}
          clientSecret={inlinePayment.client_secret}
          confirmEndpoint={`${API_URL}?action=capture-confirm-payment`}
          cancelEndpoint={`${API_URL}?action=capture-cancel-payment`}
          returnUrl={`${window.location.origin}/capture/${slug || ''}?payment_intent_return=true${srcKey ? `&src=${encodeURIComponent(srcKey)}` : ''}`}
          onSuccess={(data: any) => {
            setInlinePayment(null)
            rememberConfirmationAuth(data)
            setSubmitted(true)
            if (window.parent !== window) window.parent.postMessage('closeos-capture-done', '*')
            const rUrl = campaign?.redirect_url
            if (rUrl) setRedirectUrl(rUrl)
          }}
          onCancel={() => {
            setInlinePayment(null)
            setSubmitting(false)
          }}
        />
      )}
    </div>
  )
}
