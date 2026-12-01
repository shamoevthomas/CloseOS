import { useState, useEffect } from 'react'
import { supabase } from '../../lib/supabase'
import { useBusinessAuth } from '../contexts/BusinessAuthContext'
import { relanceKindOf, type RelanceKind } from '../lib/contactChannels'

// Délais (jours, en intervalles) des deux séquences de relance d'un owner.
export interface RelanceDelays {
  message: number[]   // relances par message (écrit, vocal, mail)
  call: number[]      // relances d'appel (premier contact par appel)
}

export const EMPTY_RELANCE_DELAYS: RelanceDelays = { message: [], call: [] }

// Séquence à appliquer à un prospect, selon le canal de son premier contact.
export function delaysFor(sets: RelanceDelays, p: { first_contact_channel?: string | null }): number[] {
  return sets[relanceKindOf(p)]
}

// Charge les délais de relance (jours) configurés pour l'owner effectif.
// RLS : owner_all (owner) + team_read (membres) → lisible par tous les rôles du pipeline.
export function useContactedReminders(): RelanceDelays {
  const { user, ownerUserId } = useBusinessAuth()
  const effectiveOwnerId = ownerUserId || user?.id
  const [delays, setDelays] = useState<RelanceDelays>(EMPTY_RELANCE_DELAYS)

  useEffect(() => {
    if (!effectiveOwnerId) return
    supabase
      .from('business_contacted_reminders')
      .select('days, kind')
      .eq('business_owner_id', effectiveOwnerId)
      .eq('is_active', true)
      .then(({ data }) => {
        const rows = (data || []) as { days: number; kind?: string | null }[]
        const pick = (k: RelanceKind) => rows
          .filter(r => (r.kind === 'call' ? 'call' : 'message') === k)
          .map(r => Number(r.days))
          .sort((a, b) => a - b)
        setDelays({ message: pick('message'), call: pick('call') })
      })
  }, [effectiveOwnerId])

  return delays
}

// Badge de relance d'un prospect, avec la bonne séquence (message ou appel).
export function prospectRelanceBadge(
  p: { contacted_at?: string | null; last_relance_at?: string | null; relance_step?: number | null; first_contact_channel?: string | null },
  sets: RelanceDelays,
  nowMs: number = Date.now(),
): RelanceBadge | null {
  return computeRelanceBadge(p.contacted_at, p.last_relance_at, delaysFor(sets, p), Number(p.relance_step) || 0, nowMs)
}

export interface RelanceBadge {
  number: number   // relance en cours (1 = 1ère relance)
  due: boolean     // true si la relance est à faire maintenant (échéance atteinte, pas encore marquée faite)
  dueAt: number    // timestamp (ms) de l'échéance de cette relance
}

// Calcule le badge de relance d'un prospect en "Contacté".
// Les délais sont des INTERVALLES : relance n°1 = delays[0] jours après l'entrée en Contacté ;
// relance n°(k+1) = delays[k] jours après la relance n°k (last_relance_at).
// - delays : jours configurés ; relanceStep : nb de relances déjà marquées "faites".
// Renvoie null seulement si non configuré / toutes les relances faites.
export function computeRelanceBadge(
  contactedAt: string | null | undefined,
  lastRelanceAt: string | null | undefined,
  delays: number[],
  relanceStep: number = 0,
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

// Libellé ordinal FR/EN : "1ère relance", "2ème relance d'appel", ...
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
