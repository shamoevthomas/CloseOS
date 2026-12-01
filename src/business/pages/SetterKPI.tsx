import { useState, useEffect, useMemo, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useBusinessAuth } from '../contexts/BusinessAuthContext'
import { useBusinessLang } from '../i18n/BusinessLangContext'
import { useBusinessProspects } from '../contexts/BusinessProspectsContext'
import { supabase } from '../../lib/supabase'
import {
  TrendingUp, DollarSign, ShoppingCart, Target, Award,
  Ban, Users, Briefcase, UserX, Settings, X, Save, Loader2, Package,
  PhoneIncoming, CalendarCheck, Download, CalendarDays, Plus, Trash2, AlertTriangle,
  Repeat, ChevronRight, MessageSquare,
} from 'lucide-react'
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer
} from 'recharts'
import { cn } from '../../lib/utils'
import { useContactedReminders, relanceLabel } from '../hooks/useContactedReminders'
import { CONTACT_CHANNELS, channelResponseStats, hasResponded, isContactChannel, lastRelanceChannel } from '../lib/contactChannels'
import { getProspectCA } from '../lib/getProspectCA'
import toast from 'react-hot-toast'
// @ts-ignore
import html2pdf from 'html2pdf.js'

interface KpiConfig {
  planned_calls: number
  revenue_target: number
  commission_rate: number
}

interface KpiFormulaEntry {
  name: string
  price: number
  commission: number
  sales: number
}

interface KpiConfigEntry {
  contacted: number
  booked: number
  closed: number
  formulas: KpiFormulaEntry[]
  total_revenue: number
  total_commission: number
  mode: 'formulas' | 'manual'
}

const defaultConfigEntry = (): KpiConfigEntry => ({
  contacted: 0, booked: 0, closed: 0,
  formulas: [], total_revenue: 0, total_commission: 0, mode: 'formulas',
})

interface Formula {
  id: string
  name: string
  price: number
  is_active: boolean
}

interface TeamSetter {
  id: string
  first_name: string
  last_name: string
  role: string
  per_booking_amount?: number | null
}

const formatCurrency = (n: number) => n.toLocaleString('fr-FR')
const formatPercent = (n: number) => n.toFixed(1)

// Tuiles KPI : compactes sur téléphone (classes max-sm: uniquement), inchangées à partir de sm.
const TILE_HEAD = 'flex items-center gap-3 mb-3 max-sm:gap-2 max-sm:mb-2'
const TILE_LABEL = 'min-w-0 text-xs font-bold tracking-widest uppercase text-stone-500 dark:text-neutral-400 max-sm:text-[10px] max-sm:tracking-wide max-sm:leading-tight max-sm:line-clamp-2'
const TILE_VALUE = 'text-2xl sm:text-3xl lg:text-4xl font-extrabold tracking-tighter text-stone-900 dark:text-white max-sm:truncate'
const TILE_SUB = 'text-xs text-stone-400 dark:text-neutral-500 mt-1 max-sm:text-[11px] max-sm:truncate'

