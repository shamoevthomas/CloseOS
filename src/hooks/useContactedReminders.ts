import { useState, useEffect, useCallback, useMemo } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../contexts/AuthContext'

// Séquence de relances suivie par un prospect en « Contacté » :
// 'call' = premier contact par appel (bouton « Faire mon appel de setting ») → relances d'appel ;
// 'message' = tout le reste → relances par message.
export type RelanceKind = 'message' | 'call'

export function relanceKindOf(p: { first_contact_channel?: string | null } | null | undefined): RelanceKind {
  return p?.first_contact_channel === 'call' ? 'call' : 'message'
}

export interface RelanceDelays { message: number[]; call: number[] }

// Badge de relance d'un prospect, avec la bonne séquence (message ou appel).
export function prospectRelanceBadge(
  p: { contacted_at?: string | null; last_relance_at?: string | null; relance_step?: number | null; first_contact_channel?: string | null },
  sets: RelanceDelays,
  nowMs: number = Date.now(),
): RelanceBadge | null {
  return computeRelanceBadge(p.contacted_at, p.last_relance_at, sets[relanceKindOf(p)], Number(p.relance_step) || 0, nowMs)
}

// ─── Appel de setting (premier appel ou relance d'appel) : une seule mise à jour par issue ───
export type SettingCallResult = 'no_answer' | 'qualified' | 'unqualified' | 'followup'

export function salesSettingCallUpdate(
  p: { relance_step?: number | null },
  mode: 'first' | 'relance',
  result: SettingCallResult,
  nowMs: number = Date.now(),
): Record<string, unknown> {
  const now = new Date(nowMs).toISOString()
  const replied = { responded_at: now, discussion_next_at: new Date(nowMs + 86400000).toISOString(), discussion_email_sent: false }
  const cleared = { responded_at: null, discussion_next_at: null, discussion_email_sent: false }
  // Premier appel : le prospect entre en « Contacté » par appel, compteur de relances à zéro.
  const first = { first_contact_channel: 'call', contacted_at: now, relance_step: 0, last_relance_at: null }
  const relance = { relance_step: (Number(p.relance_step) || 0) + 1, last_relance_at: now }
  const base = mode === 'first' ? first : relance
  switch (result) {
    case 'no_answer': return mode === 'first' ? { ...base, stage: 'contacted', ...cleared } : base
    case 'followup': return mode === 'first' ? { ...base, stage: 'contacted', ...replied } : { ...base, ...replied }
    case 'qualified': return { ...base, stage: 'qualified', ...cleared }
    case 'unqualified': return { ...base, stage: 'unqualified', ...cleared }
  }
}

export interface RelanceBadge {
  number: number   // relance en cours (1 = 1ère relance)
  due: boolean     // true si la relance est à faire maintenant (échéance atteinte, pas encore marquée faite)
  dueAt: number    // timestamp (ms) de l'échéance de cette relance
}

// Calcule le badge de relance d'un prospect en "Contacté".
// Les délais sont des INTERVALLES : relance n°1 = delays[0] jours après l'entrée en Contacté ;
// relance n°(k+1) = delays[k] jours après la relance n°k (last_relance_at).
export function computeRelanceBadge(
  contactedAt: string | null | undefined,
  lastRelanceAt: string | null | undefined,
  delays: number[],
  relanceStep = 0,
  nowMs: number = Date.now()
): RelanceBadge | null {
  if (!contactedAt || !delays.length) return null
  const total = delays.length
  const done = Math.max(0, Math.min(relanceStep, total))
  if (done >= total) return null // toutes les relances configurées ont été faites

  // Référence de l'échéance : la dernière relance faite, sinon l'entrée en Contacté (1ère relance).
  const refStr = done > 0 ? (lastRelanceAt || contactedAt) : contactedAt
  const ref = new Date(refStr as string).getTime()
  if (isNaN(ref)) return null

  const dueAt = ref + delays[done] * 86400000 // délai (intervalle) de la relance n°(done+1)
  const due = nowMs >= dueAt
  return { number: done + 1, due, dueAt }
}

// Libellé ordinal FR/EN : "1ère relance", "2ème relance", ...
export function relanceLabel(n: number, fr: boolean, kind: RelanceKind = 'message'): string {
  if (!fr) return kind === 'call' ? `Follow-up call #${n}` : `Follow-up #${n}`
  return `${n}${n === 1 ? 'ère' : 'ème'} relance${kind === 'call' ? " d'appel" : ''}`
}

