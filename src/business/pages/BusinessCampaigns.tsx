import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useBusinessAuth } from '../contexts/BusinessAuthContext'
import { useBusinessLang } from '../i18n/BusinessLangContext'
import {
  Plus, Megaphone, Code, Pencil, Trash2, X, Loader2,
  ToggleLeft, ToggleRight, Link, Users, ChevronDown, Video,
  CalendarCheck, UserPlus, Monitor, Layers, MessageSquare, Clock, Copy, Eye,
  Paintbrush, Type, Palette, ArrowRightCircle, Shuffle, UserCheck, UsersRound, ExternalLink,
  ChevronUp, AlertTriangle, ClipboardList, CreditCard, Info, Minus, MessageCircle
} from 'lucide-react'
import { BusinessStripeConnectModal } from '../components/BusinessStripeConnectModal'
import { RichTextEditor } from '../components/RichTextEditor'
import { QuestionConditionalEditor } from '../components/QuestionConditionalEditor'
import { CampaignConfirmationEditor } from '../components/CampaignConfirmationEditor'
import { type ConfirmationPageConfig, defaultConfirmationPage, normalizeConfirmationPage } from '../../lib/confirmationPage'
import type { ConditionalRule } from '../../lib/questionnaireConditions'
import toast from 'react-hot-toast'
import { buildBubbleCode, BUBBLE_TEXT_MAX } from '../lib/captureBubble'
import { type SourceEntry, MAX_SOURCES, normalizeSources, withSourceParam } from '../../lib/campaignSources'

interface CustomField {
  label: string
  type: 'text' | 'email' | 'phone' | 'number' | 'select'
  required: boolean
  options?: string[]
}

interface QuestionConfig {
  id?: string
  client_id: string
  question_text: string
  question_type: 'text' | 'multiple_choice' | 'select' | 'number'
  is_required: boolean
  options: string[]
  expected_answer: any
  eliminatory_answers: any[]
  sort_order: number
  counts_in_scoring: boolean
  conditional?: ConditionalRule | null
}

interface Campaign {
  id: string
  confirmation_page?: ConfirmationPageConfig | null
  name: string
  description: string | null
  source: string
  /** Sources supplémentaires : un lien par source (/capture/:slug?src=<clé>) */
  sources?: SourceEntry[] | null
  utm_source: string | null
  utm_medium: string | null
  utm_campaign: string | null
  custom_fields: CustomField[]
  is_active: boolean
  slug: string
  landing_title: string | null
  landing_subtitle: string | null
  landing_text: string | null
  landing_video_url: string | null
  email_required: boolean
  phone_required: boolean
  redirect_url: string | null
  formula_id: string | null
  capture_type: 'with_rdv' | 'without_rdv'
  popup_delay: number
  booking_duration: number
  booking_title: string | null
  booking_description: string | null
  booking_with: 'closer' | 'setter'
  booking_assign_mode: 'specific' | 'all_role' | 'multiple'
  booking_assigned_members: string[]
  booking_distribution: 'round_robin' | 'random'
  // "Passe par un setter" : only when booking_with === 'closer' — a setter is assigned in addition to the closer
  booking_via_setter: boolean
  setter_assign_mode: 'specific' | 'all_role' | 'multiple'
  setter_assigned_members: string[]
  setter_distribution: 'round_robin' | 'random'
  team_id: string | null
  created_at: string
  business_prospects: { count: number }[]
  // Stripe payment
  stripe_enabled: boolean
  stripe_price: number
  stripe_currency: string
  refund_enabled: boolean
  refund_tiers: { days: number; percent: number }[]
  reschedule_enabled: boolean
  reschedule_paid: boolean
  reschedule_price: number
  reschedule_currency: string
}

interface Formula {
  id: string
  name: string
  price: number
}

interface TeamMember {
  id: string
  first_name: string
  last_name: string
  role: string
  team_id?: string | null
  owner_assignable?: boolean
  owner_assignable_roles?: string[]
}

interface BusinessTeam {
  id: string
  name: string
}

const DEFAULT_SOURCES = ['Insta', 'LinkedIn', 'ADS', 'Organique']

const BOOKING_DURATIONS = [
  { value: 15, label: '15 min' },
  { value: 30, label: '30 min' },
  { value: 45, label: '45 min' },
  { value: 60, label: '1h' },
  { value: 90, label: '1h30' },
  { value: 120, label: '2h' },
]

const API_URL = '/api/business'

