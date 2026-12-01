import { useState, useEffect } from 'react'
import { X, Plus, Trash2, Loader2, Save, Bell, MessageCircle, PhoneCall } from 'lucide-react'
import { cn } from '../../lib/utils'
import { supabase } from '../../lib/supabase'
import { useBusinessLang } from '../i18n/BusinessLangContext'
import toast from 'react-hot-toast'
import { loadWhatsAppTemplates, saveWhatsAppTemplates, stepLabel, fillWhatsAppMessage, type WhatsAppTemplates } from '../lib/whatsappTemplates'

interface Props {
  isOpen: boolean
  onClose: () => void
  ownerId: string
}

export function BusinessContactedRemindersModal({ isOpen, onClose, ownerId }: Props) {
  const { lang } = useBusinessLang()
  const fr = lang !== 'en'
  // Deux séquences : relances par message (premier contact écrit / vocal / mail)
  // et relances d'appel (premier contact par appel).
  const [messageDays, setMessageDays] = useState<number[]>([])
  const [callDays, setCallDays] = useState<number[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  // Pages du pop-up : délais des relances message, délais des relances d'appel, messages WhatsApp
  const [tab, setTab] = useState<'delays' | 'calls' | 'whatsapp'>('delays')
  const days = tab === 'calls' ? callDays : messageDays
  const setDays = tab === 'calls' ? setCallDays : setMessageDays
  const [templates, setTemplates] = useState<WhatsAppTemplates>({})
  const [templatesError, setTemplatesError] = useState(false)

  useEffect(() => {
    if (!isOpen || !ownerId) return
    setTab('delays')
    loadWhatsAppTemplates(ownerId).then((t) => { setTemplates(t); setTemplatesError(false) }).catch(() => setTemplatesError(true))
  }, [isOpen, ownerId])

  useEffect(() => {
    if (!isOpen || !ownerId) return
    setLoading(true)
    ;(async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession()
        const token = session?.access_token
        const res = await fetch(`/api/business?action=contacted-reminders-list&owner_id=${ownerId}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        })
        const data = await res.json()
        const rows: { days: number; kind?: string }[] = data.reminders || []
        setMessageDays(rows.filter(r => r.kind !== 'call').map(r => Number(r.days)))
        setCallDays(rows.filter(r => r.kind === 'call').map(r => Number(r.days)))
      } catch {
        setMessageDays([])
        setCallDays([])
      } finally {
        setLoading(false)
      }
    })()
  }, [isOpen, ownerId])

  if (!isOpen) return null

  const sorted = [...days].sort((a, b) => a - b)
  const sortedMessage = [...messageDays].sort((a, b) => a - b)

  const addRow = () => {
    // Propose un délai par défaut non déjà pris
    const candidate = (Math.max(0, ...days) || 0) + 1
    setDays(prev => [...prev, Math.min(candidate, 60)])
  }
  const updateRow = (idx: number, value: number) => {
    setDays(prev => prev.map((d, i) => i === idx ? value : d))
  }
  const removeRow = (idx: number) => {
    setDays(prev => prev.filter((_, i) => i !== idx))
  }

  const handleSaveTemplates = async () => {
    setSaving(true)
    try {
      await saveWhatsAppTemplates(ownerId, templates)
      toast.success(fr ? 'Messages WhatsApp enregistrés' : 'WhatsApp messages saved')
      onClose()
    } catch {
      toast.error(fr ? "Erreur lors de l'enregistrement" : 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  // Étapes affichées : premier contact + une par relance configurée (et celles qui ont déjà un message)
  const stepCount = Math.max(sortedMessage.length, ...Object.keys(templates).map(Number), 1)
  const steps = Array.from({ length: stepCount + 1 }, (_, i) => i)

  const handleSave = async () => {
    if (tab === 'whatsapp') return handleSaveTemplates()
    // Nettoyage : entiers 1..60, uniques. Les deux séquences sont enregistrées ensemble,
    // pour ne rien perdre si l'on a modifié les deux onglets avant d'enregistrer.
    const clean = (list: number[]) => Array.from(new Set(
      list.map(d => Math.floor(Number(d))).filter(d => Number.isFinite(d) && d >= 1 && d <= 60)
    )).sort((a, b) => a - b)
    const payloads = [
      { kind: 'message', days: clean(messageDays) },
      { kind: 'call', days: clean(callDays) },
    ]
    setSaving(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const token = session?.access_token
      for (const pl of payloads) {
        const res = await fetch('/api/business?action=contacted-reminders-save', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({ owner_id: ownerId, days: pl.days, kind: pl.kind }),
        })
        if (!res.ok) {
          const e = await res.json().catch(() => ({}))
          throw new Error(e.error || 'error')
        }
      }
      setMessageDays(payloads[0].days)
      setCallDays(payloads[1].days)
      toast.success(fr ? 'Relances enregistrées' : 'Follow-ups saved')
      onClose()
    } catch {
      toast.error(fr ? "Erreur lors de l'enregistrement" : 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[9999] flex items-end sm:items-center justify-center">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-md" onClick={onClose} />
      <div className="relative w-full max-w-lg sm:mx-4 bg-white dark:bg-[#1a1a1a] rounded-t-3xl sm:rounded-2xl border border-stone-200 dark:border-white/10 shadow-2xl overflow-hidden max-h-[92dvh] flex flex-col sm:block sm:max-h-none">
        {/* Header */}
        <div className="relative flex items-center justify-between gap-3 px-4 pt-5 pb-3 sm:p-6 border-b border-stone-100 dark:border-white/5">
          <div className="sm:hidden absolute left-1/2 top-1.5 h-1 w-10 -translate-x-1/2 rounded-full bg-stone-300 dark:bg-neutral-700" />
          <div className="flex min-w-0 items-center gap-3">
            <div className="shrink-0 p-2 bg-sky-100 dark:bg-sky-500/20 rounded-lg border border-sky-200 dark:border-sky-500/30">
              <Bell className="w-5 h-5 text-sky-600 dark:text-sky-400" />
            </div>
            <div>
              <h2 className="text-lg sm:text-xl font-bold leading-tight text-stone-900 dark:text-white">
                {fr ? 'Relances — Contacté' : 'Reminders — Contacted'}
              </h2>
              <p className="text-xs text-stone-500 dark:text-neutral-400">
                {tab === 'whatsapp'
                  ? (fr ? 'Messages pré-remplis du bouton WhatsApp' : 'Pre-filled messages for the WhatsApp button')
                  : tab === 'calls'
                    ? (fr ? "Quand rappeler un prospect contacté par appel" : 'When to call back a prospect first reached by phone')
                    : (fr ? 'Relances par message (écrit, vocal, mail)' : 'Message follow-ups (written, voice, email)')}
              </p>
            </div>
          </div>
          <button onClick={onClose} aria-label={fr ? 'Fermer' : 'Close'} className="shrink-0 p-2 rounded-full sm:rounded-lg bg-stone-100 dark:bg-white/5 sm:bg-transparent sm:dark:bg-transparent text-stone-400 hover:bg-stone-100 dark:hover:bg-white/5 hover:text-stone-600 dark:hover:text-white transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Pages du pop-up */}
        <div className="flex gap-1 px-4 sm:px-6 pt-3">
          {([['delays', fr ? 'Relances message' : 'Message follow-ups', Bell], ['calls', fr ? "Relances d'appel" : 'Follow-up calls', PhoneCall], ['whatsapp', fr ? 'Messages WhatsApp' : 'WhatsApp messages', MessageCircle]] as const).map(([id, label, Icon]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={cn('flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold transition-all',
                tab === id ? 'bg-stone-900 text-white dark:bg-white dark:text-stone-900' : 'bg-stone-100 dark:bg-white/5 text-stone-500 dark:text-neutral-400 hover:text-stone-800')}
            >
              <Icon className="h-3.5 w-3.5" /> {label}
            </button>
          ))}
        </div>

        {tab === 'whatsapp' && (
          <div className="p-4 sm:p-6 space-y-4 min-h-0 flex-1 sm:max-h-[55vh] overflow-y-auto overscroll-contain">
            <p className="text-sm text-stone-600 dark:text-neutral-300 leading-relaxed">
              {fr
                ? "Écris le message à envoyer à chaque étape. Sur la fiche prospect, le bouton WhatsApp proposera le bon message (selon la relance en cours) déjà écrit : il n'y aura plus qu'à appuyer sur Envoyer."
                : 'Write the message for each step. On the prospect sheet, the WhatsApp button will offer the right message (based on the current follow-up), ready to send.'}
            </p>
            <p className="text-xs text-stone-500 dark:text-neutral-400">
              {fr ? 'Variables : ' : 'Variables: '}
              <code className="rounded bg-stone-100 dark:bg-white/10 px-1">{'{{prenom}}'}</code> {fr ? 'du prospect, ' : 'of the prospect, '}
              <code className="rounded bg-stone-100 dark:bg-white/10 px-1">{'{{nom}}'}</code>,{' '}
              <code className="rounded bg-stone-100 dark:bg-white/10 px-1">{'{{mon_prenom}}'}</code> {fr ? '(la personne qui envoie).' : '(the sender).'}
            </p>
            {templatesError ? (
              <p className="rounded-lg bg-amber-50 dark:bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300">
                {fr ? 'Les messages WhatsApp seront disponibles une fois la mise à jour de la base appliquée.' : 'WhatsApp messages will be available once the database update is applied.'}
              </p>
            ) : steps.map((step) => (
              <div key={step} className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-stone-500 dark:text-neutral-400">
                    {stepLabel(step, fr)}
                    {step > 0 && sortedMessage[step - 1] != null && <span className="ml-1 font-normal opacity-70">· {fr ? `${sortedMessage[step - 1]} j après` : `${sortedMessage[step - 1]} d after`}</span>}
                  </label>
                  {templates[step] && (
                    <button onClick={() => setTemplates((t) => ({ ...t, [step]: '' }))} className="text-[11px] font-semibold text-stone-400 hover:text-red-500">{fr ? 'Effacer' : 'Clear'}</button>
                  )}
                </div>
                <textarea
                  value={templates[step] || ''}
                  onChange={(e) => setTemplates((t) => ({ ...t, [step]: e.target.value }))}
                  rows={3}
                  maxLength={4000}
                  placeholder={step === 0
                    ? (fr ? 'Salut {{prenom}}, c’est {{mon_prenom}} ! …' : 'Hi {{prenom}}, it’s {{mon_prenom}}! …')
                    : (fr ? '{{prenom}} ?' : '{{prenom}}?')}
                  className="w-full resize-y rounded-lg border border-stone-200 dark:border-white/10 bg-stone-50 dark:bg-white/5 px-3 py-2 text-sm text-stone-900 dark:text-white focus:outline-none focus:border-[#25D366]"
                />
                {templates[step]?.includes('{{') && (
                  <p className="text-[11px] text-stone-400 dark:text-neutral-500 truncate">
                    {fr ? 'Aperçu : ' : 'Preview: '}{fillWhatsAppMessage(templates[step], { prenom: 'Camille', nom: 'Martin', mon_prenom: fr ? 'Thomas' : 'Thomas' })}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Body */}
        <div className={cn('p-4 sm:p-6 space-y-4 min-h-0 flex-1 sm:max-h-[55vh] overflow-y-auto overscroll-contain', tab === 'whatsapp' && 'hidden')}>
          <p className="text-sm text-stone-600 dark:text-neutral-300 leading-relaxed">
            {tab === 'calls'
              ? (fr
                ? "Quand un prospect est contacté par appel (bouton « Faire mon appel de setting » ou canal « Par appel »), il suit ces relances d'appel au lieu des relances message. La 1ère tombe X jours après l'appel sans réponse ; chaque suivante, X jours après la précédente. Exemple : 1 jour (demain), puis 3 jours. Le setter les retrouve dans ses cartes du jour et reçoit un email récapitulatif."
                : 'When a prospect is first reached by phone ("Make my setting call" button or the "Call" channel), they follow these follow-up calls instead of message follow-ups. The 1st is due X days after the unanswered call; each next one, X days after the previous. Example: 1 day (tomorrow), then 3 days. The setter sees them in the daily cards and gets a summary email.')
              : fr
              ? "Configurez les relances email envoyées au setter assigné (ou au closer). La 1ère part X jours après l'entrée en « Contacté » ; chaque suivante, X jours après la relance précédente (max 60 jours par intervalle)."
              : 'Set the follow-up emails sent to the assigned setter (or closer). The 1st goes out X days after entering "Contacted"; each next one, X days after the previous follow-up (max 60 days per interval).'}
          </p>

          {loading ? (
            <div className="flex items-center justify-center py-10">
              <Loader2 className="h-6 w-6 animate-spin text-stone-400" />
            </div>
          ) : (
            <div className="space-y-2.5">
              {sorted.length === 0 && (
                <p className="text-xs text-stone-400 dark:text-white/40 italic py-2">
                  {tab === 'calls' ? (fr ? "Aucune relance d'appel configurée." : 'No follow-up call configured.') : (fr ? 'Aucune relance configurée.' : 'No reminder configured.')}
                </p>
              )}
              {days.map((d, idx) => (
                <div key={idx} className="flex items-center gap-2 sm:gap-3">
                  <span className="text-xs font-bold text-stone-400 dark:text-neutral-500 w-[4.5rem] sm:w-20 shrink-0">
                    {tab === 'calls'
                      ? (fr ? `Appel n°${[...days].sort((a, b) => a - b).indexOf(d) + 1}` : `Call #${[...days].sort((a, b) => a - b).indexOf(d) + 1}`)
                      : (fr ? `Relance n°${[...days].sort((a, b) => a - b).indexOf(d) + 1}` : `Reminder #${[...days].sort((a, b) => a - b).indexOf(d) + 1}`)}
                  </span>
                  <div className="flex min-w-0 items-center gap-2 flex-1">
                    <span className="text-sm text-stone-500 dark:text-neutral-400">{fr ? 'au bout de' : 'after'}</span>
                    <input
                      type="number"
                      min={1}
                      max={60}
                      value={d}
                      onChange={e => updateRow(idx, Math.max(1, Math.min(60, parseInt(e.target.value) || 1)))}
                      className="w-16 sm:w-20 rounded-lg border border-stone-200 dark:border-white/10 bg-stone-50 dark:bg-white/5 px-3 py-2 text-sm font-semibold text-stone-900 dark:text-white focus:outline-none focus:border-sky-400"
                    />
                    <span className="text-sm text-stone-500 dark:text-neutral-400">{fr ? 'jour(s)' : 'day(s)'}</span>
                  </div>
                  <button
                    onClick={() => removeRow(idx)}
                    className="p-2 rounded-lg text-red-400/70 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors shrink-0"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}

              <button
                onClick={addRow}
                className="flex items-center gap-1.5 mt-2 px-3 py-2 rounded-lg bg-stone-100 dark:bg-white/5 border border-stone-200 dark:border-white/10 text-xs font-bold text-stone-700 dark:text-neutral-200 hover:bg-stone-200 dark:hover:bg-white/10 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" /> {tab === 'calls' ? (fr ? "Ajouter une relance d'appel" : 'Add a follow-up call') : (fr ? 'Ajouter une relance' : 'Add a reminder')}
              </button>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-3 px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] border-t border-stone-100 dark:border-white/5 sm:border-0 sm:px-6 sm:pb-6 sm:pt-2">
          <button onClick={onClose} className="flex-1 sm:flex-none px-4 py-3 sm:py-2.5 rounded-full sm:rounded-xl bg-stone-100 dark:bg-white/5 sm:bg-transparent sm:dark:bg-transparent text-sm font-medium text-stone-400 hover:text-stone-600 dark:hover:text-white transition-colors">
            {fr ? 'Annuler' : 'Cancel'}
          </button>
          <button
            onClick={handleSave}
            disabled={saving || loading || (tab === 'whatsapp' && templatesError)}
            className={cn(
              'flex flex-1 sm:flex-none justify-center items-center gap-2 px-6 py-3 sm:py-2.5 rounded-full bg-[#006c49] text-sm font-bold text-white hover:bg-[#005a3d] transition-all shadow-lg disabled:opacity-50'
            )}
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            {fr ? 'Enregistrer' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  )
}
