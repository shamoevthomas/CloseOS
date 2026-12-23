import { useState, useEffect, useMemo, useCallback } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  Plus, Users, User, Circle, Loader2, Trash2, ArrowLeft, Phone,
  Calendar, Clock, BarChart3, GitBranch, CalendarDays, Mail,
  AlertCircle, DollarSign, ShoppingCart, Target, UserX, Ban,
  Save, CreditCard, History, LogIn, LogOut, Pencil, Check, X, Globe,
  Link2, Copy, ExternalLink, Award, Percent, Receipt, CalendarRange, ChevronDown, ChevronRight, Trophy,
} from 'lucide-react'
import { cn } from '../../lib/utils'
import { PhoneInput } from '../components/PhoneInput'
import { supabase } from '../../lib/supabase'
import { useBusinessAuth } from '../contexts/BusinessAuthContext'
import { useBusinessLang } from '../i18n/BusinessLangContext'
import { fromUTC, getTimezoneLabel } from '../../lib/timezone'
import { useBusinessProspects } from '../contexts/BusinessProspectsContext'
import { prospectsOfMember } from '../lib/memberProspects'
import { getProspectCA } from '../lib/getProspectCA'
import { type TempPeriod } from '../../lib/temporaryAvailability'
import { InviteMemberModal } from '../components/InviteMemberModal'
import { SeatUpgradeModal } from '../components/SeatUpgradeModal'
import { TeamKanban } from '../components/TeamKanban'
import toast from 'react-hot-toast'

interface TeamMember {
  id: string
  business_owner_id: string
  user_id: string
  role: string
  first_name: string
  last_name: string
  email: string
  phone?: string | null
  is_online: boolean
  last_heartbeat_at: string | null
  joined_at: string
  avatar_url: string | null
  date_of_birth: string | null
  pay_day?: number | null
  timezone?: string | null
  setter_scope?: string | null
  compensation_type?: string | null
  fixed_salary?: number | null
  commission_rate?: number | null
  count_setter_commission?: boolean | null
  per_booking_amount?: number | null
  team_id?: string | null
  _isOwner?: boolean
}

interface Absence {
  id: string
  business_owner_id: string
  team_member_id: string
  type: string
  start_date: string
  end_date: string
  reason: string | null
  status: string
  created_at: string
}

interface Slot {
  id: number
  team_member_id: string
  day_of_week: number
  start_time: string
  end_time: string
}

interface Appointment {
  id: string
  date: string
  time: string
  duration: number
  status: string
  assigned_to: string
  prospect_id: number | null
  created_at: string
  datetime_utc?: string | null
}

interface ConnectionLog {
  id: string
  team_member_id: string
  event_type: 'connect' | 'disconnect'
  created_at: string
}

interface Bonus {
  id: string
  business_owner_id: string
  team_member_id: string
  invoice_id: string | null
  label: string
  amount: number
  status: string
  created_at: string
  paid_at: string | null
}

const isReallyOnline = (member: TeamMember) => {
  if (!member.is_online) return false
  if (!member.last_heartbeat_at) return member.is_online
  const diff = Date.now() - new Date(member.last_heartbeat_at).getTime()
  return diff < 2 * 60 * 1000
}

/* ─── Design tokens ─── */
const GLASS_PANEL = 'bg-white/70 dark:bg-white/5 backdrop-blur-md ring-1 ring-[#c4c7c7]/20 dark:ring-neutral-700'
const WHITE_CARD = 'bg-white dark:bg-neutral-800 rounded-2xl border border-stone-100 dark:border-neutral-700 shadow-sm'
const LABEL_STYLE = 'text-[10px] uppercase tracking-widest text-stone-400 dark:text-neutral-500 font-bold'
const SECTION_TITLE = 'font-business-display font-extrabold text-base sm:text-lg text-stone-900 dark:text-white flex items-center gap-2'
// Téléphone : une section = une seule carte, lignes à fleur de carte (pas de carte dans la carte)
const MOBILE_SECTION = 'max-sm:bg-white/70 dark:max-sm:bg-white/5 max-sm:ring-1 max-sm:ring-[#c4c7c7]/20 dark:max-sm:ring-neutral-700'
const MOBILE_ROWS = 'max-sm:space-y-0 max-sm:divide-y max-sm:divide-stone-100 dark:max-sm:divide-neutral-700/60'
// Action visible au survol à la souris, toujours visible au doigt
const HOVER_REVEAL = '[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100'
// Fiche membre : infos en lignes « libellé … valeur » sur téléphone
const INFO_ROW = 'space-y-1 max-sm:space-y-0 max-sm:flex max-sm:items-center max-sm:justify-between max-sm:gap-3 max-sm:py-2.5'
const INFO_VALUE = 'max-sm:min-w-0 max-sm:text-right max-xl:block max-xl:truncate'

const ROLE_COLORS: Record<string, { bg: string; text: string; surface: string }> = {
  'Closer': { bg: 'bg-[#6ffbbe]/20 dark:bg-[#6ffbbe]/10', text: 'text-[#005236] dark:text-[#6ffbbe]', surface: 'bg-blue-50/20' },
  'Setter': { bg: 'bg-purple-50/80 dark:bg-purple-500/10', text: 'text-purple-700 dark:text-purple-300', surface: 'bg-purple-50/20' },
  'Setter-Closer': { bg: 'bg-indigo-50/80 dark:bg-indigo-500/10', text: 'text-indigo-700 dark:text-indigo-300', surface: 'bg-indigo-50/20' },
  'Admin': { bg: 'bg-red-50/80 dark:bg-red-500/10', text: 'text-red-700 dark:text-red-300', surface: 'bg-red-50/20' },
  'Head of Sales': { bg: 'bg-emerald-50/80 dark:bg-emerald-500/10', text: 'text-emerald-700 dark:text-emerald-300', surface: 'bg-emerald-50/20' },
  'Owner': { bg: 'bg-amber-50/80 dark:bg-amber-500/10', text: 'text-amber-700 dark:text-amber-300', surface: 'bg-amber-50/20' },
}

const getRoleColor = (role: string) =>
  ROLE_COLORS[role] || { bg: 'bg-slate-50/80 dark:bg-neutral-700/50', text: 'text-slate-700 dark:text-neutral-200', surface: 'bg-slate-50/20' }

const PIPELINE_STAGE_DEFS = [
  { id: 'prospect', tKey: 'team_pipeline_stages_prospect' as const, color: 'bg-blue-500', textColor: 'text-blue-700 dark:text-blue-400', bgLight: 'bg-blue-50/60' },
  { id: 'contacted', tKey: 'team_pipeline_stages_contacted' as const, color: 'bg-sky-500', textColor: 'text-sky-700 dark:text-sky-400', bgLight: 'bg-sky-50/60' },
  { id: 'qualified', tKey: 'team_pipeline_stages_qualified' as const, color: 'bg-purple-500', textColor: 'text-purple-700 dark:text-purple-400', bgLight: 'bg-purple-50/60' },
  { id: 'followup', tKey: 'team_pipeline_stages_followup' as const, color: 'bg-orange-500', textColor: 'text-orange-700 dark:text-orange-400', bgLight: 'bg-orange-50/60' },
  { id: 'won', tKey: 'team_pipeline_stages_won' as const, color: 'bg-emerald-500', textColor: 'text-[#006c49] dark:text-[#6ffbbe]', bgLight: 'bg-[#6cf8bb]/15' },
  { id: 'noshow', tKey: 'team_pipeline_stages_noshow' as const, color: 'bg-slate-500', textColor: 'text-slate-700 dark:text-neutral-300', bgLight: 'bg-slate-50/60' },
  { id: 'lost', tKey: 'team_pipeline_stages_lost' as const, color: 'bg-red-500', textColor: 'text-red-700 dark:text-red-400', bgLight: 'bg-red-50/60' },
]

function calculateAge(dob: string): number {
  const birth = new Date(dob)
  const today = new Date()
  let age = today.getFullYear() - birth.getFullYear()
  const m = today.getMonth() - birth.getMonth()
  if (m < 0 || (m === 0 && today.getDate() < birth.getDate())) age--
  return age
}

function formatDateLocalized(dateStr: string, lang: string): string {
  return new Date(dateStr).toLocaleDateString(lang === 'en' ? 'en-US' : 'fr-FR', {
    day: 'numeric', month: 'long', year: 'numeric',
  })
}

function formatAncienneteLocalized(joinedAt: string, t: any): string {
  const joined = new Date(joinedAt)
  const now = new Date()
  const diffDays = Math.floor((now.getTime() - joined.getTime()) / (1000 * 60 * 60 * 24))
  if (diffDays < 1) return t.team_today
  if (diffDays < 30) return `${diffDays} ${t.team_days}${diffDays > 1 ? 's' : ''}`
  if (diffDays < 365) {
    const months = Math.floor(diffDays / 30)
    // « mois » est invariable : pas de « s » ajouté s'il y est déjà
    return `${months} ${t.team_months}${months > 1 && !t.team_months.endsWith('s') ? 's' : ''}`
  }
  const years = (diffDays / 365).toFixed(1)
  return `${years} ${t.team_years}${parseFloat(years) >= 2 ? 's' : ''}`
}