// Date courte « 11 sept. » / « Sep 11 » pour les libellés de relance.
function shortDate(value: string | number | null | undefined, fr: boolean): string {
  if (!value) return ''
  const d = new Date(value)
  return isNaN(d.getTime()) ? '' : d.toLocaleDateString(fr ? 'fr-FR' : 'en-US', { day: 'numeric', month: 'short' })
}

// En-tête du bloc « Contacté » sur la fiche prospect.
// computeRelanceBadge renvoie null aussi bien quand aucune relance n'a été faite que quand
// la séquence configurée est épuisée : sans cette distinction, un prospect relancé 4 fois
// réaffichait « Premier contact » et le clic sur « Relance faite » semblait sans effet.
export function relanceHeadline(
  badge: RelanceBadge | null,
  relanceStep: number | null | undefined,
  delaysCount: number,
  lastRelanceAt: string | null | undefined,
  fr: boolean,
  kind: RelanceKind = 'message',
): string {
  if (badge) {
    const d = shortDate(badge.dueAt, fr)
    return relanceLabel(badge.number, fr, kind) + (badge.due ? (fr ? ' · à faire' : ' · due') : (fr ? ` · le ${d}` : ` · ${d}`))
  }
  const step = Math.max(0, Number(relanceStep) || 0)
  if (step === 0) return kind === 'call' ? (fr ? 'Premier appel' : 'First call') : (fr ? 'Premier contact' : 'First contact')
  const when = shortDate(lastRelanceAt, fr)
  const done = relanceLabel(step, fr, kind) + (fr ? ' faite' : ' done') + (when ? (fr ? ` le ${when}` : ` on ${when}`) : '')
  const over = delaysCount > 0 && step >= delaysCount
  return over ? done + (fr ? ' · séquence terminée' : ' · sequence complete') : done
}

// Pastille de relance sur une carte du pipeline (null = rien à afficher).
// Une fois la séquence terminée, on montre le nombre de relances déjà faites au lieu de rien.
export function relanceCardLabel(
  badge: RelanceBadge | null,
  relanceStep: number | null | undefined,
  fr: boolean,
  kind: RelanceKind = 'message',
): string | null {
  const prefix = kind === 'call' ? '📞 ' : ''
  if (badge) return prefix + relanceLabel(badge.number, fr)
  const step = Math.max(0, Number(relanceStep) || 0)
  return step > 0 ? prefix + relanceLabel(step, fr) + (fr ? ' faite' : ' done') : null
}

// Hook : délais de relance (jours) configurés pour l'utilisateur Sales courant.
// `delays` = relances par message (séquence historique), `callDelays` = relances d'appel.
export function useContactedReminders() {
  const { user } = useAuth()
  const [delays, setDelays] = useState<number[]>([])
  const [callDelays, setCallDelays] = useState<number[]>([])
  const [loading, setLoading] = useState(true)

  const reload = useCallback(async () => {
    if (!user?.id) { setDelays([]); setCallDelays([]); setLoading(false); return }
    setLoading(true)
    const { data } = await supabase
      .from('contacted_reminders')
      .select('days, kind')
      .eq('user_id', user.id)
      .eq('is_active', true)
    const rows = (data || []) as { days: number; kind?: string | null }[]
    const pick = (k: RelanceKind) => rows.filter(r => (r.kind === 'call' ? 'call' : 'message') === k).map(r => Number(r.days)).sort((a, b) => a - b)
    setDelays(pick('message'))
    setCallDelays(pick('call'))
    setLoading(false)
  }, [user?.id])

  useEffect(() => { reload() }, [reload])

  // Remplace les délais d'une séquence (nettoyés : entiers uniques 1..60).
  const saveDelays = useCallback(async (days: number[], kind: RelanceKind = 'message') => {
    if (!user?.id) return
    const cleaned = Array.from(new Set(
      days.map(d => Math.floor(Number(d))).filter(d => Number.isFinite(d) && d >= 1 && d <= 60)
    )).sort((a, b) => a - b)
    await supabase.from('contacted_reminders').delete().eq('user_id', user.id).eq('kind', kind)
    if (cleaned.length) {
      await supabase.from('contacted_reminders').insert(cleaned.map(d => ({ user_id: user.id, days: d, is_active: true, kind })))
    }
    if (kind === 'call') setCallDelays(cleaned); else setDelays(cleaned)
  }, [user?.id])

  const sets: RelanceDelays = useMemo(() => ({ message: delays, call: callDelays }), [delays, callDelays])
  return { delays, callDelays, sets, loading, reload, saveDelays }
}