export function BusinessCampaigns() {
  const { user, ownerUserId, isSolo } = useBusinessAuth()
  const { t, lang } = useBusinessLang()
  const effectiveUserId = ownerUserId || user?.id
  const [campaigns, setCampaigns] = useState<Campaign[]>([])
  const [loading, setLoading] = useState(true)
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [editingCampaign, setEditingCampaign] = useState<Campaign | null>(null)
  const [saving, setSaving] = useState(false)
  const [modalTab, setModalTab] = useState<'general' | 'landing' | 'fields' | 'questionnaire' | 'booking' | 'payment' | 'confirmation'>('general')

  // Team members for booking assignment
  const [teamMembers, setTeamMembers] = useState<TeamMember[]>([])
  const [teams, setTeams] = useState<BusinessTeam[]>([])

  // Formulas for dropdown
  const [formulas, setFormulas] = useState<Formula[]>([])

  // Team assignment
  const [formTeamId, setFormTeamId] = useState<string | null>(null)

  // Custom sources
  const [customSources, setCustomSources] = useState<{ id: string; name: string }[]>([])
  const [isNewSourceModalOpen, setIsNewSourceModalOpen] = useState(false)
  const [newSourceName, setNewSourceName] = useState('')
  const [savingSource, setSavingSource] = useState(false)

  // Form state - General
  const [formName, setFormName] = useState('')
  const [formFormulaId, setFormFormulaId] = useState<string | null>(null)
  const [formDescription, setFormDescription] = useState('')
  const [formSource, setFormSource] = useState('Insta')
  // Sources supplémentaires de la campagne (la source principale = formSource, lien sans paramètre)
  const [formExtraSources, setFormExtraSources] = useState<SourceEntry[]>([])
  const [newExtraSource, setNewExtraSource] = useState('')
  const [formUtmSource, setFormUtmSource] = useState('')
  const [formUtmMedium, setFormUtmMedium] = useState('')
  const [formUtmCampaign, setFormUtmCampaign] = useState('')

  // Form state - Landing page
  const [formRedirectUrl, setFormRedirectUrl] = useState('')
  const [formLandingTitle, setFormLandingTitle] = useState('')
  const [formLandingSubtitle, setFormLandingSubtitle] = useState('')
  const [formLandingText, setFormLandingText] = useState('')
  const [formLandingVideoUrl, setFormLandingVideoUrl] = useState('')

  // Page de confirmation personnalisée
  const [formConfirmationPage, setFormConfirmationPage] = useState<ConfirmationPageConfig>(defaultConfirmationPage)

  // Form state - Fields config
  const [formEmailRequired, setFormEmailRequired] = useState(true)
  const [formPhoneRequired, setFormPhoneRequired] = useState(false)
  const [formCustomFields, setFormCustomFields] = useState<CustomField[]>([])

  // Capture type & popup
  const [formCaptureType, setFormCaptureType] = useState<'with_rdv' | 'without_rdv'>('with_rdv')
  const [formPopupDelay, setFormPopupDelay] = useState(0)

  // Booking config (only for with_rdv)
  const [formBookingDuration, setFormBookingDuration] = useState(30)
  const [formBookingTitle, setFormBookingTitle] = useState('')
  const [formBookingDescription, setFormBookingDescription] = useState('')
  const [formBookingWith, setFormBookingWith] = useState<'closer' | 'setter'>('closer')
  const [formBookingAssignMode, setFormBookingAssignMode] = useState<'specific' | 'all_role' | 'multiple'>('all_role')
  const [formBookingAssignedMembers, setFormBookingAssignedMembers] = useState<string[]>([])
  const [formBookingDistribution, setFormBookingDistribution] = useState<'round_robin' | 'random'>('round_robin')
  // "Passe par un setter" (only when booking_with === 'closer'): assign a setter in addition to the closer
  const [formBookingViaSetter, setFormBookingViaSetter] = useState(false)
  const [formSetterAssignMode, setFormSetterAssignMode] = useState<'specific' | 'all_role' | 'multiple'>('all_role')
  const [formSetterAssignedMembers, setFormSetterAssignedMembers] = useState<string[]>([])
  const [formSetterDistribution, setFormSetterDistribution] = useState<'round_robin' | 'random'>('round_robin')

  // Questionnaire config
  const [formQuestionnaireEnabled, setFormQuestionnaireEnabled] = useState(false)
  const [formQuestionnaireRequired, setFormQuestionnaireRequired] = useState(false)
  const [formQuestionnaireQualifying, setFormQuestionnaireQualifying] = useState(true)
  const [formMaxEliminatory, setFormMaxEliminatory] = useState(0)
  const [formQuestions, setFormQuestions] = useState<QuestionConfig[]>([])
  const [questionnaireId, setQuestionnaireId] = useState<string | null>(null)

  // Stripe payment config
  const [formStripeEnabled, setFormStripeEnabled] = useState(false)
  const [formStripePrice, setFormStripePrice] = useState(0)
  const [formStripeCurrency, setFormStripeCurrency] = useState('eur')
  const [formRefundEnabled, setFormRefundEnabled] = useState(false)
  const [formRefundTiers, setFormRefundTiers] = useState<{ days: number; percent: number }[]>([])
  const [formRescheduleEnabled, setFormRescheduleEnabled] = useState(false)
  const [formReschedulePaid, setFormReschedulePaid] = useState(false)
  const [formReschedulePrice, setFormReschedulePrice] = useState(0)
  const [formRescheduleCurrency, setFormRescheduleCurrency] = useState('eur')
  const [showStripeConnectModal, setShowStripeConnectModal] = useState(false)
  const [stripeConnected, setStripeConnected] = useState(false)
  const [stripeCheckLoading, setStripeCheckLoading] = useState(false)

  const fetchCampaigns = useCallback(async () => {
    if (!effectiveUserId) { setLoading(false); return }
    try {
      const res = await fetch(`${API_URL}?action=campaigns-list&user_id=${effectiveUserId}`)
      const data = await res.json()
      if (data.campaigns) setCampaigns(data.campaigns)
    } catch (err) {
      console.error('Error fetching campaigns:', err)
    } finally {
      setLoading(false)
    }
  }, [effectiveUserId])

  const fetchFormulas = useCallback(async () => {
    if (!effectiveUserId) return
    try {
      const res = await fetch(`${API_URL}?action=formulas-list&user_id=${effectiveUserId}`)
      const data = await res.json()
      if (data.formulas) setFormulas(data.formulas)
    } catch (err) {
      console.error('Error fetching formulas:', err)
    }
  }, [effectiveUserId])

  const fetchCustomSources = useCallback(async () => {
    if (!effectiveUserId) return
    try {
      const res = await fetch(`${API_URL}?action=sources-list&user_id=${effectiveUserId}`)
      const data = await res.json()
      if (data.sources) setCustomSources(data.sources)
    } catch (err) {
      console.error('Error fetching custom sources:', err)
    }
  }, [effectiveUserId])

  const allSources = useMemo(() => [...DEFAULT_SOURCES, ...customSources.map(s => s.name)], [customSources])

  const handleCreateSource = async () => {
    if (!newSourceName.trim() || !effectiveUserId) return
    setSavingSource(true)
    try {
      const res = await fetch(`${API_URL}?action=sources-create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: effectiveUserId, name: newSourceName.trim() }),
      })
      const data = await res.json()
      if (res.ok && data.source) {
        setCustomSources(prev => [...prev, data.source])
        setFormSource(data.source.name)
        setNewSourceName('')
        setIsNewSourceModalOpen(false)
        toast.success(t.campaigns_source_created)
      } else {
        toast.error(data.error || t.campaigns_creation_error)
      }
    } catch {
      toast.error(t.campaigns_network_error)
    } finally {
      setSavingSource(false)
    }
  }

  const fetchTeamMembers = useCallback(async () => {
    if (!effectiveUserId) return
    const { supabase } = await import('../../lib/supabase')
    const [tmRes, ownerRes, teamsRes] = await Promise.all([
      supabase.from('business_team_members').select('id, first_name, last_name, role, team_id, owner_assignable, owner_assignable_roles').eq('business_owner_id', effectiveUserId),
      supabase.from('business_users').select('id, full_name, owner_assignable, owner_assignable_roles').eq('id', effectiveUserId).single(),
      supabase.from('business_teams').select('id, name').eq('business_owner_id', effectiveUserId).order('position'),
    ])
    const members: TeamMember[] = (tmRes.data || []).map((m: any) => ({ id: m.id, first_name: m.first_name, last_name: m.last_name, role: m.role, team_id: m.team_id, owner_assignable: m.owner_assignable, owner_assignable_roles: m.owner_assignable_roles }))
    if (ownerRes.data && ownerRes.data.owner_assignable) {
      members.unshift({
        id: ownerRes.data.id,
        first_name: (ownerRes.data.full_name || 'Owner').split(' ')[0],
        last_name: (ownerRes.data.full_name || '').split(' ').slice(1).join(' '),
        role: 'Owner',
        team_id: null,
        owner_assignable_roles: ownerRes.data.owner_assignable_roles || [],
      })
    }
    setTeamMembers(members)
    setTeams(teamsRes.data || [])
  }, [effectiveUserId])

  // Check Stripe connection status
  const checkStripeConnection = useCallback(async () => {
    if (!effectiveUserId) return
    setStripeCheckLoading(true)
    try {
      const { supabase } = await import('../../lib/supabase')
      const { data } = await supabase.from('profiles').select('stripe_connected').eq('id', effectiveUserId).maybeSingle()
      setStripeConnected(!!data?.stripe_connected)
    } catch {} finally { setStripeCheckLoading(false) }
  }, [effectiveUserId])

  useEffect(() => { fetchCampaigns(); fetchFormulas(); fetchTeamMembers(); fetchCustomSources(); checkStripeConnection() }, [fetchCampaigns, fetchFormulas, fetchTeamMembers, fetchCustomSources, checkStripeConnection])

  // Handle Stripe Connect return
  const handledStripeReturn = useRef(false)
  useEffect(() => {
    if (handledStripeReturn.current || !effectiveUserId) return
    const params = new URLSearchParams(window.location.search)
    if (params.get('stripe_connected') === 'true') {
      handledStripeReturn.current = true
      window.history.replaceState({}, '', window.location.pathname)
      import('../../lib/supabase').then(({ supabase }) => {
        supabase.from('profiles').update({ stripe_connected: true }).eq('id', effectiveUserId)
          .then(() => {
            setStripeConnected(true)
            toast.success(lang === 'fr' ? 'Compte Stripe connecté avec succès !' : 'Stripe account connected successfully!')
          })
      })
    }
  }, [effectiveUserId])

  const resetForm = () => {
    setFormName(''); setFormDescription(''); setFormSource('Insta'); setFormExtraSources([]); setNewExtraSource('')
    setFormUtmSource(''); setFormUtmMedium(''); setFormUtmCampaign('')
    setFormRedirectUrl('')
    setFormLandingTitle(''); setFormLandingSubtitle(''); setFormLandingText(''); setFormLandingVideoUrl('')
    setFormConfirmationPage(defaultConfirmationPage())
    setFormEmailRequired(true); setFormPhoneRequired(false)
    setFormCustomFields([]); setEditingCampaign(null); setModalTab('general')
    setFormFormulaId(null); setFormCaptureType('with_rdv'); setFormPopupDelay(0)
    setFormBookingDuration(30); setFormBookingTitle(''); setFormBookingDescription('')
    setFormBookingWith('closer'); setFormBookingAssignMode('all_role')
    setFormBookingAssignedMembers([]); setFormBookingDistribution('round_robin')
    setFormBookingViaSetter(false); setFormSetterAssignMode('all_role')
    setFormSetterAssignedMembers([]); setFormSetterDistribution('round_robin')
    setFormTeamId(null)
    setFormQuestionnaireEnabled(false); setFormQuestionnaireRequired(false)
    setFormQuestionnaireQualifying(true); setFormMaxEliminatory(0); setFormQuestions([]); setQuestionnaireId(null)
    setFormStripeEnabled(false); setFormStripePrice(0); setFormStripeCurrency('eur')
    setFormRefundEnabled(false); setFormRefundTiers([])
    setFormRescheduleEnabled(false); setFormReschedulePaid(false); setFormReschedulePrice(0); setFormRescheduleCurrency('eur')
  }

  const openCreate = () => { resetForm(); setIsModalOpen(true) }

  const openEdit = (campaign: Campaign) => {
    setEditingCampaign(campaign)
    setFormName(campaign.name); setFormDescription(campaign.description || '')
    setFormSource(campaign.source || 'Insta')
    setFormExtraSources(normalizeSources(campaign.sources)); setNewExtraSource('')
    setFormUtmSource(campaign.utm_source || ''); setFormUtmMedium(campaign.utm_medium || '')
    setFormUtmCampaign(campaign.utm_campaign || '')
    setFormRedirectUrl(campaign.redirect_url || '')
    setFormLandingTitle(campaign.landing_title || ''); setFormLandingSubtitle(campaign.landing_subtitle || '')
    setFormLandingText(campaign.landing_text || ''); setFormLandingVideoUrl(campaign.landing_video_url || '')
    setFormConfirmationPage(normalizeConfirmationPage(campaign.confirmation_page))
    setFormEmailRequired(campaign.email_required ?? true); setFormPhoneRequired(campaign.phone_required ?? false)
    setFormCustomFields(campaign.custom_fields || [])
    setFormFormulaId(campaign.formula_id || null)
    setFormCaptureType(campaign.capture_type || 'with_rdv')
    setFormPopupDelay(campaign.popup_delay ?? 0)
    setFormBookingDuration(campaign.booking_duration ?? 30)
    setFormBookingTitle(campaign.booking_title || '')
    setFormBookingDescription(campaign.booking_description || '')
    setFormTeamId(campaign.team_id || null)
    setFormBookingWith(campaign.booking_with || 'closer')
    setFormBookingAssignMode(campaign.booking_assign_mode || 'all_role')
    setFormBookingAssignedMembers(campaign.booking_assigned_members || [])
    setFormBookingDistribution(campaign.booking_distribution || 'round_robin')
    setFormBookingViaSetter(campaign.booking_via_setter ?? false)
    setFormSetterAssignMode(campaign.setter_assign_mode || 'all_role')
    setFormSetterAssignedMembers(campaign.setter_assigned_members || [])
    setFormSetterDistribution(campaign.setter_distribution || 'round_robin')
    // Stripe payment fields (prices stored in cents, display in units)
    setFormStripeEnabled(campaign.stripe_enabled ?? false)
    setFormStripePrice((campaign.stripe_price ?? 0) / 100)
    setFormStripeCurrency(campaign.stripe_currency || 'eur')
    setFormRefundEnabled(campaign.refund_enabled ?? false)
    setFormRefundTiers(campaign.refund_tiers || [])
    setFormRescheduleEnabled(campaign.reschedule_enabled ?? false)
    setFormReschedulePaid(campaign.reschedule_paid ?? false)
    setFormReschedulePrice((campaign.reschedule_price ?? 0) / 100)
    setFormRescheduleCurrency(campaign.reschedule_currency || 'eur')
    // Reset questionnaire before loading
    setFormQuestionnaireEnabled(false); setFormQuestionnaireRequired(false)
    setFormQuestionnaireQualifying(true); setFormMaxEliminatory(0); setFormQuestions([]); setQuestionnaireId(null)
    setModalTab('general'); setIsModalOpen(true)
    // Fetch questionnaire data async (non-blocking)
    fetch(`${API_URL}?action=questionnaire-get&campaign_id=${campaign.id}&user_id=${effectiveUserId}`)
      .then(r => r.json())
      .then(qData => {
        if (qData.questionnaire) {
          setQuestionnaireId(qData.questionnaire.id)
          setFormQuestionnaireEnabled(qData.questionnaire.enabled ?? false)
          setFormQuestionnaireRequired(qData.questionnaire.required ?? false)
          setFormQuestionnaireQualifying(qData.questionnaire.qualifying ?? true)
          setFormMaxEliminatory(qData.questionnaire.max_eliminatory ?? 0)
          setFormQuestions((qData.questions || []).map((q: any) => ({
            id: q.id,
            client_id: q.id,
            question_text: q.question_text || '',
            question_type: q.question_type || 'text',
            is_required: q.is_required ?? false,
            options: q.options || [],
            expected_answer: q.expected_answer ?? null,
            eliminatory_answers: q.eliminatory_answers || [],
            sort_order: q.sort_order ?? 0,
            counts_in_scoring: q.counts_in_scoring ?? true,
            conditional: q.conditional ?? null,
          })))
        }
      })
      .catch(() => { /* questionnaire fetch failed, continue with defaults */ })
  }

  // Filter team members by selected team
  const filteredTeamMembers = useMemo(() => {
    if (!formTeamId) return teamMembers
    return teamMembers.filter(m => m.team_id === formTeamId || m.role === 'Owner')
  }, [teamMembers, formTeamId])

  const getPayload = () => ({
    user_id: effectiveUserId, name: formName, description: formDescription, source: formSource,
    sources: formExtraSources,
    utm_source: formUtmSource || null, utm_medium: formUtmMedium || null, utm_campaign: formUtmCampaign || null,
    custom_fields: formCustomFields,
    landing_title: formLandingTitle || null, landing_subtitle: formLandingSubtitle || null,
    landing_text: formLandingText || null, landing_video_url: formLandingVideoUrl || null,
    email_required: formEmailRequired, phone_required: formPhoneRequired,
    formula_id: formFormulaId || null,
    redirect_url: formRedirectUrl || null,
    confirmation_page: formConfirmationPage,
    capture_type: formCaptureType,
    popup_delay: formPopupDelay,
    booking_duration: formBookingDuration,
    booking_title: formBookingTitle || null,
    booking_description: formBookingDescription || null,
    booking_with: isSolo ? 'closer' : (formCaptureType === 'without_rdv' ? 'setter' : formBookingWith),
    booking_assign_mode: isSolo ? 'specific' : formBookingAssignMode,
    booking_assigned_members: isSolo ? (effectiveUserId ? [effectiveUserId] : []) : formBookingAssignedMembers,
    booking_distribution: isSolo ? 'round_robin' : formBookingDistribution,
    // "Passe par un setter" only applies to a real closer RDV on a team account
    booking_via_setter: (!isSolo && formCaptureType === 'with_rdv' && formBookingWith === 'closer') ? formBookingViaSetter : false,
    setter_assign_mode: formSetterAssignMode,
    setter_assigned_members: formSetterAssignedMembers,
    setter_distribution: formSetterDistribution,
    team_id: formTeamId || null,
    stripe_enabled: formStripeEnabled,
    stripe_price: Math.round(formStripePrice * 100),
    stripe_currency: formStripeCurrency,
    refund_enabled: formRefundEnabled,
    refund_tiers: formRefundTiers,
    reschedule_enabled: formRescheduleEnabled,
    reschedule_paid: formReschedulePaid,
    reschedule_price: Math.round(formReschedulePrice * 100),
    reschedule_currency: formRescheduleCurrency,
  })

  const handleSave = async () => {
    if (!formName.trim()) return toast.error(t.campaigns_name_required)
    setSaving(true)
    try {
      const payload = getPayload()
      let campaignId: string | null = null
      if (editingCampaign) {
        const res = await fetch(`${API_URL}?action=campaigns-update`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...payload, id: editingCampaign.id }),
        })
        const data = await res.json()
        if (data.campaign) { campaignId = data.campaign.id; toast.success(t.campaigns_modified) }
        else { toast.error(data.error || t.common_error); setSaving(false); return }
      } else {
        const res = await fetch(`${API_URL}?action=campaigns-create`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
        const data = await res.json()
        if (data.campaign) { campaignId = data.campaign.id; toast.success(t.campaigns_created) }
        else { toast.error(data.error || t.common_error); setSaving(false); return }
      }
      // Save questionnaire if any data exists
      if (campaignId && (formQuestionnaireEnabled || formQuestions.length > 0 || questionnaireId)) {
        try {
          await fetch(`${API_URL}?action=questionnaire-save`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              user_id: effectiveUserId,
              campaign_id: campaignId,
              enabled: formQuestionnaireEnabled,
              required: formQuestionnaireRequired,
              qualifying: formQuestionnaireQualifying,
              max_eliminatory: formMaxEliminatory,
              questions: formQuestions.map((q, i) => ({ ...q, sort_order: i })),
            }),
          })
        } catch { /* questionnaire save failed silently */ }
      }
      setIsModalOpen(false); resetForm(); fetchCampaigns()
    } catch { toast.error(t.campaigns_network_error) }
    finally { setSaving(false) }
  }

  const toggleActive = async (campaign: Campaign) => {
    try {
      await fetch(`${API_URL}?action=campaigns-update`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: effectiveUserId, id: campaign.id, is_active: !campaign.is_active }),
      })
      fetchCampaigns()
      toast.success(campaign.is_active ? t.campaigns_deactivated : t.campaigns_activated)
    } catch { toast.error(t.common_error) }
  }

  const deleteCampaign = async (campaign: Campaign) => {
    if (!confirm(`${t.campaigns_delete_confirm} "${campaign.name}" ?`)) return
    try {
      await fetch(`${API_URL}?action=campaigns-delete&id=${campaign.id}&user_id=${effectiveUserId}`, { method: 'DELETE' })
      toast.success(t.campaigns_deleted); fetchCampaigns()
    } catch { toast.error(t.common_error) }
  }

  // Embed code modal
  const [embedModalCampaign, setEmbedModalCampaign] = useState<Campaign | null>(null)
  const [embedModalFormat, setEmbedModalFormat] = useState<'page' | 'iframe' | 'popup' | 'bubble'>('page')
  const [embedTab, setEmbedTab] = useState<'code' | 'style'>('code')
  // Source dont on affiche le lien / le code (null = source principale)
  const [embedSourceKey, setEmbedSourceKey] = useState<string | null>(null)

  // Style customization
  const [styleFont, setStyleFont] = useState('Inter, system-ui, sans-serif')
  const [stylePrimaryColor, setStylePrimaryColor] = useState('#2563eb')
  const [styleBgColor, setStyleBgColor] = useState('#ffffff')
  const [styleTextColor, setStyleTextColor] = useState('#0f172a')
  const [styleRadius, setStyleRadius] = useState(12)
  const [bubbleText, setBubbleText] = useState('')
  const [styleLayout, setStyleLayout] = useState<'vertical' | 'horizontal'>('vertical')
  const [embedLayout] = useState<'vertical' | 'horizontal'>('horizontal')

  const FONTS = [
    { label: 'Inter', value: 'Inter, system-ui, sans-serif' },
    { label: 'Poppins', value: 'Poppins, sans-serif' },
    { label: 'Roboto', value: 'Roboto, sans-serif' },
    { label: 'Open Sans', value: 'Open Sans, sans-serif' },
    { label: 'Montserrat', value: 'Montserrat, sans-serif' },
    { label: 'Lato', value: 'Lato, sans-serif' },
    { label: 'Playfair Display', value: 'Playfair Display, serif' },
  ]

  const openEmbedModal = (campaign: Campaign, format: 'page' | 'iframe' | 'popup' | 'bubble') => {
    setEmbedModalCampaign(campaign)
    setEmbedModalFormat(format)
    setEmbedTab('code')
    setEmbedSourceKey(null)
    setStyleFont('Inter, system-ui, sans-serif')
    setStylePrimaryColor('#2563eb')
    setStyleBgColor('#ffffff')
    setStyleTextColor('#0f172a')
    setStyleRadius(12)
    setBubbleText(campaign.capture_type === 'without_rdv' ? t.campaigns_bubble_default_signup : t.campaigns_bubble_default_booking)
    setStyleLayout('vertical')
  }

  const getCaptureBaseUrl = (slug: string) => `${window.location.origin}/capture/${slug}`
  // Lien de la source sélectionnée (?src=<clé>) ; source principale = lien historique sans paramètre
  const getCaptureUrl = (slug: string) => withSourceParam(getCaptureBaseUrl(slug), embedSourceKey, 'src')

  const getStyleParams = () => {
    const params = new URLSearchParams()
    if (embedSourceKey) params.set('src', embedSourceKey)
    params.set('embed', 'true')
    if (stylePrimaryColor !== '#2563eb') params.set('pc', stylePrimaryColor.replace('#', ''))
    if (styleBgColor !== '#ffffff') params.set('bg', styleBgColor.replace('#', ''))
    if (styleTextColor !== '#0f172a') params.set('tc', styleTextColor.replace('#', ''))
    if (styleRadius !== 12) params.set('br', String(styleRadius))
    if (styleFont !== 'Inter, system-ui, sans-serif') params.set('font', styleFont.split(',')[0].trim())
    params.set('layout', 'horizontal')
    return params.toString()
  }

  const getStyledIframeUrl = (slug: string) => `${getCaptureBaseUrl(slug)}?${getStyleParams()}`

  const getIframeCode = useMemo(() => {
    if (!embedModalCampaign) return ''
    const url = getStyledIframeUrl(embedModalCampaign.slug)
    return `<iframe id="closeos-embed" src="${url}" width="100%" height="530" frameborder="0" scrolling="no" style="border:none;border-radius:${styleRadius}px;overflow:hidden;transition:height 0.4s ease;"></iframe>
<script>
window.addEventListener('message',function(e){
  if(e.data&&e.data.type==='closeos-capture-resize'){
    var f=document.getElementById('closeos-embed');
    if(f)f.style.height=e.data.height+'px';
  }
  if(e.data==='closeos-capture-done'){
    var f=document.getElementById('closeos-embed');
    if(f)f.style.height='120px';
  }
});
</script>`
  }, [embedModalCampaign, embedSourceKey, stylePrimaryColor, styleBgColor, styleTextColor, styleRadius, styleFont, embedLayout])

  const getPopupCode = useMemo(() => {
    if (!embedModalCampaign) return ''
    const url = getStyledIframeUrl(embedModalCampaign.slug)
    const delay = embedModalCampaign.popup_delay ?? 0
    return `<!-- CloseOS Capture Popup -->
<div id="closeos-overlay" style="display:none;position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,0.6);backdrop-filter:blur(4px);justify-content:center;align-items:center;">
  <div style="position:relative;width:90%;max-width:520px;max-height:90vh;background:${styleBgColor};border-radius:${styleRadius}px;overflow:hidden;box-shadow:0 25px 50px rgba(0,0,0,0.25);">
    <iframe id="closeos-popup-embed" src="${url}" width="100%" height="530" frameborder="0" scrolling="no" style="border:none;display:block;overflow:hidden;transition:height 0.4s ease;"></iframe>
  </div>
</div>
<script>
(function(){
  var overlay = document.getElementById('closeos-overlay');
  var filled = localStorage.getItem('closeos_filled_${embedModalCampaign.slug}');
  if (filled) return;
  document.body.style.overflow = 'hidden';
  ${delay > 0 ? `setTimeout(function(){ overlay.style.display='flex'; }, ${delay * 1000});` : `overlay.style.display='flex';`}
  window.addEventListener('message', function(e){
    if(e.data&&e.data.type==='closeos-capture-resize'){
      var f=document.getElementById('closeos-popup-embed');
      if(f)f.style.height=e.data.height+'px';
    }
    if(e.data === 'closeos-capture-done'){
      overlay.style.display='none';
      document.body.style.overflow='';
      localStorage.setItem('closeos_filled_${embedModalCampaign.slug}','1');
    }
  });
})();
</script>`
  }, [embedModalCampaign, embedSourceKey, stylePrimaryColor, styleBgColor, styleTextColor, styleRadius, styleFont, embedLayout])

  const getBubbleCode = useMemo(() => {
    if (!embedModalCampaign) return ''
    return buildBubbleCode({
      // Panneau étroit : disposition verticale
      url: getStyledIframeUrl(embedModalCampaign.slug).replace('layout=horizontal', 'layout=vertical'),
      color: stylePrimaryColor, background: styleBgColor, radius: styleRadius, text: bubbleText,
      openLabel: t.campaigns_bubble_open, closeLabel: t.common_close,
    })
  }, [embedModalCampaign, embedSourceKey, stylePrimaryColor, styleBgColor, styleTextColor, styleRadius, styleFont, bubbleText, t])

  // Code du format affiché dans la fenêtre (iframe, popup ou bulle)
  const currentEmbedCode = embedModalFormat === 'bubble' ? getBubbleCode : embedModalFormat === 'popup' ? getPopupCode : getIframeCode
  const currentEmbedName = embedModalFormat === 'bubble' ? t.campaigns_bubble : embedModalFormat

  const copyToClipboard = (text: string, label: string) => {
    navigator.clipboard.writeText(text); toast.success(`${label} ${t.campaigns_copied}`)
  }

  const addCustomField = () => {
    setFormCustomFields([...formCustomFields, { label: '', type: 'text', required: false }])
  }
  const updateCustomField = (index: number, updates: Partial<CustomField>) => {
    const fields = [...formCustomFields]; fields[index] = { ...fields[index], ...updates }; setFormCustomFields(fields)
  }
  const removeCustomField = (index: number) => {
    setFormCustomFields(formCustomFields.filter((_, i) => i !== index))
  }

  // Questionnaire question helpers
  const addQuestion = () => {
    const newId = (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : `tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`
    setFormQuestions([...formQuestions, { id: newId, client_id: newId, question_text: '', question_type: 'text', is_required: true, options: [], expected_answer: null, eliminatory_answers: [], sort_order: formQuestions.length, counts_in_scoring: true, conditional: null }])
  }
  const updateQuestion = (index: number, updates: Partial<QuestionConfig>) => {
    const qs = [...formQuestions]; qs[index] = { ...qs[index], ...updates }; setFormQuestions(qs)
  }
  const removeQuestion = (index: number) => {
    setFormQuestions(formQuestions.filter((_, i) => i !== index))
  }
  const moveQuestion = (index: number, direction: number) => {
    const newIdx = index + direction
    if (newIdx < 0 || newIdx >= formQuestions.length) return
    const qs = [...formQuestions]
    ;[qs[index], qs[newIdx]] = [qs[newIdx], qs[index]]
    setFormQuestions(qs)
  }

  const inputCls = "w-full bg-transparent border-b border-[#c4c7c7]/30 dark:border-neutral-700 py-2.5 text-sm text-[#1b1c1b] dark:text-white placeholder:text-[#444748]/40 dark:placeholder:text-neutral-500 focus:border-[#006c49] focus:ring-0 outline-none transition-all font-['Inter']"
  const selectCls = "w-full appearance-none bg-[#f5f3f2] dark:bg-neutral-800 rounded-xl border-0 px-4 py-2.5 pr-10 text-sm text-[#1b1c1b] dark:text-white font-medium focus:ring-1 focus:ring-[#006c49]/20 focus:outline-none"
  const smallInputCls = "bg-transparent border-b border-[#c4c7c7]/20 dark:border-neutral-700 px-1 py-2 text-xs text-[#1b1c1b] dark:text-white placeholder:text-[#444748]/40 dark:placeholder:text-neutral-500 focus:border-[#006c49] focus:ring-0 outline-none"

  if (loading) {
    return <div className="flex items-center justify-center h-64"><Loader2 className="h-8 w-8 text-[#444748] animate-spin" /></div>
  }

  return (
    <div className="max-w-[1200px] mx-auto space-y-5 sm:space-y-10 pb-12">
      {/* Header — mobile : titre compact + bouton rond « + » sur la même ligne */}
      <header className="flex justify-between items-start sm:items-end gap-4">
        <div className="min-w-0">
          <h2 className="text-2xl sm:text-5xl font-['Manrope'] font-extrabold tracking-tight text-[#1b1c1b] dark:text-white">{t.campaigns_title}</h2>
          <p className="text-sm sm:text-base text-[#444748] dark:text-neutral-400 mt-1 sm:mt-2 max-w-md">{t.campaigns_subtitle}</p>
        </div>
        <button onClick={openCreate} aria-label={t.campaigns_new} className="shrink-0 bg-[#000000] text-white h-10 w-10 sm:h-auto sm:w-auto justify-center sm:px-8 sm:py-4 rounded-full font-['Manrope'] font-bold flex items-center gap-3 hover:bg-[#1b1c1b] transition-all active:scale-95" style={{ boxShadow: '0 20px 40px rgba(0,0,0,0.15)' }}>
          <Plus className="h-4 w-4" /> <span className="hidden sm:inline">{t.campaigns_new}</span>
        </button>
      </header>

      {/* Empty state */}
      {campaigns.length === 0 && (
        <div className="flex flex-col items-center justify-center py-10 sm:py-24 text-center">
          <div className="w-14 h-14 sm:w-24 sm:h-24 bg-[#efedec] dark:bg-neutral-800 rounded-full flex items-center justify-center mb-4 sm:mb-6">
            <Megaphone className="h-6 w-6 sm:h-10 sm:w-10 text-[#444748]/30" />
          </div>
          <h3 className="text-lg sm:text-2xl font-['Manrope'] font-extrabold text-[#1b1c1b] dark:text-white mb-1 sm:mb-2">{t.campaigns_no_campaigns}</h3>
          <p className="text-sm sm:text-base text-[#444748] dark:text-neutral-400 max-w-xs mb-5 sm:mb-6">{t.campaigns_empty_desc}</p>
          <button onClick={openCreate} className="bg-[#000000] text-white px-8 py-3 rounded-full font-['Manrope'] font-bold active:scale-95 transition-all">
            {t.campaigns_create_first}
          </button>
        </div>
      )}

      {/* Campaign cards */}
      <div className="grid grid-cols-1 gap-3 sm:gap-8 xl:grid-cols-2">
        {campaigns.map((campaign) => {
          const leadCount = campaign.business_prospects?.[0]?.count || 0
          return (
            <div key={campaign.id} className="rounded-2xl sm:rounded-xl p-4 sm:p-8 group hover:shadow-[0_30px_60px_rgba(0,0,0,0.06)] dark:hover:shadow-[0_30px_60px_rgba(0,0,0,0.3)] transition-all duration-500 bg-white/70 dark:bg-neutral-800 sm:backdrop-blur-xl border border-[#c4c7c7]/20 dark:border-neutral-700">
              <div className="flex justify-between items-center sm:items-start gap-3 sm:gap-0 mb-3 sm:mb-6">
                <div className="flex gap-3 sm:gap-4 items-center min-w-0">
                  <div className={`w-10 h-10 sm:w-14 sm:h-14 max-xl:shrink-0 rounded-xl sm:rounded-2xl flex items-center justify-center ${campaign.capture_type === 'without_rdv' ? 'bg-[#ffb95f]/10 text-[#b87500]' : 'bg-[#006c49]/10 text-[#006c49]'}`}>
                    {campaign.capture_type === 'without_rdv' ? <UserPlus className="h-5 w-5 sm:h-6 sm:w-6" /> : <CalendarCheck className="h-5 w-5 sm:h-6 sm:w-6" />}
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-base sm:text-xl font-['Manrope'] font-extrabold text-[#1b1c1b] dark:text-white max-sm:truncate">{campaign.name}</h3>
                    <p className="text-xs sm:text-sm text-[#444748] dark:text-neutral-400 max-sm:truncate">
                      {(campaign.sources?.length || 0) > 0
                        ? <>Sources : {[campaign.source, ...(campaign.sources || []).map((x) => x.name)].join(', ')}</>
                        : <>Source: {campaign.source}</>}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 sm:gap-3 shrink-0">
                  {/* Sur mobile l'interrupteur seul porte l'état (style iOS), le libellé reste en aria-label */}
                  <span className={`hidden sm:inline text-[10px] font-bold uppercase tracking-tighter ${campaign.is_active ? 'text-[#006c49]' : 'text-[#444748]'}`}>
                    {campaign.is_active ? t.campaigns_active : t.campaigns_inactive}
                  </span>
                  <button onClick={() => toggleActive(campaign)} aria-label={campaign.is_active ? t.campaigns_active : t.campaigns_inactive} className="relative py-2.5 sm:py-0">
                    <div className={`w-10 h-5 rounded-full relative p-1 cursor-pointer transition-colors ${campaign.is_active ? 'bg-[#006c49]/20' : 'bg-[#eae8e7] dark:bg-neutral-700'}`}>
                      <div className={`w-3 h-3 rounded-full absolute transition-all ${campaign.is_active ? 'bg-[#006c49] right-1' : 'bg-[#747878] left-1'}`} />
                    </div>
                  </button>
                </div>
              </div>
              {campaign.description && <p className="text-sm sm:text-base text-[#444748] dark:text-neutral-400 mb-3 sm:mb-6 line-clamp-2">{campaign.description}</p>}
              <div className="flex gap-2 sm:gap-3 mb-4 sm:mb-6">
                <div className="bg-[#eae8e7] dark:bg-neutral-800 px-3 py-1 sm:px-4 sm:py-2 rounded-full flex items-center gap-1.5 sm:gap-2 whitespace-nowrap">
                  {campaign.capture_type === 'without_rdv' ? <UserPlus className="h-3.5 w-3.5 text-[#444748]" /> : <CalendarCheck className="h-3.5 w-3.5 text-[#444748]" />}
                  <span className="text-[11px] sm:text-xs font-bold text-[#444748] dark:text-neutral-300">Capture: {campaign.capture_type === 'without_rdv' ? t.campaigns_registration : t.campaigns_rdv}</span>
                </div>
                <div className="bg-[#f5f3f2] dark:bg-neutral-800 px-3 py-1 sm:px-4 sm:py-2 rounded-full flex items-center gap-2 whitespace-nowrap">
                  <span className="text-[11px] sm:text-xs font-bold text-[#1b1c1b] dark:text-white">{leadCount} Lead{leadCount !== 1 ? 's' : ''}</span>
                </div>
              </div>
              <div className="flex items-center gap-1.5 sm:gap-2 pt-4 sm:pt-6 border-t border-[#c4c7c7]/10 dark:border-neutral-700/30">
                <button onClick={() => openEmbedModal(campaign, 'page')} className="flex-1 bg-[#000000] text-white py-3 rounded-xl font-['Manrope'] font-bold text-xs hover:bg-[#1b1c1b] active:scale-[0.98] transition-all">Page</button>
                <button onClick={() => openEmbedModal(campaign, 'iframe')} className="flex-1 bg-[#f5f3f2] dark:bg-neutral-800 text-[#1b1c1b] dark:text-white py-3 rounded-xl font-['Manrope'] font-bold text-xs hover:bg-[#eae8e7] dark:hover:bg-neutral-700 active:scale-[0.98] transition-all">Iframe</button>
                <button onClick={() => openEmbedModal(campaign, 'popup')} className="flex-1 bg-[#006c49]/10 text-[#006c49] py-3 rounded-xl font-['Manrope'] font-bold text-xs hover:bg-[#006c49]/20 active:scale-[0.98] transition-all" style={{ border: '1px solid rgba(0,108,73,0.2)' }}>Popup</button>
                <button onClick={() => openEmbedModal(campaign, 'bubble')} className="flex-1 bg-[#006c49]/10 text-[#006c49] py-3 rounded-xl font-['Manrope'] font-bold text-xs hover:bg-[#006c49]/20 active:scale-[0.98] transition-all" style={{ border: '1px solid rgba(0,108,73,0.2)' }}>{t.campaigns_bubble}</button>
                <button onClick={() => openEdit(campaign)} className="p-3 text-[#444748] dark:text-neutral-400 hover:text-[#1b1c1b] dark:hover:text-white hover:bg-[#f5f3f2] dark:hover:bg-neutral-800 rounded-xl transition-colors" title={t.campaigns_edit}>
                  <Pencil className="h-4 w-4" />
                </button>
                <button onClick={() => deleteCampaign(campaign)} className="p-3 text-[#444748] hover:text-[#ba1a1a] hover:bg-[#ffdad6]/30 rounded-xl transition-colors" title={t.campaigns_delete}>
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>
          )
        })}
      </div>

      {/* Modal Create/Edit - Tabbed */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 backdrop-blur-sm p-0 sm:p-4">
          <div className={`w-full ${modalTab === 'confirmation' && formConfirmationPage.enabled ? 'sm:max-w-6xl' : 'sm:max-w-2xl'} h-[92dvh] sm:h-auto max-h-[92dvh] sm:max-h-[90vh] flex flex-col bg-white dark:bg-neutral-900 rounded-t-3xl sm:rounded-xl overflow-hidden transition-[max-width] duration-300`} style={{ boxShadow: '0 40px 100px rgba(0,0,0,0.08)', border: '0.5px solid rgba(196,199,199,0.2)' }}>
            {/* Poignée de la feuille (mobile) */}
            <div className="sm:hidden mx-auto mt-2 h-1 w-10 rounded-full bg-stone-300 dark:bg-neutral-700 flex-shrink-0" />
            {/* Modal header */}
            <div className="flex items-center justify-between gap-3 sm:gap-0 px-5 sm:px-8 py-3 sm:py-5 flex-shrink-0">
              <h3 className="text-lg sm:text-xl font-['Manrope'] font-extrabold text-[#1b1c1b] dark:text-white max-sm:truncate">
                {editingCampaign ? t.campaigns_config_title : t.campaigns_new_title}
              </h3>
              <button onClick={() => { setIsModalOpen(false); resetForm() }} aria-label={t.common_close} className="shrink-0 p-2 -mr-2 sm:mr-0 rounded-full text-[#444748]/60 max-sm:dark:text-neutral-400 sm:text-[#444748]/40 hover:text-[#1b1c1b] dark:hover:text-white hover:bg-[#f5f3f2] dark:hover:bg-neutral-800 transition-colors">
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Tabs — rangée défilante sur mobile */}
            <div className="flex bg-[#f5f3f2] dark:bg-neutral-800 px-5 sm:px-8 pt-3 sm:pt-5 gap-6 sm:gap-8 border-b border-[#c4c7c7]/10 dark:border-neutral-700 flex-shrink-0 overflow-x-auto no-scrollbar overscroll-x-contain">
              {([
                { key: 'general' as const, label: t.campaigns_tab_general },
                { key: 'landing' as const, label: t.campaigns_tab_landing },
                { key: 'fields' as const, label: t.campaigns_tab_fields },
                { key: 'questionnaire' as const, label: t.campaigns_tab_qualification },
                { key: 'booking' as const, label: formCaptureType === 'with_rdv' ? t.campaigns_tab_booking : t.campaigns_tab_assignation },
                { key: 'payment' as const, label: t.campaigns_tab_payment },
                { key: 'confirmation' as const, label: lang === 'fr' ? 'Confirmation' : 'Confirmation' },
              ]).map(tab => (
                <button
                  key={tab.key}
                  onClick={() => setModalTab(tab.key)}
                  className={`shrink-0 pb-3 sm:pb-4 text-sm font-['Manrope'] font-bold transition-colors whitespace-nowrap ${
                    modalTab === tab.key
                      ? 'border-b-2 border-[#000000] dark:border-white text-[#000000] dark:text-white'
                      : 'text-[#444748] dark:text-neutral-400 hover:text-[#1b1c1b] dark:hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* Tab content - scrollable */}
            <div className="flex-1 overflow-y-auto overscroll-contain p-5 sm:p-8">
              {/* General tab */}
              {modalTab === 'general' && (
                <div className="space-y-6 sm:space-y-8">
                  <div className="space-y-3 sm:space-y-6">
                    <label className="block text-[10px] font-black uppercase tracking-[0.2em] text-[#747878] dark:text-neutral-500">{t.campaigns_identification}</label>
                    <input type="text" value={formName} onChange={(e) => setFormName(e.target.value)} placeholder={t.campaigns_name} className="w-full bg-transparent border-0 border-b border-[#c4c7c7]/30 dark:border-neutral-700 focus:ring-0 focus:border-[#006c49] transition-all text-lg sm:text-xl font-['Manrope'] font-bold py-2.5 sm:py-3 px-0 text-[#1b1c1b] dark:text-white placeholder:text-[#444748]/30 dark:placeholder:text-neutral-500" />
                  </div>

                  {/* Team assignment */}
                  {teams.length > 0 && (
                    <div>
                      <label className="block text-xs font-bold text-[#444748] dark:text-neutral-400 mb-2">{t.campaigns_assigned_team}</label>
                      <div className="relative">
                        <select
                          value={formTeamId || ''}
                          onChange={(e) => { setFormTeamId(e.target.value || null); setFormBookingAssignedMembers([]) }}
                          className={selectCls}
                        >
                          <option value="">{t.campaigns_all_team}</option>
                          {teams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
                        </select>
                        <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#747878] pointer-events-none" />
                      </div>
                      <p className="text-[10px] text-[#444748]/60 dark:text-neutral-500 mt-1">{t.campaigns_team_hint}</p>
                    </div>
                  )}

                  {/* Capture type switch */}
                  <div className="space-y-3 sm:space-y-4">
                    <label className="block text-[10px] font-black uppercase tracking-[0.2em] text-[#747878] dark:text-neutral-500">{t.campaigns_capture_type}</label>
                    <div className="grid grid-cols-2 gap-3 sm:gap-4">
                      <button
                        onClick={() => setFormCaptureType('with_rdv')}
                        className={`p-4 sm:p-6 rounded-xl flex flex-col items-center text-center cursor-pointer active:scale-[0.98] transition-all ${
                          formCaptureType === 'with_rdv'
                            ? 'border-2 border-[#006c49] bg-[#006c49]/5'
                            : 'border border-[#c4c7c7]/30 dark:border-neutral-700 hover:border-[#747878] dark:hover:border-neutral-500'
                        }`}
                      >
                        <CalendarCheck className={`h-6 w-6 sm:h-7 sm:w-7 mb-2 sm:mb-3 ${formCaptureType === 'with_rdv' ? 'text-[#006c49]' : 'text-[#747878]'}`} />
                        <h4 className="text-sm sm:text-base font-['Manrope'] font-bold text-[#1b1c1b] dark:text-white">{t.campaigns_appointment}</h4>
                        <p className="text-[10px] text-[#444748] mt-1">{t.campaigns_direct_planning}</p>
                      </button>
                      <button
                        onClick={() => setFormCaptureType('without_rdv')}
                        className={`p-4 sm:p-6 rounded-xl flex flex-col items-center text-center cursor-pointer active:scale-[0.98] transition-all ${
                          formCaptureType === 'without_rdv'
                            ? 'border-2 border-[#006c49] bg-[#006c49]/5'
                            : 'border border-[#c4c7c7]/30 dark:border-neutral-700 hover:border-[#747878] dark:hover:border-neutral-500'
                        }`}
                      >
                        <UserPlus className={`h-6 w-6 sm:h-7 sm:w-7 mb-2 sm:mb-3 ${formCaptureType === 'without_rdv' ? 'text-[#006c49]' : 'text-[#747878]'}`} />
                        <h4 className="text-sm sm:text-base font-['Manrope'] font-bold text-[#1b1c1b] dark:text-white">{t.campaigns_registration}</h4>
                        <p className="text-[10px] text-[#444748] mt-1">{t.campaigns_classic_form}</p>
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-[#444748] dark:text-neutral-400 mb-2">{t.campaigns_source}</label>
                    <div className="relative">
                      <select value={formSource} onChange={(e) => {
                        if (e.target.value === '__new__') {
                          setIsNewSourceModalOpen(true)
                        } else {
                          setFormSource(e.target.value)
                        }
                      }} className={selectCls}>
                        {allSources.map(s => <option key={s} value={s}>{s}</option>)}
                        <option value="__new__">+ {t.campaigns_new_source}</option>
                      </select>
                      <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#747878] pointer-events-none" />
                    </div>
                  </div>
                  {/* Sources supplémentaires : même campagne, un lien par source */}
                  <div>
                    <label className="block text-xs font-bold text-[#444748] dark:text-neutral-400 mb-1">{lang === 'fr' ? 'Autres sources (un lien par source)' : 'Other sources (one link per source)'}</label>
                    <p className="text-[11px] text-[#444748]/60 dark:text-neutral-500 mb-2">
                      {lang === 'fr'
                        ? `Le lien de base reste attribué à « ${formSource} ». Chaque source ajoutée a son propre lien : les vues, leads et ventes sont comptés par source.`
                        : `The base link stays attributed to “${formSource}”. Each added source gets its own link: views, leads and sales are counted per source.`}
                    </p>
                    {formExtraSources.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 mb-2">
                        {formExtraSources.map((src) => (
                          <span key={src.key} className="inline-flex items-center gap-1.5 rounded-full bg-[#006c49]/10 text-[#006c49] dark:text-emerald-400 pl-3 pr-1.5 py-1 text-xs font-bold">
                            {src.name}
                            <span className="font-mono font-normal text-[10px] opacity-60">?src={src.key}</span>
                            <button type="button" onClick={() => setFormExtraSources(formExtraSources.filter((x) => x.key !== src.key))} aria-label={lang === 'fr' ? 'Retirer' : 'Remove'} className="p-0.5 rounded-full hover:bg-[#006c49]/20">
                              <X className="h-3 w-3" />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                    {formExtraSources.length < MAX_SOURCES && (
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={newExtraSource}
                          onChange={(e) => setNewExtraSource(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key !== 'Enter') return
                            e.preventDefault()
                            const name = newExtraSource.trim()
                            if (!name) return
                            setFormExtraSources(normalizeSources([...formExtraSources, { key: '', name }])); setNewExtraSource('')
                          }}
                          list="closeos-campaign-sources"
                          placeholder={lang === 'fr' ? 'Ex. TikTok, YouTube, Newsletter…' : 'e.g. TikTok, YouTube, Newsletter…'}
                          className={`${smallInputCls} flex-1`}
                        />
                        <datalist id="closeos-campaign-sources">
                          {allSources.filter((x) => x !== formSource && !formExtraSources.some((e) => e.name === x)).map((x) => <option key={x} value={x} />)}
                        </datalist>
                        <button
                          type="button"
                          disabled={!newExtraSource.trim()}
                          onClick={() => {
                            const name = newExtraSource.trim()
                            if (!name) return
                            setFormExtraSources(normalizeSources([...formExtraSources, { key: '', name }])); setNewExtraSource('')
                          }}
                          className="shrink-0 self-start flex items-center gap-1 rounded-full bg-[#1b1c1b] dark:bg-white text-white dark:text-[#1b1c1b] px-4 py-2.5 text-xs font-bold disabled:opacity-40 transition-opacity"
                        >
                          <Plus className="h-3.5 w-3.5" /> {lang === 'fr' ? 'Ajouter' : 'Add'}
                        </button>
                      </div>
                    )}
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#444748] dark:text-neutral-400 mb-2">{t.campaigns_internal_desc}</label>
                    <textarea value={formDescription} onChange={(e) => setFormDescription(e.target.value)} rows={2} placeholder={t.campaigns_internal_note} className={`${inputCls} resize-none`} />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#444748] dark:text-neutral-400 mb-2">{t.campaigns_utm_params}</label>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-x-2">
                      <input type="text" value={formUtmSource} onChange={(e) => setFormUtmSource(e.target.value)} placeholder="utm_source" className={smallInputCls} />
                      <input type="text" value={formUtmMedium} onChange={(e) => setFormUtmMedium(e.target.value)} placeholder="utm_medium" className={smallInputCls} />
                      <input type="text" value={formUtmCampaign} onChange={(e) => setFormUtmCampaign(e.target.value)} placeholder="utm_campaign" className={smallInputCls} />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#444748] dark:text-neutral-400 mb-2">{t.campaigns_associated_formula}</label>
                    <div className="relative">
                      <select value={formFormulaId || ''} onChange={(e) => setFormFormulaId(e.target.value || null)} className={selectCls}>
                        <option value="">{t.campaigns_no_formula}</option>
                        {formulas.map(f => <option key={f.id} value={f.id}>{f.name} — {f.price?.toFixed(2)} €</option>)}
                      </select>
                      <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#747878] pointer-events-none" />
                    </div>
                    <p className="text-xs text-[#444748]/60 dark:text-neutral-500 mt-1">{t.campaigns_formula_hint}</p>
                  </div>

                  {!isSolo && (
                    <>
                      {/* RDV with Closer or Setter switch (only with_rdv) */}
                      {formCaptureType === 'with_rdv' && (
                        <div className="rounded-xl bg-[#f5f3f2]/50 dark:bg-neutral-800/50 p-4 sm:p-5 border border-[#c4c7c7]/10 dark:border-neutral-700">
                          <label className="block text-xs font-bold text-[#444748] dark:text-neutral-400 mb-3">{t.campaigns_booking_with}</label>
                          <div className="flex gap-3">
                            <button
                              type="button"
                              onClick={() => { setFormBookingWith('closer'); setFormBookingAssignedMembers([]) }}
                              className={`flex-1 flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-bold transition-all ${
                                formBookingWith === 'closer'
                                  ? 'bg-[#1b1c1b] text-white border-[#1b1c1b]'
                                  : 'bg-white dark:bg-neutral-800 text-[#444748] dark:text-neutral-400 border-[#c4c7c7]/30 dark:border-neutral-700 hover:border-[#c4c7c7]/60 dark:hover:border-neutral-500'
                              }`}
                            >
                              <UserCheck className="h-4 w-4" /> Closer
                            </button>
                            <button
                              type="button"
                              onClick={() => { setFormBookingWith('setter'); setFormBookingAssignedMembers([]) }}
                              className={`flex-1 flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-bold transition-all ${
                                formBookingWith === 'setter'
                                  ? 'bg-[#1b1c1b] text-white border-[#1b1c1b]'
                                  : 'bg-white dark:bg-neutral-800 text-[#444748] dark:text-neutral-400 border-[#c4c7c7]/30 dark:border-neutral-700 hover:border-[#c4c7c7]/60 dark:hover:border-neutral-500'
                              }`}
                            >
                              <UserCheck className="h-4 w-4" /> Setter
                            </button>
                          </div>
                        </div>
                      )}

                      {/* "Passe par un setter" — only when RDV is with a Closer */}
                      {formCaptureType === 'with_rdv' && formBookingWith === 'closer' && (
                        <div className="rounded-xl bg-[#f5f3f2]/50 dark:bg-neutral-800/50 p-4 sm:p-5 border border-[#c4c7c7]/10 dark:border-neutral-700">
                          <button
                            type="button"
                            onClick={() => { setFormBookingViaSetter(v => !v); setFormSetterAssignedMembers([]) }}
                            className="w-full flex items-center justify-between gap-3 text-left"
                          >
                            <div>
                              <p className="text-sm font-bold text-[#1b1c1b] dark:text-white">{lang === 'fr' ? 'Passe-t-il par un setter ?' : 'Does it go through a setter?'}</p>
                              <p className="text-xs text-[#444748]/60 dark:text-neutral-500 mt-1">{lang === 'fr' ? 'Un setter est assigné en plus du closer. Le RDV reste sur l’agenda du closer.' : 'A setter is assigned in addition to the closer. The appointment stays on the closer’s calendar.'}</p>
                            </div>
                            <div className={`shrink-0 w-10 h-5 rounded-full relative p-1 transition-colors ${formBookingViaSetter ? 'bg-[#006c49]/20' : 'bg-[#eae8e7] dark:bg-neutral-700'}`}>
                              <div className={`w-3 h-3 rounded-full absolute transition-all ${formBookingViaSetter ? 'bg-[#006c49] right-1' : 'bg-[#747878] left-1'}`} />
                            </div>
                          </button>

                          {formBookingViaSetter && (
                            <div className="mt-4 pt-4 border-t border-[#c4c7c7]/15 dark:border-neutral-700">
                              <label className="block text-xs font-bold text-[#444748] dark:text-neutral-400 mb-3">
                                {t.campaigns_assign_mode} Setters
                              </label>
                              <div className="grid grid-cols-1 gap-1.5 sm:flex sm:gap-2 sm:flex-wrap">
                                <button
                                  type="button"
                                  onClick={() => { setFormSetterAssignMode('specific'); setFormSetterAssignedMembers([]) }}
                                  className={`flex items-center gap-2 sm:gap-1.5 rounded-xl border px-3 py-2.5 sm:py-2 text-xs font-bold transition-all ${
                                    formSetterAssignMode === 'specific'
                                      ? 'bg-[#1b1c1b] text-white border-[#1b1c1b]'
                                      : 'bg-white dark:bg-neutral-800 text-[#444748] dark:text-neutral-400 border-[#c4c7c7]/30 dark:border-neutral-700 hover:border-[#c4c7c7]/60 dark:hover:border-neutral-500'
                                  }`}
                                >
                                  <UserCheck className="h-3.5 w-3.5" /> {t.campaigns_specific_member}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => { setFormSetterAssignMode('all_role'); setFormSetterAssignedMembers([]) }}
                                  className={`flex items-center gap-2 sm:gap-1.5 rounded-xl border px-3 py-2.5 sm:py-2 text-xs font-bold transition-all ${
                                    formSetterAssignMode === 'all_role'
                                      ? 'bg-[#1b1c1b] text-white border-[#1b1c1b]'
                                      : 'bg-white dark:bg-neutral-800 text-[#444748] dark:text-neutral-400 border-[#c4c7c7]/30 dark:border-neutral-700 hover:border-[#c4c7c7]/60 dark:hover:border-neutral-500'
                                  }`}
                                >
                                  <UsersRound className="h-3.5 w-3.5" /> {t.campaigns_all_role}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => { setFormSetterAssignMode('multiple'); setFormSetterAssignedMembers([]) }}
                                  className={`flex items-center gap-2 sm:gap-1.5 rounded-xl border px-3 py-2.5 sm:py-2 text-xs font-bold transition-all ${
                                    formSetterAssignMode === 'multiple'
                                      ? 'bg-[#1b1c1b] text-white border-[#1b1c1b]'
                                      : 'bg-white dark:bg-neutral-800 text-[#444748] dark:text-neutral-400 border-[#c4c7c7]/30 dark:border-neutral-700 hover:border-[#c4c7c7]/60 dark:hover:border-neutral-500'
                                  }`}
                                >
                                  <Users className="h-3.5 w-3.5" /> {t.campaigns_multiple_members}
                                </button>
                              </div>

                              {/* Specific setter selector */}
                              {formSetterAssignMode === 'specific' && (
                                <div className="mt-3">
                                  <div className="relative">
                                    <select
                                      value={formSetterAssignedMembers[0] || ''}
                                      onChange={(e) => setFormSetterAssignedMembers(e.target.value ? [e.target.value] : [])}
                                      className={selectCls}
                                    >
                                      <option value="">{t.campaigns_choose_member}</option>
                                      {filteredTeamMembers
                                        .filter(m => m.role === 'Setter' || m.role === 'Setter-Closer' || (m.owner_assignable_roles || []).includes('Setter'))
                                        .map(m => (
                                          <option key={m.id} value={m.id}>{m.first_name} {m.last_name} ({m.role})</option>
                                        ))}
                                    </select>
                                    <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#747878] pointer-events-none" />
                                  </div>
                                </div>
                              )}

                              {/* Multiple setters selector */}
                              {formSetterAssignMode === 'multiple' && (
                                <div className="mt-3 space-y-2">
                                  <p className="text-xs text-[#444748]/60 dark:text-neutral-500">{t.campaigns_select_members}</p>
                                  <div className="max-h-40 overflow-y-auto space-y-1 rounded-xl border border-[#c4c7c7]/20 dark:border-neutral-700 bg-white dark:bg-neutral-800 p-2">
                                    {filteredTeamMembers
                                      .filter(m => m.role === 'Setter' || m.role === 'Setter-Closer' || (m.owner_assignable_roles || []).includes('Setter'))
                                      .map(m => (
                                        <label key={m.id} className="flex items-center gap-2 rounded-xl px-3 py-2 hover:bg-[#f5f3f2] dark:hover:bg-neutral-700 cursor-pointer">
                                          <input
                                            type="checkbox"
                                            checked={formSetterAssignedMembers.includes(m.id)}
                                            onChange={(e) => {
                                              if (e.target.checked) {
                                                setFormSetterAssignedMembers(prev => [...prev, m.id])
                                              } else {
                                                setFormSetterAssignedMembers(prev => prev.filter(id => id !== m.id))
                                              }
                                            }}
                                            className="rounded border-[#c4c7c7]/30 text-[#1b1c1b] focus:ring-[#1b1c1b]"
                                          />
                                          <span className="text-sm text-[#1b1c1b] dark:text-white">{m.first_name} {m.last_name}</span>
                                          <span className="text-[10px] font-bold text-[#747878] dark:text-neutral-400 bg-[#f5f3f2] dark:bg-neutral-700 px-1.5 py-0.5 rounded">{m.role}</span>
                                        </label>
                                      ))}
                                  </div>
                                </div>
                              )}

                              {/* Distribution mode for setters (all_role and multiple) */}
                              {(formSetterAssignMode === 'all_role' || formSetterAssignMode === 'multiple') && (
                                <div className="mt-4 pt-3 border-t border-[#c4c7c7]/15 dark:border-neutral-700">
                                  <label className="block text-xs font-bold text-[#444748] dark:text-neutral-400 mb-2">{t.campaigns_distribution}</label>
                                  <div className="flex gap-3">
                                    <button
                                      type="button"
                                      onClick={() => setFormSetterDistribution('round_robin')}
                                      className={`flex-1 flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-bold transition-all ${
                                        formSetterDistribution === 'round_robin'
                                          ? 'bg-[#1b1c1b] text-white border-[#1b1c1b]'
                                          : 'bg-white dark:bg-neutral-800 text-[#444748] dark:text-neutral-400 border-[#c4c7c7]/30 dark:border-neutral-700 hover:border-[#c4c7c7]/60 dark:hover:border-neutral-500'
                                      }`}
                                    >
                                      <ArrowRightCircle className="h-4 w-4" /> {t.campaigns_round_robin}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setFormSetterDistribution('random')}
                                      className={`flex-1 flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-bold transition-all ${
                                        formSetterDistribution === 'random'
                                          ? 'bg-[#1b1c1b] text-white border-[#1b1c1b]'
                                          : 'bg-white dark:bg-neutral-800 text-[#444748] dark:text-neutral-400 border-[#c4c7c7]/30 dark:border-neutral-700 hover:border-[#c4c7c7]/60 dark:hover:border-neutral-500'
                                      }`}
                                    >
                                      <Shuffle className="h-4 w-4" /> {t.campaigns_random}
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Info banner for without_rdv */}
                      {formCaptureType === 'without_rdv' && (
                        <div className="rounded-xl bg-[#f5f3f2]/50 dark:bg-neutral-800/50 p-4 sm:p-5 border border-[#c4c7c7]/10 dark:border-neutral-700">
                          <p className="text-sm font-bold text-[#1b1c1b] dark:text-white">{t.campaigns_no_rdv}</p>
                          <p className="text-xs text-[#444748]/60 dark:text-neutral-500 mt-1">{t.campaigns_no_rdv_desc}</p>
                        </div>
                      )}

                      {/* Assignment mode */}
                      <div className="rounded-xl bg-[#f5f3f2]/50 dark:bg-neutral-800/50 p-4 sm:p-5 border border-[#c4c7c7]/10 dark:border-neutral-700">
                        <label className="block text-xs font-bold text-[#444748] dark:text-neutral-400 mb-3">
                          {t.campaigns_assign_mode} {formCaptureType === 'without_rdv' ? 'Setters' : (formBookingWith === 'closer' ? 'Closers' : 'Setters')}
                        </label>
                        <div className="grid grid-cols-1 gap-1.5 sm:flex sm:gap-2 sm:flex-wrap">
                          <button
                            type="button"
                            onClick={() => { setFormBookingAssignMode('specific'); setFormBookingAssignedMembers([]) }}
                            className={`flex items-center gap-2 sm:gap-1.5 rounded-xl border px-3 py-2.5 sm:py-2 text-xs font-bold transition-all ${
                              formBookingAssignMode === 'specific'
                                ? 'bg-[#1b1c1b] text-white border-[#1b1c1b]'
                                : 'bg-white dark:bg-neutral-800 text-[#444748] dark:text-neutral-400 border-[#c4c7c7]/30 dark:border-neutral-700 hover:border-[#c4c7c7]/60 dark:hover:border-neutral-500'
                            }`}
                          >
                            <UserCheck className="h-3.5 w-3.5" /> {t.campaigns_specific_member}
                          </button>
                          <button
                            type="button"
                            onClick={() => { setFormBookingAssignMode('all_role'); setFormBookingAssignedMembers([]) }}
                            className={`flex items-center gap-2 sm:gap-1.5 rounded-xl border px-3 py-2.5 sm:py-2 text-xs font-bold transition-all ${
                              formBookingAssignMode === 'all_role'
                                ? 'bg-[#1b1c1b] text-white border-[#1b1c1b]'
                                : 'bg-white dark:bg-neutral-800 text-[#444748] dark:text-neutral-400 border-[#c4c7c7]/30 dark:border-neutral-700 hover:border-[#c4c7c7]/60 dark:hover:border-neutral-500'
                            }`}
                          >
                            <UsersRound className="h-3.5 w-3.5" /> {t.campaigns_all_role}
                          </button>
                          <button
                            type="button"
                            onClick={() => { setFormBookingAssignMode('multiple'); setFormBookingAssignedMembers([]) }}
                            className={`flex items-center gap-2 sm:gap-1.5 rounded-xl border px-3 py-2.5 sm:py-2 text-xs font-bold transition-all ${
                              formBookingAssignMode === 'multiple'
                                ? 'bg-[#1b1c1b] text-white border-[#1b1c1b]'
                                : 'bg-white dark:bg-neutral-800 text-[#444748] dark:text-neutral-400 border-[#c4c7c7]/30 dark:border-neutral-700 hover:border-[#c4c7c7]/60 dark:hover:border-neutral-500'
                            }`}
                          >
                            <Users className="h-3.5 w-3.5" /> {t.campaigns_multiple_members}
                          </button>
                        </div>

                        {/* Specific member selector */}
                        {formBookingAssignMode === 'specific' && (
                          <div className="mt-3">
                            <div className="relative">
                              <select
                                value={formBookingAssignedMembers[0] || ''}
                                onChange={(e) => setFormBookingAssignedMembers(e.target.value ? [e.target.value] : [])}
                                className={selectCls}
                              >
                                <option value="">{t.campaigns_choose_member}</option>
                                {filteredTeamMembers
                                  .filter(m => {
                                    const assignRole = formCaptureType === 'without_rdv' ? 'setter' : formBookingWith
                                    if (assignRole === 'closer') return m.role === 'Closer' || m.role === 'Setter-Closer' || (m.owner_assignable_roles || []).includes('Closer')
                                    return m.role === 'Setter' || m.role === 'Setter-Closer' || (m.owner_assignable_roles || []).includes('Setter')
                                  })
                                  .map(m => (
                                    <option key={m.id} value={m.id}>{m.first_name} {m.last_name} ({m.role})</option>
                                  ))}
                              </select>
                              <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#747878] pointer-events-none" />
                            </div>
                          </div>
                        )}

                        {/* Multiple members selector */}
                        {formBookingAssignMode === 'multiple' && (
                          <div className="mt-3 space-y-2">
                            <p className="text-xs text-[#444748]/60 dark:text-neutral-500">{t.campaigns_select_members}</p>
                            <div className="max-h-40 overflow-y-auto space-y-1 rounded-xl border border-[#c4c7c7]/20 dark:border-neutral-700 bg-white dark:bg-neutral-800 p-2">
                              {filteredTeamMembers
                                .filter(m => {
                                  if (formBookingWith === 'closer') return m.role === 'Closer' || m.role === 'Setter-Closer' || (m.owner_assignable_roles || []).includes('Closer')
                                  return m.role === 'Setter' || m.role === 'Setter-Closer' || (m.owner_assignable_roles || []).includes('Setter')
                                })
                                .map(m => (
                                  <label key={m.id} className="flex items-center gap-2 rounded-xl px-3 py-2 hover:bg-[#f5f3f2] dark:hover:bg-neutral-700 cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={formBookingAssignedMembers.includes(m.id)}
                                      onChange={(e) => {
                                        if (e.target.checked) {
                                          setFormBookingAssignedMembers(prev => [...prev, m.id])
                                        } else {
                                          setFormBookingAssignedMembers(prev => prev.filter(id => id !== m.id))
                                        }
                                      }}
                                      className="rounded border-[#c4c7c7]/30 text-[#1b1c1b] focus:ring-[#1b1c1b]"
                                    />
                                    <span className="text-sm text-[#1b1c1b] dark:text-white">{m.first_name} {m.last_name}</span>
                                    <span className="text-[10px] font-bold text-[#747878] dark:text-neutral-400 bg-[#f5f3f2] dark:bg-neutral-700 px-1.5 py-0.5 rounded">{m.role}</span>
                                  </label>
                                ))}
                            </div>
                          </div>
                        )}

                        {/* Distribution mode (for all_role and multiple) */}
                        {(formBookingAssignMode === 'all_role' || formBookingAssignMode === 'multiple') && (
                          <div className="mt-4 pt-3 border-t border-[#c4c7c7]/15 dark:border-neutral-700">
                            <label className="block text-xs font-bold text-[#444748] dark:text-neutral-400 mb-2">{t.campaigns_distribution}</label>
                            <div className="flex gap-3">
                              <button
                                type="button"
                                onClick={() => setFormBookingDistribution('round_robin')}
                                className={`flex-1 flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-bold transition-all ${
                                  formBookingDistribution === 'round_robin'
                                    ? 'bg-[#1b1c1b] text-white border-[#1b1c1b]'
                                    : 'bg-white dark:bg-neutral-800 text-[#444748] dark:text-neutral-400 border-[#c4c7c7]/30 dark:border-neutral-700 hover:border-[#c4c7c7]/60 dark:hover:border-neutral-500'
                                }`}
                              >
                                <ArrowRightCircle className="h-4 w-4" /> {t.campaigns_round_robin}
                              </button>
                              <button
                                type="button"
                                onClick={() => setFormBookingDistribution('random')}
                                className={`flex-1 flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-bold transition-all ${
                                  formBookingDistribution === 'random'
                                    ? 'bg-[#1b1c1b] text-white border-[#1b1c1b]'
                                    : 'bg-white dark:bg-neutral-800 text-[#444748] dark:text-neutral-400 border-[#c4c7c7]/30 dark:border-neutral-700 hover:border-[#c4c7c7]/60 dark:hover:border-neutral-500'
                                }`}
                              >
                                <Shuffle className="h-4 w-4" /> {t.campaigns_random}
                              </button>
                            </div>
                            <p className="text-xs text-[#444748]/60 dark:text-neutral-500 mt-2">
                              {formBookingDistribution === 'round_robin'
                                ? t.campaigns_round_robin_desc
                                : t.campaigns_random_desc}
                            </p>
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* Landing page tab */}
              {modalTab === 'confirmation' && (
                <CampaignConfirmationEditor
                  value={formConfirmationPage}
                  onChange={setFormConfirmationPage}
                  lang={lang === 'en' ? 'en' : 'fr'}
                  inscription={formCaptureType === 'without_rdv'}
                />
              )}

              {modalTab === 'landing' && (
                <div className="space-y-4">
                  <p className="text-xs text-[#444748]/60 dark:text-neutral-500 mb-2">{t.campaigns_landing_desc}</p>
                  <div>
                    <label className="block text-xs font-bold text-[#444748] dark:text-neutral-400 mb-2">{t.campaigns_main_title}</label>
                    <input type="text" value={formLandingTitle} onChange={(e) => setFormLandingTitle(e.target.value)} placeholder={t.campaigns_main_title_placeholder} className={inputCls} />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#444748] dark:text-neutral-400 mb-2">{t.campaigns_subtitle_label}</label>
                    <input type="text" value={formLandingSubtitle} onChange={(e) => setFormLandingSubtitle(e.target.value)} placeholder={t.campaigns_subtitle_placeholder} className={inputCls} />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#444748] dark:text-neutral-400 mb-2">{t.campaigns_desc_text}</label>
                    <RichTextEditor value={formLandingText} onChange={setFormLandingText} rows={4} placeholder={t.campaigns_desc_text_placeholder} />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#444748] dark:text-neutral-400 mb-2">{t.campaigns_video_url}</label>
                    <input type="url" value={formLandingVideoUrl} onChange={(e) => setFormLandingVideoUrl(e.target.value)} placeholder="https://www.youtube.com/embed/..." className={inputCls} />
                    <p className="text-xs text-[#444748]/60 dark:text-neutral-500 mt-1">{t.campaigns_video_hint}</p>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#444748] dark:text-neutral-400 mb-2">{t.campaigns_redirect_url}</label>
                    <input type="url" value={formRedirectUrl} onChange={(e) => setFormRedirectUrl(e.target.value)} placeholder="https://www.example.com/merci" className={inputCls} />
                    <p className="text-xs text-[#444748]/60 dark:text-neutral-500 mt-1">{t.campaigns_redirect_hint}</p>
                  </div>

                  {/* Popup delay config */}
                  <div className="rounded-xl bg-[#f5f3f2]/50 dark:bg-neutral-800/50 p-4 sm:p-5 border border-[#c4c7c7]/10 dark:border-neutral-700">
                    <label className="flex items-center gap-2 text-sm font-bold text-[#1b1c1b] dark:text-white mb-2">
                      <Clock className="h-4 w-4" /> {t.campaigns_popup_config}
                    </label>
                    <div className="flex items-center gap-3">
                      <select
                        value={formPopupDelay}
                        onChange={(e) => setFormPopupDelay(Number(e.target.value))}
                        className={selectCls}
                      >
                        <option value={0}>{t.campaigns_popup_instant}</option>
                        <option value={3}>{t.campaigns_popup_after_3s}</option>
                        <option value={5}>{t.campaigns_popup_after_5s}</option>
                        <option value={10}>{t.campaigns_popup_after_10s}</option>
                        <option value={15}>{t.campaigns_popup_after_15s}</option>
                        <option value={30}>{t.campaigns_popup_after_30s}</option>
                        <option value={60}>{t.campaigns_popup_after_1m}</option>
                      </select>
                    </div>
                    <p className="text-xs text-[#444748]/60 dark:text-neutral-500 mt-2">{t.campaigns_popup_hint}</p>
                  </div>
                </div>
              )}

              {/* Fields & Options tab */}
              {modalTab === 'fields' && (
                <div className="space-y-5">
                  {/* Required fields config */}
                  <div>
                    <label className="block text-xs font-bold text-[#444748] dark:text-neutral-400 mb-3">{t.campaigns_required_fields}</label>
                    <div className="space-y-2">
                      <div className="flex items-center justify-between rounded-xl border border-[#c4c7c7]/20 dark:border-neutral-700 px-4 py-3">
                        <div>
                          <p className="text-sm font-bold text-[#1b1c1b] dark:text-white">{t.common_name}</p>
                          <p className="text-xs text-[#747878] dark:text-neutral-500">{t.campaigns_always_required}</p>
                        </div>
                        <span className="text-[10px] font-bold text-[#747878] dark:text-neutral-500 bg-[#f5f3f2] dark:bg-neutral-800 px-2 py-1 rounded-lg">{t.campaigns_required}</span>
                      </div>
                      <div className="flex items-center justify-between rounded-xl border border-[#c4c7c7]/20 dark:border-neutral-700 px-4 py-3">
                        <div>
                          <p className="text-sm font-bold text-[#1b1c1b] dark:text-white">{t.common_email}</p>
                          <p className="text-xs text-[#747878] dark:text-neutral-500">{t.campaigns_lead_email}</p>
                        </div>
                        <button
                          onClick={() => setFormEmailRequired(!formEmailRequired)}
                          className={`text-[10px] font-bold px-3 py-1.5 rounded-lg transition-colors ${formEmailRequired ? 'bg-[#1b1c1b] text-white dark:bg-white dark:text-neutral-900' : 'bg-[#f5f3f2] text-[#747878] dark:bg-neutral-800 dark:text-neutral-500'}`}
                        >
                          {formEmailRequired ? t.campaigns_required : t.campaigns_optional}
                        </button>
                      </div>
                      <div className="flex items-center justify-between rounded-xl border border-[#c4c7c7]/20 dark:border-neutral-700 px-4 py-3">
                        <div>
                          <p className="text-sm font-bold text-[#1b1c1b] dark:text-white">{t.common_phone}</p>
                          <p className="text-xs text-[#747878] dark:text-neutral-500">{t.campaigns_lead_phone}</p>
                        </div>
                        <button
                          onClick={() => setFormPhoneRequired(!formPhoneRequired)}
                          className={`text-[10px] font-bold px-3 py-1.5 rounded-lg transition-colors ${formPhoneRequired ? 'bg-[#1b1c1b] text-white dark:bg-white dark:text-neutral-900' : 'bg-[#f5f3f2] text-[#747878] dark:bg-neutral-800 dark:text-neutral-500'}`}
                        >
                          {formPhoneRequired ? t.campaigns_required : t.campaigns_optional}
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Custom Fields */}
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <label className="text-sm font-bold text-[#1b1c1b] dark:text-white">{t.campaigns_custom_fields}</label>
                      <button onClick={addCustomField} className="flex items-center gap-1 text-xs font-bold text-[#1b1c1b] dark:text-white hover:text-[#444748] dark:hover:text-neutral-300">
                        <Plus className="h-3.5 w-3.5" /> {t.campaigns_add_field}
                      </button>
                    </div>
                    {formCustomFields.length === 0 && (
                      <p className="text-xs text-[#747878] dark:text-neutral-500 italic">{t.campaigns_no_custom_fields}</p>
                    )}
                    {formCustomFields.map((field, idx) => (
                      <div key={idx} className="mb-2">
                        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                          <input type="text" value={field.label} onChange={(e) => updateCustomField(idx, { label: e.target.value })} placeholder={t.campaigns_field_name} className={`w-full sm:w-auto min-w-0 flex-1 basis-full sm:basis-0 ${smallInputCls}`} />
                          <select value={field.type} onChange={(e) => updateCustomField(idx, { type: e.target.value as CustomField['type'], ...(e.target.value === 'select' ? { options: field.options || [''] } : { options: undefined }) })} className={`${smallInputCls} text-[#1b1c1b]`}>
                            <option value="text">{t.campaigns_type_text}</option>
                            <option value="email">{t.common_email}</option>
                            <option value="phone">{t.common_phone}</option>
                            <option value="number">{t.campaigns_type_number}</option>
                            <option value="select">{t.campaigns_type_select}</option>
                          </select>
                          <button
                            type="button"
                            onClick={() => updateCustomField(idx, { required: !field.required })}
                            className={`text-[10px] font-bold px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap ${field.required ? 'bg-[#1b1c1b] text-white dark:bg-white dark:text-neutral-900' : 'bg-[#f5f3f2] text-[#747878] dark:bg-neutral-800 dark:text-neutral-500'}`}
                          >
                            {field.required ? t.campaigns_required : t.campaigns_optional}
                          </button>
                          <button onClick={() => removeCustomField(idx)} className="ml-auto sm:ml-0 p-1.5 -m-1.5 sm:p-0 sm:m-0 text-red-400 hover:text-red-600"><X className="h-4 w-4" /></button>
                        </div>
                        {field.type === 'select' && (
                          <div className="ml-2 mt-2 pl-3 border-l-2 border-[#c4c7c7]/30 dark:border-neutral-700 space-y-1.5">
                            <p className="text-[10px] font-bold text-[#747878] dark:text-neutral-500 uppercase tracking-wide">{t.campaigns_select_options}</p>
                            {(field.options || ['']).map((opt, optIdx) => (
                              <div key={optIdx} className="flex items-center gap-1.5">
                                <input
                                  type="text"
                                  value={opt}
                                  onChange={(e) => {
                                    const newOptions = [...(field.options || [''])]
                                    newOptions[optIdx] = e.target.value
                                    updateCustomField(idx, { options: newOptions })
                                  }}
                                  placeholder={`Option ${optIdx + 1}`}
                                  className={`flex-1 ${smallInputCls}`}
                                />
                                {(field.options || ['']).length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const newOptions = (field.options || ['']).filter((_, i) => i !== optIdx)
                                      updateCustomField(idx, { options: newOptions })
                                    }}
                                    className="text-red-400 hover:text-red-600"
                                  >
                                    <X className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </div>
                            ))}
                            <button
                              type="button"
                              onClick={() => updateCustomField(idx, { options: [...(field.options || ['']), ''] })}
                              className="flex items-center gap-1 text-[10px] font-bold text-[#747878] dark:text-neutral-500 hover:text-[#1b1c1b] dark:hover:text-white"
                            >
                              <Plus className="h-3 w-3" /> {t.campaigns_add_option}
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Questionnaire tab */}
              {modalTab === 'questionnaire' && (
                <div className="space-y-5">
                  {/* Enable toggle */}
                  <div className="flex items-center justify-between rounded-xl border border-[#c4c7c7]/20 dark:border-neutral-700 px-4 py-3">
                    <div>
                      <p className="text-sm font-bold text-[#1b1c1b] dark:text-white">{t.campaigns_enable_questionnaire}</p>
                      <p className="text-xs text-[#747878] dark:text-neutral-500">{t.campaigns_enable_questionnaire_desc}</p>
                    </div>
                    <button onClick={() => setFormQuestionnaireEnabled(!formQuestionnaireEnabled)}>
                      {formQuestionnaireEnabled
                        ? <ToggleRight className="h-7 w-7 text-[#006c49]" />
                        : <ToggleLeft className="h-7 w-7 text-[#c4c7c7] dark:text-neutral-600" />}
                    </button>
                  </div>

                  {formQuestionnaireEnabled && (
                    <>
                      {/* Required toggle */}
                      <div className="flex items-center justify-between rounded-xl border border-[#c4c7c7]/20 dark:border-neutral-700 px-4 py-3">
                        <div>
                          <p className="text-sm font-bold text-[#1b1c1b] dark:text-white">{t.campaigns_questionnaire_required}</p>
                          <p className="text-xs text-[#747878] dark:text-neutral-500">{t.campaigns_questionnaire_required_desc}</p>
                        </div>
                        <button onClick={() => setFormQuestionnaireRequired(!formQuestionnaireRequired)}>
                          {formQuestionnaireRequired
                            ? <ToggleRight className="h-7 w-7 text-[#006c49]" />
                            : <ToggleLeft className="h-7 w-7 text-[#c4c7c7] dark:text-neutral-600" />}
                        </button>
                      </div>

                      {/* Qualifying toggle */}
                      <div className="flex items-center justify-between rounded-xl border border-[#c4c7c7]/20 dark:border-neutral-700 px-4 py-3">
                        <div>
                          <p className="text-sm font-bold text-[#1b1c1b] dark:text-white">{t.campaigns_auto_qualification}</p>
                          <p className="text-xs text-[#747878] dark:text-neutral-500">{t.campaigns_auto_qualification_desc}</p>
                        </div>
                        <button onClick={() => setFormQuestionnaireQualifying(!formQuestionnaireQualifying)}>
                          {formQuestionnaireQualifying
                            ? <ToggleRight className="h-7 w-7 text-[#006c49]" />
                            : <ToggleLeft className="h-7 w-7 text-[#c4c7c7] dark:text-neutral-600" />}
                        </button>
                      </div>

                      {/* Max eliminatory */}
                      {formQuestionnaireQualifying && (
                      <div>
                        <label className="block text-xs font-bold text-[#444748] dark:text-neutral-400 mb-1">{t.campaigns_max_eliminatory}</label>
                        <p className="text-[10px] text-[#747878] dark:text-neutral-500 mb-2">{t.campaigns_max_eliminatory_desc}</p>
                        <input type="number" min={0} value={formMaxEliminatory} onChange={(e) => setFormMaxEliminatory(Math.max(0, parseInt(e.target.value) || 0))} className={`w-24 ${smallInputCls}`} />
                      </div>
                      )}

                      {/* Questions builder */}
                      <div>
                        {/* En-tête collant : reste accessible pendant le défilement de la liste
                            (-mx/px identiques au padding du conteneur scrollable : 5 sur mobile, 8 au-delà) */}
                        <div className="sticky top-0 z-20 -mx-5 px-5 sm:-mx-8 sm:px-8 py-3 mb-3 bg-white dark:bg-neutral-900 border-b border-[#c4c7c7]/10 dark:border-neutral-800 flex items-center justify-between">
                          <label className="text-sm font-bold text-[#1b1c1b] dark:text-white flex items-center gap-2">
                            <ClipboardList className="h-4 w-4" /> Questions ({formQuestions.length})
                          </label>
                          <button onClick={addQuestion} className="flex items-center gap-1 text-xs font-bold text-[#1b1c1b] dark:text-white hover:text-[#006c49]">
                            <Plus className="h-3.5 w-3.5" /> {t.campaigns_add_question}
                          </button>
                        </div>

                        {formQuestions.length === 0 && (
                          <p className="text-xs text-[#747878] dark:text-neutral-500 italic">{t.campaigns_no_questions}</p>
                        )}

                        <div className="space-y-3">
                          {formQuestions.map((question, idx) => (
                            <div key={idx} className="rounded-xl border border-[#c4c7c7]/20 dark:border-neutral-700 p-4 space-y-3 bg-white/50 dark:bg-neutral-800/50">
                              {/* Row 1: Question text + required */}
                              <div className="flex items-start gap-2">
                                <span className="text-xs font-bold text-[#747878] dark:text-neutral-500 mt-2.5 flex-shrink-0 w-5">{idx + 1}.</span>
                                <input
                                  type="text"
                                  value={question.question_text}
                                  onChange={(e) => updateQuestion(idx, { question_text: e.target.value })}
                                  placeholder={t.campaigns_your_question}
                                  className={`flex-1 ${inputCls}`}
                                />
                                <button
                                  onClick={() => updateQuestion(idx, { is_required: !question.is_required })}
                                  className={`text-[10px] font-bold px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap mt-1 ${question.is_required ? 'bg-[#1b1c1b] text-white dark:bg-white dark:text-neutral-900' : 'bg-[#f5f3f2] text-[#747878] dark:bg-neutral-800 dark:text-neutral-500'}`}
                                >
                                  {question.is_required ? t.campaigns_required : t.campaigns_optional}
                                </button>
                              </div>

                              {/* Scoring toggle */}
                              {formQuestionnaireQualifying && (
                                <div className="flex items-center gap-2 ml-7">
                                  <button onClick={() => updateQuestion(idx, { counts_in_scoring: !question.counts_in_scoring })}>
                                    {question.counts_in_scoring
                                      ? <ToggleRight className="h-5 w-5 text-[#006c49]" />
                                      : <ToggleLeft className="h-5 w-5 text-[#c4c7c7] dark:text-neutral-600" />}
                                  </button>
                                  <span className={`text-[10px] font-bold ${question.counts_in_scoring ? 'text-[#006c49]' : 'text-[#747878] dark:text-neutral-500'}`}>
                                    {question.counts_in_scoring ? t.campaigns_counts_in_scoring : t.campaigns_out_of_scoring}
                                  </span>
                                </div>
                              )}

                              {/* Row 2: Type selector */}
                              <div className="flex items-center gap-2 ml-7">
                                <label className="text-[10px] font-bold text-[#747878] dark:text-neutral-500 uppercase tracking-wide flex-shrink-0">Type</label>
                                <select
                                  value={question.question_type}
                                  onChange={(e) => {
                                    const newType = e.target.value as QuestionConfig['question_type']
                                    const updates: Partial<QuestionConfig> = { question_type: newType }
                                    if (newType === 'text') { updates.options = []; updates.expected_answer = null; updates.eliminatory_answers = [] }
                                    else if (newType === 'multiple_choice' || newType === 'select') { updates.options = question.options.length > 0 ? question.options : ['']; updates.expected_answer = []; updates.eliminatory_answers = [] }
                                    else if (newType === 'number') { updates.options = []; updates.expected_answer = null; updates.eliminatory_answers = [] }
                                    updateQuestion(idx, updates)
                                  }}
                                  className={`${smallInputCls} text-[#1b1c1b] dark:text-white`}
                                >
                                  <option value="text">{t.campaigns_free_text}</option>
                                  <option value="select">{t.campaigns_single_select}</option>
                                  <option value="multiple_choice">{t.campaigns_multiple_choice}</option>
                                  <option value="number">{t.campaigns_number}</option>
                                </select>
                              </div>

                              {/* Row 3: Type-specific config */}
                              <div className="ml-7">
                                {question.question_type === 'text' && (
                                  <div className="flex items-center gap-2 text-xs text-[#b87500] bg-[#ffb95f]/10 rounded-lg px-3 py-2">
                                    <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0" />
                                    <span>{t.campaigns_text_no_auto_eval}</span>
                                  </div>
                                )}

                                {(question.question_type === 'select' || question.question_type === 'multiple_choice') && (
                                  <div className="space-y-3">
                                    {/* Options builder */}
                                    <div className="border-l-2 border-[#c4c7c7]/30 dark:border-neutral-700 pl-3 space-y-1.5">
                                      <p className="text-[10px] font-bold text-[#747878] dark:text-neutral-500 uppercase tracking-wide">{t.campaigns_answer_options}</p>
                                      {(question.options.length > 0 ? question.options : ['']).map((opt, optIdx) => (
                                        <div key={optIdx} className="flex items-center gap-1.5">
                                          <input
                                            type="text"
                                            value={opt}
                                            onChange={(e) => {
                                              const newOpts = [...question.options]; newOpts[optIdx] = e.target.value
                                              updateQuestion(idx, { options: newOpts })
                                            }}
                                            placeholder={`Option ${optIdx + 1}`}
                                            className={`flex-1 ${smallInputCls}`}
                                          />
                                          {question.options.length > 1 && (
                                            <button onClick={() => updateQuestion(idx, { options: question.options.filter((_, i) => i !== optIdx) })} className="text-red-400 hover:text-red-600">
                                              <X className="h-3.5 w-3.5" />
                                            </button>
                                          )}
                                        </div>
                                      ))}
                                      <button
                                        onClick={() => updateQuestion(idx, { options: [...question.options, ''] })}
                                        className="flex items-center gap-1 text-[10px] font-bold text-[#747878] dark:text-neutral-500 hover:text-[#1b1c1b] dark:hover:text-white"
                                      >
                                        <Plus className="h-3 w-3" /> {t.campaigns_add_option}
                                      </button>
                                    </div>

                                    {/* Expected answers */}
                                    {formQuestionnaireQualifying && question.options.filter(o => o.trim()).length > 0 && (
                                      <div className="border-l-2 border-emerald-300/50 pl-3 space-y-1">
                                        <p className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 uppercase tracking-wide">{t.campaigns_expected_answers}</p>
                                        <div className="flex flex-wrap gap-1.5">
                                          {question.options.filter(o => o.trim()).map((opt, optIdx) => {
                                            const expected = Array.isArray(question.expected_answer) ? question.expected_answer : []
                                            const isSelected = expected.includes(opt)
                                            return (
                                              <button
                                                key={optIdx}
                                                onClick={() => {
                                                  const newExpected = isSelected ? expected.filter((e: string) => e !== opt) : [...expected, opt]
                                                  updateQuestion(idx, { expected_answer: newExpected })
                                                }}
                                                className={`text-[10px] font-bold px-2.5 py-1 rounded-lg transition-colors ${isSelected ? 'bg-emerald-500 text-white' : 'bg-[#f5f3f2] text-[#747878] dark:bg-neutral-800 dark:text-neutral-500'}`}
                                              >
                                                {opt}
                                              </button>
                                            )
                                          })}
                                        </div>
                                      </div>
                                    )}

                                    {/* Eliminatory answers */}
                                    {formQuestionnaireQualifying && question.options.filter(o => o.trim()).length > 0 && (
                                      <div className="border-l-2 border-red-300/50 pl-3 space-y-1">
                                        <p className="text-[10px] font-bold text-red-500 dark:text-red-400 uppercase tracking-wide">{t.campaigns_eliminatory_answers}</p>
                                        <div className="flex flex-wrap gap-1.5">
                                          {question.options.filter(o => o.trim()).map((opt, optIdx) => {
                                            const elim = Array.isArray(question.eliminatory_answers) ? question.eliminatory_answers : []
                                            const isSelected = elim.includes(opt)
                                            return (
                                              <button
                                                key={optIdx}
                                                onClick={() => {
                                                  const newElim = isSelected ? elim.filter((e: string) => e !== opt) : [...elim, opt]
                                                  updateQuestion(idx, { eliminatory_answers: newElim })
                                                }}
                                                className={`text-[10px] font-bold px-2.5 py-1 rounded-lg transition-colors ${isSelected ? 'bg-red-500 text-white' : 'bg-[#f5f3f2] text-[#747878] dark:bg-neutral-800 dark:text-neutral-500'}`}
                                              >
                                                {opt}
                                              </button>
                                            )
                                          })}
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                )}

                                {formQuestionnaireQualifying && question.question_type === 'number' && (
                                  <div className="space-y-3">
                                    <div className="border-l-2 border-emerald-300/50 pl-3 space-y-1.5">
                                      <p className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 uppercase tracking-wide">{t.campaigns_expected_value}</p>
                                      <div className="flex items-center gap-2">
                                        <input
                                          type="number"
                                          value={typeof question.expected_answer === 'object' && question.expected_answer?.min !== undefined ? question.expected_answer.min : (question.expected_answer ?? '')}
                                          onChange={(e) => {
                                            const val = e.target.value
                                            const current = question.expected_answer
                                            if (typeof current === 'object' && current?.max !== undefined) {
                                              updateQuestion(idx, { expected_answer: { ...current, min: val ? parseFloat(val) : 0 } })
                                            } else {
                                              updateQuestion(idx, { expected_answer: val ? parseFloat(val) : null })
                                            }
                                          }}
                                          placeholder={t.campaigns_value_or_min}
                                          className={`min-w-0 flex-1 sm:flex-none sm:w-28 ${smallInputCls}`}
                                        />
                                        <span className="text-xs text-[#747878]">—</span>
                                        <input
                                          type="number"
                                          value={typeof question.expected_answer === 'object' && question.expected_answer?.max !== undefined ? question.expected_answer.max : ''}
                                          onChange={(e) => {
                                            const val = e.target.value
                                            const current = question.expected_answer
                                            if (val) {
                                              const min = typeof current === 'object' && current?.min !== undefined ? current.min : (typeof current === 'number' ? current : 0)
                                              updateQuestion(idx, { expected_answer: { min, max: parseFloat(val) } })
                                            } else {
                                              const min = typeof current === 'object' ? current?.min : current
                                              updateQuestion(idx, { expected_answer: min ?? null })
                                            }
                                          }}
                                          placeholder={t.campaigns_max_optional}
                                          className={`min-w-0 flex-1 sm:flex-none sm:w-28 ${smallInputCls}`}
                                        />
                                      </div>
                                    </div>
                                    <div className="border-l-2 border-red-300/50 pl-3 space-y-1.5">
                                      <p className="text-[10px] font-bold text-red-500 dark:text-red-400 uppercase tracking-wide">{t.campaigns_eliminatory_value}</p>
                                      <div className="flex items-center gap-2">
                                        <input
                                          type="number"
                                          value={Array.isArray(question.eliminatory_answers) && question.eliminatory_answers[0] !== undefined ? (typeof question.eliminatory_answers[0] === 'object' ? question.eliminatory_answers[0].min : question.eliminatory_answers[0]) : ''}
                                          onChange={(e) => {
                                            const val = e.target.value
                                            if (!val) { updateQuestion(idx, { eliminatory_answers: [] }); return }
                                            const current = question.eliminatory_answers[0]
                                            if (typeof current === 'object' && current?.max !== undefined) {
                                              updateQuestion(idx, { eliminatory_answers: [{ ...current, min: parseFloat(val) }] })
                                            } else {
                                              updateQuestion(idx, { eliminatory_answers: [parseFloat(val)] })
                                            }
                                          }}
                                          placeholder={t.campaigns_value_or_min}
                                          className={`min-w-0 flex-1 sm:flex-none sm:w-28 ${smallInputCls}`}
                                        />
                                        <span className="text-xs text-[#747878]">—</span>
                                        <input
                                          type="number"
                                          value={Array.isArray(question.eliminatory_answers) && typeof question.eliminatory_answers[0] === 'object' ? question.eliminatory_answers[0]?.max ?? '' : ''}
                                          onChange={(e) => {
                                            const val = e.target.value
                                            const current = question.eliminatory_answers[0]
                                            if (val) {
                                              const min = typeof current === 'object' ? current?.min : (typeof current === 'number' ? current : 0)
                                              updateQuestion(idx, { eliminatory_answers: [{ min: min ?? 0, max: parseFloat(val) }] })
                                            } else {
                                              const min = typeof current === 'object' ? current?.min : current
                                              updateQuestion(idx, { eliminatory_answers: min !== undefined && min !== null ? [min] : [] })
                                            }
                                          }}
                                          placeholder={t.campaigns_max_optional}
                                          className={`min-w-0 flex-1 sm:flex-none sm:w-28 ${smallInputCls}`}
                                        />
                                      </div>
                                    </div>
                                  </div>
                                )}
                              </div>

                              {/* Conditional display rule */}
                              <QuestionConditionalEditor
                                question={{
                                  client_id: question.client_id,
                                  question_text: question.question_text,
                                  question_type: question.question_type,
                                  options: question.options,
                                  sort_order: idx,
                                  conditional: question.conditional ?? null,
                                }}
                                allQuestions={formQuestions.map((q, i) => ({
                                  client_id: q.client_id,
                                  question_text: q.question_text,
                                  question_type: q.question_type,
                                  options: q.options,
                                  sort_order: i,
                                  conditional: q.conditional ?? null,
                                }))}
                                onChange={(rule) => updateQuestion(idx, { conditional: rule })}
                              />

                              {/* Row 4: Move + delete */}
                              <div className="flex items-center justify-between ml-7 pt-2 border-t border-[#c4c7c7]/10 dark:border-neutral-700">
                                <div className="flex items-center gap-1">
                                  <button
                                    onClick={() => moveQuestion(idx, -1)}
                                    disabled={idx === 0}
                                    className="p-1 text-[#747878] hover:text-[#1b1c1b] dark:hover:text-white disabled:opacity-20 disabled:cursor-not-allowed"
                                  >
                                    <ChevronUp className="h-4 w-4" />
                                  </button>
                                  <button
                                    onClick={() => moveQuestion(idx, 1)}
                                    disabled={idx === formQuestions.length - 1}
                                    className="p-1 text-[#747878] hover:text-[#1b1c1b] dark:hover:text-white disabled:opacity-20 disabled:cursor-not-allowed rotate-180"
                                  >
                                    <ChevronUp className="h-4 w-4" />
                                  </button>
                                </div>
                                <button onClick={() => removeQuestion(idx)} className="text-red-400 hover:text-red-600 p-1">
                                  <Trash2 className="h-4 w-4" />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* Booking / Assignation tab */}
              {modalTab === 'booking' && (
                <div className="space-y-5">
                  {/* Booking-specific fields (only with_rdv) */}
                  {formCaptureType === 'with_rdv' && (
                    <>
                      {/* Duration */}
                      <div>
                        <label className="block text-xs font-bold text-[#444748] dark:text-neutral-400 mb-2">{t.campaigns_booking_duration}</label>
                        <div className="grid grid-cols-3 gap-2 sm:flex sm:flex-wrap">
                          {BOOKING_DURATIONS.map(d => (
                            <button
                              key={d.value}
                              type="button"
                              onClick={() => setFormBookingDuration(d.value)}
                              className={`rounded-xl border px-4 py-2 text-sm font-bold transition-all ${
                                formBookingDuration === d.value
                                  ? 'bg-[#1b1c1b] text-white border-[#1b1c1b]'
                                  : 'bg-white dark:bg-neutral-800 text-[#444748] dark:text-neutral-400 border-[#c4c7c7]/30 dark:border-neutral-700 hover:border-[#c4c7c7]/60 dark:hover:border-neutral-500'
                              }`}
                            >
                              {d.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Title */}
                      <div>
                        <label className="block text-xs font-bold text-[#444748] dark:text-neutral-400 mb-2">{t.campaigns_booking_title_label}</label>
                        <input
                          type="text"
                          value={formBookingTitle}
                          onChange={(e) => setFormBookingTitle(e.target.value)}
                          placeholder="Ex: Appel découverte — {{lead_name}} × {{assignee_name}}"
                          className={inputCls}
                        />
                        <div className="flex flex-wrap gap-1.5 mt-2">
                          {[
                            { var: '{{lead_name}}', label: t.campaigns_var_lead_name },
                            { var: '{{assignee_name}}', label: t.campaigns_var_assignee_name },
                            { var: '{{formula_name}}', label: t.campaigns_var_formula_name },
                            { var: '{{campaign_name}}', label: t.campaigns_var_campaign_name },
                          ].map(v => (
                            <button
                              key={v.var}
                              type="button"
                              onClick={() => setFormBookingTitle(prev => prev + (prev && !prev.endsWith(' ') ? ' ' : '') + v.var)}
                              className="rounded-lg bg-[#f5f3f2] dark:bg-neutral-800 px-2 py-1 text-[10px] font-mono text-[#444748] dark:text-neutral-400 hover:bg-[#eae8e7] dark:hover:bg-neutral-700 transition-colors"
                              title={v.label}
                            >
                              {v.var}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Description */}
                      <div>
                        <label className="block text-xs font-bold text-[#444748] dark:text-neutral-400 mb-2">{t.campaigns_booking_desc_label}</label>
                        <textarea
                          value={formBookingDescription}
                          onChange={(e) => setFormBookingDescription(e.target.value)}
                          rows={3}
                          placeholder="Ex: Appel de qualification avec {{lead_name}}. Offre : {{formula_name}}"
                          className={`${inputCls} resize-none`}
                        />
                        <div className="flex flex-wrap gap-1.5 mt-2">
                          {[
                            { var: '{{lead_name}}', label: t.campaigns_var_lead_name },
                            { var: '{{lead_email}}', label: t.campaigns_var_lead_email },
                            { var: '{{lead_phone}}', label: t.campaigns_var_lead_phone },
                            { var: '{{assignee_name}}', label: t.campaigns_var_assignee_name },
                            { var: '{{formula_name}}', label: t.campaigns_var_formula_name },
                            { var: '{{campaign_name}}', label: t.campaigns_var_campaign_name },
                          ].map(v => (
                            <button
                              key={v.var}
                              type="button"
                              onClick={() => setFormBookingDescription(prev => prev + (prev && !prev.endsWith('\n') && !prev.endsWith(' ') ? ' ' : '') + v.var)}
                              className="rounded-lg bg-[#f5f3f2] dark:bg-neutral-800 px-2 py-1 text-[10px] font-mono text-[#444748] dark:text-neutral-400 hover:bg-[#eae8e7] dark:hover:bg-neutral-700 transition-colors"
                              title={v.label}
                            >
                              {v.var}
                            </button>
                          ))}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* Payment tab */}
              {modalTab === 'payment' && (
                <div className="space-y-6">
                  {/* Stripe integration toggle */}
                  <div className="flex items-center justify-between p-5 rounded-xl bg-[#f5f3f2] dark:bg-neutral-800">
                    <div className="flex items-center gap-3">
                      <CreditCard className="h-5 w-5 text-[#635bff]" />
                      <div>
                        <p className="text-sm font-bold text-[#1b1c1b] dark:text-white">{t.campaigns_stripe_integration}</p>
                        {!stripeConnected && (
                          <p className="text-[10px] text-[#ba1a1a] mt-0.5">{t.campaigns_stripe_not_connected}</p>
                        )}
                      </div>
                    </div>
                    <button
                      onClick={() => {
                        if (!stripeConnected) { setShowStripeConnectModal(true); return }
                        setFormStripeEnabled(!formStripeEnabled)
                      }}
                      className="relative"
                    >
                      <div className={`w-10 h-5 rounded-full relative p-1 cursor-pointer transition-colors ${formStripeEnabled && stripeConnected ? 'bg-[#635bff]/20' : 'bg-[#eae8e7] dark:bg-neutral-700'}`}>
                        <div className={`w-3 h-3 rounded-full absolute transition-all ${formStripeEnabled && stripeConnected ? 'bg-[#635bff] right-1' : 'bg-[#747878] left-1'}`} />
                      </div>
                    </button>
                  </div>

                  {!stripeConnected && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 dark:bg-amber-900/20 dark:border-amber-800 p-4 flex items-start gap-3">
                      <AlertTriangle className="h-4 w-4 text-amber-500 mt-0.5 shrink-0" />
                      <div>
                        <p className="text-xs text-amber-800 dark:text-amber-200">{t.campaigns_stripe_connect_first}</p>
                        <button onClick={() => setShowStripeConnectModal(true)} className="text-xs font-bold text-[#635bff] hover:underline mt-1">
                          {lang === 'fr' ? 'Connecter Stripe' : 'Connect Stripe'}
                        </button>
                      </div>
                    </div>
                  )}

                  {formStripeEnabled && stripeConnected && (
                    <>
                      {/* Price + Currency */}
                      <div className="grid grid-cols-2 gap-4">
                        <div>
                          <label className="block text-xs font-bold text-[#444748] dark:text-neutral-400 mb-2">{t.campaigns_stripe_price}</label>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={formStripePrice || ''}
                            onChange={(e) => setFormStripePrice(parseFloat(e.target.value) || 0)}
                            placeholder="0.00"
                            className={inputCls}
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-bold text-[#444748] dark:text-neutral-400 mb-2">{t.campaigns_stripe_currency}</label>
                          <div className="relative">
                            <select
                              value={formStripeCurrency}
                              onChange={(e) => setFormStripeCurrency(e.target.value)}
                              className={selectCls}
                            >
                              <option value="eur">EUR (€)</option>
                              <option value="usd">USD ($)</option>
                              <option value="gbp">GBP (£)</option>
                            </select>
                            <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#747878] pointer-events-none" />
                          </div>
                        </div>
                      </div>

                      {/* 2% fee notice */}
                      <div className="flex items-center gap-2 rounded-xl bg-[#635bff]/5 dark:bg-[#635bff]/10 px-4 py-3">
                        <Info className="h-4 w-4 text-[#635bff] shrink-0" />
                        <p className="text-xs text-[#635bff] font-medium">{t.campaigns_stripe_fee_notice}</p>
                      </div>

                      {/* Refund section (only for with_rdv) */}
                      {formCaptureType === 'with_rdv' && (
                        <div className="space-y-4 pt-2">
                          <div className="flex items-center justify-between">
                            <label className="text-xs font-bold text-[#444748] dark:text-neutral-400">{t.campaigns_refund_enabled}</label>
                            <button onClick={() => setFormRefundEnabled(!formRefundEnabled)} className="relative">
                              <div className={`w-10 h-5 rounded-full relative p-1 cursor-pointer transition-colors ${formRefundEnabled ? 'bg-[#006c49]/20' : 'bg-[#eae8e7] dark:bg-neutral-700'}`}>
                                <div className={`w-3 h-3 rounded-full absolute transition-all ${formRefundEnabled ? 'bg-[#006c49] right-1' : 'bg-[#747878] left-1'}`} />
                              </div>
                            </button>
                          </div>

                          {formRefundEnabled && (
                            <div className="space-y-3 pl-1">
                              <label className="block text-[10px] font-black uppercase tracking-[0.2em] text-[#747878] dark:text-neutral-500">{t.campaigns_refund_tiers}</label>
                              {formRefundTiers.map((tier, idx) => (
                                <div key={idx} className="flex flex-wrap sm:flex-nowrap items-center gap-x-1.5 sm:gap-x-2 gap-y-1">
                                  <input
                                    type="number"
                                    min="0"
                                    value={tier.days}
                                    onChange={(e) => {
                                      const tiers = [...formRefundTiers]
                                      tiers[idx] = { ...tiers[idx], days: parseInt(e.target.value) || 0 }
                                      setFormRefundTiers(tiers)
                                    }}
                                    className={`${smallInputCls} w-12 sm:w-16 text-center`}
                                  />
                                  <span className="text-[10px] text-[#444748] dark:text-neutral-400 whitespace-nowrap">{t.campaigns_refund_days_before}</span>
                                  <span className="text-[#444748]/30">→</span>
                                  <input
                                    type="number"
                                    min="0"
                                    max="100"
                                    value={tier.percent}
                                    onChange={(e) => {
                                      const tiers = [...formRefundTiers]
                                      tiers[idx] = { ...tiers[idx], percent: parseInt(e.target.value) || 0 }
                                      setFormRefundTiers(tiers)
                                    }}
                                    className={`${smallInputCls} w-12 sm:w-16 text-center`}
                                  />
                                  <span className="text-[10px] text-[#444748] dark:text-neutral-400">{t.campaigns_refund_percent}</span>
                                  <button
                                    type="button"
                                    onClick={() => setFormRefundTiers(formRefundTiers.filter((_, i) => i !== idx))}
                                    className="p-1 text-[#ba1a1a]/60 hover:text-[#ba1a1a] transition-colors"
                                    title={t.campaigns_refund_remove_tier}
                                  >
                                    <Minus className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              ))}
                              <button
                                type="button"
                                onClick={() => setFormRefundTiers([...formRefundTiers, { days: 7, percent: 100 }])}
                                className="text-xs font-bold text-[#006c49] hover:underline flex items-center gap-1"
                              >
                                <Plus className="h-3 w-3" /> {t.campaigns_refund_add_tier}
                              </button>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Reschedule section (only for with_rdv) */}
                      {formCaptureType === 'with_rdv' && (
                        <div className="space-y-4 pt-2">
                          <div className="flex items-center justify-between">
                            <label className="text-xs font-bold text-[#444748] dark:text-neutral-400">{t.campaigns_reschedule_enabled}</label>
                            <button onClick={() => setFormRescheduleEnabled(!formRescheduleEnabled)} className="relative">
                              <div className={`w-10 h-5 rounded-full relative p-1 cursor-pointer transition-colors ${formRescheduleEnabled ? 'bg-[#006c49]/20' : 'bg-[#eae8e7] dark:bg-neutral-700'}`}>
                                <div className={`w-3 h-3 rounded-full absolute transition-all ${formRescheduleEnabled ? 'bg-[#006c49] right-1' : 'bg-[#747878] left-1'}`} />
                              </div>
                            </button>
                          </div>

                          {formRescheduleEnabled && (
                            <div className="space-y-3 pl-1">
                              <div className="flex gap-3">
                                <button
                                  type="button"
                                  onClick={() => setFormReschedulePaid(false)}
                                  className={`flex-1 py-3 rounded-xl text-sm font-bold transition-all ${
                                    !formReschedulePaid
                                      ? 'bg-[#006c49]/10 text-[#006c49] border-2 border-[#006c49]'
                                      : 'bg-[#f5f3f2] dark:bg-neutral-800 text-[#444748] dark:text-neutral-400 border border-[#c4c7c7]/30 dark:border-neutral-700'
                                  }`}
                                >
                                  {t.campaigns_reschedule_free}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setFormReschedulePaid(true)}
                                  className={`flex-1 py-3 rounded-xl text-sm font-bold transition-all ${
                                    formReschedulePaid
                                      ? 'bg-[#635bff]/10 text-[#635bff] border-2 border-[#635bff]'
                                      : 'bg-[#f5f3f2] dark:bg-neutral-800 text-[#444748] dark:text-neutral-400 border border-[#c4c7c7]/30 dark:border-neutral-700'
                                  }`}
                                >
                                  {t.campaigns_reschedule_paid}
                                </button>
                              </div>
                              {formReschedulePaid && (
                                <div className="grid grid-cols-2 gap-4">
                                  <div>
                                    <label className="block text-xs font-bold text-[#444748] dark:text-neutral-400 mb-2">{t.campaigns_reschedule_price}</label>
                                    <input
                                      type="number"
                                      min="0"
                                      step="0.01"
                                      value={formReschedulePrice || ''}
                                      onChange={(e) => setFormReschedulePrice(parseFloat(e.target.value) || 0)}
                                      placeholder="0.00"
                                      className={inputCls}
                                    />
                                  </div>
                                  <div>
                                    <label className="block text-xs font-bold text-[#444748] dark:text-neutral-400 mb-2">{t.campaigns_stripe_currency}</label>
                                    <div className="relative">
                                      <select
                                        value={formRescheduleCurrency}
                                        onChange={(e) => setFormRescheduleCurrency(e.target.value)}
                                        className={selectCls}
                                      >
                                        <option value="eur">EUR (€)</option>
                                        <option value="usd">USD ($)</option>
                                        <option value="gbp">GBP (£)</option>
                                      </select>
                                      <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#747878] pointer-events-none" />
                                    </div>
                                  </div>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="flex justify-end gap-3 bg-[#f5f3f2] dark:bg-neutral-800 px-5 sm:px-6 pt-3 sm:pt-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-4 flex-shrink-0 sm:rounded-b-2xl">
              <button onClick={() => { setIsModalOpen(false); resetForm() }} className="flex-1 sm:flex-none rounded-full border border-[#c4c7c7]/30 dark:border-neutral-700 px-5 py-2.5 text-sm font-bold text-[#444748] dark:text-neutral-300 hover:bg-white dark:hover:bg-neutral-800 transition-colors">
                {t.common_cancel}
              </button>
              <button onClick={handleSave} disabled={saving} className="flex-1 sm:flex-none flex items-center justify-center gap-2 rounded-full bg-[#1b1c1b] px-5 py-2.5 text-sm font-bold text-white hover:scale-105 active:scale-95 transition-all disabled:opacity-50">
                {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                {editingCampaign ? t.campaigns_save : t.campaigns_create}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Embed Code Modal (Iframe & Popup) */}
      {embedModalCampaign && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 backdrop-blur-sm p-0 sm:p-4">
          <div className="w-full sm:max-w-5xl max-h-[92dvh] sm:max-h-[92vh] flex flex-col rounded-t-3xl sm:rounded-2xl overflow-hidden sm:overflow-visible bg-white dark:bg-neutral-900 shadow-[0_20px_40px_rgba(27,28,27,0.08)]" style={{ boxShadow: 'inset 0 0 0 1px rgba(196,199,199,0.1), 0 20px 40px rgba(27,28,27,0.08)' }}>
            {/* Poignée de la feuille (mobile) */}
            <div className="sm:hidden mx-auto mt-2 h-1 w-10 rounded-full bg-stone-300 dark:bg-neutral-700 flex-shrink-0" />
            {/* Header */}
            <div className="flex items-start sm:items-center justify-between gap-3 sm:gap-0 px-5 sm:px-8 pt-3 pb-3 sm:py-5 flex-shrink-0">
              <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-5 min-w-0 flex-1 sm:flex-initial">
                <div className="min-w-0">
                  <h3 className="text-lg sm:text-xl font-extrabold text-[#1b1c1b] dark:text-white max-sm:truncate" style={{ fontFamily: 'Manrope, sans-serif' }}>{embedModalCampaign.name}</h3>
                  <p className="text-xs text-[#444748] dark:text-neutral-400 mt-0.5">{embedModalFormat === 'page' ? t.campaigns_embed_page_desc : t.campaigns_embed_integrate_desc}</p>
                </div>
                {/* Format toggle — contrôle segmenté pleine largeur sur mobile */}
                <div className="grid grid-cols-4 sm:flex rounded-full bg-[#f5f3f2] dark:bg-neutral-800 p-1 sm:ml-4 shrink-0">
                  <button
                    onClick={() => setEmbedModalFormat('page')}
                    className={`flex items-center justify-center gap-1 sm:gap-1.5 px-2 sm:px-4 py-2 text-xs font-bold rounded-full transition-all ${
                      embedModalFormat === 'page' ? 'bg-[#1b1c1b] text-white shadow-lg' : 'text-[#444748] dark:text-neutral-400 hover:text-[#1b1c1b] dark:hover:text-white'
                    }`}
                  >
                    <Monitor className="h-3.5 w-3.5" /> Page
                  </button>
                  <button
                    onClick={() => setEmbedModalFormat('iframe')}
                    className={`flex items-center justify-center gap-1 sm:gap-1.5 px-2 sm:px-4 py-2 text-xs font-bold rounded-full transition-all ${
                      embedModalFormat === 'iframe' ? 'bg-[#1b1c1b] text-white shadow-lg' : 'text-[#444748] dark:text-neutral-400 hover:text-[#1b1c1b] dark:hover:text-white'
                    }`}
                  >
                    <Layers className="h-3.5 w-3.5" /> Iframe
                  </button>
                  <button
                    onClick={() => setEmbedModalFormat('popup')}
                    className={`flex items-center justify-center gap-1 sm:gap-1.5 px-2 sm:px-4 py-2 text-xs font-bold rounded-full transition-all ${
                      embedModalFormat === 'popup' ? 'bg-[#1b1c1b] text-white shadow-lg' : 'text-[#444748] dark:text-neutral-400 hover:text-[#1b1c1b] dark:hover:text-white'
                    }`}
                  >
                    <MessageSquare className="h-3.5 w-3.5" /> Popup
                  </button>
                  <button
                    onClick={() => setEmbedModalFormat('bubble')}
                    className={`flex items-center justify-center gap-1 sm:gap-1.5 px-2 sm:px-4 py-2 text-xs font-bold rounded-full transition-all ${
                      embedModalFormat === 'bubble' ? 'bg-[#1b1c1b] text-white shadow-lg' : 'text-[#444748] dark:text-neutral-400 hover:text-[#1b1c1b] dark:hover:text-white'
                    }`}
                  >
                    <MessageCircle className="h-3.5 w-3.5" /> {t.campaigns_bubble}
                  </button>
                </div>
              </div>
              <button onClick={() => setEmbedModalCampaign(null)} aria-label={t.common_close} className="shrink-0 p-2 -mr-2 sm:mr-0 rounded-full text-[#444748]/60 max-sm:dark:text-neutral-400 sm:text-[#444748]/40 hover:text-[#1b1c1b] dark:hover:text-white hover:bg-[#f5f3f2] dark:hover:bg-neutral-800 transition-colors">
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Choix de la source : chaque source a son propre lien et son propre code */}
            {(embedModalCampaign.sources?.length || 0) > 0 && (
              <div className="px-5 sm:px-8 pb-3 flex-shrink-0">
                <p className="text-[10px] font-bold uppercase tracking-widest text-[#444748]/60 dark:text-neutral-500 mb-2 ml-1">{lang === 'fr' ? 'Lien pour la source' : 'Link for source'}</p>
                <div className="flex gap-1.5 overflow-x-auto pb-1 -mx-1 px-1">
                  {[{ key: null as string | null, name: embedModalCampaign.source || 'Direct' }, ...(embedModalCampaign.sources || [])].map((src) => (
                    <button
                      key={src.key || '__main__'}
                      onClick={() => setEmbedSourceKey(src.key)}
                      className={`shrink-0 rounded-full px-4 py-2 text-xs font-bold transition-all ${
                        embedSourceKey === src.key ? 'bg-[#006c49] text-white shadow' : 'bg-[#f5f3f2] dark:bg-neutral-800 text-[#444748] dark:text-neutral-300 hover:bg-[#eae8e7] dark:hover:bg-neutral-700'
                      }`}
                    >
                      {src.name}{!src.key && <span className="ml-1 font-normal opacity-70">{lang === 'fr' ? '(principale)' : '(main)'}</span>}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Tabs - hidden for page format */}
            {embedModalFormat !== 'page' && (
              <div className="grid grid-cols-2 sm:flex px-5 sm:px-8 pb-2 sm:pb-0 flex-shrink-0 gap-1">
                <button
                  onClick={() => setEmbedTab('code')}
                  className={`flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-bold rounded-full transition-all ${
                    embedTab === 'code' ? 'bg-[#1b1c1b] text-white' : 'text-[#444748] dark:text-neutral-400 hover:bg-[#f5f3f2] dark:hover:bg-neutral-800'
                  }`}
                >
                  <Code className="h-4 w-4" /> {t.campaigns_code_tuto}
                </button>
                <button
                  onClick={() => setEmbedTab('style')}
                  className={`flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-bold rounded-full transition-all ${
                    embedTab === 'style' ? 'bg-[#1b1c1b] text-white' : 'text-[#444748] dark:text-neutral-400 hover:bg-[#f5f3f2] dark:hover:bg-neutral-800'
                  }`}
                >
                  <Paintbrush className="h-4 w-4" /> {t.campaigns_customize}
                </button>
              </div>
            )}

            {/* Content */}
            <div className="flex-1 overflow-y-auto overscroll-contain">

              {/* PAGE FORMAT */}
              {embedModalFormat === 'page' && (
                <div className="p-5 sm:p-8 space-y-5 sm:space-y-6">
                  {/* Link + Copy — l'URL occupe sa propre ligne sur mobile */}
                  <div>
                    <label className="text-[10px] font-bold uppercase tracking-widest text-[#444748]/60 dark:text-neutral-500 mb-2.5 block ml-1">{t.campaigns_capture_page_link}</label>
                    <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                      <div className="w-full sm:w-auto min-w-0 flex-1 basis-full sm:basis-0 block sm:flex items-center rounded-full bg-[#f5f3f2] dark:bg-neutral-800 px-4 sm:px-5 py-2.5 sm:py-3 text-xs sm:text-sm text-[#444748] dark:text-neutral-300 font-mono truncate">
                        {getCaptureUrl(embedModalCampaign.slug)}
                      </div>
                      <button
                        onClick={() => copyToClipboard(getCaptureUrl(embedModalCampaign.slug), t.campaigns_link)}
                        className="flex-1 sm:flex-none justify-center flex items-center gap-1.5 rounded-full bg-[#1b1c1b] px-5 py-3 text-sm font-bold text-white hover:scale-105 active:scale-95 transition-all flex-shrink-0"
                      >
                        <Copy className="h-4 w-4" /> {t.common_copy}
                      </button>
                      <a
                        href={getCaptureUrl(embedModalCampaign.slug)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex-1 sm:flex-none justify-center flex items-center gap-1.5 rounded-full bg-[#f5f3f2] dark:bg-neutral-800 px-5 py-3 text-sm font-bold text-[#1b1c1b] dark:text-white hover:bg-[#eae8e7] dark:hover:bg-neutral-700 transition-colors flex-shrink-0"
                      >
                        <ExternalLink className="h-4 w-4" /> {t.campaigns_open}
                      </a>
                    </div>
                  </div>

                  {/* Style customization for page */}
                  {/* Sur mobile : réglages à fleur de feuille puis aperçu (pas de carte dans une carte) */}
                  <div className="flex flex-col gap-5 md:gap-0 md:flex-row rounded-2xl overflow-hidden md:min-h-[450px] md:bg-[#f5f3f2] md:dark:bg-neutral-800">
                    {/* Left: Controls (au-dessus de l'aperçu sur mobile) */}
                    <div className="md:w-[260px] flex-shrink-0 md:p-6 space-y-4 md:space-y-5 md:overflow-y-auto md:bg-white md:dark:bg-neutral-900 rounded-2xl md:m-1">
                      <h4 className="text-sm font-extrabold text-[#1b1c1b] dark:text-white flex items-center gap-2" style={{ fontFamily: 'Manrope, sans-serif' }}>
                        <Palette className="h-4 w-4 text-[#006c49]" /> {t.campaigns_customize}
                      </h4>

                      {/* Font */}
                      <div>
                        <label className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-[#444748]/60 dark:text-neutral-500 mb-2">
                          <Type className="h-3.5 w-3.5" /> {t.campaigns_font}
                        </label>
                        <select
                          value={styleFont}
                          onChange={(e) => setStyleFont(e.target.value)}
                          className="w-full rounded-full bg-[#f5f3f2] dark:bg-neutral-800 px-4 py-2.5 text-xs text-[#1b1c1b] dark:text-white font-medium focus:ring-1 focus:ring-[#006c49] focus:outline-none appearance-none cursor-pointer"
                        >
                          {FONTS.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
                        </select>
                      </div>

                      {/* Primary color */}
                      <div>
                        <label className="text-[10px] font-bold uppercase tracking-widest text-[#444748]/60 dark:text-neutral-500 mb-2 block">{t.campaigns_primary_color}</label>
                        <div className="flex items-center gap-2">
                          <input type="color" value={stylePrimaryColor} onChange={(e) => setStylePrimaryColor(e.target.value)} className="h-8 w-8 rounded-full border-0 cursor-pointer" />
                          <input type="text" value={stylePrimaryColor} onChange={(e) => setStylePrimaryColor(e.target.value)} className="flex-1 rounded-full bg-[#f5f3f2] dark:bg-neutral-800 px-3 py-1.5 text-xs text-[#1b1c1b] dark:text-white font-mono focus:ring-1 focus:ring-[#006c49] focus:outline-none" />
                        </div>
                      </div>

                      {/* Background color */}
                      <div>
                        <label className="text-[10px] font-bold uppercase tracking-widest text-[#444748]/60 dark:text-neutral-500 mb-2 block">{t.campaigns_background}</label>
                        <div className="flex items-center gap-2">
                          <input type="color" value={styleBgColor} onChange={(e) => setStyleBgColor(e.target.value)} className="h-8 w-8 rounded-full border-0 cursor-pointer" />
                          <input type="text" value={styleBgColor} onChange={(e) => setStyleBgColor(e.target.value)} className="flex-1 rounded-full bg-[#f5f3f2] dark:bg-neutral-800 px-3 py-1.5 text-xs text-[#1b1c1b] dark:text-white font-mono focus:ring-1 focus:ring-[#006c49] focus:outline-none" />
                        </div>
                      </div>

                      {/* Text color */}
                      <div>
                        <label className="text-[10px] font-bold uppercase tracking-widest text-[#444748]/60 dark:text-neutral-500 mb-2 block">{t.campaigns_text_color}</label>
                        <div className="flex items-center gap-2">
                          <input type="color" value={styleTextColor} onChange={(e) => setStyleTextColor(e.target.value)} className="h-8 w-8 rounded-full border-0 cursor-pointer" />
                          <input type="text" value={styleTextColor} onChange={(e) => setStyleTextColor(e.target.value)} className="flex-1 rounded-full bg-[#f5f3f2] dark:bg-neutral-800 px-3 py-1.5 text-xs text-[#1b1c1b] dark:text-white font-mono focus:ring-1 focus:ring-[#006c49] focus:outline-none" />
                        </div>
                      </div>

                      {/* Border radius */}
                      <div>
                        <label className="text-[10px] font-bold uppercase tracking-widest text-[#444748]/60 dark:text-neutral-500 mb-2 block">{t.campaigns_border_radius} — {styleRadius}px</label>
                        <input type="range" min={0} max={24} value={styleRadius} onChange={(e) => setStyleRadius(Number(e.target.value))} className="w-full accent-[#006c49]" />
                        <div className="flex justify-between text-[10px] text-[#444748]/40 dark:text-neutral-600 font-bold">
                          <span>{t.campaigns_square}</span><span>{t.campaigns_rounded}</span>
                        </div>
                      </div>

                      {/* Layout */}
                      <div>
                        <label className="text-[10px] font-bold uppercase tracking-widest text-[#444748]/60 dark:text-neutral-500 mb-2 block">{t.campaigns_layout}</label>
                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            onClick={() => setStyleLayout('vertical')}
                            className={`flex flex-col items-center gap-1.5 rounded-xl py-2.5 px-2 text-[10px] font-bold transition-all ${
                              styleLayout === 'vertical' ? 'bg-[#1b1c1b] text-white' : 'bg-[#f5f3f2] dark:bg-neutral-800 text-[#444748] dark:text-neutral-400 hover:bg-[#eae8e7] dark:hover:bg-neutral-700'
                            }`}
                          >
                            <div className="flex flex-col gap-0.5 w-5">
                              <div className={`h-3 rounded-sm ${styleLayout === 'vertical' ? 'bg-white/40' : 'bg-[#444748]/20'}`} />
                              <div className={`h-5 rounded-sm ${styleLayout === 'vertical' ? 'bg-white/40' : 'bg-[#444748]/20'}`} />
                            </div>
                            {t.campaigns_vertical}
                          </button>
                          <button
                            onClick={() => setStyleLayout('horizontal')}
                            className={`flex flex-col items-center gap-1.5 rounded-xl py-2.5 px-2 text-[10px] font-bold transition-all ${
                              styleLayout === 'horizontal' ? 'bg-[#1b1c1b] text-white' : 'bg-[#f5f3f2] dark:bg-neutral-800 text-[#444748] dark:text-neutral-400 hover:bg-[#eae8e7] dark:hover:bg-neutral-700'
                            }`}
                          >
                            <div className="flex gap-0.5 w-8">
                              <div className={`h-5 flex-1 rounded-sm ${styleLayout === 'horizontal' ? 'bg-white/40' : 'bg-[#444748]/20'}`} />
                              <div className={`h-5 flex-1 rounded-sm ${styleLayout === 'horizontal' ? 'bg-white/40' : 'bg-[#444748]/20'}`} />
                            </div>
                            {t.campaigns_horizontal}
                          </button>
                        </div>
                      </div>

                      {/* Styled link copy */}
                      <button
                        onClick={() => {
                          const params = new URLSearchParams()
                          if (stylePrimaryColor !== '#2563eb') params.set('pc', stylePrimaryColor.replace('#', ''))
                          if (styleBgColor !== '#ffffff') params.set('bg', styleBgColor.replace('#', ''))
                          if (styleTextColor !== '#0f172a') params.set('tc', styleTextColor.replace('#', ''))
                          if (styleRadius !== 12) params.set('br', String(styleRadius))
                          if (styleFont !== 'Inter, system-ui, sans-serif') params.set('font', styleFont.split(',')[0].trim())
                          if (styleLayout === 'horizontal') params.set('layout', 'horizontal')
                          const url = params.toString() ? `${getCaptureUrl(embedModalCampaign.slug)}${embedSourceKey ? '&' : '?'}${params.toString()}` : getCaptureUrl(embedModalCampaign.slug)
                          copyToClipboard(url, t.campaigns_custom_link)
                        }}
                        className="w-full flex items-center justify-center gap-2 rounded-full bg-[#1b1c1b] px-4 py-3 text-sm font-bold text-white hover:scale-[1.02] active:scale-95 transition-all"
                      >
                        <Copy className="h-4 w-4" /> {t.campaigns_copy_custom_link}
                      </button>
                    </div>

                    {/* Right: Preview */}
                    <div className="flex-1 md:p-5 flex flex-col">
                      <p className="text-[10px] font-bold uppercase tracking-widest text-[#444748]/40 mb-3 flex items-center gap-1.5">
                        <Eye className="h-3.5 w-3.5" /> {t.campaigns_live_preview}
                      </p>
                      <div className="flex-1 rounded-2xl overflow-hidden shadow-[0_20px_40px_rgba(27,28,27,0.04)] bg-white">
                        <iframe
                          src={(() => {
                            const params = new URLSearchParams()
                            if (stylePrimaryColor !== '#2563eb') params.set('pc', stylePrimaryColor.replace('#', ''))
                            if (styleBgColor !== '#ffffff') params.set('bg', styleBgColor.replace('#', ''))
                            if (styleTextColor !== '#0f172a') params.set('tc', styleTextColor.replace('#', ''))
                            if (styleRadius !== 12) params.set('br', String(styleRadius))
                            if (styleFont !== 'Inter, system-ui, sans-serif') params.set('font', styleFont.split(',')[0].trim())
                            if (styleLayout === 'horizontal') params.set('layout', 'horizontal')
                            return params.toString() ? `${getCaptureUrl(embedModalCampaign.slug)}${embedSourceKey ? '&' : '?'}${params.toString()}` : getCaptureUrl(embedModalCampaign.slug)
                          })()}
                          className="w-full h-full min-h-[450px]"
                          style={{ border: 'none' }}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {embedModalFormat !== 'page' && embedTab === 'code' && (
                <div className="p-5 sm:p-8 space-y-5 sm:space-y-6">
                  {/* Tutorial */}
                  <div className="rounded-2xl bg-[#f5f3f2] dark:bg-neutral-800 p-4 sm:p-6">
                    <h4 className="text-sm font-extrabold text-[#1b1c1b] dark:text-white mb-3 flex items-center gap-2" style={{ fontFamily: 'Manrope, sans-serif' }}>
                      <Eye className="h-4 w-4 text-[#006c49]" /> {t.campaigns_how_it_works}
                    </h4>
                    {embedModalFormat === 'popup' ? (
                      <ol className="text-xs text-[#444748] dark:text-neutral-400 space-y-2.5">
                        {[
                          `${t.campaigns_popup_step1_prefix}${embedModalCampaign.popup_delay ? `${t.campaigns_popup_step1_after} ${embedModalCampaign.popup_delay} ${t.campaigns_popup_step1_seconds}` : t.campaigns_popup_step1_instant}${t.campaigns_popup_step1_suffix}`,
                          t.campaigns_popup_step2,
                          t.campaigns_popup_step3,
                          t.campaigns_popup_step4,
                        ].map((step, i) => (
                          <li key={i} className="flex items-start gap-3">
                            <span className="w-6 h-6 rounded-full bg-[#1b1c1b] text-white text-[10px] font-bold flex items-center justify-center flex-shrink-0 mt-0.5">{i + 1}</span>
                            <span>{step}</span>
                          </li>
                        ))}
                        <li className="flex items-start gap-3">
                          <span className="w-6 h-6 rounded-full bg-[#1b1c1b] text-white text-[10px] font-bold flex items-center justify-center flex-shrink-0 mt-0.5">5</span>
                          <span>{t.campaigns_popup_step5_prefix} <code className="bg-white px-1.5 py-0.5 rounded-full text-[#006c49] font-mono text-[10px]">{'</body>'}</code> {t.campaigns_popup_step5_suffix}</span>
                        </li>
                      </ol>
                    ) : (
                      <ol className="text-xs text-[#444748] dark:text-neutral-400 space-y-2.5">
                        {[
                          ...(embedModalFormat === 'bubble'
                            ? [t.campaigns_bubble_step1, t.campaigns_bubble_step2, t.campaigns_bubble_step3, t.campaigns_bubble_step4]
                            : [t.campaigns_iframe_step1, t.campaigns_iframe_step2, t.campaigns_iframe_step3, t.campaigns_iframe_step4]),
                        ].map((step, i) => (
                          <li key={i} className="flex items-start gap-3">
                            <span className="w-6 h-6 rounded-full bg-[#1b1c1b] text-white text-[10px] font-bold flex items-center justify-center flex-shrink-0 mt-0.5">{i + 1}</span>
                            <span>{step}</span>
                          </li>
                        ))}
                      </ol>
                    )}
                  </div>

                  {/* Code block */}
                  <div>
                    <div className="flex items-center justify-between gap-3 sm:gap-0 mb-3">
                      <label className="min-w-0 text-[10px] font-bold uppercase tracking-widest text-[#444748]/60 dark:text-neutral-500">{t.campaigns_code_to_embed}</label>
                      <button
                        onClick={() => copyToClipboard(currentEmbedCode, `Code ${currentEmbedName}`)}
                        className="shrink-0 flex items-center gap-1.5 rounded-full bg-[#1b1c1b] px-4 py-2 text-xs font-bold text-white hover:scale-105 active:scale-95 transition-all"
                      >
                        <Copy className="h-3.5 w-3.5" /> {t.campaigns_copy_code}
                      </button>
                    </div>
                    <pre className="rounded-2xl bg-[#1b1c1b] p-4 sm:p-5 text-[11px] sm:text-xs text-[#006c49] overflow-x-auto max-h-[250px] overflow-y-auto whitespace-pre-wrap break-all font-mono">
                      {currentEmbedCode}
                    </pre>
                  </div>

                  {/* Quick copy other format */}
                  <div className="flex gap-3">
                    <button
                      onClick={() => copyToClipboard(getCaptureUrl(embedModalCampaign.slug), t.campaigns_full_page_link)}
                      className="flex-1 flex items-center justify-center gap-2 rounded-full bg-[#f5f3f2] dark:bg-neutral-800 px-5 py-3 text-sm font-bold text-[#1b1c1b] dark:text-white hover:bg-[#eae8e7] dark:hover:bg-neutral-700 transition-colors"
                    >
                      <Monitor className="h-4 w-4" /> {t.campaigns_copy_full_page_link}
                    </button>
                  </div>
                </div>
              )}

              {embedModalFormat !== 'page' && embedTab === 'style' && (
                <div className="flex flex-col md:flex-row md:min-h-[500px]">
                  {/* Left: Controls (au-dessus de l'aperçu sur mobile) */}
                  <div className="md:w-[280px] flex-shrink-0 p-5 md:p-6 space-y-4 md:space-y-5 overflow-y-auto bg-white dark:bg-neutral-900">
                    <h4 className="text-sm font-extrabold text-[#1b1c1b] dark:text-white flex items-center gap-2" style={{ fontFamily: 'Manrope, sans-serif' }}>
                      <Palette className="h-4 w-4 text-[#006c49]" /> {t.campaigns_style}
                    </h4>

                    {/* Texte à côté de la bulle */}
                    {embedModalFormat === 'bubble' && (
                      <div>
                        <label htmlFor="bubble-text" className="text-[10px] font-bold uppercase tracking-widest text-[#444748]/60 dark:text-neutral-500 mb-2 block">{t.campaigns_bubble_text}</label>
                        <input
                          id="bubble-text"
                          type="text"
                          value={bubbleText}
                          maxLength={BUBBLE_TEXT_MAX}
                          onChange={(e) => setBubbleText(e.target.value)}
                          className="w-full rounded-full bg-[#f5f3f2] dark:bg-neutral-800 px-4 py-2.5 text-xs text-[#1b1c1b] dark:text-white font-medium focus:ring-1 focus:ring-[#006c49] focus:outline-none"
                        />
                        <p className="text-[11px] text-[#444748]/60 dark:text-neutral-500 mt-1.5">{t.campaigns_bubble_text_hint}</p>
                      </div>
                    )}

                    {/* Font */}
                    <div>
                      <label className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-[#444748]/60 dark:text-neutral-500 mb-2">
                        <Type className="h-3.5 w-3.5" /> {t.campaigns_font}
                      </label>
                      <select
                        value={styleFont}
                        onChange={(e) => setStyleFont(e.target.value)}
                        className="w-full rounded-full bg-[#f5f3f2] dark:bg-neutral-800 px-4 py-2.5 text-xs text-[#1b1c1b] dark:text-white font-medium focus:ring-1 focus:ring-[#006c49] focus:outline-none appearance-none cursor-pointer"
                      >
                        {FONTS.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
                      </select>
                    </div>

                    {/* Primary color */}
                    <div>
                      <label className="text-[10px] font-bold uppercase tracking-widest text-[#444748]/60 dark:text-neutral-500 mb-2 block">{t.campaigns_primary_color}</label>
                      <div className="flex items-center gap-2">
                        <input
                          type="color"
                          value={stylePrimaryColor}
                          onChange={(e) => setStylePrimaryColor(e.target.value)}
                          className="h-8 w-8 rounded-full border-0 cursor-pointer"
                        />
                        <input
                          type="text"
                          value={stylePrimaryColor}
                          onChange={(e) => setStylePrimaryColor(e.target.value)}
                          className="flex-1 rounded-full bg-[#f5f3f2] dark:bg-neutral-800 px-3 py-1.5 text-xs text-[#1b1c1b] dark:text-white font-mono focus:ring-1 focus:ring-[#006c49] focus:outline-none"
                        />
                      </div>
                    </div>

                    {/* Background color */}
                    <div>
                      <label className="text-[10px] font-bold uppercase tracking-widest text-[#444748]/60 dark:text-neutral-500 mb-2 block">{t.campaigns_background}</label>
                      <div className="flex items-center gap-2">
                        <input
                          type="color"
                          value={styleBgColor}
                          onChange={(e) => setStyleBgColor(e.target.value)}
                          className="h-8 w-8 rounded-full border-0 cursor-pointer"
                        />
                        <input
                          type="text"
                          value={styleBgColor}
                          onChange={(e) => setStyleBgColor(e.target.value)}
                          className="flex-1 rounded-full bg-[#f5f3f2] dark:bg-neutral-800 px-3 py-1.5 text-xs text-[#1b1c1b] dark:text-white font-mono focus:ring-1 focus:ring-[#006c49] focus:outline-none"
                        />
                      </div>
                    </div>

                    {/* Text color */}
                    <div>
                      <label className="text-[10px] font-bold uppercase tracking-widest text-[#444748]/60 dark:text-neutral-500 mb-2 block">{t.campaigns_text_color}</label>
                      <div className="flex items-center gap-2">
                        <input
                          type="color"
                          value={styleTextColor}
                          onChange={(e) => setStyleTextColor(e.target.value)}
                          className="h-8 w-8 rounded-full border-0 cursor-pointer"
                        />
                        <input
                          type="text"
                          value={styleTextColor}
                          onChange={(e) => setStyleTextColor(e.target.value)}
                          className="flex-1 rounded-full bg-[#f5f3f2] dark:bg-neutral-800 px-3 py-1.5 text-xs text-[#1b1c1b] dark:text-white font-mono focus:ring-1 focus:ring-[#006c49] focus:outline-none"
                        />
                      </div>
                    </div>

                    {/* Border radius */}
                    <div>
                      <label className="text-[10px] font-bold uppercase tracking-widest text-[#444748]/60 dark:text-neutral-500 mb-2 block">{t.campaigns_border_radius_corners} — {styleRadius}px</label>
                      <input
                        type="range"
                        min={0}
                        max={24}
                        value={styleRadius}
                        onChange={(e) => setStyleRadius(Number(e.target.value))}
                        className="w-full accent-[#006c49]"
                      />
                      <div className="flex justify-between text-[10px] text-[#444748]/40 dark:text-neutral-600 font-bold">
                        <span>{t.campaigns_square}</span><span>{t.campaigns_rounded}</span>
                      </div>
                    </div>

                    {/* Copy button */}
                    <button
                      onClick={() => copyToClipboard(currentEmbedCode, `Code ${currentEmbedName}`)}
                      className="w-full flex items-center justify-center gap-2 rounded-full bg-[#1b1c1b] px-4 py-3 text-sm font-bold text-white hover:scale-[1.02] active:scale-95 transition-all"
                    >
                      <Copy className="h-4 w-4" /> {t.campaigns_copy_code}
                    </button>
                  </div>

                  {/* Right: Live preview */}
                  <div className="flex-1 bg-[#f5f3f2] dark:bg-neutral-800 p-3 md:p-5 flex flex-col">
                    <p className="text-[10px] font-bold uppercase tracking-widest text-[#444748]/40 mb-3 flex items-center gap-1.5">
                      <Eye className="h-3.5 w-3.5" /> {t.campaigns_live_preview}
                    </p>
                    <div className="flex-1 rounded-2xl overflow-hidden shadow-[0_20px_40px_rgba(27,28,27,0.04)] bg-white">
                      {embedModalFormat === 'bubble' ? (
                        // Le vrai code, exécuté dans une page vide : l'aperçu se teste comme sur le site
                        <iframe
                          title={t.campaigns_live_preview}
                          srcDoc={`<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0">${getBubbleCode}</body>`}
                          className="w-full h-full min-h-[450px]"
                          style={{ border: 'none' }}
                        />
                      ) : (
                        <iframe
                          src={getStyledIframeUrl(embedModalCampaign.slug)}
                          className="w-full h-full min-h-[450px]"
                          style={{ border: 'none' }}
                        />
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="flex justify-end bg-[#f5f3f2] dark:bg-neutral-800 px-5 sm:px-8 pt-3 sm:pt-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-4 flex-shrink-0 sm:rounded-b-2xl">
              <button onClick={() => setEmbedModalCampaign(null)} className="w-full sm:w-auto rounded-full bg-[#1b1c1b] px-6 py-2.5 text-sm font-bold text-white hover:scale-105 active:scale-95 transition-all">
                {t.common_close}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Mini-modal Nouvelle source */}
      {isNewSourceModalOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40">
          <div className="bg-white dark:bg-neutral-900 rounded-2xl shadow-2xl w-full max-w-sm mx-4 p-6">
            <h3 className="text-lg font-extrabold text-[#1b1c1b] dark:text-white mb-4" style={{ fontFamily: 'Manrope, sans-serif' }}>{t.campaigns_new_source}</h3>
            <input
              type="text"
              value={newSourceName}
              onChange={(e) => setNewSourceName(e.target.value)}
              placeholder={t.campaigns_source_name}
              className="w-full bg-transparent border-b border-[#c4c7c7]/30 dark:border-neutral-700 px-0 py-2.5 text-[#1b1c1b] dark:text-white focus:border-[#006c49] focus:outline-none mb-4 transition-colors"
              autoFocus
              onKeyDown={(e) => e.key === 'Enter' && handleCreateSource()}
            />
            <div className="flex gap-3">
              <button
                onClick={() => { setIsNewSourceModalOpen(false); setNewSourceName('') }}
                className="flex-1 border border-[#c4c7c7]/30 dark:border-neutral-700 hover:bg-[#f5f3f2] dark:hover:bg-neutral-800 text-[#444748] dark:text-neutral-300 font-bold py-2.5 rounded-full transition-colors"
              >
                {t.common_cancel}
              </button>
              <button
                onClick={handleCreateSource}
                disabled={!newSourceName.trim() || savingSource}
                className="flex-1 bg-[#1b1c1b] hover:scale-105 active:scale-95 disabled:opacity-50 text-white font-bold py-2.5 rounded-full transition-all"
              >
                {savingSource ? t.campaigns_creating : t.campaigns_create}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Stripe Connect Modal */}
      <BusinessStripeConnectModal
        isOpen={showStripeConnectModal}
        onClose={() => { setShowStripeConnectModal(false); checkStripeConnection() }}
        returnPath="/business/campagnes"
        benefits={[t.stripe_connect_campaign_benefit_1, t.stripe_connect_campaign_benefit_2, t.stripe_connect_campaign_benefit_3]}
        connectedDescription={t.stripe_connect_campaign_connected_desc}
      />
    </div>
  )
}