const formatCurrencyLocalized = (v: number, lang: string) =>
  new Intl.NumberFormat(lang === 'en' ? 'en-US' : 'fr-FR', { style: 'currency', currency: 'EUR', minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(v)

function Avatar({ member, size = 'md' }: { member: TeamMember; size?: 'sm' | 'md' | 'lg' | 'xl' }) {
  const sizeClasses = { sm: 'h-9 w-9', md: 'h-10 w-10 sm:h-12 sm:w-12', lg: 'h-20 w-20', xl: 'h-20 w-20 sm:h-32 sm:w-32' }
  const textClasses = { sm: 'text-xs', md: 'text-sm', lg: 'text-xl', xl: 'text-2xl sm:text-3xl' }
  return (
    <div className={cn(sizeClasses[size], 'rounded-full bg-stone-100 dark:bg-neutral-700 flex items-center justify-center overflow-hidden shrink-0', size === 'xl' ? 'border-[3px] sm:border-4 border-white dark:border-neutral-900 shadow-xl' : 'ring-2 ring-white/80 dark:ring-neutral-800/80')}>
      {member.avatar_url ? (
        <img src={member.avatar_url} alt={`${member.first_name} ${member.last_name}`} className="h-full w-full object-cover" />
      ) : (
        <span className={cn(textClasses[size], 'font-extrabold text-stone-400 dark:text-neutral-400 font-business-display')}>
          {member.first_name[0]}{member.last_name[0]}
        </span>
      )}
    </div>
  )
}

function ContactInfo({ member }: { member: TeamMember }) {
  const { user, isTeamMember, teamMember } = useBusinessAuth()
  const { t } = useBusinessLang()
  const [editing, setEditing] = useState(false)
  const [phone, setPhone] = useState(member.phone || '')
  const [saving, setSaving] = useState(false)

  const isOwnCard = member._isOwner
    ? user?.id === member.user_id
    : (isTeamMember ? teamMember?.id === member.id : user?.id === member.user_id)

  const cleanPhone = (member.phone || '').replace(/[^0-9+]/g, '')

  const handleSave = async (e: React.MouseEvent) => {
    e.stopPropagation()
    e.preventDefault()
    setSaving(true)
    try {
      if (member._isOwner) {
        await supabase.from('business_users').update({ phone }).eq('id', member.user_id)
      } else {
        await supabase.from('business_team_members').update({ phone }).eq('id', member.id)
      }
      member.phone = phone
      toast.success(t.team_phone_updated)
      setEditing(false)
    } catch {
      toast.error(t.team_error)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mt-1.5 sm:mt-3 sm:pt-3 space-y-1 sm:space-y-1.5" onClick={e => e.stopPropagation()}>
      <div className="flex items-center gap-2 text-xs text-stone-500 dark:text-neutral-400">
        <Mail className="h-3 w-3 shrink-0" strokeWidth={1.5} />
        <span className="truncate">{member.email}</span>
      </div>
      <div className="flex items-center gap-2 text-xs text-stone-500 dark:text-neutral-400">
        <Phone className="h-3 w-3 shrink-0" strokeWidth={1.5} />
        {editing ? (
          <div className="flex items-center gap-1 flex-1" onClick={e => e.stopPropagation()}>
            <PhoneInput value={phone} onChange={setPhone} compact className="flex-1 min-w-0 !rounded-full !bg-stone-50 dark:!bg-neutral-800" />
            <button onClick={handleSave} disabled={saving} className="text-[#006c49] hover:text-[#005236]">
              <Check className="h-3.5 w-3.5" strokeWidth={1.5} />
            </button>
            <button onClick={e => { e.stopPropagation(); setEditing(false); setPhone(member.phone || '') }} className="text-stone-300 dark:text-neutral-600 hover:text-stone-600 dark:hover:text-neutral-300">
              <X className="h-3.5 w-3.5" strokeWidth={1.5} />
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-1 flex-1 min-w-0">
            {member.phone ? (
              <a
                href={`https://wa.me/${cleanPhone}`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[#006c49] hover:underline truncate"
                onClick={e => e.stopPropagation()}
              >
                {member.phone}
              </a>
            ) : (
              <span className="text-stone-300 dark:text-neutral-600 italic">{t.team_not_provided}</span>
            )}
            {isOwnCard && (
              <button onClick={e => { e.stopPropagation(); setEditing(true) }} className="text-stone-300 dark:text-neutral-600 hover:text-stone-600 dark:hover:text-neutral-300 ml-auto shrink-0 max-sm:p-1.5 max-sm:-m-1.5">
                <Pencil className="h-3 w-3" strokeWidth={1.5} />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

export function BusinessTeam() {
  const { user, ownerUserId, isTeamMember, teamMember, businessProfile, userTimezone, businessSettings, refreshProfile, updateBusinessSettings } = useBusinessAuth()
  const [savingWonVisibility, setSavingWonVisibility] = useState(false)
  const { t, lang } = useBusinessLang()
  const effectiveUserId = ownerUserId || user?.id
  const isOwnerView = !isTeamMember || teamMember?.role === 'Head of Sales' || teamMember?.role === 'Admin'
  const { prospects } = useBusinessProspects()
  const [searchParams, setSearchParams] = useSearchParams()

  const [members, setMembers] = useState<TeamMember[]>([])
  const [ownerInfo, setOwnerInfo] = useState<{ full_name: string; email: string; phone: string | null; avatar_url: string | null; created_at: string; timezone: string | null } | null>(null)
  const [absences, setAbsences] = useState<Absence[]>([])
  const [slots, setSlots] = useState<Slot[]>([])
  const [tempPeriods, setTempPeriods] = useState<TempPeriod[]>([])
  const [appointments, setAppointments] = useState<Appointment[]>([])
  const [connectionLogs, setConnectionLogs] = useState<ConnectionLog[]>([])
  const [loading, setLoading] = useState(true)
  const [isInviteModalOpen, setIsInviteModalOpen] = useState(false)
  const [isSeatUpgradeOpen, setIsSeatUpgradeOpen] = useState(false)

  const handleInviteClick = () => {
    const plan = businessSettings?.subscription_plan || 'solo'
    const ps = (businessSettings?.purchased_seats || {}) as Record<string, number>
    const limits: Record<string, number> = { solo: 0, business: 3, business_acquisition: 5, enterprise: 99999 }
    const limit = (limits[plan] ?? 0) + Object.values(ps).reduce((a, b) => a + b, 0)
    if (plan !== 'enterprise' && members.length >= limit) {
      setIsSeatUpgradeOpen(true)
    } else {
      setIsInviteModalOpen(true)
    }
  }
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(null)

  const loadData = useCallback(async () => {
    if (!effectiveUserId) { setLoading(false); return }
    setLoading(true)
    try {
      const oneWeekAgo = new Date()
      oneWeekAgo.setDate(oneWeekAgo.getDate() - 7)

      const [membersRes, ownerRes, absencesRes, slotsRes, tempRes, apptsRes, logsRes] = await Promise.all([
        supabase.from('business_team_members').select('*').eq('business_owner_id', effectiveUserId).order('joined_at', { ascending: true }),
        supabase.from('business_users').select('full_name, email, phone, avatar_url, created_at, timezone').eq('id', effectiveUserId).single(),
        supabase.from('business_absences').select('*').eq('business_owner_id', effectiveUserId),
        supabase.from('business_availability_slots').select('*').eq('business_owner_id', effectiveUserId).order('day_of_week').order('start_time'),
        supabase.from('business_temporary_availability').select('*').eq('business_owner_id', effectiveUserId).order('start_date', { ascending: true }),
        supabase.from('business_appointments').select('id, date, time, duration, status, assigned_to, prospect_id, created_at, datetime_utc').eq('user_id', effectiveUserId),
        isOwnerView
          ? supabase.from('business_connection_log').select('*').eq('business_owner_id', effectiveUserId).gte('created_at', oneWeekAgo.toISOString()).order('created_at', { ascending: false })
          : Promise.resolve({ data: [] }),
      ])

      setMembers(membersRes.data || [])
      if (ownerRes.data) setOwnerInfo(ownerRes.data)
      setAbsences(absencesRes.data || [])
      setSlots(slotsRes.data || [])
      setTempPeriods((tempRes.data || []) as unknown as TempPeriod[])
      setAppointments(apptsRes.data || [])
      setConnectionLogs((logsRes as any).data || [])
    } finally {
      setLoading(false)
    }
  }, [effectiveUserId, isOwnerView])

  useEffect(() => { loadData() }, [loadData])

  // Auto-select member from URL param (e.g. /business/team?member=xxx)
  useEffect(() => {
    const memberId = searchParams.get('member')
    if (memberId && members.length > 0) {
      const found = members.find(m => m.id === memberId)
      if (found) {
        setSelectedMemberId(memberId)
        searchParams.delete('member')
        setSearchParams(searchParams, { replace: true })
      }
    }
  }, [members, searchParams, setSearchParams])

  useEffect(() => {
    if (!effectiveUserId) return
    const channel = supabase
      .channel('business-team-unified-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'business_team_members', filter: `business_owner_id=eq.${effectiveUserId}` }, () => loadData())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'business_absences', filter: `business_owner_id=eq.${effectiveUserId}` }, () => loadData())
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [effectiveUserId, loadData])

  const isMemberAbsent = (memberId: string) => {
    const today = new Date().toISOString().slice(0, 10)
    return absences.some(a => a.team_member_id === memberId && a.start_date <= today && a.end_date >= today)
  }

  const handleDeleteMember = async (memberId: string) => {
    try {
      const res = await fetch('/api/business-delete-member', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ owner_id: effectiveUserId, member_id: memberId })
      })
      if (!res.ok) throw new Error(t.team_delete_error)
      setMembers(prev => prev.filter(m => m.id !== memberId))
      if (selectedMemberId === memberId) setSelectedMemberId(null)
    } catch (err) {
      console.error('Delete member error:', err)
    }
  }

  const selectedMember = useMemo(() => members.find(m => m.id === selectedMemberId), [members, selectedMemberId])
  const memberAbsences = useMemo(() => selectedMember ? absences.filter(a => a.team_member_id === selectedMember.id) : [], [selectedMember, absences])
  const memberSlots = useMemo(() => selectedMember ? slots.filter(s => s.team_member_id === selectedMember.id) : [], [selectedMember, slots])
  const memberTempPeriods = useMemo(() => selectedMember ? tempPeriods.filter(p => p.team_member_id === selectedMember.id) : [], [selectedMember, tempPeriods])
  const memberAppointments = useMemo(() => selectedMember ? appointments.filter(a => a.assigned_to === selectedMember.id) : [], [selectedMember, appointments])
  const memberLogs = useMemo(() => selectedMember ? connectionLogs.filter(l => l.team_member_id === selectedMember.id) : [], [selectedMember, connectionLogs])

  const handleMemberTeamChange = useCallback((memberId: string, teamId: string | null) => {
    setMembers(prev => prev.map(m => m.id === memberId ? { ...m, team_id: teamId } : m))
  }, [])

  const roleGroups = useMemo(() => {
    return members.reduce<Record<string, TeamMember[]>>((acc, member) => {
      const role = member.role || t.team_no_role
      if (!acc[role]) acc[role] = []
      acc[role].push(member)
      return acc
    }, {})
  }, [members])

  if (loading) {
    return <div className="flex items-center justify-center h-64"><Loader2 className="h-8 w-8 animate-spin text-stone-300" /></div>
  }

  /* ─── Detail view ─── */
  if (selectedMember) {
    return (
      <div className="max-w-6xl mx-auto space-y-4 sm:space-y-8">
        {/* Top Action Bar */}
        <header className="flex items-center justify-between gap-3">
          <button
            onClick={() => setSelectedMemberId(null)}
            className="group flex items-center gap-2 text-stone-500 dark:text-neutral-400 hover:text-stone-900 dark:hover:text-white transition-colors"
          >
            <ArrowLeft className="h-4 w-4 transition-transform group-hover:-translate-x-1" strokeWidth={1.5} />
            <span className="font-business-display font-bold text-sm tracking-tight">{t.team_back_to_team}</span>
          </button>
          {isOwnerView && (
            <button
              onClick={() => handleDeleteMember(selectedMember.id)}
              className="px-5 py-2.5 max-sm:px-4 max-sm:py-0 max-sm:h-10 rounded-full bg-stone-900 text-white font-business-display font-bold text-sm hover:opacity-90 transition-all flex items-center gap-2 shrink-0 active:scale-95"
            >
              <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
              {t.team_delete}
            </button>
          )}
        </header>

        <IndividualView
          member={selectedMember}
          absences={memberAbsences}
          slots={memberSlots}
          tempPeriods={memberTempPeriods}
          prospects={prospects}
          appointments={memberAppointments}
          connectionLogs={memberLogs}
          isOwnerView={isOwnerView}
          onRoleChange={async (role: string, setterScope?: string) => {
            const updates: any = { role }
            if (role === 'Setter-Closer') {
              updates.setter_scope = setterScope || 'all'
            } else {
              updates.setter_scope = null
            }
            const { error } = await supabase
              .from('business_team_members')
              .update(updates)
              .eq('id', selectedMember.id)
            if (error) { toast.error(t.team_role_change_error); return }
            toast.success(t.team_role_updated)
            setMembers(prev => prev.map(m => m.id === selectedMember.id ? { ...m, role, setter_scope: updates.setter_scope } : m))
          }}
          onPayDayChange={async (day: number) => {
            const { error } = await supabase
              .from('business_team_members')
              .update({ pay_day: day })
              .eq('id', selectedMember.id)
            if (error) { toast.error(t.team_error); return }
            toast.success(t.team_pay_date_updated)
            setMembers(prev => prev.map(m => m.id === selectedMember.id ? { ...m, pay_day: day } : m))
          }}
          onDelete={isOwnerView ? () => handleDeleteMember(selectedMember.id) : undefined}
          onMemberUpdate={(updates) => {
            setMembers(prev => prev.map(m => m.id === selectedMember.id ? { ...m, ...updates } : m))
          }}
        />
      </div>
    )
  }

  /* ─── Kanban view ─── */
  return (
    <div className="max-w-5xl mx-auto space-y-4 sm:space-y-10">
      {/* Header */}
      <div className="flex max-sm:flex-nowrap flex-wrap items-center justify-between gap-3 sm:gap-4">
        <div className="min-w-0">
          <h2 className="font-business-display text-xl sm:text-2xl md:text-4xl font-extrabold tracking-tight text-stone-900 dark:text-white">
            {members.length + 1} {members.length > 0 ? t.team_member_count_plural : t.team_member_count}
          </h2>
          <p className="text-xs sm:text-sm text-stone-400 dark:text-neutral-500 mt-0.5 sm:mt-1">{t.team_manage_subtitle}</p>
        </div>
        {isOwnerView && (
          <button
            onClick={handleInviteClick}
            aria-label={t.team_invite}
            className="flex items-center gap-2.5 rounded-full bg-stone-900 px-6 py-3 text-sm font-bold text-white font-business-display hover:opacity-90 transition-all shrink-0 max-sm:h-10 max-sm:w-10 max-sm:p-0 max-sm:justify-center active:scale-95"
          >
            <Plus className="h-4 w-4 max-sm:h-5 max-sm:w-5" strokeWidth={1.5} />
            <span className="max-sm:hidden">{t.team_invite}</span>
          </button>
        )}
      </div>

      {/* Visibilité des deals gagnés pour l'équipe (propriétaire uniquement) */}
      {!isTeamMember && (() => {
        const allWon = businessSettings?.team_can_see_all_won !== false
        const toggle = async () => {
          setSavingWonVisibility(true)
          const { error } = await updateBusinessSettings({ team_can_see_all_won: !allWon })
          setSavingWonVisibility(false)
          if (error) toast.error(lang === 'en' ? 'Could not save the setting' : "Impossible d'enregistrer le réglage")
          else toast.success(lang === 'en' ? 'Setting saved' : 'Réglage enregistré')
        }
        return (
          <div className={cn(WHITE_CARD, 'p-4 sm:p-6 flex items-start gap-4')}>
            <div className="h-10 w-10 shrink-0 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 flex items-center justify-center">
              <Trophy className="h-5 w-5 text-[#006c49]" strokeWidth={1.5} />
            </div>
            <div className="min-w-0 flex-1">
              <p className="font-business-display font-extrabold text-sm sm:text-base text-stone-900 dark:text-white">
                {lang === 'en' ? 'Members see all won deals' : "Les membres voient tous les gagnés de l'entreprise"}
              </p>
              <p className="mt-1 text-xs sm:text-sm text-stone-500 dark:text-neutral-400">
                {allWon
                  ? (lang === 'en'
                    ? 'On: setters and closers see every won prospect in the CRM.'
                    : 'Activé : setters et closers voient tous les prospects gagnés dans le CRM.')
                  : (lang === 'en'
                    ? 'Off: once a prospect is won, members only see it if they are its setter or closer. Head of Sales and Admins still see everything.'
                    : "Désactivé : une fois gagné, un prospect n'est visible que par son setter ou son closer. Les Head of Sales et Admins voient toujours tout.")}
              </p>
            </div>
            <button
              role="switch"
              aria-checked={allWon}
              aria-label={lang === 'en' ? 'Members see all won deals' : "Les membres voient tous les gagnés de l'entreprise"}
              onClick={toggle}
              disabled={savingWonVisibility}
              className={cn('relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-60', allWon ? 'bg-[#006c49]' : 'bg-stone-300 dark:bg-neutral-600')}
            >
              <span className={cn('absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all', allWon ? 'left-6' : 'left-1')} />
            </button>
          </div>
        )
      })()}

      {/* Owner card */}
      {ownerInfo && (() => {
        const ownerColor = getRoleColor('Owner')
        const nameParts = (ownerInfo.full_name || 'Owner').split(' ')
        const ownerAsMember: TeamMember = {
          id: effectiveUserId!,
          business_owner_id: effectiveUserId!,
          user_id: effectiveUserId!,
          role: 'Owner',
          first_name: nameParts[0] || 'Owner',
          last_name: nameParts.slice(1).join(' ') || '',
          email: ownerInfo.email || '',
          phone: ownerInfo.phone || null,
          is_online: true,
          last_heartbeat_at: null,
          joined_at: ownerInfo.created_at || new Date().toISOString(),
          avatar_url: ownerInfo.avatar_url || null,
          date_of_birth: null,
          timezone: ownerInfo.timezone || null,
          _isOwner: true,
        }
        return (
          <div className={cn(GLASS_PANEL, 'rounded-2xl overflow-hidden')}>
            <div className="px-4 pt-3 sm:px-6 sm:pt-5 pb-1 sm:pb-2 flex items-center gap-2.5">
              <Users className={cn('h-4 w-4', ownerColor.text)} strokeWidth={1.5} />
              <span className="font-business-display text-sm font-extrabold tracking-tight text-stone-900 dark:text-white">Owner</span>
            </div>
            <div className="px-4 pb-3 sm:px-6 sm:pb-6">
              <div className="sm:rounded-xl sm:bg-stone-50/60 sm:dark:bg-neutral-800/60 py-2 sm:p-4">
                <div className="flex items-start gap-3 sm:gap-4">
                  <Avatar member={ownerAsMember} size="md" />
                  <div className="flex-1 min-w-0">
                    <p className="font-business-display text-sm font-extrabold tracking-tight text-stone-900 dark:text-white truncate">
                      {ownerInfo.full_name || 'Owner'}
                    </p>
                    <span className={cn('inline-block mt-1 sm:mt-1.5 text-[10px] sm:text-xs font-bold uppercase tracking-wider sm:tracking-widest px-2 sm:px-3 py-0.5 rounded-full', ownerColor.bg, ownerColor.text)}>
                      Owner
                    </span>
                    {ownerInfo.timezone && (
                      <div className="flex items-center gap-2 mt-1.5 sm:mt-2 text-xs text-stone-400 dark:text-neutral-500">
                        <Globe className="h-3 w-3" strokeWidth={1.5} />
                        <span>{getTimezoneLabel(ownerInfo.timezone)}</span>
                      </div>
                    )}
                    <ContactInfo member={ownerAsMember} />
                  </div>
                </div>
              </div>
            </div>
          </div>
        )
      })()}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6">
        {Object.entries(roleGroups).map(([role, roleMembers]) => {
            const color = getRoleColor(role)
            return (
              <div key={role} className={cn('rounded-2xl sm:bg-stone-50/50 sm:dark:bg-neutral-800/50 sm:p-5 max-sm:overflow-hidden', MOBILE_SECTION)}>
                <div className="flex items-center justify-between mb-4 max-sm:mb-0 max-sm:px-4 max-sm:pt-3 max-sm:pb-1">
                  <div className="flex items-center gap-2.5">
                    <Users className={cn('h-4 w-4', color.text)} strokeWidth={1.5} />
                    <span className="font-business-display text-sm font-extrabold tracking-tight text-stone-900 dark:text-white">{role}</span>
                  </div>
                  <span className={cn('text-xs font-bold px-2.5 py-0.5 rounded-full', color.bg, color.text)}>
                    {roleMembers.length}
                  </span>
                </div>

                <div className={cn('space-y-3', MOBILE_ROWS)}>
                  {roleMembers.map((member) => {
                    const memberProspects = prospectsOfMember(prospects, member.id)
                    const memberWon = memberProspects.filter(p => p.stage === 'won')
                    const memberCA = memberWon.reduce((s: number, p: any) => s + getProspectCA(p, {}), 0)
                    const memberSlotsCount = slots.filter(s => s.team_member_id === member.id).length
                    const memberAbsCount = absences.filter(a => a.team_member_id === member.id).length

                    return (
                      <button
                        key={member.id}
                        onClick={() => setSelectedMemberId(member.id)}
                        className="w-full rounded-xl bg-white/90 dark:bg-neutral-800/90 p-3 md:p-5 text-left hover:bg-white dark:hover:bg-neutral-700 hover:shadow-[0_20px_40px_rgba(27,28,27,0.06)] dark:hover:shadow-[0_20px_40px_rgba(0,0,0,0.3)] transition-all duration-300 max-sm:rounded-none max-sm:bg-transparent dark:max-sm:bg-transparent max-sm:px-4 max-sm:py-3 max-sm:active:bg-stone-100/60 dark:max-sm:active:bg-white/5"
                      >
                        <div className="flex items-start gap-3 sm:gap-4">
                          <div className="relative">
                            <Avatar member={member} size="md" />
                            <div
                              className={cn(
                                'absolute -bottom-0.5 -right-0.5 h-3.5 w-3.5 rounded-full border-2 border-white dark:border-neutral-800',
                                isReallyOnline(member) ? 'bg-[#006c49]' : 'bg-stone-300 dark:bg-neutral-600'
                              )}
                            />
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="font-business-display text-sm font-extrabold tracking-tight text-stone-900 dark:text-white truncate">
                              {member.first_name} {member.last_name}
                            </p>
                            <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 sm:block sm:mt-2.5 sm:space-y-1.5 text-xs text-stone-500 dark:text-neutral-400">
                              <div className="flex items-center gap-2">
                                <CalendarDays className="h-3 w-3" strokeWidth={1.5} />
                                <span>{formatAncienneteLocalized(member.joined_at, t)}</span>
                              </div>
                              <div className="flex items-center gap-2">
                                <Users className="h-3 w-3" strokeWidth={1.5} />
                                <span>{memberProspects.length} {t.team_prospect_count}{memberProspects.length !== 1 ? 's' : ''}</span>
                              </div>
                              <div className="flex items-center gap-2">
                                <DollarSign className="h-3 w-3" strokeWidth={1.5} />
                                <span>{memberWon.length} {t.team_sale_count}{memberWon.length !== 1 ? 's' : ''} · {formatCurrencyLocalized(memberCA, lang)}</span>
                              </div>
                              <div className="flex items-center gap-2">
                                <Clock className="h-3 w-3" strokeWidth={1.5} />
                                <span>{memberSlotsCount} {t.team_slot_count}{memberSlotsCount !== 1 ? 's' : ''}</span>
                              </div>
                              <div className="flex items-center gap-2">
                                <div className={cn('h-2 w-2 rounded-full', isMemberAbsent(member.id) ? 'bg-[#ffb95f]' : isReallyOnline(member) ? 'bg-[#006c49]' : 'bg-stone-300 dark:bg-neutral-600')} />
                                <span>{isMemberAbsent(member.id) ? t.team_status_absent : isReallyOnline(member) ? t.team_status_online : t.team_status_offline}</span>
                              </div>
                              {member.timezone && (
                                <div className="flex items-center gap-2">
                                  <Globe className="h-3 w-3" strokeWidth={1.5} />
                                  <span>{getTimezoneLabel(member.timezone)}</span>
                                </div>
                              )}
                            </div>
                            <ContactInfo member={member} />
                            {memberAbsCount > 0 && (
                              <div className="mt-1.5 sm:mt-3 sm:pt-3 text-xs text-[#ffb95f] font-bold">
                                {memberAbsCount} {t.team_absence_count}{memberAbsCount > 1 ? 's' : ''}
                              </div>
                            )}
                          </div>
                          <ChevronRight className="sm:hidden h-4 w-4 text-stone-300 dark:text-neutral-600 shrink-0 self-center" strokeWidth={1.5} />
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>


      {/* Team Kanban Organisation — hidden for now */}

      {isOwnerView && (
        <>
          <InviteMemberModal
            isOpen={isInviteModalOpen}
            onClose={() => { setIsInviteModalOpen(false); loadData() }}
            onSeatLimitReached={() => { setIsInviteModalOpen(false); setIsSeatUpgradeOpen(true) }}
          />
          <SeatUpgradeModal
            isOpen={isSeatUpgradeOpen}
            onClose={() => setIsSeatUpgradeOpen(false)}
            onPurchaseComplete={() => {
              setIsSeatUpgradeOpen(false)
              refreshProfile?.()
              loadData()
              setIsInviteModalOpen(true)
            }}
          />
        </>
      )}
    </div>
  )
}

/* ─── Individual View (Detail Page) ─── */

function BookingLinksSection({ memberId }: { memberId: string }) {
  const { t } = useBusinessLang()
  const [links, setLinks] = useState<{ id: string; label: string; duration: number; link: string; slug?: string; created_at: string }[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    setLoading(true)
    supabase
      .from('business_booking_links')
      .select('id, label, duration, link, slug, created_at')
      .eq('team_member_id', memberId)
      .order('created_at', { ascending: false })
      .then(({ data }) => {
        setLinks(data || [])
      })
      .catch(err => console.error('[BookingLinks] Error:', err))
      .finally(() => setLoading(false))
  }, [memberId])

  const handleCopy = (url: string) => {
    navigator.clipboard.writeText(url)
    toast.success(t.team_link_copied)
  }

  return (
    <div className={cn(WHITE_CARD, 'p-4 sm:p-8')}>
      <h3 className={cn(SECTION_TITLE, 'mb-4 sm:mb-8')}>
        <Link2 className="h-5 w-5 text-stone-400" strokeWidth={1.5} />
        {t.team_booking_links}
      </h3>
      {loading ? (
        <div className="flex items-center justify-center py-8">
          <Loader2 className="h-5 w-5 animate-spin text-stone-400" />
        </div>
      ) : links.length === 0 ? (
        <div className="text-center py-8">
          <Link2 className="h-6 w-6 text-stone-200 dark:text-neutral-700 mx-auto mb-2" strokeWidth={1.5} />
          <p className="text-sm text-stone-400 dark:text-neutral-500">{t.team_no_booking_links}</p>
        </div>
      ) : (
        <div className={cn('space-y-4', MOBILE_ROWS)}>
          {links.map(bl => {
            const bookingUrl = bl.slug ? `${window.location.origin}/book/${bl.slug}` : bl.link
            return (
              <div key={bl.id} className="flex items-center justify-between max-sm:gap-2 group p-3 max-sm:px-0 max-sm:py-2 rounded-xl hover:bg-stone-50 dark:hover:bg-neutral-800 transition-colors">
                <div className="min-w-0 flex-1">
                  <h4 className="text-sm font-bold text-stone-900 dark:text-white truncate">{bl.label}</h4>
                  <p className="text-xs text-stone-500 dark:text-neutral-400 mt-0.5">{bl.duration} min</p>
                </div>
                <div className={cn('flex gap-1 transition-all shrink-0', HOVER_REVEAL)}>
                  <button
                    onClick={() => handleCopy(bookingUrl)}
                    className="p-2 rounded-full hover:bg-stone-200 dark:hover:bg-neutral-700 transition-all text-stone-500 dark:text-neutral-400"
                    title={t.team_copy_link}
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                  <a
                    href={bookingUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="p-2 rounded-full hover:bg-stone-200 dark:hover:bg-neutral-700 transition-all text-stone-500 dark:text-neutral-400"
                    title={t.team_open}
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function IndividualView({
  member,
  absences,
  slots,
  tempPeriods,
  prospects,
  appointments,
  connectionLogs,
  isOwnerView,
  onRoleChange,
  onPayDayChange,
  onDelete,
  onMemberUpdate,
}: {
  member: TeamMember
  absences: Absence[]
  slots: Slot[]
  tempPeriods: TempPeriod[]
  prospects: any[]
  appointments: Appointment[]
  connectionLogs: ConnectionLog[]
  isOwnerView: boolean
  onRoleChange: (role: string, setterScope?: string) => Promise<void>
  onPayDayChange: (day: number) => Promise<void>
  onDelete?: () => void
  onMemberUpdate: (updates: Partial<TeamMember>) => void
}) {
  const { userTimezone, ownerUserId, user } = useBusinessAuth()
  const { t, lang } = useBusinessLang()
  const color = getRoleColor(member.role)
  const PIPELINE_STAGES = PIPELINE_STAGE_DEFS.map(s => ({ ...s, name: t[s.tKey] || s.id }))
  const DAYS = [t.team_role_day_mon, t.team_role_day_tue, t.team_role_day_wed, t.team_role_day_thu, t.team_role_day_fri, t.team_role_day_sat, t.team_role_day_sun]

  const isMemberAbsent = (memberId: string) => {
    const today = new Date().toISOString().slice(0, 10)
    return absences.some(a => a.team_member_id === memberId && a.start_date <= today && a.end_date >= today)
  }

  const [payDay, setPayDay] = useState<number>(member.pay_day || 1)
  const [savingPayDay, setSavingPayDay] = useState(false)

  // Carte disponibilité : bascule créneaux hebdo ↔ dispos temporaires
  const [availTab, setAvailTab] = useState<'weekly' | 'temp'>('weekly')
  const [openPeriodId, setOpenPeriodId] = useState<string | null>(null)

  // ─── Compensation state ───
  const [compType, setCompType] = useState(member.compensation_type || 'commission')
  const [fixedSalary, setFixedSalary] = useState<string>(String(member.fixed_salary || 0))
  const [commissionRate, setCommissionRate] = useState<string>(String(member.commission_rate ?? 10))
  const [countSetterCommission, setCountSetterCommission] = useState(member.count_setter_commission !== false)
  const [perBookingAmount, setPerBookingAmount] = useState<string>(String(member.per_booking_amount || 0))
  const isSetterRole = member.role === 'Setter' || member.role === 'Setter-Closer'
  const [savingComp, setSavingComp] = useState(false)
  const compChanged = compType !== (member.compensation_type || 'commission')
    || fixedSalary !== String(member.fixed_salary || 0)
    || commissionRate !== String(member.commission_rate ?? 10)
    || countSetterCommission !== (member.count_setter_commission !== false)
    || (isSetterRole && perBookingAmount !== String(member.per_booking_amount || 0))

  const handleSaveCompensation = async () => {
    setSavingComp(true)
    const updates: any = {
      compensation_type: compType,
      fixed_salary: parseFloat(fixedSalary) || 0,
      commission_rate: parseFloat(commissionRate) || 0,
      count_setter_commission: countSetterCommission,
      per_booking_amount: isSetterRole ? (parseFloat(perBookingAmount) || 0) : 0,
    }
    const { error } = await supabase
      .from('business_team_members')
      .update(updates)
      .eq('id', member.id)
    if (error) { toast.error(t.team_error + ': ' + error.message) }
    else {
      toast.success(t.team_compensation_updated)
      onMemberUpdate(updates)
    }
    setSavingComp(false)
  }

  // ─── Bonuses state ───
  const [bonuses, setBonuses] = useState<Bonus[]>([])
  const [loadingBonuses, setLoadingBonuses] = useState(true)
  const [paidInvoices, setPaidInvoices] = useState<{ id: string; invoice_number: string; client_name: string; amount_ttc: number }[]>([])
  const [newBonusLabel, setNewBonusLabel] = useState('')
  const [newBonusAmount, setNewBonusAmount] = useState('')
  const [newBonusInvoice, setNewBonusInvoice] = useState('')
  const [addingBonus, setAddingBonus] = useState(false)
  const [showBonusForm, setShowBonusForm] = useState(false)

  const effectiveOwnerId = ownerUserId || user?.id

  useEffect(() => {
    if (!member.id) { setLoadingBonuses(false); return }
    const loadBonuses = async () => {
      setLoadingBonuses(true)
      const { data } = await supabase
        .from('business_team_bonuses')
        .select('*')
        .eq('team_member_id', member.id)
        .order('created_at', { ascending: false })
      setBonuses(data || [])
      setLoadingBonuses(false)
    }
    loadBonuses()
  }, [member.id])

  // Load paid invoices for this team member (for linking bonuses)
  useEffect(() => {
    if (!isOwnerView || !member.id) return
    const loadPaidInvoices = async () => {
      const { data } = await supabase
        .from('invoices')
        .select('id, invoice_number, client_name, amount_ttc')
        .eq('team_member_id', member.id)
        .eq('status', 'payé')
        .order('created_at', { ascending: false })
      setPaidInvoices(data || [])
    }
    loadPaidInvoices()
  }, [isOwnerView, member.id])

  const handleAddBonus = async () => {
    if (!newBonusLabel.trim() || !newBonusAmount) return
    setAddingBonus(true)
    const bonus = {
      business_owner_id: effectiveOwnerId,
      team_member_id: member.id,
      invoice_id: newBonusInvoice || null,
      label: newBonusLabel.trim(),
      amount: parseFloat(newBonusAmount) || 0,
      status: 'en attente',
    }
    const { data, error } = await supabase
      .from('business_team_bonuses')
      .insert(bonus)
      .select()
      .single()
    if (error) { toast.error(t.team_error + ': ' + error.message) }
    else {
      toast.success(t.team_bonus_added)
      setBonuses(prev => [data, ...prev])
      setNewBonusLabel('')
      setNewBonusAmount('')
      setNewBonusInvoice('')
      setShowBonusForm(false)
    }
    setAddingBonus(false)
  }

  const handleDeleteBonus = async (bonusId: string) => {
    const { error } = await supabase.from('business_team_bonuses').delete().eq('id', bonusId)
    if (error) { toast.error(t.team_error) }
    else {
      setBonuses(prev => prev.filter(b => b.id !== bonusId))
      toast.success(t.team_bonus_deleted)
    }
  }

  const handleMarkBonusPaid = async (bonusId: string) => {
    const { error } = await supabase
      .from('business_team_bonuses')
      .update({ status: 'payé', paid_at: new Date().toISOString() })
      .eq('id', bonusId)
    if (error) { toast.error(t.team_error) }
    else {
      setBonuses(prev => prev.map(b => b.id === bonusId ? { ...b, status: 'payé', paid_at: new Date().toISOString() } : b))
      toast.success(t.team_bonus_marked_paid)
    }
  }
  const [editRole, setEditRole] = useState(member.role)
  const [editSetterScope, setEditSetterScope] = useState(member.setter_scope || 'all')
  const [savingRole, setSavingRole] = useState(false)
  const roleChanged = editRole !== member.role || (editRole === 'Setter-Closer' && editSetterScope !== (member.setter_scope || 'all'))
  const memberTz = member.timezone || 'Europe/Paris'

  const memberProspects = useMemo(() => prospectsOfMember(prospects, member.id), [prospects, member.id])
  const won = memberProspects.filter(p => p.stage === 'won')
  const lost = memberProspects.filter(p => p.stage === 'lost')
  const noshow = memberProspects.filter(p => p.stage === 'noshow')
  const revenue = won.reduce((s: number, p: any) => s + getProspectCA(p, {}), 0)
  const decided = won.length + lost.length + noshow.length
  const convRate = decided > 0 ? (won.length / decided) * 100 : 0
  const noshowEligible = memberProspects.filter((p: any) => !['prospect', 'contacted', 'unqualified', 'noanswer'].includes(p.stage))
  const noshowRate = noshowEligible.length > 0 ? (noshow.length / noshowEligible.length) * 100 : 0

  const upcomingAppts = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10)
    return appointments
      .filter(a => {
        const localDt = a.datetime_utc ? fromUTC(a.datetime_utc, userTimezone) : { date: a.date, time: a.time?.slice(0, 5) || '00:00' }
        return localDt.date >= today && a.status !== 'cancelled'
      })
      .sort((a, b) => {
        const aLocal = a.datetime_utc ? fromUTC(a.datetime_utc, userTimezone) : { date: a.date, time: a.time?.slice(0, 5) || '00:00' }
        const bLocal = b.datetime_utc ? fromUTC(b.datetime_utc, userTimezone) : { date: b.date, time: b.time?.slice(0, 5) || '00:00' }
        return aLocal.date.localeCompare(bLocal.date) || aLocal.time.localeCompare(bLocal.time)
      })
      .slice(0, 5)
  }, [appointments, userTimezone])

  const handleSavePayDay = async () => {
    setSavingPayDay(true)
    await onPayDayChange(payDay)
    setSavingPayDay(false)
  }

  const cleanPhone = (member.phone || '').replace(/[^0-9+]/g, '')

  return (
    <div className="space-y-4 sm:space-y-8">
      {/* ─── Profile Header (glass panel) ─── */}
      <section className={cn(GLASS_PANEL, 'rounded-2xl p-4 pt-5 sm:p-8 flex flex-col md:flex-row items-center md:items-start gap-3 sm:gap-10')}>
        <div className="relative shrink-0">
          <Avatar member={member} size="xl" />
          <div
            className={cn(
              'absolute bottom-0.5 right-0.5 sm:bottom-1 sm:right-1 w-5 h-5 sm:w-6 sm:h-6 rounded-full border-[3px] sm:border-4 border-white dark:border-neutral-900',
              isMemberAbsent(member.id) ? 'bg-[#ffb95f]' : isReallyOnline(member) ? 'bg-[#006c49]' : 'bg-stone-300 dark:bg-neutral-600'
            )}
            title={isMemberAbsent(member.id) ? t.team_status_absent : isReallyOnline(member) ? t.team_status_online : t.team_status_offline}
          />
        </div>
        <div className="flex-1 w-full md:w-auto max-md:min-w-0 text-center md:text-left">
          <div className="flex flex-col md:flex-row md:items-center gap-2 md:gap-4 mb-4 sm:mb-6">
            <h2 className="text-2xl sm:text-4xl font-business-display font-extrabold tracking-tight text-stone-900 dark:text-white break-words">
              {member.first_name} {member.last_name}
            </h2>
            <span className={cn('inline-flex px-3 sm:px-4 py-0.5 sm:py-1 rounded-full text-[10px] sm:text-xs font-bold uppercase tracking-wider sm:tracking-widest whitespace-nowrap self-center md:self-auto', color.bg, color.text)}>
              {member.role}
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 lg:max-xl:grid-cols-2 gap-6 max-sm:gap-0 max-sm:text-left max-sm:border-t max-sm:border-stone-100 dark:max-sm:border-neutral-700/60 max-sm:divide-y max-sm:divide-stone-100 dark:max-sm:divide-neutral-700/60">
            <div className={INFO_ROW}>
              <p className={cn(LABEL_STYLE, 'shrink-0')}>{t.team_label_email}</p>
              <p className={cn('text-sm font-semibold text-stone-900 dark:text-white', INFO_VALUE)}>{member.email}</p>
            </div>
            <div className={INFO_ROW}>
              <p className={cn(LABEL_STYLE, 'shrink-0')}>{t.team_label_whatsapp}</p>
              {member.phone ? (
                <a href={`https://wa.me/${cleanPhone}`} target="_blank" rel="noopener noreferrer" className={cn('text-sm font-semibold text-stone-900 dark:text-white hover:text-[#006c49] transition-colors', INFO_VALUE)}>
                  {member.phone}
                </a>
              ) : (
                <p className="text-sm text-stone-300 dark:text-neutral-600 italic">—</p>
              )}
            </div>
            <div className={INFO_ROW}>
              <p className={cn(LABEL_STYLE, 'shrink-0')}>{t.team_label_birthday}</p>
              <p className={cn('text-sm font-semibold text-stone-900 dark:text-white', INFO_VALUE)}>
                {member.date_of_birth
                  ? `${formatDateLocalized(member.date_of_birth, lang)} (${calculateAge(member.date_of_birth)} ${t.team_years_old})`
                  : '—'}
              </p>
            </div>
            <div className={INFO_ROW}>
              <p className={cn(LABEL_STYLE, 'shrink-0')}>{t.team_label_arrival}</p>
              <p className={cn('text-sm font-semibold text-stone-900 dark:text-white', INFO_VALUE)}>
                {formatDateLocalized(member.joined_at, lang)}
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* ─── KPI Row ─── */}
      {isOwnerView && (
        <section className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3 sm:gap-4">
          <div className={cn(WHITE_CARD, 'p-4 sm:p-5 max-lg:min-w-0')}>
            <p className={cn(LABEL_STYLE, 'mb-1')}>{t.team_label_prospects}</p>
            <p className="text-xl sm:text-2xl max-lg:truncate font-business-display font-extrabold text-stone-900 dark:text-white">{memberProspects.length}</p>
          </div>
          <div className={cn(WHITE_CARD, 'p-4 sm:p-5 max-lg:min-w-0')}>
            <p className={cn(LABEL_STYLE, 'mb-1')}>{t.team_label_sales}</p>
            <p className="text-xl sm:text-2xl max-lg:truncate font-business-display font-extrabold text-[#006c49]">{won.length}</p>
          </div>
          <div className={cn(WHITE_CARD, 'p-4 sm:p-5 max-lg:min-w-0')}>
            <p className={cn(LABEL_STYLE, 'mb-1')}>{t.team_label_revenue}</p>
            <p className="text-xl sm:text-2xl max-lg:truncate font-business-display font-extrabold text-stone-900 dark:text-white">{formatCurrencyLocalized(revenue, lang)}</p>
          </div>
          <div className={cn(WHITE_CARD, 'p-4 sm:p-5 max-lg:min-w-0')}>
            <p className={cn(LABEL_STYLE, 'mb-1')}>{t.team_label_conversion}</p>
            <p className="text-xl sm:text-2xl max-lg:truncate font-business-display font-extrabold text-stone-900 dark:text-white">{convRate.toFixed(1)}%</p>
          </div>
          <div className={cn(WHITE_CARD, 'p-4 sm:p-5 max-lg:min-w-0')}>
            <p className={cn(LABEL_STYLE, 'mb-1')}>{t.team_label_noshow}</p>
            <p className="text-xl sm:text-2xl max-lg:truncate font-business-display font-extrabold text-[#ba1a1a]">{noshowRate.toFixed(1)}%</p>
          </div>
          <div className={cn(WHITE_CARD, 'p-4 sm:p-5 max-lg:min-w-0')}>
            <p className={cn(LABEL_STYLE, 'mb-1')}>{t.team_label_lost}</p>
            <p className="text-xl sm:text-2xl max-lg:truncate font-business-display font-extrabold text-stone-400">{lost.length}</p>
          </div>
        </section>
      )}

      {/* ─── Main Body Grid ─── */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6 lg:gap-8 items-start">
        {/* ─── Left Column (Settings) ─── */}
        <div className="lg:col-span-4 space-y-4 sm:space-y-8">
          {/* Role Management */}
          {isOwnerView && (
            <div className={cn(GLASS_PANEL, 'rounded-2xl p-4 sm:p-6')}>
              <h3 className={cn(SECTION_TITLE, 'mb-4 sm:mb-6')}>
                <User className="h-5 w-5 text-stone-400" strokeWidth={1.5} />
                {t.team_role_management}
              </h3>
              <div className="space-y-6">
                <div>
                  <label className={cn(LABEL_STYLE, 'block mb-2')}>{t.team_role_assignment}</label>
                  <select
                    value={editRole}
                    onChange={e => {
                      setEditRole(e.target.value)
                      if (e.target.value === 'Setter-Closer') setEditSetterScope(member.setter_scope || 'all')
                    }}
                    className="w-full bg-stone-50 dark:bg-neutral-800 border-none rounded-full px-4 py-3 text-sm font-semibold text-stone-900 dark:text-white focus:ring-2 focus:ring-[#006c49]/20 transition-all"
                  >
                    <option value="Closer">Closer</option>
                    <option value="Setter">Setter</option>
                    <option value="Setter-Closer">Setter-Closer</option>
                    <option value="Admin">Admin</option>
                    <option value="Head of Sales">Head of Sales</option>
                  </select>
                </div>

                {editRole === 'Setter-Closer' && (
                  <div>
                    <label className={cn(LABEL_STYLE, 'block mb-2')}>{t.team_scope_visibility}</label>
                    <div className="flex p-1 bg-stone-100 dark:bg-neutral-800 rounded-full">
                      <button
                        onClick={() => setEditSetterScope('self')}
                        className={cn(
                          'flex-1 py-2 text-xs font-bold rounded-full transition-all',
                          editSetterScope === 'self'
                            ? 'bg-white dark:bg-neutral-700 shadow-sm text-stone-900 dark:text-white'
                            : 'text-stone-500 dark:text-neutral-400 hover:text-stone-900 dark:hover:text-white'
                        )}
                      >
                        {t.team_scope_self}
                      </button>
                      <button
                        onClick={() => setEditSetterScope('all')}
                        className={cn(
                          'flex-1 py-2 text-xs font-bold rounded-full transition-all',
                          editSetterScope === 'all'
                            ? 'bg-white dark:bg-neutral-700 shadow-sm text-stone-900 dark:text-white'
                            : 'text-stone-500 dark:text-neutral-400 hover:text-stone-900 dark:hover:text-white'
                        )}
                      >
                        {t.team_scope_team}
                      </button>
                    </div>
                  </div>
                )}

                {roleChanged && (
                  <button
                    onClick={async () => {
                      setSavingRole(true)
                      await onRoleChange(editRole, editRole === 'Setter-Closer' ? editSetterScope : undefined)
                      setSavingRole(false)
                    }}
                    disabled={savingRole}
                    className="w-full flex items-center justify-center gap-2 rounded-full bg-stone-900 dark:bg-white dark:text-stone-900 px-4 py-3 text-sm font-bold text-white hover:opacity-90 transition-all disabled:opacity-50"
                  >
                    {savingRole ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" strokeWidth={1.5} />}
                    {t.team_save}
                  </button>
                )}

                {editRole === 'Setter-Closer' && (
                  <p className="text-xs text-stone-400 dark:text-neutral-500">
                    {editSetterScope === 'self'
                      ? t.team_scope_self_desc
                      : t.team_scope_team_desc}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Rémunération */}
          {isOwnerView && (
            <div className={cn(GLASS_PANEL, 'rounded-2xl p-4 sm:p-6')}>
              <h3 className={cn(SECTION_TITLE, 'mb-4 sm:mb-6')}>
                <span className="h-5 w-5 text-stone-400 flex items-center justify-center font-bold text-sm">€</span>
                {t.team_compensation}
              </h3>
              <div className="space-y-4">
                {/* Type de compensation */}
                <div>
                  <p className="text-xs font-bold text-stone-500 dark:text-neutral-400 uppercase tracking-widest mb-2">{t.team_compensation_type}</p>
                  <div className="grid grid-cols-3 gap-2">
                    {([
                      { value: 'commission', label: t.team_comp_commission },
                      { value: 'fixed', label: t.team_comp_fixed },
                      { value: 'fixed_plus_commission', label: t.team_comp_fixed_plus_commission },
                    ] as const).map(opt => (
                      <button
                        key={opt.value}
                        onClick={() => setCompType(opt.value)}
                        className={cn(
                          'rounded-full px-3 lg:max-xl:px-1 py-2.5 text-xs font-bold transition-all',
                          compType === opt.value
                            ? 'bg-stone-900 text-white dark:bg-white dark:text-stone-900'
                            : 'bg-stone-100 dark:bg-neutral-800 text-stone-600 dark:text-neutral-300 hover:bg-stone-200 dark:hover:bg-neutral-700'
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Salaire fixe — shown for fixed or fixed+commission */}
                {(compType === 'fixed' || compType === 'fixed_plus_commission') && (
                  <div>
                    <p className="text-xs font-bold text-stone-500 dark:text-neutral-400 uppercase tracking-widest mb-2">{t.team_fixed_salary_monthly}</p>
                    <input
                      type="number"
                      value={fixedSalary}
                      onChange={e => setFixedSalary(e.target.value)}
                      className="w-full bg-stone-50 dark:bg-neutral-800 border-none rounded-full px-4 py-3 text-sm font-semibold text-stone-900 dark:text-white focus:ring-2 focus:ring-[#006c49]/20 transition-all"
                      placeholder={t.team_fixed_salary_placeholder}
                    />
                  </div>
                )}


                {/* Setter-Closer: toggle for counting setter commissions */}
                {member.role === 'Setter-Closer' && compType !== 'fixed' && (
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-xs font-bold text-stone-500 dark:text-neutral-400 uppercase tracking-widest">{t.team_setter_commissions}</p>
                      <p className="text-[11px] text-stone-400 dark:text-neutral-500 mt-0.5">{t.team_setter_commissions_desc}</p>
                    </div>
                    <button
                      onClick={() => setCountSetterCommission(!countSetterCommission)}
                      className={cn(
                        'relative w-11 h-6 rounded-full transition-colors',
                        countSetterCommission ? 'bg-[#006c49]' : 'bg-stone-300 dark:bg-neutral-600'
                      )}
                    >
                      <span className={cn(
                        'absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full transition-transform shadow-sm',
                        countSetterCommission && 'translate-x-5'
                      )} />
                    </button>
                  </div>
                )}

                {/* Fixe par RDV booké — Setter / Setter-Closer uniquement (cumulable avec commissions) */}
                {isSetterRole && (
                  <div>
                    <p className="text-xs font-bold text-stone-500 dark:text-neutral-400 uppercase tracking-widest mb-2">
                      {lang === 'en' ? 'Fixed amount per booked appointment (€)' : 'Fixe par RDV booké (€)'}
                    </p>
                    <div className="relative">
                      <input
                        type="number"
                        min={0}
                        value={perBookingAmount}
                        onChange={e => setPerBookingAmount(e.target.value)}
                        className="w-full bg-stone-50 dark:bg-neutral-800 border-none rounded-full px-4 py-3 pr-10 text-sm font-semibold text-stone-900 dark:text-white focus:ring-2 focus:ring-[#006c49]/20 transition-all"
                        placeholder="0"
                      />
                      <span className="absolute right-4 top-1/2 -translate-y-1/2 text-sm text-stone-400 font-bold">€</span>
                    </div>
                    <p className="text-[11px] text-stone-400 dark:text-neutral-500 mt-1.5">
                      {lang === 'en'
                        ? 'Fixed amount earned for each booked appointment. Adds on top of commissions.'
                        : 'Montant gagné à chaque RDV booké. S’ajoute en plus des commissions.'}
                    </p>
                  </div>
                )}

                {/* Save button */}
                {compChanged && (
                  <button
                    onClick={handleSaveCompensation}
                    disabled={savingComp}
                    className="flex items-center gap-2 rounded-full bg-[#006c49] px-5 py-3 text-xs font-bold text-white hover:bg-[#005a3d] transition-all disabled:opacity-50"
                  >
                    {savingComp ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" strokeWidth={1.5} />}
                    {t.team_save}
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Pay Day */}
          {isOwnerView && (
            <div className={cn(GLASS_PANEL, 'rounded-2xl p-4 sm:p-6')}>
              <h3 className={cn(SECTION_TITLE, 'mb-4 sm:mb-6')}>
                <CreditCard className="h-5 w-5 text-stone-400" strokeWidth={1.5} />
                {t.team_pay_date}
              </h3>
              <p className="text-xs text-stone-500 dark:text-neutral-400 mb-4">{t.team_pay_date_desc}</p>
              <div className="flex items-center gap-3">
                <select
                  value={payDay}
                  onChange={e => setPayDay(Number(e.target.value))}
                  className="flex-1 bg-stone-50 dark:bg-neutral-800 border-none rounded-full px-4 py-3 text-sm font-semibold text-stone-900 dark:text-white focus:ring-2 focus:ring-[#006c49]/20 transition-all"
                >
                  {Array.from({ length: 28 }, (_, i) => i + 1).map(d => (
                    <option key={d} value={d}>{t.team_pay_date_day.replace('{day}', String(d))}</option>
                  ))}
                </select>
                {payDay !== (member.pay_day || 1) && (
                  <button
                    onClick={handleSavePayDay}
                    disabled={savingPayDay}
                    className="flex items-center gap-1.5 rounded-full bg-stone-900 dark:bg-white dark:text-stone-900 px-4 py-3 text-xs font-bold text-white hover:opacity-90 transition-all disabled:opacity-50"
                  >
                    {savingPayDay ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" strokeWidth={1.5} />}
                  </button>
                )}
              </div>
              {member.pay_day && (
                <p className="text-xs text-stone-400 dark:text-neutral-500 mt-3">
                  {t.team_next_payment} {member.pay_day} {new Date().getDate() >= member.pay_day
                    ? new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1).toLocaleDateString(lang === 'en' ? 'en-US' : 'fr-FR', { month: 'long', year: 'numeric' })
                    : new Date().toLocaleDateString(lang === 'en' ? 'en-US' : 'fr-FR', { month: 'long', year: 'numeric' })
                  }
                </p>
              )}
            </div>
          )}


          {/* Primes / Bonuses */}
          {isOwnerView && (
            <div className={cn(GLASS_PANEL, 'rounded-2xl p-4 sm:p-6')}>
              <div className="flex items-center justify-between gap-3 mb-4 sm:mb-6">
                <h3 className={cn(SECTION_TITLE)}>
                  <Award className="h-5 w-5 text-stone-400" strokeWidth={1.5} />
                  {t.team_bonuses}
                </h3>
                <button
                  onClick={() => setShowBonusForm(!showBonusForm)}
                  className="shrink-0 max-sm:h-9 flex items-center gap-1.5 rounded-full bg-stone-100 dark:bg-neutral-800 px-3 py-1.5 text-xs font-bold text-stone-600 dark:text-neutral-300 hover:bg-stone-200 dark:hover:bg-neutral-700 transition-all"
                >
                  <Plus className="h-3.5 w-3.5" strokeWidth={2} />
                  {t.team_bonus_add}
                </button>
              </div>

              {showBonusForm && (
                <div className="mb-5 p-3 sm:p-4 bg-stone-50 dark:bg-neutral-800 rounded-xl space-y-3">
                  <input
                    type="text"
                    value={newBonusLabel}
                    onChange={e => setNewBonusLabel(e.target.value)}
                    placeholder={t.team_bonus_label_placeholder}
                    className="w-full bg-white dark:bg-neutral-700 border-none rounded-full px-4 py-2.5 text-sm text-stone-900 dark:text-white placeholder:text-stone-400 focus:ring-2 focus:ring-[#006c49]/20"
                  />
                  <div className="relative">
                    <input
                      type="number"
                      value={newBonusAmount}
                      onChange={e => setNewBonusAmount(e.target.value)}
                      placeholder={t.team_bonus_amount_placeholder}
                      min={0}
                      className="w-full bg-white dark:bg-neutral-700 border-none rounded-full px-4 py-2.5 pr-10 text-sm text-stone-900 dark:text-white placeholder:text-stone-400 focus:ring-2 focus:ring-[#006c49]/20"
                    />
                    <span className="absolute right-4 top-1/2 -translate-y-1/2 text-sm text-stone-400 font-bold">€</span>
                  </div>
                  <div>
                    <label className={cn(LABEL_STYLE, 'block mb-1.5')}>{t.team_bonus_link_invoice}</label>
                    <select
                      value={newBonusInvoice}
                      onChange={e => setNewBonusInvoice(e.target.value)}
                      className="w-full bg-white dark:bg-neutral-700 border-none rounded-full px-4 py-2.5 text-sm text-stone-900 dark:text-white focus:ring-2 focus:ring-[#006c49]/20"
                    >
                      <option value="">{t.team_bonus_no_invoice}</option>
                      {paidInvoices.map(inv => (
                        <option key={inv.id} value={inv.id}>
                          {inv.invoice_number} — {inv.client_name} ({formatCurrencyLocalized(inv.amount_ttc, lang)})
                        </option>
                      ))}
                    </select>
                    <p className="text-[10px] text-stone-400 dark:text-neutral-500 mt-1.5">
                      {t.team_bonus_link_invoice_desc}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={handleAddBonus}
                      disabled={addingBonus || !newBonusLabel.trim() || !newBonusAmount}
                      className="flex-1 flex items-center justify-center gap-2 rounded-full bg-stone-900 dark:bg-white dark:text-stone-900 px-4 py-2.5 text-sm font-bold text-white hover:opacity-90 transition-all disabled:opacity-50"
                    >
                      {addingBonus ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" strokeWidth={2} />}
                      {t.team_bonus_add}
                    </button>
                    <button
                      onClick={() => { setShowBonusForm(false); setNewBonusLabel(''); setNewBonusAmount(''); setNewBonusInvoice('') }}
                      className="rounded-full bg-stone-200 dark:bg-neutral-700 px-4 py-2.5 text-sm font-bold text-stone-600 dark:text-neutral-300 hover:opacity-90 transition-all"
                    >
                      {t.team_bonus_cancel}
                    </button>
                  </div>
                </div>
              )}

              {loadingBonuses ? (
                <div className="flex justify-center py-6">
                  <Loader2 className="h-5 w-5 animate-spin text-stone-300" />
                </div>
              ) : bonuses.length === 0 ? (
                <div className="text-center py-6">
                  <Award className="h-6 w-6 text-stone-200 dark:text-neutral-700 mx-auto mb-2" strokeWidth={1.5} />
                  <p className="text-sm text-stone-400 dark:text-neutral-500">{t.team_bonus_none}</p>
                </div>
              ) : (
                <div className="space-y-0 max-h-72 overflow-y-auto">
                  {bonuses.map((bonus, idx) => {
                    const isPaid = bonus.status === 'payé'
                    const isLinkedToInvoice = !!bonus.invoice_id
                    const linkedInvoice = paidInvoices.find(i => i.id === bonus.invoice_id)
                    const isLast = idx === bonuses.length - 1
                    return (
                      <div key={bonus.id} className={cn('flex items-center justify-between max-sm:gap-2 py-3 group', !isLast && 'border-b border-stone-100 dark:border-neutral-800')}>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <p className="text-sm font-bold text-stone-900 dark:text-white truncate">{bonus.label}</p>
                            <span className={cn(
                              'text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0',
                              isPaid
                                ? 'bg-[#6ffbbe]/20 dark:bg-[#6ffbbe]/10 text-[#005236] dark:text-[#6ffbbe]'
                                : 'bg-[#ffddb8]/40 dark:bg-amber-500/10 text-[#653e00] dark:text-amber-300'
                            )}>
                              {isPaid ? t.team_bonus_status_paid : t.team_bonus_status_pending}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 mt-0.5">
                            <p className="text-xs text-stone-400 dark:text-neutral-500">
                              {new Date(bonus.created_at).toLocaleDateString(lang === 'en' ? 'en-US' : 'fr-FR', { day: 'numeric', month: 'short', year: 'numeric' })}
                            </p>
                            {linkedInvoice && (
                              <p className="text-xs text-stone-400 dark:text-neutral-500 flex items-center gap-1">
                                <Receipt className="h-3 w-3" strokeWidth={1.5} />
                                {linkedInvoice.invoice_number}
                              </p>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-sm font-extrabold text-stone-900 dark:text-white font-business-display whitespace-nowrap">
                            {formatCurrencyLocalized(bonus.amount, lang)}
                          </span>
                          <div className={cn('flex gap-1 transition-opacity', HOVER_REVEAL)}>
                            {!isPaid && (
                              <button
                                onClick={() => handleMarkBonusPaid(bonus.id)}
                                title={t.team_bonus_mark_paid}
                                className="p-1.5 rounded-full hover:bg-[#6ffbbe]/20 transition-colors"
                              >
                                <Check className="h-3.5 w-3.5 text-[#006c49]" strokeWidth={2} />
                              </button>
                            )}
                            <button
                              onClick={() => handleDeleteBonus(bonus.id)}
                              title={t.team_delete || 'Delete'}
                              className="p-1.5 rounded-full hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors"
                            >
                              <Trash2 className="h-3.5 w-3.5 text-red-500" strokeWidth={1.5} />
                            </button>
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}

              {bonuses.length > 0 && (
                <div className="mt-4 pt-3 border-t border-stone-100 dark:border-neutral-700 flex justify-between">
                  <p className="text-xs text-stone-400 dark:text-neutral-500">{t.team_bonus_total}</p>
                  <p className="text-sm font-extrabold text-stone-900 dark:text-white font-business-display">
                    {formatCurrencyLocalized(bonuses.reduce((s, b) => s + b.amount, 0), lang)}
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Connection History */}
          {isOwnerView && (
            <div className={cn(GLASS_PANEL, 'rounded-2xl p-4 sm:p-6')}>
              <h3 className={cn(SECTION_TITLE, 'mb-4 sm:mb-6')}>
                <History className="h-5 w-5 text-stone-400" strokeWidth={1.5} />
                {t.team_last_week}
              </h3>
              {connectionLogs.length === 0 ? (
                <div className="text-center py-6">
                  <History className="h-6 w-6 text-stone-200 dark:text-neutral-700 mx-auto mb-2" strokeWidth={1.5} />
                  <p className="text-sm text-stone-400 dark:text-neutral-500">{t.team_no_history}</p>
                </div>
              ) : (
                <div className="space-y-0 max-h-72 overflow-y-auto">
                  {connectionLogs.map((log, idx) => {
                    const date = new Date(log.created_at)
                    const isConnect = log.event_type === 'connect'
                    const isLast = idx === connectionLogs.length - 1
                    return (
                      <div key={log.id} className={cn('flex items-center justify-between py-3', !isLast && 'border-b border-stone-100 dark:border-neutral-800')}>
                        <div>
                          <p className="text-sm font-bold text-stone-900 dark:text-white">
                            {date.toLocaleDateString(lang === 'en' ? 'en-US' : 'fr-FR', { weekday: 'short', day: 'numeric', month: 'short' })}
                          </p>
                          <p className="text-[10px] text-stone-500 dark:text-neutral-400">{isConnect ? 'Log In' : 'Log Out'}</p>
                        </div>
                        <p className="text-sm font-medium text-stone-600 dark:text-neutral-300">
                          {date.toLocaleTimeString(lang === 'en' ? 'en-US' : 'fr-FR', { hour: '2-digit', minute: '2-digit' })}
                        </p>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* ─── Right Column (Data) ─── */}
        <div className="lg:col-span-8 space-y-4 sm:space-y-8">
          {/* Pipeline */}
          {isOwnerView && (
            <div className={cn(WHITE_CARD, 'p-4 sm:p-8')}>
              <h3 className={cn(SECTION_TITLE, 'mb-4 sm:mb-8')}>
                <GitBranch className="h-5 w-5 text-stone-400" strokeWidth={1.5} />
                {t.team_pipeline_distribution}
              </h3>
              <div className="grid grid-cols-2 md:grid-cols-7 xl:grid-cols-6 gap-2 [&>*:last-child:nth-child(odd)]:col-span-2 md:[&>*:last-child:nth-child(odd)]:col-span-1">
                {PIPELINE_STAGES.map(stage => {
                  const count = memberProspects.filter(p => p.stage === stage.id).length
                  const isHighlight = stage.id === 'won'
                  return (
                    <div key={stage.id} className={cn(
                      'flex flex-col items-center p-4 md:max-xl:px-1.5 rounded-xl max-sm:flex-row max-sm:justify-between max-sm:gap-2 max-sm:px-3 max-sm:py-2.5 max-sm:min-w-0',
                      isHighlight ? 'bg-[#6cf8bb]/15' : 'bg-stone-50 dark:bg-neutral-800',
                      stage.id === 'lost' && 'border-2 border-dashed border-stone-200 dark:border-neutral-700'
                    )}>
                      <span className={cn('text-xs font-bold mb-1 max-sm:mb-0 max-xl:truncate max-xl:max-w-full', isHighlight ? 'text-[#006c49] dark:text-[#6ffbbe]' : 'text-stone-400 dark:text-neutral-500')}>{stage.name}</span>
                      <span className={cn('text-xl max-sm:text-lg font-business-display font-extrabold', isHighlight ? 'text-[#006c49] dark:text-[#6ffbbe]' : count > 0 ? 'text-stone-900 dark:text-white' : 'text-stone-300 dark:text-neutral-600')}>{count}</span>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* Slots + Absences side by side */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-8">
            {/* Disponibilité */}
            <div className={cn(WHITE_CARD, 'p-4 sm:p-6')}>
              <div className="flex flex-wrap items-center justify-between gap-3 mb-4 sm:mb-6">
                <h3 className={SECTION_TITLE}>
                  <Clock className="h-5 w-5 text-stone-400" strokeWidth={1.5} />
                  {availTab === 'weekly' ? t.team_weekly_slots : t.temp_avail_title}
                </h3>
                <div className="flex items-center gap-1 rounded-full bg-stone-100 dark:bg-neutral-700/60 p-1">
                  <button
                    onClick={() => setAvailTab('weekly')}
                    className={cn(
                      'rounded-full px-3 py-1.5 text-[11px] font-bold transition-colors',
                      availTab === 'weekly'
                        ? 'bg-white dark:bg-neutral-900 text-stone-900 dark:text-white shadow-sm'
                        : 'text-stone-500 dark:text-neutral-400 hover:text-stone-800 dark:hover:text-neutral-200'
                    )}
                  >
                    {t.temp_avail_tab_weekly}
                  </button>
                  <button
                    onClick={() => setAvailTab('temp')}
                    className={cn(
                      'rounded-full px-3 py-1.5 text-[11px] font-bold transition-colors flex items-center gap-1.5',
                      availTab === 'temp'
                        ? 'bg-white dark:bg-neutral-900 text-stone-900 dark:text-white shadow-sm'
                        : 'text-stone-500 dark:text-neutral-400 hover:text-stone-800 dark:hover:text-neutral-200'
                    )}
                  >
                    {t.temp_avail_tab_temp}
                    {tempPeriods.length > 0 && (
                      <span className="rounded-full bg-[#006c49]/10 text-[#006c49] px-1.5 text-[9px] font-black">{tempPeriods.length}</span>
                    )}
                  </button>
                </div>
              </div>

              {availTab === 'temp' ? (
                tempPeriods.length === 0 ? (
                  <div className="text-center py-6">
                    <CalendarRange className="h-6 w-6 text-stone-200 dark:text-neutral-700 mx-auto mb-2" strokeWidth={1.5} />
                    <p className="text-sm text-stone-400 dark:text-neutral-500">{t.temp_avail_none}</p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {tempPeriods.map(period => {
                      const today = new Date().toISOString().split('T')[0]
                      const status = period.end_date < today ? 'past' : period.start_date > today ? 'upcoming' : 'active'
                      const isOpen = openPeriodId === period.id
                      const nbSlots = (period.slots || []).length
                      return (
                        <div key={period.id} className={cn(
                          'rounded-xl border transition-colors',
                          status === 'past'
                            ? 'border-stone-100 dark:border-neutral-700 bg-stone-50/60 dark:bg-neutral-800/40 opacity-70'
                            : 'border-stone-100 dark:border-neutral-700 bg-stone-50 dark:bg-neutral-800'
                        )}>
                          <button
                            onClick={() => setOpenPeriodId(isOpen ? null : period.id)}
                            className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left"
                          >
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <p className="text-sm font-bold text-stone-900 dark:text-white">
                                  {formatDateLocalized(period.start_date, lang)} — {formatDateLocalized(period.end_date, lang)}
                                </p>
                                <span className={cn(
                                  'rounded-full px-2 py-0.5 text-[9px] font-black uppercase tracking-wider',
                                  status === 'active' ? 'bg-[#006c49]/10 text-[#006c49]'
                                    : status === 'upcoming' ? 'bg-[#ffddb8] text-[#2a1700] dark:bg-amber-900/30 dark:text-amber-400'
                                    : 'bg-stone-200 dark:bg-white/10 text-stone-500 dark:text-neutral-400'
                                )}>
                                  {status === 'active' ? t.temp_avail_status_active : status === 'upcoming' ? t.temp_avail_status_upcoming : t.temp_avail_status_past}
                                </span>
                              </div>
                              <p className="text-[10px] text-stone-500 dark:text-neutral-400 mt-0.5">
                                {period.label ? `${period.label} · ` : ''}
                                {t.temp_avail_slot_count.replace('{n}', String(nbSlots)).replace('{s}', nbSlots > 1 ? 'x' : '')}
                              </p>
                            </div>
                            <ChevronDown className={cn('h-4 w-4 text-stone-400 shrink-0 transition-transform', isOpen && 'rotate-180')} strokeWidth={1.5} />
                          </button>
                          {isOpen && (
                            <div className="px-4 pb-4 pt-1 space-y-2 border-t border-stone-100 dark:border-neutral-700">
                              {DAYS.map((day, idx) => {
                                const daySlots = (period.slots || []).filter(s => s.day_of_week === idx)
                                return (
                                  <div key={idx} className="flex items-center justify-between gap-3 text-sm">
                                    <span className="text-stone-500 dark:text-neutral-400 font-medium">{day}</span>
                                    {daySlots.length > 0 ? (
                                      <span className="font-bold text-stone-900 dark:text-white text-right">
                                        {daySlots.map(s => `${s.start_time?.slice(0, 5)} — ${s.end_time?.slice(0, 5)}`).join(', ')}
                                      </span>
                                    ) : (
                                      <span className="text-stone-300 dark:text-neutral-600 italic">{t.team_unavailable}</span>
                                    )}
                                  </div>
                                )
                              })}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )
              ) : slots.length === 0 ? (
                <div className="text-center py-6">
                  <AlertCircle className="h-6 w-6 text-stone-200 dark:text-neutral-700 mx-auto mb-2" strokeWidth={1.5} />
                  <p className="text-sm text-stone-400 dark:text-neutral-500">{t.team_no_slots}</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {DAYS.map((day, idx) => {
                    const daySlots = slots.filter(s => s.day_of_week === idx)
                    return (
                      <div key={idx} className="flex items-center justify-between gap-3 text-sm">
                        <span className="text-stone-500 dark:text-neutral-400 font-medium">{day}</span>
                        {daySlots.length > 0 ? (
                          <span className="font-bold text-stone-900 dark:text-white text-right">
                            {daySlots.map(s => `${s.start_time?.slice(0, 5)} — ${s.end_time?.slice(0, 5)}`).join(', ')}
                          </span>
                        ) : (
                          <span className="text-stone-300 dark:text-neutral-600 italic">{t.team_unavailable}</span>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            {/* Absences */}
            <div className={cn(WHITE_CARD, 'p-4 sm:p-6')}>
              <h3 className={cn(SECTION_TITLE, 'mb-4 sm:mb-6')}>
                <Calendar className="h-5 w-5 text-stone-400" strokeWidth={1.5} />
                {t.team_planned_absences}
              </h3>
              {absences.length === 0 ? (
                <div className="text-center py-6">
                  <AlertCircle className="h-6 w-6 text-stone-200 dark:text-neutral-700 mx-auto mb-2" strokeWidth={1.5} />
                  <p className="text-sm text-stone-400 dark:text-neutral-500">{t.team_no_absences}</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {absences.map(absence => {
                    const isPast = new Date(absence.end_date + 'T23:59:59') < new Date()
                    return (
                    <div key={absence.id} className={cn('flex items-center gap-3 p-2 rounded-xl', isPast ? 'bg-stone-100 dark:bg-neutral-800/50 opacity-60' : 'bg-stone-50 dark:bg-neutral-800')}>
                      <div className={cn('w-2 h-2 rounded-full shrink-0', isPast ? 'bg-stone-300 dark:bg-neutral-600' : 'bg-[#ffb95f]')} />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="text-xs font-bold text-stone-900 dark:text-white truncate">{absence.reason || absence.type || t.team_absence_label}</p>
                          {isPast && (
                            <span className="rounded-full bg-stone-200 dark:bg-white/10 px-1.5 py-0.5 text-[8px] font-black uppercase tracking-wider text-stone-500 dark:text-neutral-400 shrink-0">
                              {lang === 'en' ? 'Past' : 'Passé'}
                            </span>
                          )}
                        </div>
                        <p className="text-[10px] text-stone-500 dark:text-neutral-400">
                          {formatDateLocalized(absence.start_date, lang)} — {formatDateLocalized(absence.end_date, lang)}
                        </p>
                      </div>
                    </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Booking Links */}
          <BookingLinksSection memberId={member.id} />

          {/* Upcoming Appointments (table format) */}
          <div className={cn(WHITE_CARD, 'p-4 sm:p-8')}>
            <h3 className={cn(SECTION_TITLE, 'mb-4 sm:mb-8')}>
              <CalendarDays className="h-5 w-5 text-stone-400" strokeWidth={1.5} />
              {t.team_upcoming_appointments}
            </h3>
            {upcomingAppts.length === 0 ? (
              <div className="text-center py-8">
                <CalendarDays className="h-6 w-6 text-stone-200 dark:text-neutral-700 mx-auto mb-2" strokeWidth={1.5} />
                <p className="text-sm text-stone-400 dark:text-neutral-500">{t.team_no_upcoming_appointments}</p>
              </div>
            ) : (
              <div className="overflow-hidden">
                <table className="w-full text-left max-sm:block">
                  <thead className="max-sm:hidden">
                    <tr className="border-b border-stone-100 dark:border-neutral-800">
                      <th className={cn(LABEL_STYLE, 'pb-4')}>{t.team_th_prospect}</th>
                      <th className={cn(LABEL_STYLE, 'pb-4')}>{t.team_th_date}</th>
                      <th className={cn(LABEL_STYLE, 'pb-4 text-right')}>{t.team_th_status}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-50 dark:divide-neutral-800 max-sm:block max-sm:divide-stone-100">
                    {upcomingAppts.map(appt => {
                      const prospect = prospects.find(p => p.id === appt.prospect_id)
                      const prospectName = prospect ? (prospect.contact || prospect.company || `Prospect #${prospect.id}`) : t.team_appt_appointment
                      const initials = prospectName.split(' ').map((w: string) => w[0]).join('').slice(0, 2).toUpperCase()
                      return (
                        <tr key={appt.id} className="group hover:bg-stone-50 dark:hover:bg-neutral-800 transition-colors max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:items-center max-sm:gap-x-3 max-sm:py-3">
                          <td className="py-4 max-sm:py-0 max-sm:min-w-0">
                            <div className="flex items-center gap-3">
                              <div className="w-8 h-8 rounded-full bg-stone-200 dark:bg-neutral-700 flex items-center justify-center text-xs font-bold text-stone-500 dark:text-neutral-300 shrink-0">
                                {initials}
                              </div>
                              <span className="text-sm font-bold text-stone-900 dark:text-white truncate min-w-0">{prospectName}</span>
                            </div>
                          </td>
                          <td className="py-4 max-sm:py-0 max-sm:col-start-1 max-sm:row-start-2 max-sm:pl-11 max-sm:min-w-0 max-sm:[&>p]:truncate">
                            {(() => {
                              const localDt = appt.datetime_utc ? fromUTC(appt.datetime_utc, userTimezone) : { date: appt.date, time: appt.time?.slice(0, 5) || '00:00' }
                              const showMemberTz = memberTz !== userTimezone && appt.datetime_utc
                              const memberLocal = showMemberTz ? fromUTC(appt.datetime_utc!, memberTz) : null
                              return (
                                <>
                                  <p className="text-sm font-semibold text-stone-900 dark:text-white">
                                    {new Date(localDt.date + 'T00:00:00').toLocaleDateString(lang === 'en' ? 'en-US' : 'fr-FR', { weekday: 'short', day: 'numeric', month: 'short' })}
                                    {`, ${localDt.time}`}
                                  </p>
                                  {memberLocal && (
                                    <p className="text-xs text-stone-400 dark:text-neutral-500">({memberLocal.time} {t.team_appt_at_member} {member.first_name})</p>
                                  )}
                                </>
                              )
                            })()}
                            {prospect && (
                              <p className="text-xs text-stone-400 dark:text-neutral-500">{prospect.company || prospect.contact || ''}</p>
                            )}
                          </td>
                          <td className="py-4 text-right max-sm:py-0 max-sm:col-start-2 max-sm:row-start-1 max-sm:row-span-2">
                            <span className={cn(
                              'text-xs font-bold px-3 py-1 rounded-full whitespace-nowrap max-sm:text-[11px] max-sm:px-2 max-sm:py-0.5',
                              appt.status === 'confirmed' ? 'bg-blue-50 dark:bg-blue-500/10 text-blue-700 dark:text-blue-300' :
                              appt.status === 'done' ? 'bg-[#6ffbbe]/20 dark:bg-[#6ffbbe]/10 text-[#005236] dark:text-[#6ffbbe]' :
                              'bg-[#ffddb8]/40 dark:bg-amber-500/10 text-[#653e00] dark:text-amber-300'
                            )}>
                              {appt.status === 'confirmed' ? t.team_appt_confirmed : appt.status === 'done' ? t.team_appt_done : t.team_appt_pending}
                            </span>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