export function SetterKPI() {
  const { user, teamMember, ownerUserId, isTeamMember, isSolo } = useBusinessAuth()
  const { t, lang } = useBusinessLang()
  const [searchParams] = useSearchParams()
  const effectiveOwnerId = ownerUserId || user?.id
  const isOwnerView = !isTeamMember || teamMember?.role === 'Head of Sales' || teamMember?.role === 'Admin'
  const isFixedComp = teamMember?.compensation_type === 'fixed'
  const hideSetterCommission = isFixedComp || (teamMember?.role === 'Setter-Closer' && teamMember?.count_setter_commission === false)
  const { prospects } = useBusinessProspects()
  const [activeTab, setActiveTab] = useState<'personal' | 'org' | 'offer' | 'campaign' | 'source'>(isOwnerView ? 'org' : 'personal')
  const [kpiConfig, setKpiConfig] = useState<KpiConfig>({ planned_calls: 20, revenue_target: 10000, commission_rate: 10 })
  const [isConfigOpen, setIsConfigOpen] = useState(false)
  const [loading, setLoading] = useState(true)
  const [formulas, setFormulas] = useState<Formula[]>([])
  const [selectedOfferId, setSelectedOfferId] = useState<string | null>(null)
  const [teamSetters, setTeamSetters] = useState<TeamSetter[]>([])
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(searchParams.get('member'))
  const [campaigns, setCampaigns] = useState<{ id: string; name: string; source: string }[]>([])
  const [selectedCampaignId, setSelectedCampaignId] = useState<string | null>(null)
  const [selectedSource, setSelectedSource] = useState<string | null>(null)
  // Global member filter (persists across tabs)
  const [globalMemberId, setGlobalMemberId] = useState<string | null>(searchParams.get('member'))
  // Formula commission rates
  const [formulaCommRates, setFormulaCommRates] = useState<Record<string, { roles: Record<string, number>; members: Record<string, number> }>>({})

  // Relances (délais configurés) + modale de détail par relance
  const relanceDelays = useContactedReminders()
  const [isRelanceDetailOpen, setIsRelanceDetailOpen] = useState(false)

  // Period filter
  const [periodFrom, setPeriodFrom] = useState('')
  const [periodTo, setPeriodTo] = useState('')
  const [formulaBillingTypes, setFormulaBillingTypes] = useState<Record<string, string>>({})

  // PDF export
  const pdfRef = useRef<HTMLDivElement>(null)
  const [exporting, setExporting] = useState(false)

  // Personal KPI config (before joining org)
  const [personalConfigs, setPersonalConfigs] = useState<Record<string, KpiConfigEntry>>({})
  const configTab = 'global'
  const [savingConfig, setSavingConfig] = useState(false)
  const configMemberId = isOwnerView ? `owner_${user?.id}` : teamMember?.id

  // Load KPI config
  useEffect(() => {
    const memberId = isOwnerView ? `owner_${user?.id}` : teamMember?.id
    if (!memberId) {
      setLoading(false)
      return
    }
    setLoading(true)
    supabase
      .from('business_kpi_config')
      .select('*')
      .eq('team_member_id', memberId)
      .single()
      .then(({ data }) => {
        if (data?.config) {
          const cfg = data.config as any
          if (cfg.entries) setPersonalConfigs(cfg.entries)
          if (cfg.commission_rate !== undefined) setKpiConfig(cfg as KpiConfig)
          else if (cfg.planned_calls !== undefined) setKpiConfig(cfg as KpiConfig)
        }
        setLoading(false)
      })
      .catch(() => setLoading(false))
  }, [teamMember?.id, user?.id, isOwnerView])

  // Load formulas for per-offer tab
  useEffect(() => {
    if (!effectiveOwnerId) return
    fetch(`/api/business?action=formulas-list&user_id=${effectiveOwnerId}`)
      .then(r => r.json())
      .then(data => {
        if (data.formulas) {
          setFormulas(data.formulas)
          if (data.formulas.length > 0 && !selectedOfferId) {
            setSelectedOfferId(data.formulas[0].id)
          }
        }
      })
      .catch(() => {})
  }, [effectiveOwnerId])

  // Load team setters + Owner/HoS for member selector
  useEffect(() => {
    if (!effectiveOwnerId) return
    Promise.all([
      supabase
        .from('business_team_members')
        .select('id, first_name, last_name, role, per_booking_amount')
        .eq('business_owner_id', effectiveOwnerId),
      supabase
        .from('business_users')
        .select('id, full_name')
        .eq('id', effectiveOwnerId)
        .single(),
    ]).then(([tmRes, ownerRes]) => {
      const allMembers: TeamSetter[] = []
      if (ownerRes.data) {
        const nameParts = (ownerRes.data.full_name || 'Owner').split(' ')
        allMembers.push({ id: ownerRes.data.id, first_name: nameParts[0] || 'Owner', last_name: nameParts.slice(1).join(' ') || '', role: 'Owner' })
      }
      if (tmRes.data) {
        allMembers.push(...tmRes.data.filter((m: TeamSetter) =>
          ['Setter', 'Setter-Closer', 'Head of Sales'].includes(m.role)
        ))
      }
      setTeamSetters(allMembers)
    }).catch(err => console.error('[SetterKPI] Error loading team setters:', err))
  }, [effectiveOwnerId])

  // Load campaigns
  useEffect(() => {
    if (!effectiveOwnerId) return
    supabase
      .from('business_campaigns')
      .select('id, name, source')
      .eq('user_id', effectiveOwnerId)
      .then(({ data }) => {
        if (data && data.length > 0) {
          setCampaigns(data)
          if (!selectedCampaignId) setSelectedCampaignId(data[0].id)
          if (!selectedSource) setSelectedSource(data[0].source || 'Direct')
        }
      })
      .catch(err => console.error('[SetterKPI] Error loading campaigns:', err))
  }, [effectiveOwnerId])

  // Load formula commission rates
  useEffect(() => {
    if (!effectiveOwnerId) return
    supabase.from('business_formula_commissions').select('formula_id, role, rate, team_member_id')
      .eq('business_owner_id', effectiveOwnerId)
      .then(({ data }) => {
        const map: Record<string, { roles: Record<string, number>; members: Record<string, number> }> = {}
        ;(data || []).forEach(c => {
          if (!map[c.formula_id]) map[c.formula_id] = { roles: {}, members: {} }
          if (c.team_member_id) {
            const sfx = c.role === 'Setter-Closer:setter' ? ':setter' : c.role === 'Setter-Closer:full' ? ':full' : ''
            map[c.formula_id].members[c.team_member_id + sfx] = c.rate
          } else if (c.role) {
            map[c.formula_id].roles[c.role] = c.rate
          }
        })
        setFormulaCommRates(map)
      })
      .catch(err => console.error('[SetterKPI] Error loading commission rates:', err))
    // Fetch formula billing types
    supabase.from('business_formulas').select('id, billing_type').eq('user_id', effectiveOwnerId)
      .then(({ data }) => {
        const map: Record<string, string> = {}
        ;(data || []).forEach(f => { map[f.id] = f.billing_type || 'one_time' })
        setFormulaBillingTypes(map)
      })
      .catch(err => console.error('[SetterKPI] Error loading formula billing types:', err))
  }, [effectiveOwnerId])

  const saveConfig = async () => {
    if (!configMemberId || !effectiveOwnerId) return
    setSavingConfig(true)
    const { error } = await supabase.from('business_kpi_config').upsert({
      team_member_id: configMemberId,
      business_owner_id: effectiveOwnerId,
      config: { ...kpiConfig, entries: personalConfigs },
    }, { onConflict: 'team_member_id' })
    setSavingConfig(false)
    if (error) { toast.error(t.kpi_save_error); return }
    toast.success(t.kpi_config_saved)
    setIsConfigOpen(false)
  }

  // Personal config helpers
  const getConfigForKey = (key: string): KpiConfigEntry => personalConfigs[key] || defaultConfigEntry()
  const updateConfigField = (key: string, field: string, value: any) => {
    setPersonalConfigs(prev => ({ ...prev, [key]: { ...getConfigForKey(key), [field]: value } }))
  }
  const addFormula = (key: string) => {
    const cfg = getConfigForKey(key)
    setPersonalConfigs(prev => ({ ...prev, [key]: { ...cfg, formulas: [...cfg.formulas, { name: '', price: 0, commission: 0, sales: 0 }] } }))
  }
  const removeFormula = (key: string, idx: number) => {
    const cfg = getConfigForKey(key)
    setPersonalConfigs(prev => ({ ...prev, [key]: { ...cfg, formulas: cfg.formulas.filter((_, i) => i !== idx) } }))
  }
  const updateFormula = (key: string, idx: number, field: string, value: any) => {
    const cfg = getConfigForKey(key)
    const updated = cfg.formulas.map((f, i) => i === idx ? { ...f, [field]: value } : f)
    setPersonalConfigs(prev => ({ ...prev, [key]: { ...cfg, formulas: updated } }))
  }

  // Compute totals from personal config (for Personnel tab)
  const personalConfigTotals = useMemo(() => {
    let contacted = 0, booked = 0, closed = 0, revenue = 0, commission = 0
    Object.values(personalConfigs).forEach(entry => {
      contacted += entry.contacted || 0
      booked += entry.booked || 0
      closed += entry.closed || 0
      if (entry.mode === 'formulas') {
        entry.formulas.forEach(f => {
          revenue += (f.price || 0) * (f.sales || 0)
          commission += (f.price || 0) * ((f.commission || 0) / 100) * (f.sales || 0)
        })
      } else {
        revenue += entry.total_revenue || 0
        commission += entry.total_commission || 0
      }
    })
    return { contacted, booked, closed, revenue: Math.round(revenue), commission: Math.round(commission) }
  }, [personalConfigs])

  // Unique sources from campaigns
  const uniqueSources = useMemo(() => {
    const sources = new Set(campaigns.map(c => c.source || 'Direct'))
    return Array.from(sources)
  }, [campaigns])

  // Period-filtered prospects
  const periodProspects = useMemo(() => {
    if (!periodFrom && !periodTo) return prospects
    return prospects.filter(p => {
      if (!p.created_at) return false
      const d = p.created_at.slice(0, 10)
      if (periodFrom && d < periodFrom) return false
      if (periodTo && d > periodTo) return false
      return true
    })
  }, [prospects, periodFrom, periodTo])

  // Helper: filter prospects by setter member
  const filterByMember = (src: any[], memberId: string | null) => {
    if (!memberId) return src
    return src.filter(p => p.assigned_setter === memberId)
  }

  // Compute setter commission using formula-level rates
  // For each won prospect: look up the commission rate for role "Setter" (or member-specific override)
  // Falls back to kpiConfig.commission_rate if no formula rate is configured
  const computeSetterCommission = (wonProspects: any[], memberId?: string) => {
    // Find member role to determine which rate key to use
    const member = memberId ? teamSetters.find(m => m.id === memberId) : null
    const memberRole = member?.role
    let total = 0
    for (const p of wonProspects) {
      const value = getProspectCA(p, formulaBillingTypes)
      if (!value) continue
      const formulaId = p.formula_id || p.offer_id
      const rates = formulaId ? formulaCommRates[formulaId] : null
      if (rates) {
        // Resolve setting rate % (member override → role → fallback)
        let setterPct: number
        if (memberId && rates.members[`${memberId}:setter`] !== undefined) {
          setterPct = rates.members[`${memberId}:setter`]
        } else if (memberId && rates.members[memberId] !== undefined && memberRole !== 'Setter-Closer') {
          setterPct = rates.members[memberId]
        } else if (memberRole === 'Setter-Closer' && rates.roles['Setter-Closer:setter'] !== undefined) {
          setterPct = rates.roles['Setter-Closer:setter']
        } else if (rates.roles['Setter'] !== undefined) {
          setterPct = rates.roles['Setter']
        } else {
          setterPct = kpiConfig.commission_rate
        }

        // Full-cycle: this Setter-Closer also closed the deal → show the setting share of the
        // dedicated full rate (the closing share appears in CloserKPI), so the two never double-count.
        const isSelfClosed = memberRole === 'Setter-Closer' && !!memberId && p.assigned_to === memberId
        const fullPct = isSelfClosed
          ? ((rates.members[`${memberId}:full`] ?? 0) > 0 ? rates.members[`${memberId}:full`] : ((rates.roles['Setter-Closer:full'] ?? 0) > 0 ? rates.roles['Setter-Closer:full'] : null))
          : null
        if (fullPct != null) {
          let closerPct: number
          if (memberId && rates.members[memberId] !== undefined) closerPct = rates.members[memberId]
          else if (rates.roles['Setter-Closer'] !== undefined) closerPct = rates.roles['Setter-Closer']
          else if (rates.roles['Closer'] !== undefined) closerPct = rates.roles['Closer']
          else closerPct = kpiConfig.commission_rate
          const denom = closerPct + setterPct
          total += denom > 0 ? value * (fullPct / 100) * (setterPct / denom) : 0
        } else {
          total += value * setterPct / 100
        }
      } else {
        total += value * (kpiConfig.commission_rate / 100)
      }
    }
    return Math.round(total)
  }

  // ─── Fixe par RDV booké (per_booking_amount) ───
  // Montant fixe gagné par RDV booké, distinct des commissions.
  const myPerBooking = Number(teamMember?.per_booking_amount || 0)
  const perBookingByMember = useMemo(() => {
    const map: Record<string, number> = {}
    teamSetters.forEach(s => { map[s.id] = Number(s.per_booking_amount || 0) })
    if (teamMember?.id) map[teamMember.id] = myPerBooking
    return map
  }, [teamSetters, teamMember?.id, myPerBooking])
  const hasPerBooking = myPerBooking > 0 || Object.values(perBookingByMember).some(v => v > 0)
  // Gain RDV = nb de RDV bookés × montant fixe (par membre).
  // memberId défini → montant de ce membre ; sinon somme par setter assigné (vue "tous").
  const computeRdvGain = (bookedProspects: any[], memberId?: string | null) => {
    if (memberId) {
      const amt = perBookingByMember[memberId] ?? (memberId === teamMember?.id ? myPerBooking : 0)
      return Math.round(bookedProspects.length * amt)
    }
    return Math.round(bookedProspects.reduce((s, p) => s + (perBookingByMember[p.assigned_setter] || 0), 0))
  }

  // Setter prospects = prospects assigned to this setter via assigned_setter
  const setterMemberIds = useMemo(() => new Set(teamSetters.map(s => s.id)), [teamSetters])
  const myProspects = isOwnerView
    ? periodProspects.filter(p => !p.assigned_setter || !setterMemberIds.has(p.assigned_setter))
    : periodProspects.filter(p => p.assigned_setter === teamMember?.id)

  // A répondu = bouton "Répondu" cliqué (responded_at) OU avancé au-delà de "Contacté".
  // 'contacted' seul (en attente) et 'noanswer' ne comptent pas. Partagé avec le Rapport.
  const isResponded = hasResponded

  // Helper: compute setter KPIs for a given set of prospects
  const computeSetterKpis = (src: any[], memberId?: string) => {
    const contacted = src.filter((p: any) => p.stage !== 'prospect')
    const responded = contacted.filter(isResponded)
    const responseRate = contacted.length > 0 ? (responded.length / contacted.length) * 100 : 0

    // ─── Relances ───
    // relance_step = nb de relances marquées « faites ». Les relances s'arrêtent dès que
    // le prospect a répondu : relance_step fige donc le nb de relances envoyées avant la réponse.
    const stepOf = (p: any) => Math.max(0, Number(p.relance_step) || 0)
    const relanced = contacted.filter((p: any) => stepOf(p) > 0)
    const relanceReplied = relanced.filter(isResponded)
    const relanceRate = relanced.length > 0 ? (relanceReplied.length / relanced.length) * 100 : 0
    // Détail par rang de relance : relancés n°N = ont reçu au moins N relances ;
    // réponses n°N = ont répondu juste après la relance N (donc relance_step === N).
    const maxStep = contacted.reduce((m: number, p: any) => Math.max(m, stepOf(p)), Math.max(relanceDelays.message.length, relanceDelays.call.length))
    const relanceSteps = Array.from({ length: maxStep }, (_, i) => {
      const n = i + 1
      const reached = contacted.filter((p: any) => stepOf(p) >= n).length
      const replied = contacted.filter((p: any) => stepOf(p) === n && isResponded(p)).length
      return { n, reached, replied, rate: reached > 0 ? (replied / reached) * 100 : 0 }
    })
    const neverRelanced = contacted.filter((p: any) => stepOf(p) === 0)
    const neverRelancedReplied = neverRelanced.filter(isResponded).length

    // ─── Canaux (écrit / vocal / mail) ───
    // Renseignés par la pop-up posée à chaque contact et à chaque relance.
    // Premier contact : first_contact_channel. Relance : canal de la DERNIÈRE relance
    // envoyée (c'est celle à laquelle le prospect a répondu, les relances s'arrêtant après).
    const channelStats = channelResponseStats(contacted)
    const channelUnknown = contacted.filter((p: any) => !isContactChannel(p.first_contact_channel)).length
    const relanceChannelStats = CONTACT_CHANNELS.map(c => {
      const sent = relanced.filter((p: any) => lastRelanceChannel(p) === c.key)
      const replied = sent.filter(isResponded).length
      return { key: c.key, sent: sent.length, replied, rate: sent.length > 0 ? (replied / sent.length) * 100 : 0 }
    })

    const booked = contacted.filter((p: any) => {
      if (p.stage === 'noanswer' || p.stage === 'contacted') return false
      if (p.stage === 'unqualified' && p.stage_changed_by === memberId) return false
      return true
    })
    const bookingRate = contacted.length > 0 ? (booked.length / contacted.length) * 100 : 0

    const qualifiedAll = src.filter((p: any) => ['qualified', 'won', 'lost', 'noshow', 'followup'].includes(p.stage))
    const won = src.filter((p: any) => p.stage === 'won')
    const noShow = src.filter((p: any) => p.stage === 'noshow')
    const lost = src.filter((p: any) => p.stage === 'lost')
    const conversionRate = qualifiedAll.length > 0 ? (won.length / qualifiedAll.length) * 100 : 0
    const noShowRate = qualifiedAll.length > 0 ? (noShow.length / qualifiedAll.length) * 100 : 0
    const revenue = won.reduce((sum: number, p: any) => sum + getProspectCA(p, formulaBillingTypes), 0)

    return {
      contacted, responded, responseRate, booked, bookingRate,
      qualifiedAll, won, noShow, lost, conversionRate, noShowRate, revenue,
      relanced, relanceReplied, relanceRate, relanceSteps,
      neverRelanced, neverRelancedReplied,
      channelStats, channelUnknown, relanceChannelStats,
    }
  }

  // Personal KPIs
  const personal = computeSetterKpis(myProspects, teamMember?.id)
  const commission = computeSetterCommission(personal.won, teamMember?.id)

  // Org KPIs (filtered by member if selected) — uses computeSetterKpis for consistency
  const orgProspects = useMemo(() => filterByMember(periodProspects, globalMemberId), [periodProspects, globalMemberId])
  const orgKpis = computeSetterKpis(orgProspects)
  const orgCommission = computeSetterCommission(orgKpis.won, globalMemberId || undefined)

  // Per-formula KPIs — uses computeSetterKpis for consistency
  const formulaProspects = useMemo(() => {
    if (!selectedOfferId) return []
    const base = isOwnerView ? periodProspects : myProspects
    const filtered = base.filter(p => (p as any).offer_id === selectedOfferId || (p as any).formula_id === selectedOfferId)
    return filterByMember(filtered, globalMemberId)
  }, [isOwnerView, myProspects, periodProspects, selectedOfferId, globalMemberId])

  const formulaKpis = computeSetterKpis(formulaProspects)
  const formulaCommission = computeSetterCommission(formulaKpis.won, globalMemberId || teamMember?.id)

  // Per-campaign KPIs
  const campaignProspects = useMemo(() => {
    if (!selectedCampaignId) return []
    const base = isOwnerView ? periodProspects : myProspects
    const filtered = base.filter(p => (p as any).campaign_id === selectedCampaignId)
    return filterByMember(filtered, globalMemberId)
  }, [isOwnerView, myProspects, periodProspects, selectedCampaignId, globalMemberId])

  const campaignKpis = computeSetterKpis(campaignProspects)
  const campaignCommission = computeSetterCommission(campaignKpis.won, globalMemberId || teamMember?.id)

  // Per-source KPIs
  const sourceProspects = useMemo(() => {
    if (!selectedSource) return []
    const campaignIds = campaigns.filter(c => (c.source || 'Direct') === selectedSource).map(c => c.id)
    const base = isOwnerView ? periodProspects : myProspects
    const filtered = base.filter(p => campaignIds.includes((p as any).campaign_id))
    return filterByMember(filtered, globalMemberId)
  }, [isOwnerView, myProspects, periodProspects, selectedSource, campaigns, globalMemberId])

  const sourceKpis = computeSetterKpis(sourceProspects)
  const sourceCommission = computeSetterCommission(sourceKpis.won, globalMemberId || teamMember?.id)

  // Chart data: group prospects by month
  const chartData = useMemo(() => {
    const tabSource = activeTab === 'personal' ? myProspects : activeTab === 'org' ? orgProspects : activeTab === 'offer' ? formulaProspects : activeTab === 'campaign' ? campaignProspects : activeTab === 'source' ? sourceProspects : orgProspects
    const monthMap: Record<string, { won: number; total: number; commission: number }> = {}
    tabSource.forEach(p => {
      const date = new Date(p.created_at || Date.now())
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
      if (!monthMap[key]) monthMap[key] = { won: 0, total: 0, commission: 0 }
      monthMap[key].total++
      if (p.stage === 'won') {
        monthMap[key].won++
        monthMap[key].commission += computeSetterCommission([p], globalMemberId || teamMember?.id)
      }
    })
    return Object.entries(monthMap)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, val]) => ({
        name: key,
        closing: val.total > 0 ? Math.round((val.won / val.total) * 100) : 0,
        commission: val.commission,
      }))
  }, [myProspects, orgProspects, formulaProspects, campaignProspects, sourceProspects, activeTab, kpiConfig.commission_rate])

  // Current tab values
  const getTabValues = () => {
    const makeVals = (revenue: number, salesCount: number, conversion: number, comm: number, noShow: number, lostCount: number, src: any[]) => ({
      revenue, sales: salesCount, conversion,
      commission: comm, noShowRate: noShow, lost: lostCount,
      leads: src.length, deals: src.filter(p => !['won', 'lost', 'noshow', 'noanswer'].includes(p.stage)).length,
    })
    if (activeTab === 'org') return makeVals(orgKpis.revenue, orgKpis.won.length, orgKpis.conversionRate, orgCommission, orgKpis.noShowRate, orgKpis.lost.length, orgProspects)
    if (activeTab === 'offer') return makeVals(formulaKpis.revenue, formulaKpis.won.length, formulaKpis.conversionRate, formulaCommission, formulaKpis.noShowRate, formulaKpis.lost.length, formulaProspects)
    if (activeTab === 'campaign') return makeVals(campaignKpis.revenue, campaignKpis.won.length, campaignKpis.conversionRate, campaignCommission, campaignKpis.noShowRate, campaignKpis.lost.length, campaignProspects)
    if (activeTab === 'source') return makeVals(sourceKpis.revenue, sourceKpis.won.length, sourceKpis.conversionRate, sourceCommission, sourceKpis.noShowRate, sourceKpis.lost.length, sourceProspects)
    // Personal tab: org data + configured data
    const totalContacted = personal.contacted.length + personalConfigTotals.contacted
    const totalBooked = personal.booked.length + personalConfigTotals.booked
    const totalClosed = personal.won.length + personalConfigTotals.closed
    const totalLost = personal.lost.length
    const totalNoShow = personal.noShow.length
    const totalDecided = totalClosed + totalLost + totalNoShow
    return {
      revenue: personal.revenue + personalConfigTotals.revenue,
      sales: totalClosed,
      conversion: totalDecided > 0 ? (totalClosed / totalDecided) * 100 : personal.conversionRate,
      commission: commission + personalConfigTotals.commission,
      noShowRate: totalDecided > 0 ? (totalNoShow / totalDecided) * 100 : personal.noShowRate,
      lost: totalLost,
      leads: totalContacted,
      deals: myProspects.filter(p => !['won', 'lost', 'noshow', 'noanswer'].includes(p.stage)).length,
      bookingRate: totalContacted > 0 ? (totalBooked / totalContacted) * 100 : personal.bookingRate,
      totalContacted,
      totalBooked,
    }
  }

  const v = getTabValues()
  const avgCommission = v.sales > 0 ? Math.round(v.commission / v.sales) : 0

  // Gain RDV (fixe par RDV booké) pour l'onglet actif — basé sur les vrais RDV bookés (hors saisie manuelle)
  const rdvGainBooked = activeTab === 'org' ? orgKpis.booked
    : activeTab === 'offer' ? formulaKpis.booked
    : activeTab === 'campaign' ? campaignKpis.booked
    : activeTab === 'source' ? sourceKpis.booked
    : personal.booked
  const rdvGainMemberId = activeTab === 'personal' ? teamMember?.id : globalMemberId
  const rdvGain = computeRdvGain(rdvGainBooked, rdvGainMemberId)
  const totalEarnings = v.commission + rdvGain

  // Setter-specific display values (follows active tab)
  const setterDisplay = activeTab === 'org' ? orgKpis : activeTab === 'offer' ? formulaKpis : activeTab === 'campaign' ? campaignKpis : activeTab === 'source' ? sourceKpis : {
    ...personal,
    contacted: { length: personal.contacted.length + personalConfigTotals.contacted } as any,
    booked: { length: personal.booked.length + personalConfigTotals.booked } as any,
    bookingRate: (v as any).bookingRate ?? personal.bookingRate,
    won: { length: personal.won.length + personalConfigTotals.closed } as any,
    qualifiedAll: { length: personal.qualifiedAll.length + personalConfigTotals.closed } as any,
  }
  const showSetterCards = true

  const inputCls = "w-full rounded-xl border border-stone-200 dark:border-white/10 px-4 py-2.5 text-sm text-stone-900 dark:text-white dark:bg-neutral-800 placeholder:text-stone-400 dark:placeholder:text-neutral-500 focus:border-stone-500 focus:outline-none focus:ring-1 focus:ring-stone-500"

  // Member selector component
  // Tabs definition
  const tabs = isOwnerView
    ? [
        { key: 'org' as const, label: t.kpi_tab_org },
        { key: 'offer' as const, label: t.kpi_tab_by_formula },
        { key: 'campaign' as const, label: t.kpi_tab_by_campaign },
        { key: 'source' as const, label: t.kpi_tab_by_source },
        { key: 'personal' as const, label: t.kpi_tab_personal },
      ]
    : [
        { key: 'personal' as const, label: t.kpi_tab_personal },
        { key: 'org' as const, label: t.kpi_tab_org },
        { key: 'offer' as const, label: t.kpi_tab_by_formula },
        { key: 'campaign' as const, label: t.kpi_tab_by_campaign },
        { key: 'source' as const, label: t.kpi_tab_by_source },
      ]

  const handleExportPdf = async () => {
    if (!pdfRef.current) return
    setExporting(true)
    try {
      const opt = {
        margin: 10,
        filename: `KPI-Setter-${new Date().toISOString().slice(0, 10)}.pdf`,
        image: { type: 'jpeg', quality: 0.98 },
        html2canvas: { scale: 2, useCORS: true, logging: false, backgroundColor: '#ffffff', windowWidth: 900 },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' as const },
      }
      await html2pdf().set(opt).from(pdfRef.current).save()
      toast.success(t.kpi_pdf_exported)
    } catch (err) {
      console.error('PDF export error:', err)
      toast.error(t.kpi_pdf_export_error)
    } finally {
      setExporting(false)
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 text-stone-900 dark:text-white animate-spin" />
      </div>
    )
  }

  const periodLabel = periodFrom || periodTo
    ? `${periodFrom ? new Date(periodFrom + 'T00:00:00').toLocaleDateString(lang === 'en' ? 'en-US' : 'fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) : '...'} → ${periodTo ? new Date(periodTo + 'T00:00:00').toLocaleDateString(lang === 'en' ? 'en-US' : 'fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) : '...'}`
    : t.kpi_all_periods

  return (
    <div className="space-y-4 sm:space-y-6 lg:space-y-8">
      {/* Header */}
      {/* Header — téléphone : titre compact + actions en boutons icône sur la même ligne */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="hidden sm:flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-stone-100 dark:bg-white/5">
            <TrendingUp className="h-5 w-5 text-stone-700 dark:text-neutral-200" />
          </div>
          <div className="min-w-0">
            <p className="hidden sm:block text-xs font-bold tracking-widest uppercase text-stone-500 dark:text-neutral-400 mb-1">{t.kpi_performance_setter.toUpperCase()}</p>
            <h1 className="text-xl sm:text-3xl lg:text-4xl font-extrabold tracking-tight text-stone-900 dark:text-white max-sm:truncate">{t.kpi_performance_setter}</h1>
            <p className="text-xs sm:text-sm text-stone-500 dark:text-neutral-400 truncate">{isOwnerView ? t.kpi_team_overview : t.kpi_your_performance}</p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => setIsConfigOpen(true)}
            aria-label={t.kpi_configure}
            className="flex items-center justify-center gap-2 h-10 w-10 rounded-full sm:h-auto sm:w-auto sm:px-4 sm:py-2 sm:rounded-xl border border-stone-200 dark:border-white/10 bg-white dark:bg-white/5 text-sm font-medium text-stone-600 dark:text-neutral-300 hover:bg-stone-50 dark:hover:bg-white/10 active:scale-95 transition"
          >
            <Settings className="h-4 w-4" /> <span className="hidden sm:inline">{t.kpi_configure}</span>
          </button>
          <button
            onClick={handleExportPdf}
            disabled={exporting}
            aria-label={t.kpi_export_pdf}
            className="flex items-center justify-center gap-2 h-10 w-10 sm:h-auto sm:w-auto sm:px-4 sm:py-2 rounded-full bg-stone-900 dark:bg-white text-sm font-bold text-white dark:text-stone-900 hover:opacity-90 transition-all disabled:opacity-50 active:scale-95"
          >
            {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            <span className="hidden sm:inline">{t.kpi_export_pdf}</span>
          </button>
        </div>
      </div>

      {/* Period selector */}
      {/* Période — téléphone : les deux dates se partagent la ligne */}
      <div className="flex items-center gap-2 sm:gap-3 flex-wrap">
        <CalendarDays className="h-4 w-4 shrink-0 text-stone-400" />
        <span className="hidden sm:inline text-xs font-bold uppercase tracking-widest text-stone-500 dark:text-neutral-400">{t.kpi_period_label}</span>
        <input
          type="date"
          value={periodFrom}
          onChange={e => setPeriodFrom(e.target.value)}
          className="min-w-0 flex-1 sm:flex-initial rounded-full bg-stone-100 dark:bg-neutral-800 border-0 px-3 py-1.5 text-sm text-stone-900 dark:text-white font-medium focus:ring-2 focus:ring-stone-900/20 focus:outline-none"
        />
        <span className="text-stone-400">→</span>
        <input
          type="date"
          value={periodTo}
          onChange={e => setPeriodTo(e.target.value)}
          className="min-w-0 flex-1 sm:flex-initial rounded-full bg-stone-100 dark:bg-neutral-800 border-0 px-3 py-1.5 text-sm text-stone-900 dark:text-white font-medium focus:ring-2 focus:ring-stone-900/20 focus:outline-none"
        />
        {(periodFrom || periodTo) && (
          <button
            onClick={() => { setPeriodFrom(''); setPeriodTo('') }}
            className="text-xs text-stone-500 hover:text-stone-900 dark:hover:text-white font-medium transition-colors"
          >
            {t.kpi_reset}
          </button>
        )}
      </div>

      {/* Tabs + Global Member Selector */}
      {/* Sous xl : onglets en rangée défilante pleine largeur, sélecteur de membre dessous */}
      <div className="flex flex-col items-stretch xl:flex-row xl:items-center justify-between gap-3">
        <div className="-mx-4 px-4 sm:mx-0 sm:px-0 overflow-x-auto no-scrollbar overscroll-x-contain xl:overflow-visible">
        <div className="flex p-1 sm:p-1.5 bg-stone-100 dark:bg-neutral-800 rounded-full w-max xl:w-fit xl:flex-wrap">
          {tabs.map(tab => (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={cn(
                'shrink-0 whitespace-nowrap px-4 py-2 sm:px-5 sm:py-2.5 xl:px-8 rounded-full text-sm font-bold transition-all',
                activeTab === tab.key
                  ? 'bg-white dark:bg-white/10 text-stone-900 dark:text-white shadow-[0_20px_40px_rgba(27,28,27,0.04)]'
                  : 'text-stone-500 dark:text-neutral-400 hover:text-stone-900 dark:hover:text-white'
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
        </div>
        {isOwnerView && !isSolo && teamSetters.length > 0 && (
          <div className="flex items-center gap-2 w-full sm:w-auto sm:self-start xl:self-auto bg-white dark:bg-white/5 rounded-full border border-stone-200 dark:border-white/10 pl-3 pr-1 py-1 shadow-sm">
            <Users className="h-4 w-4 text-stone-400 shrink-0" />
            <select
              value={globalMemberId || ''}
              onChange={(e) => setGlobalMemberId(e.target.value || null)}
              className="min-w-0 w-full sm:w-auto bg-transparent text-sm font-semibold text-stone-900 dark:text-white pr-6 py-1.5 focus:outline-none appearance-none cursor-pointer"
            >
              <option value="">{t.kpi_all_members}</option>
              {teamSetters.map(s => (
                <option key={s.id} value={s.id}>{s.first_name} {s.last_name} ({s.role})</option>
              ))}
            </select>
          </div>
        )}
      </div>

      {activeTab === 'offer' && (
        <div className="rounded-xl bg-stone-50 dark:bg-white/5 border border-stone-200 dark:border-white/10 px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-stone-700 dark:text-neutral-200 shrink-0">{t.kpi_by_formula_label}</p>
            <select
              value={selectedOfferId || ''}
              onChange={(e) => setSelectedOfferId(e.target.value)}
              className="min-w-0 flex-1 sm:flex-initial rounded-lg border border-stone-200 dark:border-white/10 bg-white dark:bg-white/5 text-sm text-stone-900 dark:text-white px-3 py-1.5 focus:border-stone-500 focus:outline-none"
            >
              {formulas.length === 0 && <option value="">{t.kpi_no_formula}</option>}
              {formulas.map(f => (
                <option key={f.id} value={f.id}>{f.name} ({f.price}€)</option>
              ))}
            </select>
          </div>
        </div>
      )}

      {activeTab === 'campaign' && (
        <div className="rounded-xl bg-stone-50 dark:bg-white/5 border border-stone-200 dark:border-white/10 px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-stone-700 dark:text-neutral-200 shrink-0">{t.kpi_by_campaign_label}</p>
            <select
              value={selectedCampaignId || ''}
              onChange={(e) => setSelectedCampaignId(e.target.value)}
              className="min-w-0 flex-1 sm:flex-initial rounded-lg border border-stone-200 dark:border-white/10 bg-white dark:bg-white/5 text-sm text-stone-900 dark:text-white px-3 py-1.5 focus:border-stone-500 focus:outline-none"
            >
              {campaigns.length === 0 && <option value="">{t.kpi_no_campaign}</option>}
              {campaigns.map(c => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>
        </div>
      )}

      {activeTab === 'source' && (
        <div className="rounded-xl bg-stone-50 dark:bg-white/5 border border-stone-200 dark:border-white/10 px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-stone-700 dark:text-neutral-200 shrink-0">{t.kpi_by_source_label}</p>
            <select
              value={selectedSource || ''}
              onChange={(e) => setSelectedSource(e.target.value)}
              className="min-w-0 flex-1 sm:flex-initial rounded-lg border border-stone-200 dark:border-white/10 bg-white dark:bg-white/5 text-sm text-stone-900 dark:text-white px-3 py-1.5 focus:border-stone-500 focus:outline-none"
            >
              {uniqueSources.length === 0 && <option value="">{t.kpi_no_source}</option>}
              {uniqueSources.map(s => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
        </div>
      )}

      {/* PDF export content */}
      <div ref={pdfRef} className="space-y-4 sm:space-y-6">
      {/* PDF header (hidden on screen, visible in PDF) */}
      <div className="hidden print:block mb-6">
        <h1 className="text-2xl font-extrabold text-stone-900">{t.kpi_performance_setter} — {periodLabel}</h1>
        <p className="text-sm text-stone-500">{t.kpi_exported_on} {new Date().toLocaleDateString(lang === 'en' ? 'en-US' : 'fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })}</p>
      </div>

      {/* Setter-specific KPI Cards (personal or member tab) */}
      {/* Tuiles en 2 colonnes sous lg : réponse + booking côte à côte, la tuile relances (avec son bouton) en pleine largeur dessous */}
      {showSetterCards && (
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-6">
          <div className="bg-white dark:bg-white/5 rounded-2xl p-4 sm:p-6 lg:p-8 shadow-[0_20px_40px_rgba(27,28,27,0.04)] dark:shadow-[0_20px_40px_rgba(0,0,0,0.3)] border border-stone-100/50 dark:border-neutral-700/50 min-w-0">
            <div className={TILE_HEAD}>
              <PhoneIncoming className="h-4 w-4 max-sm:shrink-0 text-purple-600 dark:text-purple-400" />
              <span className={TILE_LABEL}>{t.kpi_response_rate}</span>
            </div>
            <p className={TILE_VALUE}>{formatPercent(setterDisplay.responseRate)}%</p>
            <p className={TILE_SUB}>{t.kpi_responses_contacted.replace('{responses}', String(setterDisplay.responded.length)).replace('{contacted}', String(setterDisplay.contacted.length))}</p>
          </div>
          <div className="bg-white dark:bg-white/5 rounded-2xl p-4 sm:p-6 lg:p-8 shadow-[0_20px_40px_rgba(27,28,27,0.04)] dark:shadow-[0_20px_40px_rgba(0,0,0,0.3)] border border-stone-100/50 dark:border-neutral-700/50 min-w-0 flex flex-col max-lg:order-last max-lg:col-span-2">
            <div className={TILE_HEAD}>
              <Repeat className="h-4 w-4 max-sm:shrink-0 text-purple-600 dark:text-purple-400" />
              <span className={TILE_LABEL}>{t.kpi_relance_rate}</span>
            </div>
            <p className={TILE_VALUE}>{formatPercent(setterDisplay.relanceRate)}%</p>
            <p className={TILE_SUB}>{t.kpi_relance_replied_relanced.replace('{replied}', String(setterDisplay.relanceReplied.length)).replace('{relanced}', String(setterDisplay.relanced.length))}</p>
            <button
              onClick={() => setIsRelanceDetailOpen(true)}
              className="mt-3 sm:mt-4 self-start active:scale-95 flex items-center gap-1 rounded-full border border-stone-200 dark:border-white/10 bg-stone-50 dark:bg-white/5 px-3 py-1.5 text-xs font-bold text-stone-600 dark:text-neutral-300 hover:bg-stone-100 dark:hover:bg-white/10 transition-colors"
            >
              {t.kpi_relance_detail_btn} <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="bg-white dark:bg-white/5 rounded-2xl p-4 sm:p-6 lg:p-8 shadow-[0_20px_40px_rgba(27,28,27,0.04)] dark:shadow-[0_20px_40px_rgba(0,0,0,0.3)] border border-stone-100/50 dark:border-neutral-700/50 min-w-0">
            <div className={TILE_HEAD}>
              <CalendarCheck className="h-4 w-4 max-sm:shrink-0 text-purple-600 dark:text-purple-400" />
              <span className={TILE_LABEL}>{t.kpi_booking_rate}</span>
            </div>
            <p className={TILE_VALUE}>{formatPercent(setterDisplay.bookingRate)}%</p>
            <p className={TILE_SUB}>{t.kpi_booked_contacted.replace('{booked}', String(setterDisplay.booked.length)).replace('{contacted}', String(setterDisplay.contacted.length))}</p>
          </div>
        </div>
      )}

      {/* Taux de réponse par canal (écrit / vocal / mail) — canal du premier contact */}
      {showSetterCards && (
        <div className="bg-white dark:bg-white/5 rounded-2xl p-4 sm:p-6 lg:p-8 shadow-[0_20px_40px_rgba(27,28,27,0.04)] dark:shadow-[0_20px_40px_rgba(0,0,0,0.3)] border border-stone-100/50 dark:border-neutral-700/50 min-w-0">
          <div className="flex items-center gap-3 mb-1 max-sm:gap-2">
            <MessageSquare className="h-4 w-4 max-sm:shrink-0 text-purple-600 dark:text-purple-400" />
            <span className="text-xs font-bold tracking-widest uppercase text-stone-500 dark:text-neutral-400 max-sm:tracking-wide">{t.kpi_channel_rate}</span>
          </div>
          <p className="text-xs text-stone-400 dark:text-neutral-500 mb-3 sm:mb-5">{t.kpi_channel_sub}</p>
          {setterDisplay.channelStats.every((c: any) => c.sent === 0) ? (
            <p className="text-sm text-stone-400 dark:text-neutral-500 italic">{t.kpi_channel_empty}</p>
          ) : (
            <>
              {/* Téléphone : lignes à fleur de carte (pas de cartes dans la carte) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 max-sm:gap-0 max-sm:divide-y max-sm:divide-stone-100 max-sm:dark:divide-white/5">
                {setterDisplay.channelStats.map((c: any) => {
                  const meta = CONTACT_CHANNELS.find(x => x.key === c.key)!
                  return (
                    <div key={c.key} className="rounded-xl border border-stone-100 dark:border-white/5 bg-stone-50/60 dark:bg-white/[0.02] p-4 max-sm:rounded-none max-sm:border-x-0 max-sm:border-b-0 max-sm:first:border-t-0 max-sm:bg-transparent max-sm:dark:bg-transparent max-sm:px-0 max-sm:py-3 max-sm:first:pt-0 max-sm:last:pb-0 max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:items-center max-sm:gap-x-3">
                      <div className="flex items-center gap-2 mb-2 max-sm:mb-0 min-w-0">
                        <span className="text-base leading-none">{meta.emoji}</span>
                        <span className="text-xs font-bold uppercase tracking-widest text-stone-500 dark:text-neutral-400">{lang === 'en' ? meta.en : meta.fr}</span>
                      </div>
                      <p className="text-xl sm:text-3xl font-extrabold tracking-tighter text-stone-900 dark:text-white">{formatPercent(c.rate)}%</p>
                      <p className="text-xs text-stone-400 dark:text-neutral-500 mt-1 max-sm:mt-0 max-sm:col-span-2">
                        {t.kpi_relance_replied_relanced.replace('{replied}', String(c.replied)).replace('{relanced}', String(c.sent))}
                      </p>
                      <div className="mt-3 max-sm:mt-2 max-sm:col-span-2 h-1.5 rounded-full bg-stone-200/70 dark:bg-white/5 overflow-hidden">
                        <div className="h-full rounded-full bg-purple-500 dark:bg-purple-400" style={{ width: `${Math.min(100, c.rate)}%` }} />
                      </div>
                    </div>
                  )
                })}
              </div>
              {setterDisplay.channelUnknown > 0 && (
                <p className="text-xs text-stone-400 dark:text-neutral-500 mt-4">
                  {t.kpi_channel_unknown.replace('{n}', String(setterDisplay.channelUnknown))}
                </p>
              )}
            </>
          )}
        </div>
      )}

      {/* Standard KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-6 [&>*:last-child:nth-child(odd)]:col-span-2 lg:[&>*:last-child:nth-child(odd)]:col-span-1">
        <KpiCard title={t.kpi_ca_generated} value={`${formatCurrency(v.revenue)} €`} icon={DollarSign} color="emerald" />
        <KpiCard title={t.kpi_total_sales} value={v.sales} icon={ShoppingCart} color="blue" />
        <KpiCard title={t.kpi_closing_rate} value={`${formatPercent(v.conversion)}%`} icon={Target} color="purple" subtitle={showSetterCards ? t.kpi_won_qualified.replace('{won}', String(setterDisplay.won.length)).replace('{qualified}', String(setterDisplay.qualifiedAll.length)) : undefined} />
        {!hideSetterCommission && !isSolo && <KpiCard title={isOwnerView ? t.kpi_commissions : t.kpi_my_commissions} value={`${formatCurrency(v.commission)} €`} icon={Award} color="stone" highlight />}
        {hasPerBooking && !isSolo && <KpiCard title={lang === 'en' ? 'Booking earnings' : 'Gain pour RDV'} value={`${formatCurrency(rdvGain)} €`} icon={CalendarCheck} color="purple" subtitle={(lang === 'en' ? '{n} booked × fixed' : '{n} RDV × fixe').replace('{n}', String(rdvGainBooked.length))} />}
        {hasPerBooking && !hideSetterCommission && !isSolo && <KpiCard title="Total" value={`${formatCurrency(totalEarnings)} €`} icon={DollarSign} color="emerald" highlight subtitle={lang === 'en' ? 'Commissions + bookings' : 'Commissions + RDV'} />}
        <KpiCard title={t.kpi_noshow_rate} value={`${formatPercent(v.noShowRate)}%`} icon={UserX} color="rose" subtitle={showSetterCards ? t.kpi_noshow_qualified.replace('{noshow}', String(setterDisplay.noShow.length)).replace('{qualified}', String(setterDisplay.qualifiedAll.length)) : undefined} />
        <KpiCard title={t.kpi_deals_lost} value={v.lost} icon={Ban} color="stone" />
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
        <div className="bg-white dark:bg-white/5 rounded-2xl p-4 sm:p-6 lg:p-8 shadow-[0_20px_40px_rgba(27,28,27,0.04)] dark:shadow-[0_20px_40px_rgba(0,0,0,0.3)] border border-stone-100/50 dark:border-neutral-700/50 min-w-0">
          <h3 className="text-xs sm:text-sm font-bold tracking-widest uppercase text-stone-500 dark:text-neutral-400 mb-3 sm:mb-4">{t.kpi_closing_rate_chart}</h3>
          <div className="h-48 sm:h-56">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData}>
                <defs>
                  <linearGradient id="colorClosingSetter" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#9333ea" stopOpacity={0.2} />
                    <stop offset="95%" stopColor="#9333ea" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" vertical={false} />
                <XAxis dataKey="name" stroke="#a8a29e" fontSize={12} tickLine={false} axisLine={false} />
                <YAxis stroke="#a8a29e" fontSize={12} tickLine={false} axisLine={false} unit="%" />
                <Tooltip contentStyle={{ backgroundColor: '#fff', border: '1px solid #e7e5e4', borderRadius: '12px', color: '#1c1917' }} />
                <Area type="monotone" dataKey="closing" stroke="#9333ea" strokeWidth={2} fill="url(#colorClosingSetter)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        {!hideSetterCommission && !isSolo && (
        <div className="bg-white dark:bg-white/5 rounded-2xl p-4 sm:p-6 lg:p-8 shadow-[0_20px_40px_rgba(27,28,27,0.04)] dark:shadow-[0_20px_40px_rgba(0,0,0,0.3)] border border-stone-100/50 dark:border-neutral-700/50 min-w-0">
          <h3 className="text-xs sm:text-sm font-bold tracking-widest uppercase text-stone-500 dark:text-neutral-400 mb-3 sm:mb-4">Historique Commissions</h3>
          <div className="h-48 sm:h-56">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData}>
                <defs>
                  <linearGradient id="colorCommissionSetter" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#10b981" stopOpacity={0.2} />
                    <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" vertical={false} />
                <XAxis dataKey="name" stroke="#a8a29e" fontSize={12} tickLine={false} axisLine={false} />
                <YAxis stroke="#a8a29e" fontSize={12} tickLine={false} axisLine={false} unit="€" />
                <Tooltip contentStyle={{ backgroundColor: '#fff', border: '1px solid #e7e5e4', borderRadius: '12px', color: '#1c1917' }} />
                <Area type="monotone" dataKey="commission" stroke="#10b981" strokeWidth={2} fill="url(#colorCommissionSetter)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
        )}
      </div>

      {/* Pipeline Summary */}
      <div className="bg-stone-900 text-white rounded-2xl p-4 sm:p-6">
        <h3 className="text-xs sm:text-sm font-bold tracking-widest uppercase text-stone-400 mb-1 md:mb-4">Résumé du Pipeline</h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-md:gap-0 max-md:divide-y max-md:divide-white/10">
          <SummaryItem label="Total Leads" value={v.leads} icon={Users} color="indigo" dark />
          <SummaryItem label="Deals en Cours" value={v.deals} icon={Briefcase} color="cyan" dark />
          {!hideSetterCommission && !isSolo && <SummaryItem label="Commission Moy." value={`${formatCurrency(avgCommission)} €`} icon={Award} color="stone" dark />}
        </div>
      </div>
      </div>{/* end pdfRef */}

      {/* Config Modal — Personal KPI (before joining org) */}
      {isConfigOpen && (() => {
        const cfg = getConfigForKey(configTab)
        const cfgMode = cfg.mode || 'formulas'
        return (
        // Feuille du bas sur téléphone (en-tête et pied fixes, corps défilant), fenêtre centrée à partir de sm
        <div className="fixed inset-0 z-[9999] flex items-end sm:items-center justify-center">
          <div className="absolute inset-0 bg-black/70 backdrop-blur-md" onClick={() => setIsConfigOpen(false)} />
          <div className="relative w-full sm:max-w-xl sm:mx-4 max-h-[92dvh] sm:max-h-none flex flex-col sm:block bg-white dark:bg-[#1a1a1a] rounded-t-3xl sm:rounded-2xl border border-stone-200 dark:border-white/10 shadow-2xl overflow-hidden">
            <div className="sm:hidden mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-stone-300 dark:bg-white/20" />
            {/* Header */}
            <div className="flex items-center justify-between gap-3 px-5 py-3 sm:p-6 shrink-0 border-b border-stone-100 dark:border-white/5">
              <div className="flex items-center gap-3 min-w-0">
                <div className="p-2 shrink-0 bg-stone-100 dark:bg-blue-600/20 rounded-lg border border-stone-200 dark:border-blue-500/30">
                  <Settings className="w-5 h-5 text-stone-600 dark:text-blue-400" />
                </div>
                <h2 className="text-lg sm:text-xl font-bold text-stone-900 dark:text-white truncate">{t.kpi_config_title}</h2>
              </div>
              <button onClick={() => setIsConfigOpen(false)} className="p-2 rounded-lg text-stone-400 hover:bg-stone-100 dark:hover:bg-white/5 hover:text-stone-600 dark:hover:text-white transition-colors">
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Warning */}
            <div className="mx-5 sm:mx-6 mt-3 sm:mt-4 shrink-0 flex items-center gap-3 p-3 rounded-lg bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30">
              <AlertTriangle className="w-5 h-5 text-amber-500 dark:text-amber-400 flex-shrink-0" />
              <p className="text-xs sm:text-sm text-amber-700 dark:text-amber-300">{lang === 'fr' ? 'Renseignez ici vos KPI avant de rejoindre l\'organisation' : 'Enter your KPI from before joining the organization'}</p>
            </div>
            <p className="mx-5 sm:mx-6 mt-2 sm:mt-3 shrink-0 text-xs text-stone-400 dark:text-white/40 italic">{lang === 'fr' ? 'Ces données apparaîtront uniquement dans l\'onglet Personnel.' : 'This data will only appear in the Personal tab.'}</p>

            {/* Form body */}
            <div className="p-5 sm:p-6 space-y-4 flex-1 min-h-0 sm:max-h-[50vh] overflow-y-auto overscroll-contain">
              {/* 3 setter-specific fields */}
              {[
                { key: 'contacted', label: lang === 'fr' ? 'Combien de prospects contactés ?' : 'How many prospects contacted?', icon: '📞' },
                { key: 'booked', label: lang === 'fr' ? 'Combien de prospects bookés ?' : 'How many prospects booked?', icon: '📅' },
                { key: 'closed', label: lang === 'fr' ? 'Combien de prospects closés ?' : 'How many prospects closed?', icon: '✅' },
              ].map(f => (
                <div key={f.key}>
                  <label className="flex items-center gap-2 text-sm font-medium text-stone-600 dark:text-white/60 mb-1.5">
                    <span>{f.icon}</span> {f.label}
                  </label>
                  <input type="number" min={0} value={(cfg as any)[f.key] as number}
                    onChange={e => updateConfigField(configTab, f.key, parseInt(e.target.value) || 0)}
                    className="w-full rounded-lg border border-stone-200 dark:border-white/10 bg-stone-50 dark:bg-white/5 px-4 py-2.5 text-sm text-stone-900 dark:text-white focus:outline-none focus:border-stone-400 dark:focus:border-blue-500" />
                </div>
              ))}

              {/* Mode switch + formulas or manual */}
              <div className="mt-4 space-y-4">
                <div className="flex items-center gap-1 p-1 rounded-xl bg-stone-100 dark:bg-white/[0.03] border border-stone-200 dark:border-white/5">
                  <button onClick={() => updateConfigField(configTab, 'mode', 'formulas')}
                    className={cn('flex-1 px-4 py-2 rounded-lg text-xs font-bold transition-all',
                      cfgMode === 'formulas' ? 'bg-stone-900 dark:bg-gradient-to-r dark:from-emerald-600 dark:to-teal-600 text-white shadow-lg' : 'text-stone-400 dark:text-white/40 hover:text-stone-900 dark:hover:text-white'
                    )}>
                    {lang === 'fr' ? 'Calcul auto (formules)' : 'Auto calc (formulas)'}
                  </button>
                  <button onClick={() => updateConfigField(configTab, 'mode', 'manual')}
                    className={cn('flex-1 px-4 py-2 rounded-lg text-xs font-bold transition-all',
                      cfgMode === 'manual' ? 'bg-stone-900 dark:bg-gradient-to-r dark:from-blue-600 dark:to-indigo-600 text-white shadow-lg' : 'text-stone-400 dark:text-white/40 hover:text-stone-900 dark:hover:text-white'
                    )}>
                    {lang === 'fr' ? 'Saisie manuelle' : 'Manual entry'}
                  </button>
                </div>

                {cfgMode === 'formulas' && (
                  <div className="rounded-xl border border-stone-200 dark:border-white/10 bg-stone-50 dark:bg-white/[0.03] p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <h4 className="text-sm font-bold text-stone-900 dark:text-white">{lang === 'fr' ? 'Formules' : 'Formulas'}</h4>
                      <button onClick={() => addFormula(configTab)}
                        className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-stone-200 dark:bg-emerald-600/20 border border-stone-300 dark:border-emerald-500/30 text-xs font-medium text-stone-700 dark:text-emerald-400 hover:bg-stone-300 dark:hover:bg-emerald-600/30 transition-colors">
                        <Plus className="w-3.5 h-3.5" /> {lang === 'fr' ? 'Ajouter' : 'Add'}
                      </button>
                    </div>
                    {cfg.formulas.length === 0 && (
                      <p className="text-xs text-stone-400 dark:text-white/40 italic">{lang === 'fr' ? 'Aucune formule. Cliquez sur "Ajouter" pour en créer une.' : 'No formulas. Click "Add" to create one.'}</p>
                    )}
                    {cfg.formulas.map((fm, idx) => (
                      <div key={idx} className="rounded-lg border border-stone-200 dark:border-white/5 bg-white dark:bg-white/[0.03] p-3 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-stone-400 dark:text-white/40">{lang === 'fr' ? 'Formule' : 'Formula'} {idx + 1}</span>
                          <button onClick={() => removeFormula(configTab, idx)} className="p-1 rounded text-red-400/60 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors">
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <div>
                          <label className="text-xs text-stone-400 dark:text-white/40 mb-1 block">{lang === 'fr' ? 'Nom' : 'Name'}</label>
                          <input type="text" value={fm.name} onChange={e => updateFormula(configTab, idx, 'name', e.target.value)} placeholder="Ex: Formule Gold"
                            className="w-full rounded-lg border border-stone-200 dark:border-white/10 bg-stone-50 dark:bg-white/5 px-3 py-2 text-sm text-stone-900 dark:text-white focus:outline-none focus:border-stone-400 dark:focus:border-blue-500" />
                        </div>
                        <div className="grid grid-cols-3 gap-2 sm:gap-3">
                          <div>
                            <label className="text-xs text-stone-400 dark:text-white/40 mb-1 block">{lang === 'fr' ? 'Prix (€)' : 'Price (€)'}</label>
                            <input type="number" min={0} value={fm.price} onChange={e => updateFormula(configTab, idx, 'price', parseFloat(e.target.value) || 0)}
                              className="w-full rounded-lg border border-stone-200 dark:border-white/10 bg-stone-50 dark:bg-white/5 px-3 py-2 text-sm text-stone-900 dark:text-white focus:outline-none focus:border-stone-400" />
                          </div>
                          <div>
                            <label className="text-xs text-stone-400 dark:text-white/40 mb-1 block">{lang === 'fr' ? 'Commission (%)' : 'Commission (%)'}</label>
                            <input type="number" min={0} max={100} value={fm.commission} onChange={e => updateFormula(configTab, idx, 'commission', parseFloat(e.target.value) || 0)}
                              className="w-full rounded-lg border border-stone-200 dark:border-white/10 bg-stone-50 dark:bg-white/5 px-3 py-2 text-sm text-stone-900 dark:text-white focus:outline-none focus:border-stone-400" />
                          </div>
                          <div>
                            <label className="text-xs text-stone-400 dark:text-white/40 mb-1 block">{lang === 'fr' ? 'Ventes' : 'Sales'}</label>
                            <input type="number" min={0} value={fm.sales || 0} onChange={e => updateFormula(configTab, idx, 'sales', parseInt(e.target.value) || 0)}
                              className="w-full rounded-lg border border-stone-200 dark:border-white/10 bg-stone-50 dark:bg-white/5 px-3 py-2 text-sm text-stone-900 dark:text-white focus:outline-none focus:border-stone-400" />
                          </div>
                        </div>
                        {(fm.sales || 0) > 0 && fm.price > 0 && fm.commission > 0 && (
                          <div className="text-xs text-emerald-600 dark:text-emerald-400/80 bg-emerald-50 dark:bg-emerald-500/10 rounded-lg px-3 py-1.5 border border-emerald-200 dark:border-emerald-500/20">
                            {lang === 'fr' ? 'Commission calculée' : 'Calculated commission'} : <span className="font-bold">{((fm.price * (fm.commission / 100)) * (fm.sales || 0)).toLocaleString('fr-FR')} €</span>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {cfgMode === 'manual' && (
                  <div className="rounded-xl border border-stone-200 dark:border-white/10 bg-stone-50 dark:bg-white/[0.03] p-4 space-y-3">
                    <h4 className="text-sm font-bold text-stone-900 dark:text-white">{lang === 'fr' ? 'Revenus' : 'Revenue'}</h4>
                    <div>
                      <label className="flex items-center gap-2 text-sm font-medium text-stone-600 dark:text-white/60 mb-1.5"><span>💰</span> {lang === 'fr' ? 'CA Généré (€)' : 'Revenue (€)'}</label>
                      <input type="number" min={0} value={cfg.total_revenue} onChange={e => updateConfigField(configTab, 'total_revenue', parseFloat(e.target.value) || 0)}
                        className="w-full rounded-lg border border-stone-200 dark:border-white/10 bg-white dark:bg-white/5 px-4 py-2.5 text-sm text-stone-900 dark:text-white focus:outline-none focus:border-emerald-500" />
                    </div>
                    <div>
                      <label className="flex items-center gap-2 text-sm font-medium text-stone-600 dark:text-white/60 mb-1.5"><span>🏆</span> {lang === 'fr' ? 'Commission touchée (€)' : 'Commission earned (€)'}</label>
                      <input type="number" min={0} value={cfg.total_commission} onChange={e => updateConfigField(configTab, 'total_commission', parseFloat(e.target.value) || 0)}
                        className="w-full rounded-lg border border-stone-200 dark:border-white/10 bg-white dark:bg-white/5 px-4 py-2.5 text-sm text-stone-900 dark:text-white focus:outline-none focus:border-amber-500" />
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Footer */}
            <div className="flex items-center justify-end gap-3 shrink-0 px-5 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6 sm:pt-0 sm:pb-6 max-sm:border-t max-sm:border-stone-100 max-sm:dark:border-white/5">
              <button onClick={() => setIsConfigOpen(false)} className="max-sm:flex-1 px-4 py-2.5 rounded-xl text-sm font-medium text-stone-400 hover:text-stone-600 dark:hover:text-white transition-colors">
                {t.common_cancel}
              </button>
              <button onClick={saveConfig} disabled={savingConfig}
                className="max-sm:flex-1 flex items-center justify-center gap-2 px-6 py-2.5 rounded-full bg-stone-900 dark:bg-gradient-to-r dark:from-blue-600 dark:to-indigo-600 text-sm font-bold text-white hover:opacity-90 transition-all shadow-lg disabled:opacity-50">
                <Save className="w-4 h-4" />
                {savingConfig ? '...' : t.common_save}
              </button>
            </div>
          </div>
        </div>
        )
      })()}

      {/* Détail des réponses par relance */}
      {isRelanceDetailOpen && (
        <div className="fixed inset-0 z-[9999] flex items-end sm:items-center justify-center">
          <div className="absolute inset-0 bg-black/70 backdrop-blur-md" onClick={() => setIsRelanceDetailOpen(false)} />
          <div className="relative w-full sm:max-w-2xl sm:mx-4 max-h-[92dvh] sm:max-h-none flex flex-col sm:block bg-white dark:bg-[#1a1a1a] rounded-t-3xl sm:rounded-2xl border border-stone-200 dark:border-white/10 shadow-2xl overflow-hidden">
            <div className="sm:hidden mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-stone-300 dark:bg-white/20" />
            {/* Header */}
            <div className="flex items-center justify-between gap-3 px-5 py-3 sm:p-6 shrink-0 border-b border-stone-100 dark:border-white/5">
              <div className="flex items-center gap-3 min-w-0">
                <div className="p-2 shrink-0 bg-stone-100 dark:bg-purple-600/20 rounded-lg border border-stone-200 dark:border-purple-500/30">
                  <Repeat className="w-5 h-5 text-stone-600 dark:text-purple-400" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-lg sm:text-xl font-bold text-stone-900 dark:text-white truncate">{t.kpi_relance_detail_title}</h2>
                  <p className="text-xs text-stone-500 dark:text-neutral-400">{t.kpi_relance_detail_sub}</p>
                </div>
              </div>
              <button onClick={() => setIsRelanceDetailOpen(false)} className="shrink-0 p-2 rounded-lg text-stone-400 hover:bg-stone-100 dark:hover:bg-white/5 hover:text-stone-600 dark:hover:text-white transition-colors">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 sm:p-6 space-y-5 flex-1 min-h-0 sm:max-h-[65vh] overflow-y-auto overscroll-contain pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-6">
              {/* Global */}
              <div className="flex items-center justify-between gap-3 rounded-xl bg-stone-50 dark:bg-white/[0.03] border border-stone-200 dark:border-white/10 px-4 py-3">
                <div className="min-w-0">
                  <p className="text-xs font-bold uppercase tracking-widest text-stone-500 dark:text-neutral-400">{t.kpi_relance_global}</p>
                  <p className="text-xs text-stone-400 dark:text-neutral-500 mt-0.5">
                    {t.kpi_relance_replied_relanced.replace('{replied}', String(setterDisplay.relanceReplied.length)).replace('{relanced}', String(setterDisplay.relanced.length))}
                  </p>
                </div>
                <p className="text-3xl font-extrabold tracking-tighter text-stone-900 dark:text-white">{formatPercent(setterDisplay.relanceRate)}%</p>
              </div>

              {/* Répondu sans relance (référence) */}
              <div className="flex items-center justify-between gap-3 rounded-xl border border-dashed border-stone-200 dark:border-white/10 px-4 py-3">
                <div className="min-w-0">
                  <p className="text-sm font-bold text-stone-700 dark:text-neutral-200">{t.kpi_relance_no_relance}</p>
                  <p className="text-xs text-stone-400 dark:text-neutral-500 mt-0.5">{t.kpi_relance_no_relance_hint}</p>
                </div>
                <p className="shrink-0 text-sm font-bold text-stone-500 dark:text-neutral-400">
                  {setterDisplay.neverRelancedReplied} / {setterDisplay.neverRelanced.length}
                </p>
              </div>

              {/* Détail par rang de relance */}
              {setterDisplay.relanceSteps.length === 0 || setterDisplay.relanced.length === 0 ? (
                <p className="text-sm text-stone-400 dark:text-neutral-500 italic text-center py-6">{t.kpi_relance_empty}</p>
              ) : (
                <div className="space-y-3">
                  {/* Colonnes resserrées sur téléphone (le libellé de rang garde la place restante) */}
                  <div className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] gap-2 sm:gap-4 px-3 sm:px-1 text-[10px] font-bold uppercase tracking-wide sm:tracking-widest text-stone-400 dark:text-neutral-500">
                    <span className="truncate">{t.kpi_relance_col_step}</span>
                    <span className="w-14 sm:w-16 text-right">{t.kpi_relance_col_relanced}</span>
                    <span className="w-14 sm:w-16 text-right">{t.kpi_relance_col_replied}</span>
                    <span className="w-12 sm:w-14 text-right">{t.kpi_relance_col_rate}</span>
                  </div>
                  {setterDisplay.relanceSteps.map((s: any) => (
                    <div key={s.n} className="rounded-xl border border-stone-100 dark:border-white/5 bg-white dark:bg-white/[0.02] px-3 sm:px-4 py-3">
                      <div className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] gap-2 sm:gap-4 items-center">
                        <span className="text-sm font-semibold text-stone-900 dark:text-white truncate">{relanceLabel(s.n, lang !== 'en')}</span>
                        <span className="w-14 sm:w-16 text-right text-sm text-stone-500 dark:text-neutral-400">{s.reached}</span>
                        <span className="w-14 sm:w-16 text-right text-sm text-stone-500 dark:text-neutral-400">{s.replied}</span>
                        <span className="w-12 sm:w-14 text-right text-sm font-bold text-stone-900 dark:text-white">{formatPercent(s.rate)}%</span>
                      </div>
                      <div className="mt-2 h-1.5 rounded-full bg-stone-100 dark:bg-white/5 overflow-hidden">
                        <div className="h-full rounded-full bg-purple-500 dark:bg-purple-400 transition-all" style={{ width: `${Math.min(100, s.rate)}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Par canal de relance */}
              {setterDisplay.relanceChannelStats.some((c: any) => c.sent > 0) && (
                <div className="pt-1">
                  <p className="text-xs font-bold uppercase tracking-widest text-stone-500 dark:text-neutral-400">{t.kpi_relance_by_channel}</p>
                  <p className="text-xs text-stone-400 dark:text-neutral-500 mt-0.5 mb-3">{t.kpi_relance_by_channel_sub}</p>
                  <div className="space-y-2">
                    {setterDisplay.relanceChannelStats.map((c: any) => {
                      const meta = CONTACT_CHANNELS.find(x => x.key === c.key)!
                      return (
                        <div key={c.key} className="rounded-xl border border-stone-100 dark:border-white/5 bg-white dark:bg-white/[0.02] px-4 py-3">
                          <div className="flex items-center justify-between gap-3 sm:gap-4">
                            <span className="flex items-center gap-2 min-w-0 text-sm font-semibold text-stone-900 dark:text-white">
                              <span className="text-base leading-none">{meta.emoji}</span>
                              {lang === 'en' ? meta.en : meta.fr}
                            </span>
                            <span className="flex items-center gap-3 sm:gap-4 shrink-0">
                              <span className="text-sm text-stone-500 dark:text-neutral-400">{c.replied} / {c.sent}</span>
                              <span className="w-14 text-right text-sm font-bold text-stone-900 dark:text-white">{formatPercent(c.rate)}%</span>
                            </span>
                          </div>
                          <div className="mt-2 h-1.5 rounded-full bg-stone-100 dark:bg-white/5 overflow-hidden">
                            <div className="h-full rounded-full bg-purple-500 dark:bg-purple-400" style={{ width: `${Math.min(100, c.rate)}%` }} />
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              <p className="text-xs text-stone-400 dark:text-neutral-500 leading-relaxed">{t.kpi_relance_note}</p>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/* -- Inline Components -- */

const KpiCard = ({ title, value, icon: Icon, color, highlight, subtitle }: any) => {
  const colors: any = {
    emerald: 'text-emerald-600 dark:text-emerald-400',
    blue: 'text-blue-600 dark:text-blue-400',
    purple: 'text-purple-600 dark:text-purple-400',
    stone: 'text-stone-600 dark:text-stone-400',
    rose: 'text-rose-600 dark:text-rose-400',
  }
  const iconColor = colors[color] || colors.stone
  return (
    <div className={cn(
      'min-w-0 bg-white dark:bg-white/5 rounded-2xl p-4 sm:p-6 lg:p-8 transition-all hover:shadow-xl shadow-[0_20px_40px_rgba(27,28,27,0.04)] dark:shadow-[0_20px_40px_rgba(0,0,0,0.3)]',
      highlight ? 'border border-stone-100/50 dark:border-neutral-700/50' : 'border border-stone-100/50 dark:border-neutral-700/50'
    )}>
      <div className={TILE_HEAD}>
        <Icon className={cn('h-4 w-4 max-sm:shrink-0', iconColor)} />
        <span className={TILE_LABEL}>{title}</span>
      </div>
      <p className={TILE_VALUE}>{value}</p>
      {subtitle && <p className={TILE_SUB}>{subtitle}</p>}
    </div>
  )
}

const SummaryItem = ({ label, value, icon: Icon, color, dark }: any) => {
  const colors: any = {
    indigo: 'text-indigo-400',
    cyan: 'text-cyan-400',
    stone: 'text-stone-400',
  }
  const iconColor = colors[color] || colors.stone
  return (
    // Téléphone/tablette : ligne compacte (icône, libellé, valeur) dans une liste à filets
    <div className={cn('flex items-center gap-6 p-3 rounded-xl transition-colors max-md:gap-3 max-md:px-0 max-md:py-2.5 max-md:rounded-none', dark ? 'hover:bg-stone-800 max-md:hover:bg-transparent' : 'hover:bg-stone-50 dark:hover:bg-neutral-800')}>
      <Icon className={cn('h-5 w-5 shrink-0', iconColor)} />
      <div className="max-md:flex max-md:flex-1 max-md:min-w-0 max-md:items-center max-md:justify-between max-md:gap-3">
        <p className={cn('text-xs font-bold tracking-widest uppercase max-md:truncate max-md:tracking-wider', dark ? 'text-stone-400' : 'text-stone-500')}>{label}</p>
        <p className={cn('text-2xl font-extrabold tracking-tighter max-md:text-lg max-md:shrink-0', dark ? 'text-white' : 'text-stone-900')}>{value}</p>
      </div>
    </div>
  )
}
