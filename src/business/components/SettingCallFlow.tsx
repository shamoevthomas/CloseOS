import { useState } from 'react'
import { PhoneCall, PhoneOff, Check, X, Clock, RotateCcw } from 'lucide-react'
import { cn } from '../../lib/utils'

/**
 * Déroulé d'un appel de setting (premier appel ou relance d'appel) :
 *  1. « Appel en cours — a-t-il répondu ? » Oui / Non
 *  2. Non → « Réessaie une deuxième fois maintenant » → a-t-il répondu ? Oui / Non
 *  3. Non une 2e fois → onNoAnswer (le parent passe en Contacté / compte la relance d'appel)
 *  Oui (à n'importe quel essai) → « Comment s'est passé l'appel ? » Qualifié / Non qualifié / À suivre
 *
 * Le panneau n'écrit rien lui-même : le parent applique chaque issue.
 */

export type SettingCallOutcome = 'qualified' | 'unqualified' | 'followup'

interface Props {
  fr: boolean
  /** 'first' = appel de setting (premier contact), 'relance' = relance d'appel. */
  mode: 'first' | 'relance'
  relanceNumber?: number
  phone?: string | null
  busy?: boolean
  onNoAnswer: () => void
  onAnswered: (outcome: SettingCallOutcome) => void
  onCancel?: () => void
}

type Step = 'try1' | 'try2' | 'answered'

export function SettingCallFlow({ fr, mode, relanceNumber, phone, busy, onNoAnswer, onAnswered, onCancel }: Props) {
  const [step, setStep] = useState<Step>('try1')
  const btn = 'flex items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm font-bold transition-all active:scale-[0.98] disabled:opacity-50'
  const telHref = phone ? `tel:${String(phone).replace(/[^\d+]/g, '')}` : null

  if (step === 'answered') {
    return (
      <div className="space-y-2.5">
        <p className="text-lg font-bold text-stone-900 dark:text-white">{fr ? "Comment s'est passé l'appel ?" : 'How did the call go?'}</p>
        <button onClick={() => onAnswered('qualified')} disabled={busy} className={cn(btn, 'w-full justify-between bg-[#d4f0e2] text-[#0a3d2a] dark:bg-emerald-700/30 dark:text-emerald-200')}>
          <span className="flex items-center gap-2"><Check className="h-4 w-4" /> {fr ? 'Qualifié' : 'Qualified'}</span>
          <span className="text-[11px] font-medium opacity-70">{fr ? 'Passe en « Qualifié »' : 'Moves to "Qualified"'}</span>
        </button>
        <button onClick={() => onAnswered('unqualified')} disabled={busy} className={cn(btn, 'w-full justify-between bg-red-500/10 text-red-700 dark:text-red-300')}>
          <span className="flex items-center gap-2"><X className="h-4 w-4" /> {fr ? 'Non qualifié' : 'Unqualified'}</span>
          <span className="text-[11px] font-medium opacity-70">{fr ? 'Motif demandé' : 'Reason asked'}</span>
        </button>
        <button onClick={() => onAnswered('followup')} disabled={busy} className={cn(btn, 'w-full justify-between border border-stone-200 dark:border-neutral-700 text-stone-700 dark:text-neutral-200')}>
          <span className="flex items-center gap-2"><Clock className="h-4 w-4" /> {fr ? 'À suivre' : 'To follow'}</span>
          <span className="text-[11px] font-medium opacity-70">{fr ? 'En discussion, point demain' : 'In discussion, check-in tomorrow'}</span>
        </button>
      </div>
    )
  }

  const second = step === 'try2'
  return (
    <div className="space-y-3">
      <div className={cn('flex items-center gap-3 rounded-2xl px-4 py-3', second ? 'bg-amber-50 dark:bg-amber-500/10' : 'bg-violet-50 dark:bg-violet-500/10')}>
        <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white dark:bg-neutral-900">
          <span className={cn('absolute inset-0 rounded-full animate-ping opacity-30', second ? 'bg-amber-400' : 'bg-violet-400')} />
          {second ? <RotateCcw className="h-4 w-4 text-amber-700 dark:text-amber-300" /> : <PhoneCall className="h-4 w-4 text-violet-700 dark:text-violet-300" />}
        </span>
        <div className="min-w-0">
          <p className={cn('text-sm font-bold', second ? 'text-amber-900 dark:text-amber-200' : 'text-violet-900 dark:text-violet-200')}>
            {second
              ? (fr ? 'Réessaie une deuxième fois maintenant' : 'Try a second time now')
              : mode === 'relance'
                ? (fr ? `Relance d'appel n°${relanceNumber || 1} en cours` : `Follow-up call #${relanceNumber || 1} in progress`)
                : (fr ? 'Appel de setting en cours' : 'Setting call in progress')}
          </p>
          {telHref && (
            <a href={telHref} className="text-xs font-semibold text-stone-500 dark:text-neutral-400 underline underline-offset-2">
              {fr ? `Composer le ${phone}` : `Dial ${phone}`}
            </a>
          )}
        </div>
      </div>

      <p className="text-lg font-bold text-stone-900 dark:text-white">{fr ? 'A-t-il répondu ?' : 'Did they answer?'}</p>
      <div className="grid grid-cols-2 gap-2">
        <button
          onClick={() => (second ? onNoAnswer() : setStep('try2'))}
          disabled={busy}
          className={cn(btn, 'flex-col gap-1 border-2 border-stone-200 dark:border-neutral-700 text-stone-800 dark:text-neutral-100 py-4')}
        >
          <span className="flex items-center gap-1.5 text-base"><PhoneOff className="h-4 w-4" /> {fr ? 'Non' : 'No'}</span>
          <span className="text-[11px] font-medium text-stone-500">
            {second
              ? (mode === 'relance' ? (fr ? 'Relance comptée, prochaine plus tard' : 'Follow-up counted') : (fr ? "Passe en Contacté · relances d'appel" : 'Moves to Contacted · call follow-ups'))
              : (fr ? 'On réessaie tout de suite' : 'Try again right away')}
          </span>
        </button>
        <button onClick={() => setStep('answered')} disabled={busy} className={cn(btn, 'flex-col gap-1 bg-stone-900 text-white dark:bg-white dark:text-stone-900 py-4')}>
          <span className="flex items-center gap-1.5 text-base"><Check className="h-4 w-4" /> {fr ? 'Oui' : 'Yes'}</span>
          <span className="text-[11px] font-medium opacity-70">{fr ? "Tu dis comment s'est passé l'appel" : 'Tell how it went'}</span>
        </button>
      </div>
      {onCancel && (
        <button onClick={onCancel} disabled={busy} className="w-full text-center text-xs font-semibold text-stone-500 hover:underline">
          {fr ? "Annuler, je n'ai pas appelé" : "Cancel, I didn't call"}
        </button>
      )}
    </div>
  )
}
