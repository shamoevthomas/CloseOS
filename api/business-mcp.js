// ─────────────────────────────────────────────────────────────────────────────
// CloseOS Business — serveur MCP (Model Context Protocol).
// Transport : Streamable HTTP (JSON-RPC sur POST), stateless (serverless Vercel).
//
// AUTH — multi-compte via les clés API Business existantes (préfixe cos_,
// générées depuis la modale CRM, table business_webhook_keys) :
//   URL du connecteur : https://closeos.fr/api/business-mcp/<CLÉ cos_...>
//                  ou : https://closeos.fr/api/business-mcp?key=<CLÉ>
// La clé détermine le propriétaire : TOUTES les opérations sont scopées à son
// compte (user_id / business_owner_id).
//
// ARCHITECTURE (pattern éprouvé, cf. api/mcp.js pour Sign) :
//   • Zéro dépendance npm — Supabase attaqué en REST via fetch(), le bundling
//     ne peut pas faire échouer l'invocation Vercel.
//   • CRUD simple → REST direct (service-role, scoping owner systématique).
//   • Actions à effets de bord (emails, seat limits, tokens, round-robin) →
//     proxy HTTP interne vers /api/business et /api/business-forms, pour ne
//     JAMAIS dupliquer leur logique.
//
// GARDE-FOUS : rien sur Stripe/paiements, pas de suppression de membre
// d'équipe, pas d'exposition de business_settings (contient des clés tierces).
// ─────────────────────────────────────────────────────────────────────────────

export const config = { maxDuration: 30 }

const SB_URL = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '')
const SB_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const REST = `${SB_URL}/rest/v1`

const STAGE_IDS = ['prospect', 'contacted', 'qualified', 'unqualified', 'won', 'followup', 'noanswer', 'noshow', 'lost']

// ───────── Supabase REST (service-role) ─────────

function H(extra) {
  return { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'content-type': 'application/json', ...(extra || {}) }
}
async function sbSelect(pathAndQuery) {
  if (!SB_URL || !SB_KEY) throw new Error('Configuration serveur incomplète (SUPABASE_URL / SERVICE_ROLE_KEY).')
  const r = await fetch(`${REST}/${pathAndQuery}`, { headers: H() })
  if (!r.ok) throw new Error(`Supabase lecture (${r.status}) : ${await r.text()}`)
  return await r.json()
}
async function sbInsert(table, rows, returnRep) {
  const r = await fetch(`${REST}/${table}`, {
    method: 'POST',
    headers: H({ Prefer: returnRep ? 'return=representation' : 'return=minimal' }),
    body: JSON.stringify(rows),
  })
  if (!r.ok) throw new Error(`Supabase insert (${r.status}) : ${await r.text()}`)
  return returnRep ? await r.json() : null
}
async function sbUpsert(table, rows, onConflict) {
  const r = await fetch(`${REST}/${table}?on_conflict=${onConflict}`, {
    method: 'POST',
    headers: H({ Prefer: 'resolution=merge-duplicates,return=minimal' }),
    body: JSON.stringify(rows),
  })
  if (!r.ok) throw new Error(`Supabase upsert (${r.status}) : ${await r.text()}`)
}
async function sbUpdate(table, query, patch, returnRep) {
  const r = await fetch(`${REST}/${table}?${query}`, {
    method: 'PATCH',
    headers: H({ Prefer: returnRep ? 'return=representation' : 'return=minimal' }),
    body: JSON.stringify(patch),
  })
  if (!r.ok) throw new Error(`Supabase update (${r.status}) : ${await r.text()}`)
  return returnRep ? await r.json() : null
}
async function sbDelete(table, query) {
  const r = await fetch(`${REST}/${table}?${query}`, { method: 'DELETE', headers: H({ Prefer: 'return=minimal' }) })
  if (!r.ok) throw new Error(`Supabase delete (${r.status}) : ${await r.text()}`)
}

const enc = encodeURIComponent

// ───────── Contexte requête (owner + base URL interne) ─────────

async function resolveOwner(key) {
  if (!key || !key.startsWith('cos_')) throw Object.assign(new Error('unauthorized'), { http: 401 })
  const rows = await sbSelect(`business_webhook_keys?api_key=eq.${enc(key)}&select=user_id,is_active&limit=1`)
  if (!rows[0]) throw Object.assign(new Error('unauthorized'), { http: 401 })
  if (!rows[0].is_active) throw Object.assign(new Error('clé désactivée'), { http: 403 })
  return rows[0].user_id
}

/** Base URL du déploiement courant (prod = closeos.fr, dev = localhost:3001). */
function selfBaseUrl(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'closeos.fr').split(',')[0].trim()
  const proto = host.startsWith('localhost') || host.startsWith('127.') ? 'http' : 'https'
  return `${proto}://${host}`
}

/** Proxy interne vers /api/business (réutilise emails, tokens, limites de sièges…). */
async function callApi(ctx, path, action, method, { query = {}, body } = {}) {
  const qs = new URLSearchParams({ action, ...query }).toString()
  const r = await fetch(`${ctx.base}${path}?${qs}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await r.text()
  let data
  try { data = JSON.parse(text) } catch { throw new Error(`Réponse non-JSON de ${path}?action=${action} (${r.status})`) }
  if (!r.ok) {
    const details = Array.isArray(data?.problems) && data.problems.length ? `\n- ${data.problems.join('\n- ')}` : ''
    throw new Error((data?.error || `${action} a échoué (${r.status})`) + details)
  }
  return data
}

// ───────── Google Agenda ─────────

/**
 * Cree un evenement Google Agenda avec lien Meet, pour le proprietaire du compte.
 *
 * L'interface web le fait cote navigateur avec le token de l'utilisateur ; le MCP
 * n'a pas de navigateur, il recupere donc le meme token via l'endpoint serveur
 * `google-calendar-refresh` (celui qu'utilise deja le front au chargement).
 */
async function createGoogleCalendarEvent(ctx, { title, date, time, duration, description, attendeeEmail }) {
  const tokenRes = await callApi(ctx, '/api/business', 'google-calendar-refresh', 'GET', {
    query: { user_id: ctx.owner },
  })
  const accessToken = tokenRes?.access_token
  if (!accessToken) throw new Error('Google Agenda non connecte pour ce compte')

  const [h, m] = String(time).split(':').map(Number)
  const endMinutes = h * 60 + m + (duration || 30)
  const endTime = `${String(Math.floor(endMinutes / 60)).padStart(2, '0')}:${String(endMinutes % 60).padStart(2, '0')}`

  const body = {
    summary: title,
    description: description || '',
    start: { dateTime: `${date}T${time}:00`, timeZone: 'Europe/Paris' },
    end: { dateTime: `${date}T${endTime}:00`, timeZone: 'Europe/Paris' },
    conferenceData: {
      createRequest: {
        requestId: `mcp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        conferenceSolutionKey: { type: 'hangoutsMeet' },
      },
    },
  }
  // Le prospect est invite : il recoit l'invitation Google et apparait sur l'evenement.
  if (attendeeEmail) body.attendees = [{ email: attendeeEmail }]

  const r = await fetch(
    'https://www.googleapis.com/calendar/v3/calendars/primary/events?conferenceDataVersion=1&sendUpdates=all',
    {
      method: 'POST',
      headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }
  )
  const data = await r.json()
  if (!r.ok) throw new Error(data?.error?.message || `Google Agenda a refuse (${r.status})`)
  return { id: data.id, hangoutLink: data.hangoutLink || data.conferenceData?.entryPoints?.[0]?.uri || null }
}

// ───────── Helpers métier ─────────

/** Vérifie qu'un prospect appartient au propriétaire, renvoie la ligne. */
// Champs suivis dans l'historique d'un prospect. Meme liste que le front
// (BusinessProspectsContext), pour que les deux ecrivent les memes lignes.
const CHAMPS_SUIVIS = {
  firstName: 'Prénom', lastName: 'Nom', contact: 'Contact', email: 'Email',
  phone: 'Téléphone', company: 'Entreprise', title: 'Poste', stage: 'Étape',
  value: 'Montant', offer: 'Offre', offer_id: 'Offre ID', formula_id: 'Formule',
  assigned_to: 'Closer', assigned_setter: 'Setter',
  payment_type: 'Mode de paiement', installments: 'Mensualités',
  probability: 'Probabilité', notes: 'Notes', source: 'Source',
  loss_reason: 'Raison de perte', loss_details: 'Détails de perte',
  campaign_id: 'Campagne', timezone: 'Fuseau horaire',
}

/**
 * Ecrit dans l'historique du prospect ce que le MCP vient de changer.
 *
 * L'historique etait alimente uniquement par le front : tout ce que l'assistant
 * modifiait — annulation de rendez-vous, note, changement d'etape — n'y laissait
 * aucune trace. La fiche affichait « Par : Marianne Galtier, 31 aout » alors que
 * l'etape venait d'etre changee le jour meme.
 *
 * N'echoue jamais : une ligne d'historique manquante ne doit pas faire echouer
 * l'action qu'elle decrit.
 */
/**
 * Remet la boucle de relance a zero pour un prospect en « Contacté ».
 *
 * Le trigger `set_contacted_at` ne se declenche qu'a un CHANGEMENT d'etape. Un
 * prospect deja en « Contacté » a qui l'on annule un rendez-vous garde donc son
 * ancre d'origine : Abdellah, contacte le 31 aout, affichait « 1ere relance a
 * faire » a la seconde ou son rendez-vous du 5 septembre a ete annule.
 */
async function relancerDeZero(ctx, prospectId) {
  try {
    const p = (await sbSelect(
      `business_prospects?id=eq.${enc(prospectId)}&user_id=eq.${ctx.owner}&select=stage&limit=1`))[0]
    if (!p || p.stage !== 'contacted') return
    await sbUpdate('business_prospects', `id=eq.${enc(prospectId)}`, {
      contacted_at: new Date().toISOString(),
      relance_step: 0,
      last_relance_at: null,
      responded_at: null,
    }, false)
  } catch (e) {
    console.error('[relance] remise a zero impossible :', e.message)
  }
}

async function journaliser(ctx, prospectId, changements) {
  const lignes = changements
    .filter((c) => c.type === 'created' || String(c.old ?? '') !== String(c.new ?? ''))
    .map((c) => ({
      prospect_id: prospectId,
      business_owner_id: ctx.owner,
      changed_by_id: ctx.owner,
      changed_by_name: 'Assistant',
      change_type: c.type || (c.field === 'stage' ? 'stage_change' : 'field_update'),
      field_name: c.field ?? null,
      old_value: c.old != null ? String(c.old) : null,
      new_value: c.new != null ? String(c.new) : null,
      ...(c.metadata ? { metadata: c.metadata } : {}),
    }))
  if (!lignes.length) return
  try {
    await sbInsert('business_prospect_history', lignes, false)
  } catch (e) {
    console.error('[historique] ecriture impossible :', e.message)
  }
}

async function ownedProspect(ctx, id, cols = 'id,user_id') {
  // user_id doit toujours faire partie du select : c'est lui qui porte le contrôle d'accès
  const colList = cols.split(',').map((c) => c.trim()).includes('user_id') ? cols : `${cols},user_id`
  const rows = await sbSelect(`business_prospects?id=eq.${enc(id)}&select=${colList}&limit=1`)
  if (!rows[0] || rows[0].user_id !== ctx.owner) throw new Error(`Prospect ${id} introuvable sur ce compte.`)
  return rows[0]
}

async function ownedBookingLink(ctx, id) {
  const rows = await sbSelect(`business_booking_links?id=eq.${enc(id)}&select=id,business_owner_id&limit=1`)
  if (!rows[0] || rows[0].business_owner_id !== ctx.owner) throw new Error(`Lien de booking ${id} introuvable sur ce compte.`)
  return rows[0]
}

function randSlug(len = 8) {
  const a = new Uint8Array(Math.ceil(len / 2))
  crypto.getRandomValues(a)
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('').slice(0, len)
}

/** "2026-07-30" + "14:30" (Europe/Paris) → ISO UTC. Sans heure : 09:00. */
/** « 2026-09-08 » + n jours -> « 2026-09-07 » / « 2026-09-09 ». */
function decalerJour(date, n) {
  const d = new Date(`${date}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

function hhmmToMinutes(v) {
  const [h, m] = String(v || '0:0').split(':').map(Number)
  return (h || 0) * 60 + (m || 0)
}

function minutesToHhmm(total) {
  const t = Math.max(0, Math.min(total, 24 * 60))
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`
}

function parisToIso(date, time) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) throw new Error('date attendue au format YYYY-MM-DD.')
  const t = time && /^\d{2}:\d{2}$/.test(time) ? time : '09:00'
  // Offset Paris à cette date (gère l'heure d'été) via Intl
  const probe = new Date(`${date}T12:00:00Z`)
  const paris = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Paris', timeZoneName: 'longOffset' })
    .formatToParts(probe).find((p) => p.type === 'timeZoneName')?.value || 'GMT+01:00'
  const m = paris.match(/GMT([+-]\d{2}):?(\d{2})/)
  const offset = m ? `${m[1]}:${m[2]}` : '+01:00'
  return new Date(`${date}T${t}:00${offset}`).toISOString()
}

const PROSPECT_FIELDS = 'id,contact,firstName,lastName,email,phone,stage,value,source,notes,campaign_id,formula_id,assigned_to,assigned_setter,created_at,last_contact,contacted_at,noshow_at,loss_reason,relance_step,last_relance_at,responded_at'
const PROSPECT_WRITABLE = new Set(['contact', 'firstName', 'lastName', 'email', 'phone', 'stage', 'value', 'source', 'notes', 'campaign_id', 'formula_id', 'assigned_to', 'assigned_setter', 'loss_reason', 'loss_details', 'probability', 'payment_type', 'installments', 'timezone', 'company'])
const BOOKING_LINK_WRITABLE = new Set(['label', 'duration', 'description', 'redirect_url', 'team_member_id', 'email_enabled', 'email_required', 'phone_enabled', 'phone_required', 'google_meet_enabled', 'multi_booking_enabled', 'multi_booking_max', 'multi_booking_period', 'multi_booking_max_per_period', 'multi_booking_gap_days'])
const CAMPAIGN_WRITABLE = new Set(['name', 'description', 'source', 'sources', 'utm_source', 'utm_medium', 'utm_campaign', 'custom_fields', 'redirect_url', 'landing_title', 'landing_subtitle', 'landing_text', 'landing_video_url', 'email_required', 'phone_required', 'formula_id', 'capture_type', 'popup_delay', 'booking_duration', 'booking_title', 'booking_description', 'booking_with', 'booking_assign_mode', 'booking_assigned_members', 'booking_distribution', 'booking_via_setter', 'setter_assign_mode', 'setter_assigned_members', 'setter_distribution', 'team_id', 'is_active', 'confirmation_page'])
const TEAM_MEMBER_WRITABLE = new Set(['role', 'team_id', 'owner_assignable', 'owner_assignable_roles', 'can_manage_campaigns'])
const FORM_WRITABLE = new Set(['name', 'description', 'blocks', 'settings', 'is_active', 'crm_enabled', 'crm_mapping', 'crm_source', 'crm_stage', 'crm_campaign_id', 'notify_enabled', 'notify_email'])

function pick(obj, allowed) {
  const out = {}
  for (const [k, v] of Object.entries(obj || {})) if (allowed.has(k)) out[k] = v
  return out
}

// ───────── Formulaires : ids stables + références entre blocs ─────────

const FORM_SETTINGS_KEYS = new Set(['submit_label', 'thankyou_title', 'thankyou_text', 'redirect_url', 'show_progress', 'accent_color', 'one_at_a_time'])

/**
 * Prépare les blocs envoyés par le client MCP :
 *  - conserve l'`id` fourni ; sinon reprend l'id d'un bloc existant de même `ref`, ou de
 *    même type + même libellé (évite de casser conditions et réponses à chaque update) ;
 *    sinon génère un id ici, AVANT l'envoi, pour que les références se résolvent ;
 *  - traduit `conditional.source_ref` (ref ou id d'un bloc du même appel) en `source_id`.
 * `existing` = blocs actuels du formulaire (update) ou [] (create).
 */
function resolveFormBlocks(blocks, existing = []) {
  if (!Array.isArray(blocks)) return blocks
  const existingIds = new Set(existing.map((b) => b.id))
  const usedExisting = new Set()
  const refToId = new Map()

  const out = blocks.map((raw, i) => {
    const b = { ...(raw || {}) }
    let id = typeof b.id === 'string' && b.id ? b.id : null
    if (!id && b.ref) {
      const byRef = existing.find((e) => e.ref === b.ref && !usedExisting.has(e.id))
      if (byRef) id = byRef.id
    }
    if (!id && b.type && typeof b.text === 'string' && b.text.trim()) {
      const same = existing.find((e) => !usedExisting.has(e.id) && e.type === b.type && (e.text || '').trim() === b.text.trim())
      if (same) id = same.id
    }
    if (!id) id = crypto.randomUUID()
    if (existingIds.has(id)) usedExisting.add(id)
    b.id = id
    if (b.ref != null) refToId.set(String(b.ref), id)
    return b
  })

  const knownIds = new Set(out.map((b) => b.id))
  for (const [i, b] of out.entries()) {
    const c = b.conditional
    if (c && typeof c === 'object') {
      const ref = c.source_ref != null ? String(c.source_ref) : null
      if (ref) {
        const target = refToId.get(ref) || (knownIds.has(ref) ? ref : null)
        if (!target) throw new Error(`Bloc ${i + 1} : conditional.source_ref « ${ref} » ne correspond à aucun ref/id de bloc de ce formulaire.`)
        c.source_id = target
      }
      delete c.source_ref
      b.conditional = {
        enabled: c.enabled !== false,
        source_id: c.source_id || '',
        operator: c.operator || 'in',
        values: Array.isArray(c.values) ? c.values : c.values != null ? [c.values] : [],
      }
    }
    if (b.ref != null) b.ref = String(b.ref) // conservé en base : sert aux updates suivants
  }
  return out
}

async function getFormOrThrow(ctx, id) {
  const data = await callApi(ctx, '/api/business-forms', 'forms-list', 'GET', { query: { user_id: ctx.owner } })
  const form = (data.forms || []).find((f) => f.id === id)
  if (!form) throw new Error('Formulaire introuvable sur ce compte.')
  return form
}

/** Construit le patch d'un formulaire (champs autorisés, settings fusionnés et filtrés). */
function buildFormPatch(a, currentSettings) {
  const patch = pick(a.patch || a, FORM_WRITABLE)
  if (patch.settings && typeof patch.settings === 'object') {
    const unknown = Object.keys(patch.settings).filter((k) => !FORM_SETTINGS_KEYS.has(k))
    if (unknown.length) throw new Error(`settings inconnus : ${unknown.join(', ')}. Autorisés : ${[...FORM_SETTINGS_KEYS].join(', ')}`)
    patch.settings = { ...(currentSettings || {}), ...patch.settings }
  }
  return patch
}

// ───────── Page de confirmation de campagne ─────────
// Miroir de src/lib/confirmationPage.ts (le MCP est en JS sans import du front).

const CONF_BLOCKS = ['sections', 'questionnaire', 'buttons']
const CONF_QUESTION_TYPES = ['text', 'textarea', 'select', 'multiple_choice', 'yes_no']
const CONF_SCALARS = ['enabled', 'bg_color', 'accent_color', 'title', 'message', 'show_recap', 'video_url', 'video_title']
const shortId = () => Math.random().toString(36).slice(2, 10)
const isHex = (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v.trim())

function confButton(b, accent) {
  b = b || {}
  if (b.bg_color !== undefined && !isHex(b.bg_color)) throw new Error(`bg_color invalide (${b.bg_color}) — format #rrggbb.`)
  if (b.text_color !== undefined && !isHex(b.text_color)) throw new Error(`text_color invalide (${b.text_color}) — format #rrggbb.`)
  return {
    id: b.id || shortId(),
    label: String(b.label || ''),
    url: String(b.url || ''),
    bg_color: b.bg_color || accent || '#111111',
    text_color: b.text_color || '#ffffff',
    new_tab: b.new_tab !== false,
  }
}
function confVideo(v) {
  v = v || {}
  return { id: v.id || shortId(), url: String(v.url || ''), title: String(v.title || '') }
}
function confSection(sec) {
  sec = sec || {}
  return { id: sec.id || shortId(), title: String(sec.title || 'Éducation'), videos: (sec.videos || []).map(confVideo) }
}
function confQuestion(q) {
  q = q || {}
  const type = q.type || 'text'
  if (!CONF_QUESTION_TYPES.includes(type)) throw new Error(`type de question invalide (${type}). Valeurs : ${CONF_QUESTION_TYPES.join(', ')}`)
  return { id: q.id || shortId(), label: String(q.label || ''), type, options: Array.isArray(q.options) ? q.options.map(String) : [], required: !!q.required }
}
function confBlockOrder(raw) {
  const seen = (Array.isArray(raw) ? raw : []).filter((k, i, arr) => CONF_BLOCKS.includes(k) && arr.indexOf(k) === i)
  return [...seen, ...CONF_BLOCKS.filter((k) => !seen.includes(k))]
}
/** Config complète et valide, à partir d'une config partielle (ids générés si absents). */
function normalizeConfirmationPage(raw) {
  const r = raw && typeof raw === 'object' ? raw : {}
  for (const k of ['bg_color', 'accent_color']) if (r[k] !== undefined && !isHex(r[k])) throw new Error(`${k} invalide (${r[k]}) — format #rrggbb.`)
  const accent = r.accent_color || '#111111'
  const q = r.questionnaire || {}
  return {
    enabled: !!r.enabled,
    bg_color: r.bg_color || '#f4f2f1',
    accent_color: accent,
    title: String(r.title || ''),
    message: String(r.message || ''),
    show_recap: r.show_recap !== false,
    video_url: String(r.video_url || ''),
    video_title: String(r.video_title || ''),
    sections: (r.sections || []).map(confSection),
    buttons: (r.buttons || []).map((b) => confButton(b, accent)),
    block_order: confBlockOrder(r.block_order),
    questionnaire: {
      enabled: !!q.enabled,
      title: String(q.title || ''),
      intro: String(q.intro || ''),
      questions: (q.questions || []).map(confQuestion),
    },
  }
}

// ───────── Implémentation des outils ─────────

// Disponibilites reelles de l'owner pour une date : creneaux hebdomadaires,
// remplaces par une periode temporaire si elle couvre le jour, annules par une
// absence. Sans eux, « libre » voulait dire « entre 08:00 et 20:00 », et
// l'agenda proposait 8h du matin a un prospect alors que Thomas dort.
// Decalage (minutes) d'un fuseau IANA a un instant donne, via Intl.
function decalageFuseau(tz, ms) {
  const v = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' })
    .formatToParts(new Date(ms)).find((p) => p.type === 'timeZoneName')?.value || 'GMT'
  const m = v.match(/GMT([+-])(\d{2}):?(\d{2})/)
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0
}
// « date » + minutes (1440 = minuit suivant) lues dans tz -> instant UTC (ms)
function instantDansFuseau(date, minutes, tz) {
  const naif = Date.parse(`${date}T00:00:00Z`) + minutes * 60000
  const approx = naif - decalageFuseau(tz, naif) * 60000
  return naif - decalageFuseau(tz, approx) * 60000
}
// Fenetres du jour (heure de Paris) quand une periode a son propre fuseau :
// l'hebdo de Paris est retire sur l'intervalle couvert par la periode (dans
// SON fuseau), puis remplace par les creneaux de la periode convertis.
function fenetresAvecFuseaux(hebdo, temporaires, date, jour) {
  const P = 'Europe/Paris'
  const debutJour = instantDansFuseau(date, 0, P), finJour = instantDansFuseau(date, 1440, P)
  const borne = ([s, e]) => { const a = Math.max(s, debutJour), b = Math.min(e, finJour); return b > a ? [a, b] : null }
  const retirer = (liste, [cs, ce]) => liste.flatMap(([s, e]) => {
    if (e <= cs || s >= ce) return [[s, e]]
    const out = []
    if (s < cs) out.push([s, cs])
    if (e > ce) out.push([ce, e])
    return out
  })
  let res = hebdo.filter((s) => Number(s.day_of_week) === jour)
    .map((s) => borne([instantDansFuseau(date, hhmmToMinutes(s.start_time), P), instantDansFuseau(date, hhmmToMinutes(s.end_time), P)]))
    .filter(Boolean)
  const tries = temporaires.slice().sort((x, y) => String(x.created_at || '').localeCompare(String(y.created_at || '')))
  for (const p of tries) {
    const tz = p.timezone || P
    res = retirer(res, [instantDansFuseau(p.start_date, 0, tz), instantDansFuseau(p.end_date, 1440, tz)])
    for (let off = -2; off <= 2; off++) {
      const d = decalerJour(date, off)
      if (d < p.start_date || d > p.end_date) continue
      const js = new Date(`${d}T12:00:00Z`).getUTCDay()
      const dow = js === 0 ? 6 : js - 1
      for (const s of p.slots || []) {
        if (Number(s.day_of_week) !== dow) continue
        const iv = borne([instantDansFuseau(d, hhmmToMinutes(s.start_time), tz), instantDansFuseau(d, hhmmToMinutes(s.end_time), tz)])
        if (iv) res.push(iv)
      }
    }
  }
  const enParis = (ms) => ms >= finJour ? '24:00'
    : minutesToHhmm(Math.round((ms - debutJour) / 60000 + (decalageFuseau(P, ms) - decalageFuseau(P, debutJour))))
  res.sort((a, b) => a[0] - b[0])
  const fusion = []
  for (const iv of res) {
    const der = fusion[fusion.length - 1]
    if (der && iv[0] <= der[1]) der[1] = Math.max(der[1], iv[1])
    else fusion.push([iv[0], iv[1]])
  }
  return fusion.map(([s, e]) => ({ start: enParis(s), end: enParis(e) }))
}

async function disponibilitesDuJour(ctx, date) {
  const jsDay = new Date(`${date}T12:00:00Z`).getUTCDay()
  const jour = jsDay === 0 ? 6 : jsDay - 1     // 0 = lundi, 6 = dimanche

  const [hebdo, temporaires, absences, reglages] = await Promise.all([
    sbSelect(`business_availability_slots?business_owner_id=eq.${ctx.owner}` +
             `&team_member_id=is.null&select=day_of_week,start_time,end_time`),
    // ±2 jours : une periode dans un autre fuseau peut deborder sur la date
    sbSelect(`business_temporary_availability?business_owner_id=eq.${ctx.owner}` +
             `&team_member_id=is.null&start_date=lte.${decalerJour(date, 2)}&end_date=gte.${decalerJour(date, -2)}` +
             `&select=id,slots,timezone,created_at,start_date,end_date`),
    sbSelect(`business_absences?business_owner_id=eq.${ctx.owner}` +
             `&start_date=lte.${date}&end_date=gte.${date}&select=start_date,end_date`),
    sbSelect(`business_users?id=eq.${ctx.owner}` +
             `&select=max_calls_per_day,buffer_before_booking,min_booking_notice`),
  ])

  const r = reglages[0] || {}
  const parametres = {
    max_rdv_par_jour: r.max_calls_per_day ?? null,
    // buffer_before_booking est en minutes, min_booking_notice en HEURES :
    // le booking fait `min_booking_notice * 60 * 60 * 1000`. Diviser par 60
    // transformait « 10 heures avant » en dix minutes.
    buffer_minutes: r.buffer_before_booking || 0,
    delai_min_heures: r.min_booking_notice || 0,
  }

  if (absences.length) return { fenetres: [], absent: true, parametres }

  // Periode dans un autre fuseau (ex. voyage a Tbilissi) : conversion en
  // heure de Paris, meme regle que api/_lib/temporaryAvailability.ts.
  if (temporaires.some((p) => p.timezone && p.timezone !== 'Europe/Paris')) {
    return { fenetres: fenetresAvecFuseaux(hebdo, temporaires, date, jour), absent: false, parametres }
  }

  // Une periode temporaire REMPLACE l'hebdomadaire sur les jours couverts.
  // La plus recemment creee gagne, comme cote booking.
  const couvrantes = temporaires.filter((p) => p.start_date <= date && p.end_date >= date)
  let source = hebdo
  if (couvrantes.length) {
    const p = couvrantes.slice().sort(
      (x, y) => String(y.created_at || '').localeCompare(String(x.created_at || '')))[0]
    source = p.slots || []
  }
  const fenetres = source
    .filter((s) => Number(s.day_of_week) === jour)
    .map((s) => ({ start: String(s.start_time || '').slice(0, 5),
                   end: String(s.end_time || '').slice(0, 5) }))
    .sort((x, y) => x.start.localeCompare(y.start))

return { fenetres, absent: false, parametres }
}



const impl = {
  // ═══ Organisation ═══

  async business_overview(ctx) {
    const countOf = (table, ownerCol) =>
      fetch(`${REST}/${table}?${ownerCol}=eq.${ctx.owner}&select=id`, { headers: H({ Prefer: 'count=exact', Range: '0-0' }) })
        .then((r) => Number(r.headers.get('content-range')?.split('/')[1] || 0))

    const [ownerRows, members, teams, nProspects, nCampaigns, nForms, nLinks] = await Promise.all([
      sbSelect(`business_users?id=eq.${ctx.owner}&select=id,email,full_name,created_at&limit=1`),
      sbSelect(`business_team_members?business_owner_id=eq.${ctx.owner}&select=id,user_id,first_name,last_name,email,role,team_id,owner_assignable,can_manage_campaigns,onboarding_acknowledged`),
      sbSelect(`business_teams?business_owner_id=eq.${ctx.owner}&select=id,name`).catch(() => []),
      countOf('business_prospects', 'user_id'),
      countOf('business_campaigns', 'user_id'),
      countOf('business_forms', 'user_id'),
      countOf('business_booking_links', 'business_owner_id'),
    ])
    if (!ownerRows[0]) throw new Error('Compte propriétaire introuvable.')
    return {
      owner: ownerRows[0],
      team_members: members,
      teams,
      totals: { prospects: nProspects, campaigns: nCampaigns, forms: nForms, booking_links: nLinks },
      stages_disponibles: STAGE_IDS,
    }
  },

  async team_manage(ctx, a) {
    const action = a.action
    if (action === 'invite') {
      if (!a.role) throw new Error("role requis ('Closer' | 'Setter' | 'Setter-Closer' | 'Head of Sales' | 'Admin').")
      const data = await callApi(ctx, '/api/business', 'invitation-create', 'POST', { body: { inviter_id: ctx.owner, role: a.role } })
      return { invitation_url: `${ctx.base}/business/invitation/${data.token}`, expires_in_days: 7, role: a.role }
    }
    if (action === 'update_member') {
      if (!a.member_id) throw new Error('member_id requis.')
      const rows = await sbSelect(`business_team_members?id=eq.${enc(a.member_id)}&select=id,business_owner_id&limit=1`)
      if (!rows[0] || rows[0].business_owner_id !== ctx.owner) throw new Error('Membre introuvable sur ce compte.')
      const patch = pick(a.patch, TEAM_MEMBER_WRITABLE)
      if (Object.keys(patch).length === 0) throw new Error(`patch vide — champs autorisés : ${[...TEAM_MEMBER_WRITABLE].join(', ')}`)
      const updated = await sbUpdate('business_team_members', `id=eq.${enc(a.member_id)}`, patch, true)
      return { member: updated[0] }
    }
    if (action === 'create_team') {
      if (!a.name) throw new Error('name requis.')
      const ins = await sbInsert('business_teams', { business_owner_id: ctx.owner, name: String(a.name).trim() }, true)
      return { team: ins[0] }
    }
    throw new Error("action invalide ('invite' | 'update_member' | 'create_team').")
  },

  // ═══ Prospects / CRM ═══

  async prospects_list(ctx, a) {
    const limit = Math.min(Math.max(1, a.limit || 50), 200)
    let q = `business_prospects?user_id=eq.${ctx.owner}&select=${PROSPECT_FIELDS}&order=created_at.desc&limit=${limit}`
    if (a.stage) {
      if (!STAGE_IDS.includes(a.stage) && !String(a.stage).startsWith('custom_')) throw new Error(`stage invalide. Valeurs : ${STAGE_IDS.join(', ')}`)
      q += `&stage=eq.${enc(a.stage)}`
    }
    if (a.campaign_id) q += `&campaign_id=eq.${enc(a.campaign_id)}`
    if (a.assigned_to) q += `&assigned_to=eq.${enc(a.assigned_to)}`
    if (a.search) {
      const s = enc(`*${a.search}*`)
      q += `&or=(contact.ilike.${s},email.ilike.${s},phone.ilike.${s})`
    }
    const rows = await sbSelect(q)
    return { count: rows.length, prospects: rows }
  },

  async prospect_get(ctx, a) {
    if (!a.id) throw new Error('id requis.')
    const p = await ownedProspect(ctx, a.id, `${PROSPECT_FIELDS},lead_answers,metadata,call_notes,pre_meeting_answers`)
    const [tags, appts, rems, qAnswers, qMeta] = await Promise.all([
      sbSelect(`business_prospect_tags?prospect_id=eq.${enc(a.id)}&select=tag:business_tags(id,name,color)`),
      sbSelect(`business_appointments?prospect_id=eq.${enc(a.id)}&select=id,title,date,time,duration,status&order=date.desc&limit=10`),
      sbSelect(`reminders?business_prospect_id=eq.${enc(a.id)}&select=id,title,reminder_date,is_done,has_time&order=reminder_date.desc&limit=10`),
      p.campaign_id
        ? sbSelect(`prospect_answers?prospect_id=eq.${enc(a.id)}&select=answer_value,score,is_eliminatory,campaign_questions(question_text,question_type,expected_answer,sort_order)`)
        : Promise.resolve([]),
      p.campaign_id
        ? sbSelect(`campaign_questionnaires?campaign_id=eq.${enc(p.campaign_id)}&select=max_eliminatory,qualifying&limit=1`)
        : Promise.resolve([]),
    ])
    // Réponses au questionnaire de qualification de la campagne (scorées, éliminatoires) —
    // table distincte de lead_answers (qui ne sert qu'aux leads soumis via l'API externe).
    const qualification = qAnswers.length > 0
      ? {
          questionnaire: qMeta[0] || null,
          answers: qAnswers
            .map((x) => ({
              question_text: x.campaign_questions?.question_text || '',
              question_type: x.campaign_questions?.question_type || 'text',
              answer_value: x.answer_value,
              expected_answer: x.campaign_questions?.expected_answer,
              score: x.score,
              is_eliminatory: x.is_eliminatory,
              sort_order: x.campaign_questions?.sort_order ?? 0,
            }))
            .sort((x, y) => x.sort_order - y.sort_order),
        }
      : null
    // Parcours sur la page de campagne (tracking : étapes, question d'arrêt, vidéos vues)
    let campaign_journey = []
    try {
      const j = await callApi(ctx, '/api/business', 'funnel-prospect', 'GET', { query: { prospect_id: String(a.id), user_id: ctx.owner } })
      campaign_journey = (j.sessions || []).map((s) => ({
        campaign: s.campaign_name, date: s.created_at, device: s.device, reached_steps: s.reached, completed: s.completed, disqualified: s.disqualified,
        questions_answered: `${(s.answered_question_ids || []).length}/${(s.questions || []).length}`,
        stopped_at_question: !s.completed ? ((s.questions || []).find((q) => q.id === s.stuck_question_id)?.text || null) : null,
        confirmation_videos: Object.entries(s.confirmation?.videos || {}).map(([k, v]) => ({
          title: s.video_titles?.[k] || k, watched_seconds: v.watched, duration_seconds: v.duration,
          percent: v.duration ? Math.round(Math.min(100, (Math.max(v.max, v.watched) / v.duration) * 100)) : null,
        })),
        pre_meeting: s.confirmation?.pre_meeting || null,
      }))
    } catch { /* tracking indisponible : on renvoie la fiche sans */ }
    return { prospect: p, tags: tags.map((t) => t.tag).filter(Boolean), appointments: appts, reminders: rems, qualification, pre_meeting_answers: p.pre_meeting_answers || [], campaign_journey }
  },

  async prospect_create(ctx, a) {
    if (!a.contact && !a.email && !a.phone) throw new Error('Au moins contact, email ou phone requis.')
    const row = { user_id: ctx.owner, stage: 'prospect', ...pick(a, PROSPECT_WRITABLE) }
    if (row.stage && !STAGE_IDS.includes(row.stage) && !String(row.stage).startsWith('custom_')) {
      throw new Error(`stage invalide. Valeurs : ${STAGE_IDS.join(', ')}`)
    }
    if (!row.contact) row.contact = a.email || a.phone
    if (row.contact && !row.firstName) {
      const parts = String(row.contact).trim().split(' ')
      row.firstName = parts[0] || ''
      row.lastName = parts.slice(1).join(' ') || ''
    }
    const ins = await sbInsert('business_prospects', row, true)
    const champsInitiaux = {}
    for (const cle of Object.keys(CHAMPS_SUIVIS)) {
      const v = ins[0][cle]
      if (v != null && v !== '') champsInitiaux[cle] = String(v)
    }
    await journaliser(ctx, ins[0].id,
      [{ type: 'created', field: null, old: null, new: null, metadata: champsInitiaux }])
    return { prospect: ins[0] }
  },

  async prospect_update(ctx, a) {
    if (!a.id) throw new Error('id requis.')
    // On relit les champs suivis AVANT l'ecriture : sans l'ancienne valeur,
    // l'historique ne peut rien montrer.
    const avant = await ownedProspect(ctx, a.id, ['id', 'user_id', ...Object.keys(CHAMPS_SUIVIS)].join(','))
    const patch = pick(a.patch, PROSPECT_WRITABLE)
    if (Object.keys(patch).length === 0) throw new Error(`patch vide — champs autorisés : ${[...PROSPECT_WRITABLE].join(', ')}`)
    if (patch.stage && !STAGE_IDS.includes(patch.stage) && !String(patch.stage).startsWith('custom_')) {
      throw new Error(`stage invalide. Valeurs : ${STAGE_IDS.join(', ')}`)
    }
    const updated = await sbUpdate('business_prospects', `id=eq.${enc(a.id)}`, patch, true)
    await journaliser(ctx, a.id, Object.keys(patch)
      .filter((f) => f in CHAMPS_SUIVIS)
      .map((f) => ({ field: f, old: avant[f], new: patch[f] })))
    return {
      prospect: updated[0],
      note: patch.stage ? 'Les automatismes liés au stage (contacted_at, relances no-show…) sont gérés par la base.' : undefined,
    }
  },

  /**
   * Marque une relance « Contacté » comme faite, exactement comme le bouton
   * « Relance faite » de l'interface : on avance d'un cran et on redate l'ancre.
   *
   * Ces champs ne sont volontairement pas dans PROSPECT_WRITABLE : les ecrire a
   * la main produirait des etats incoherents (relance_step sans last_relance_at,
   * par exemple). D'ou cet outil metier.
   */
  async prospect_relance_done(ctx, a) {
    if (!a.id) throw new Error('id requis.')
    const p = await ownedProspect(ctx, a.id, 'id,stage,relance_step,relance_channels,first_contact_channel')
    if (p.stage !== 'contacted') {
      throw new Error(`Le prospect est en stage « ${p.stage} » : les relances ne courent qu'en « contacted ».`)
    }
    const step = p.relance_step || 0
    const canal = a.channel || (p.first_contact_channel === 'call' ? 'call' : 'whatsapp')
    const canaux = Array.isArray(p.relance_channels) ? [...p.relance_channels] : []
    while (canaux.length < step) canaux.push(null)
    canaux[step] = canal

    const updated = await sbUpdate('business_prospects', `id=eq.${enc(a.id)}`, {
      relance_step: step + 1,
      last_relance_at: new Date().toISOString(),
      relance_channels: canaux,
    }, true)
    return {
      prospect: updated[0],
      relance_effectuee: step + 1,
      note: 'Le compteur repartira de zero si le prospect est repasse en « contacted ».',
    }
  },

  /**
   * Marque le prospect comme ayant repondu : equivalent du bouton « Répondu ».
   * Cela met les relances en pause et arme le rappel « Toujours en discussion ? »
   * a +24 h, que CloseOS reposera tant que la discussion n'est pas tranchee.
   */
  async prospect_replied(ctx, a) {
    if (!a.id) throw new Error('id requis.')
    await ownedProspect(ctx, a.id, 'id,stage')
    const dans24h = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
    const updated = await sbUpdate('business_prospects', `id=eq.${enc(a.id)}`, {
      responded_at: new Date().toISOString(),
      discussion_next_at: dans24h,
      discussion_email_sent: false,
    }, true)
    return {
      prospect: updated[0],
      note: 'Relances en pause. CloseOS redemandera dans 24 h si la discussion se poursuit ; sinon les relances reprennent.',
    }
  },

  async prospect_delete(ctx, a) {
    if (!a.id) throw new Error('id requis.')
    if (a.confirm !== true) throw new Error('Suppression définitive (RDV, rappels, tags liés). Repasse avec confirm=true.')
    await ownedProspect(ctx, a.id)
    await sbDelete('business_prospects', `id=eq.${enc(a.id)}`)
    return { deleted: true, id: a.id }
  },

  async prospect_tags(ctx, a) {
    if (!a.prospect_id) throw new Error('prospect_id requis.')
    await ownedProspect(ctx, a.prospect_id)
    const add = Array.isArray(a.add) ? a.add.map((s) => String(s).trim()).filter(Boolean) : []
    const remove = Array.isArray(a.remove) ? a.remove.map((s) => String(s).trim()).filter(Boolean) : []

    for (const name of add) {
      let tag = (await sbSelect(`business_tags?owner_id=eq.${ctx.owner}&name=eq.${enc(name)}&select=id&limit=1`))[0]
      if (!tag) tag = (await sbInsert('business_tags', { owner_id: ctx.owner, name, color: '#006c49' }, true))[0]
      // check-then-insert : pas de contrainte unique garantie sur (prospect_id, tag_id)
      const existing = await sbSelect(`business_prospect_tags?prospect_id=eq.${enc(a.prospect_id)}&tag_id=eq.${tag.id}&select=id&limit=1`)
      if (!existing[0]) await sbInsert('business_prospect_tags', { prospect_id: a.prospect_id, tag_id: tag.id })
    }
    for (const name of remove) {
      const tag = (await sbSelect(`business_tags?owner_id=eq.${ctx.owner}&name=eq.${enc(name)}&select=id,is_system&limit=1`))[0]
      if (tag && !tag.is_system) await sbDelete('business_prospect_tags', `prospect_id=eq.${enc(a.prospect_id)}&tag_id=eq.${tag.id}`)
    }
    const tags = await sbSelect(`business_prospect_tags?prospect_id=eq.${enc(a.prospect_id)}&select=tag:business_tags(id,name,color)`)
    return { tags: tags.map((t) => t.tag).filter(Boolean) }
  },

  async pipeline_stats(ctx) {
    const rows = await sbSelect(`business_prospects?user_id=eq.${ctx.owner}&select=stage,value,created_at`)
    const byStage = {}
    for (const s of STAGE_IDS) byStage[s] = { count: 0, value_total: 0 }
    let monthWon = 0
    const monthStart = new Date()
    monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0)
    for (const p of rows) {
      const bucket = byStage[p.stage] || (byStage[p.stage] = { count: 0, value_total: 0 })
      bucket.count++
      bucket.value_total += Number(p.value) || 0
      if (p.stage === 'won' && new Date(p.created_at) >= monthStart) monthWon += Number(p.value) || 0
    }
    return { total: rows.length, by_stage: byStage, ca_gagne_total: byStage.won?.value_total || 0, prospects_crees_ce_mois_gagnes: monthWon }
  },

  async kpi_report(ctx, a = {}) {
    const all = await sbSelect(`business_prospects?user_id=eq.${ctx.owner}&select=stage,previous_stage,value,assigned_to,assigned_setter,stripe_subscription_id,subscription_amount,created_at`)

    // Filtre temporel optionnel (sur la date de création), comme les pages KPI
    let prospects = all
    let periode = "tout l'historique"
    if (a.period && a.period !== 'all') {
      const months = { '1m': 1, '3m': 3, '6m': 6, '12m': 12 }[a.period] || 1
      const d = new Date(); d.setMonth(d.getMonth() - months + 1); d.setDate(1); d.setHours(0, 0, 0, 0)
      prospects = all.filter((p) => new Date(p.created_at) >= d)
      periode = a.period
    }

    // CA d'un deal : montant d'abonnement Stripe s'il existe, sinon la valeur saisie
    const ca = (p) => (p.stripe_subscription_id && p.subscription_amount) ? (Number(p.subscription_amount) || 0) : (Number(p.value) || 0)
    const round1 = (x) => Math.round(x * 10) / 10

    // Mêmes formules que BusinessKPI / SetterKPI
    const kpisFor = (list) => {
      const won = list.filter((p) => p.stage === 'won')
      const lost = list.filter((p) => p.stage === 'lost')
      const noshow = list.filter((p) => p.stage === 'noshow')
      const noshowFromFollowup = noshow.filter((p) => p.previous_stage === 'followup')
      const totalDecided = won.length + lost.length + noshowFromFollowup.length
      const noshowEligible = list.filter((p) => !['prospect', 'contacted', 'unqualified', 'noanswer'].includes(p.stage))
      const contacted = list.filter((p) => p.stage !== 'prospect')
      return {
        prospects: list.length,
        contactes: contacted.length,
        ventes: won.length,
        deals_perdus: lost.length,
        no_show: noshow.length,
        ca_genere: Math.round(won.reduce((s, p) => s + ca(p), 0)),
        taux_closing_pct: totalDecided > 0 ? round1((won.length / totalDecided) * 100) : 0,
        taux_no_show_pct: noshowEligible.length > 0 ? round1((noshow.length / noshowEligible.length) * 100) : 0,
      }
    }

    const byStage = {}
    for (const s of STAGE_IDS) byStage[s] = 0
    for (const p of prospects) byStage[p.stage] = (byStage[p.stage] || 0) + 1

    // KPI par membre : closer (assigned_to = member.id) et setter (assigned_setter = member.id)
    const members = await sbSelect(`business_team_members?business_owner_id=eq.${ctx.owner}&select=id,first_name,last_name,role`)
    const per_member = members
      .map((m) => {
        const asCloser = prospects.filter((p) => p.assigned_to === m.id)
        const asSetter = prospects.filter((p) => p.assigned_setter === m.id)
        return {
          id: m.id,
          name: `${m.first_name || ''} ${m.last_name || ''}`.trim(),
          role: m.role,
          ...(asCloser.length ? { closer: kpisFor(asCloser) } : {}),
          ...(asSetter.length ? { setter: kpisFor(asSetter) } : {}),
        }
      })
      .filter((m) => m.closer || m.setter)

    const result = {
      periode,
      global: { ...kpisFor(prospects), by_stage: byStage },
      non_assignes: kpisFor(prospects.filter((p) => !p.assigned_to)),
      per_member,
    }

    if (a.revenue) {
      try {
        result.revenue = await callApi(ctx, '/api/business', 'revenue-summary', 'GET', { query: { user_id: ctx.owner, period: a.period || '3m' } })
      } catch (e) {
        result.revenue = { error: String((e && e.message) || e) }
      }
    }
    return result
  },

  // ═══ Campagnes ═══

  async campaigns_list(ctx) {
    const data = await callApi(ctx, '/api/business', 'campaigns-list', 'GET', { query: { user_id: ctx.owner } })
    return {
      campaigns: (data.campaigns || []).map((c) => ({
        id: c.id, name: c.name, capture_type: c.capture_type, is_active: c.is_active, source: c.source,
        slug: c.slug, url: `${ctx.base}/capture/${c.slug}`, leads: c.business_prospects?.[0]?.count || 0,
        // Un lien par source supplémentaire (le lien sans paramètre = source principale)
        source_links: (c.sources || []).map((s) => ({ key: s.key, name: s.name, url: `${ctx.base}/capture/${c.slug}?src=${encodeURIComponent(s.key)}` })),
        stripe_enabled: c.stripe_enabled, booking_with: c.booking_with,
      })),
    }
  },

  async campaign_create(ctx, a) {
    if (!a.name) throw new Error('name requis.')
    const body = { user_id: ctx.owner, ...pick(a, CAMPAIGN_WRITABLE), name: a.name }
    if (body.confirmation_page) body.confirmation_page = normalizeConfirmationPage(body.confirmation_page)
    const data = await callApi(ctx, '/api/business', 'campaigns-create', 'POST', { body })
    const c = data.campaign
    return {
      campaign: c, url: `${ctx.base}/capture/${c.slug}`,
      source_links: (c.sources || []).map((s) => ({ key: s.key, name: s.name, url: `${ctx.base}/capture/${c.slug}?src=${encodeURIComponent(s.key)}` })),
    }
  },

  async campaign_update(ctx, a) {
    if (!a.id) throw new Error('id requis.')
    const updates = pick(a.patch, CAMPAIGN_WRITABLE)
    if (Object.keys(updates).length === 0) throw new Error(`patch vide — champs autorisés : ${[...CAMPAIGN_WRITABLE].join(', ')}`)
    if (updates.confirmation_page) updates.confirmation_page = normalizeConfirmationPage(updates.confirmation_page)
    const data = await callApi(ctx, '/api/business', 'campaigns-update', 'PUT', { body: { user_id: ctx.owner, id: a.id, ...updates } })
    return { campaign: data.campaign }
  },

  async campaign_delete(ctx, a) {
    if (!a.id) throw new Error('id requis.')
    if (a.confirm !== true) throw new Error('Suppression définitive de la campagne. Repasse avec confirm=true.')
    await callApi(ctx, '/api/business', 'campaigns-delete', 'DELETE', { query: { id: a.id, user_id: ctx.owner } })
    return { deleted: true, id: a.id }
  },

  async campaign_questionnaire(ctx, a) {
    if (!a.campaign_id) throw new Error('campaign_id requis.')
    if (a.action === 'get' || !a.action) {
      return await callApi(ctx, '/api/business', 'questionnaire-get', 'GET', { query: { campaign_id: a.campaign_id, user_id: ctx.owner } })
    }
    if (a.action === 'save') {
      const body = {
        user_id: ctx.owner, campaign_id: a.campaign_id,
        enabled: a.enabled !== false, required: !!a.required,
        qualifying: a.qualifying !== false, max_eliminatory: a.max_eliminatory || 0,
        questions: (a.questions || []).map((q, i) => ({
          id: q.id || crypto.randomUUID(),
          client_id: q.client_id || `q_${i + 1}`,
          question_text: q.question_text || '',
          question_type: q.question_type || 'text',
          is_required: q.is_required !== false,
          options: q.options || [],
          expected_answer: q.expected_answer ?? null,
          eliminatory_answers: q.eliminatory_answers || [],
          sort_order: i,
          counts_in_scoring: q.counts_in_scoring !== false,
          conditional: q.conditional || null,
        })),
      }
      return await callApi(ctx, '/api/business', 'questionnaire-save', 'POST', { body })
    }
    throw new Error("action invalide ('get' | 'save').")
  },

  async campaign_confirmation_page(ctx, a) {
    if (!a.campaign_id) throw new Error('campaign_id requis.')
    const rows = await sbSelect(`business_campaigns?id=eq.${enc(a.campaign_id)}&user_id=eq.${ctx.owner}&select=id,name,slug,capture_type,confirmation_page&limit=1`)
    if (!rows.length) throw new Error('Campagne introuvable sur ce compte.')
    const camp = rows[0]
    const cfg = normalizeConfirmationPage(camp.confirmation_page)
    const action = a.action || 'get'
    const out = (c) => ({ campaign: { id: camp.id, name: camp.name, capture_type: camp.capture_type, url: `${ctx.base}/capture/${camp.slug}` }, confirmation_page: c })
    if (action === 'get') return out(cfg)

    const findIdx = (list, id, what) => {
      const i = list.findIndex((x) => x.id === id)
      if (i < 0) throw new Error(`${what} introuvable (id ${id}). Ids existants : ${list.map((x) => x.id).join(', ') || 'aucun'}`)
      return i
    }
    let next = cfg
    switch (action) {
      case 'update': {
        // Patch : scalaires + listes complètes (remplacées) + questionnaire fusionné
        const p = a.patch || {}
        const merged = { ...cfg }
        for (const k of CONF_SCALARS) if (p[k] !== undefined) merged[k] = p[k]
        for (const k of ['buttons', 'sections', 'block_order']) if (p[k] !== undefined) merged[k] = p[k]
        if (p.questionnaire) merged.questionnaire = { ...cfg.questionnaire, ...p.questionnaire }
        next = normalizeConfirmationPage(merged)
        break
      }
      case 'add_button':
        next = normalizeConfirmationPage({ ...cfg, buttons: [...cfg.buttons, confButton(a.button, cfg.accent_color)] })
        break
      case 'update_button': {
        const i = findIdx(cfg.buttons, a.button_id, 'Bouton')
        const buttons = [...cfg.buttons]; buttons[i] = confButton({ ...buttons[i], ...(a.button || {}), id: buttons[i].id }, cfg.accent_color)
        next = { ...cfg, buttons }
        break
      }
      case 'remove_button':
        findIdx(cfg.buttons, a.button_id, 'Bouton')
        next = { ...cfg, buttons: cfg.buttons.filter((b) => b.id !== a.button_id) }
        break
      case 'add_section':
        next = { ...cfg, sections: [...cfg.sections, confSection(a.section)] }
        break
      case 'update_section': {
        const i = findIdx(cfg.sections, a.section_id, 'Section')
        const sections = [...cfg.sections]
        sections[i] = confSection({ ...sections[i], ...(a.section || {}), id: sections[i].id })
        next = { ...cfg, sections }
        break
      }
      case 'remove_section':
        findIdx(cfg.sections, a.section_id, 'Section')
        next = { ...cfg, sections: cfg.sections.filter((x) => x.id !== a.section_id) }
        break
      case 'add_video': {
        const i = findIdx(cfg.sections, a.section_id, 'Section')
        if (!a.video || !a.video.url) throw new Error('video.url requis.')
        const sections = [...cfg.sections]
        sections[i] = { ...sections[i], videos: [...sections[i].videos, confVideo(a.video)] }
        next = { ...cfg, sections }
        break
      }
      case 'remove_video': {
        const i = findIdx(cfg.sections, a.section_id, 'Section')
        findIdx(cfg.sections[i].videos, a.video_id, 'Vidéo')
        const sections = [...cfg.sections]
        sections[i] = { ...sections[i], videos: sections[i].videos.filter((v) => v.id !== a.video_id) }
        next = { ...cfg, sections }
        break
      }
      case 'add_question':
        next = { ...cfg, questionnaire: { ...cfg.questionnaire, enabled: true, questions: [...cfg.questionnaire.questions, confQuestion(a.question)] } }
        break
      case 'update_question': {
        const i = findIdx(cfg.questionnaire.questions, a.question_id, 'Question')
        const questions = [...cfg.questionnaire.questions]
        questions[i] = confQuestion({ ...questions[i], ...(a.question || {}), id: questions[i].id })
        next = { ...cfg, questionnaire: { ...cfg.questionnaire, questions } }
        break
      }
      case 'remove_question':
        findIdx(cfg.questionnaire.questions, a.question_id, 'Question')
        next = { ...cfg, questionnaire: { ...cfg.questionnaire, questions: cfg.questionnaire.questions.filter((q) => q.id !== a.question_id) } }
        break
      default:
        throw new Error("action invalide : get | update | add_button | update_button | remove_button | add_section | update_section | remove_section | add_video | remove_video | add_question | update_question | remove_question")
    }
    await sbUpdate('business_campaigns', `id=eq.${enc(camp.id)}&user_id=eq.${ctx.owner}`, { confirmation_page: next })
    return out(next)
  },

  async campaign_funnel(ctx, a) {
    if (!a.campaign_id) throw new Error('campaign_id requis.')
    return await callApi(ctx, '/api/business', 'funnel-stats', 'GET', { query: { campaign_id: a.campaign_id, user_id: ctx.owner, days: String(a.days ?? 30) } })
  },

  // ═══ Liens de booking ═══

  async booking_links_manage(ctx, a) {
    const action = a.action || 'list'
    if (action === 'list') {
      const rows = await sbSelect(`business_booking_links?business_owner_id=eq.${ctx.owner}&select=id,label,slug,duration,description,team_member_id,email_required,phone_required,created_at&order=created_at.desc`)
      return { booking_links: rows.map((l) => ({ ...l, url: `${ctx.base}/book/${l.slug}` })) }
    }
    if (action === 'create') {
      if (!a.label) throw new Error('label requis.')
      const slug = randSlug(8)
      const row = {
        business_owner_id: ctx.owner, slug, link: `${ctx.base}/book/${slug}`,
        label: String(a.label).trim(), duration: a.duration || 30,
        ...pick(a, BOOKING_LINK_WRITABLE),
      }
      const ins = await sbInsert('business_booking_links', row, true)
      return { booking_link: ins[0], url: `${ctx.base}/book/${slug}` }
    }
    if (action === 'update') {
      if (!a.id) throw new Error('id requis.')
      await ownedBookingLink(ctx, a.id)
      const patch = pick(a.patch, BOOKING_LINK_WRITABLE)
      if (Object.keys(patch).length === 0) throw new Error(`patch vide — champs autorisés : ${[...BOOKING_LINK_WRITABLE].join(', ')}`)
      const updated = await sbUpdate('business_booking_links', `id=eq.${enc(a.id)}`, patch, true)
      return { booking_link: updated[0] }
    }
    if (action === 'delete') {
      if (!a.id) throw new Error('id requis.')
      await ownedBookingLink(ctx, a.id)
      await sbDelete('business_booking_links', `id=eq.${enc(a.id)}`)
      return { deleted: true, id: a.id }
    }
    throw new Error("action invalide ('list' | 'create' | 'update' | 'delete').")
  },

  // ═══ Rendez-vous ═══

  async appointments_list(ctx, a) {
    const limit = Math.min(Math.max(1, a.limit || 50), 200)
    let q = `business_appointments?user_id=eq.${ctx.owner}&select=id,title,date,time,duration,status,assigned_to,notes,google_meet_link,datetime_utc,timezone,prospect:business_prospects(id,contact,email,phone),campaign:business_campaigns(id,name)&order=date.desc&limit=${limit}`
    if (a.status) q += `&status=eq.${enc(a.status)}`
    if (a.from) q += `&date=gte.${enc(a.from)}`
    if (a.to) q += `&date=lte.${enc(a.to)}`
    const rows = await sbSelect(q)

    // `time` porte tantot l'heure de Paris, tantot celle du prospect selon le
    // chemin de creation — le rendez-vous de Jeannia Badin est stocke « 18:00 »
    // avec timezone Asia/Dubai, soit 16:00 a Paris. Tout ce qui lit cette
    // colonne se trompe : l'agenda a bloque un creneau inexistant, et les
    // rappels seraient partis deux heures trop tard.
    //
    // On ajoute donc l'heure vraie, calculee depuis `datetime_utc`, sans
    // toucher aux champs d'origine.
    for (const r of rows) {
      if (!r.datetime_utc) { r.date_paris = r.date; r.heure_paris = String(r.time || '').slice(0, 5); continue }
      const d = new Date(r.datetime_utc)
      r.date_paris = new Intl.DateTimeFormat('fr-CA', {
        timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)
      r.heure_paris = new Intl.DateTimeFormat('fr-FR', {
        timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit', hour12: false }).format(d)
    }
    return { count: rows.length, appointments: rows }
  },

  async appointment_create(ctx, a) {
    if (!a.date || !a.time) throw new Error('date (YYYY-MM-DD) et time (HH:MM) requis.')
    let prospect = null
    if (a.prospect_id) {
      prospect = await ownedProspect(ctx, a.prospect_id, 'id,contact,email,phone')
    }

    const duration = a.duration || 30

    // 1. Le RDV d'abord : c'est lui qui porte les jetons d'annulation et de
    //    reprogrammation, indispensables a la description de l'evenement.
    const body = {
      user_id: ctx.owner, title: a.title || null, date: a.date, time: a.time,
      duration, assigned_to: a.assigned_to || null,
      prospect_id: a.prospect_id || null, notes: a.notes || null,
      datetime_utc: parisToIso(a.date, a.time), timezone: a.timezone || 'Europe/Paris',
    }
    const data = await callApi(ctx, '/api/business', 'appointments-create', 'POST', { body })
    const appt = data?.appointment
    if (!appt?.id) return data

    // 2. Evenement Google Agenda, mis en forme comme une reservation classique :
    //    coordonnees du prospect, liens d'action, et le prospect en invite.
    let googleMeetLink = null
    let googleEventId = null
    let googleErreur = null
    if (a.with_google_meet !== false) {
      try {
        const base = 'https://www.closeos.fr'
        const lignes = []
        if (prospect?.email) lignes.push(`📧 ${prospect.email}`)
        if (prospect?.phone) lignes.push(`📞 ${prospect.phone}`)
        // ATTENTION : le prospect est invite a l'evenement, il en voit donc la
        // description. Les notes internes (budget, objections, qualification)
        // restent dans le CRM et ne doivent jamais y apparaitre.
        const corps = lignes.join('\n')
        const actions = [
          '',
          '─────────────────',
          appt.reschedule_token ? `📅 Reprogrammer : ${base}/appointment/${appt.reschedule_token}?action=reschedule` : '',
          appt.cancel_token ? `❌ Annuler : ${base}/appointment/${appt.cancel_token}?action=cancel` : '',
        ].filter(Boolean).join('\n')

        const g = await createGoogleCalendarEvent(ctx, {
          title: a.title || `Rendez-vous avec ${prospect?.contact || 'un prospect'}`,
          date: a.date,
          time: a.time,
          duration,
          description: `${corps}${actions}`,
          attendeeEmail: prospect?.email || null,
        })
        googleMeetLink = g.hangoutLink || null
        googleEventId = g.id || null

        // 3. On rattache l'evenement au RDV, comme le fait le flux de reservation.
        const patch = {}
        if (googleMeetLink) patch.google_meet_link = googleMeetLink
        if (googleEventId) patch.google_calendar_event_id = googleEventId
        if (Object.keys(patch).length) {
          await sbUpdate('business_appointments', `id=eq.${enc(appt.id)}`, patch)
          Object.assign(appt, patch)
        }
      } catch (e) {
        // L'agenda ne doit pas faire echouer la prise de RDV.
        googleErreur = e.message
        console.error('[mcp] Google Agenda:', e.message)
      }
    }

    // 4. Email de confirmation au prospect, comme l'interface.
    let confirmation = 'aucun prospect lie'
    if (a.prospect_id) {
      try {
        const r = await callApi(ctx, '/api/business', 'appointment-send-confirmation', 'POST', {
          body: { appointment_id: appt.id, user_id: ctx.owner, google_meet_link: googleMeetLink },
        })
        confirmation = r?.skipped ? `ignore (${r.reason})` : 'envoye'
      } catch (e) {
        confirmation = `echec (${e.message})`
      }
    }

    if (a.prospect_id) {
      await journaliser(ctx, a.prospect_id, [{
        type: 'appointment_created', field: 'appointment',
        old: null, new: `${a.date} ${a.time}`,
      }])
    }

    return {
      appointment: appt,
      google_meet_link: googleMeetLink,
      google_event_id: googleEventId,
      google_agenda: googleEventId ? 'evenement cree (invite + liens d\'action)' : `non cree${googleErreur ? ` : ${googleErreur}` : ''}`,
      email_confirmation: confirmation,
    }
  },

  /**
   * Agenda reel d'une journee : RDV du CRM + evenements Google Agenda.
   *
   * appointments_list ne montre que les RDV du CRM. Les blocages personnels
   * poses dans Google Agenda (« PERSO », « REPOS »...) n'y figurent pas, alors
   * qu'ils rendent bel et bien le creneau indisponible. Sans cette vue, on
   * propose des horaires deja pris.
   */
  async agenda_day(ctx, a) {
    if (!a.date) throw new Error('date (YYYY-MM-DD) requise.')
    const busy = []

    // `time` n'est PAS fiable : selon le chemin de creation, il porte l'heure de
    // Paris ou celle du prospect. Le rendez-vous de Jeannia Badin du 8/09 etait
    // stocke « 18:00 » avec timezone Asia/Dubai — soit 16:00 a Paris. L'agenda
    // affichait donc un creneau occupe de 18h a 19h qui n'existait pas, et un
    // rendez-vous a 17h45 a ete refuse pour rien.
    //
    // `datetime_utc` est la seule verite. On ne retombe sur `time` que pour les
    // vieilles lignes qui n'en ont pas.
    const appts = await sbSelect(
      `business_appointments?user_id=eq.${ctx.owner}` +
      `&status=neq.cancelled&select=id,title,time,duration,status,datetime_utc,date` +
      `&or=(date.eq.${a.date},date.eq.${decalerJour(a.date, -1)},date.eq.${decalerJour(a.date, 1)})`
    )
    for (const r of appts) {
      let jour = r.date
      let debut = String(r.time || '').slice(0, 5)
      if (r.datetime_utc) {
        const d = new Date(r.datetime_utc)
        jour = new Intl.DateTimeFormat('fr-CA', {
          timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
        }).format(d)
        debut = new Intl.DateTimeFormat('fr-FR', {
          timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit', hour12: false,
        }).format(d)
      }
      // Un fuseau lointain peut faire tomber le rendez-vous la veille ou le
      // lendemain a Paris : on ne garde que ce qui tombe reellement ce jour-la.
      if (jour !== a.date) continue
      const [h, m] = debut.split(':').map(Number)
      busy.push({
        source: 'crm',
        title: r.title || 'RDV',
        start: debut,
        end: minutesToHhmm(h * 60 + m + (r.duration || 30)),
        status: r.status,
      })
    }
    busy.sort((x, y) => x.start.localeCompare(y.start))

    let googleErreur = null
    try {
      const tokenRes = await callApi(ctx, '/api/business', 'google-calendar-refresh', 'GET', {
        query: { user_id: ctx.owner },
      })
      const token = tokenRes?.access_token
      if (!token) throw new Error('Google Agenda non connecte')
      const url = new URL('https://www.googleapis.com/calendar/v3/calendars/primary/events')
      // On demande la veille et le lendemain : un evenement qui commence le 7 a
      // 20:00 et finit le 8 a 09:30 doit ressortir quand on interroge le 8.
      const veille = new Date(`${a.date}T12:00:00Z`)
      veille.setUTCDate(veille.getUTCDate() - 1)
      const lendemain = new Date(`${a.date}T12:00:00Z`)
      lendemain.setUTCDate(lendemain.getUTCDate() + 1)
      const iso = (d) => d.toISOString().slice(0, 10)
      url.searchParams.set('timeMin', `${iso(veille)}T00:00:00+02:00`)
      url.searchParams.set('timeMax', `${iso(lendemain)}T23:59:59+02:00`)
      url.searchParams.set('singleEvents', 'true')
      url.searchParams.set('orderBy', 'startTime')
      const r = await fetch(url, { headers: { authorization: `Bearer ${token}` } })
      const data = await r.json()
      if (!r.ok) throw new Error(data?.error?.message || `Google (${r.status})`)
      for (const ev of data.items || []) {
        if (ev.status === 'cancelled') continue
        // Un evenement « journee entiere » porte start.date et non start.dateTime.
        // La condition precedente les ecartait tous — or ce sont eux qui portent
        // les blocages structurants (« pas de rdv » le lundi, « OFF » le
        // dimanche). Ces journees ressortaient donc entierement libres, et un
        // coaching a fini par etre pose un lundi matin.
        if (!ev.start?.dateTime) {
          if (!ev.start?.date) continue
          // start.date est inclusif, end.date exclusif cote Google.
          if (a.date < ev.start.date || (ev.end?.date && a.date >= ev.end.date)) continue
          busy.push({
            source: 'google',
            title: ev.summary || '(sans titre)',
            start: '00:00',
            end: '23:59',
            journee_entiere: true,
          })
          continue
        }
        // Un evenement peut franchir minuit (« REPOS de 20:00 a 09:30 ») et
        // Google le renvoie pour les deux journees qu'il touche. Sans decoupage,
        // le 8/09 heritait de « 20:00 - 09:30 », borne plus bas en 20:00-23:59 :
        // la soiree etait bloquee a tort et la matinee paraissait libre.
        const hParis = (iso) => new Date(iso).toLocaleTimeString('fr-FR', {
          hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' })
        const jParis = (iso) => new Intl.DateTimeFormat('fr-CA', {
          timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
        }).format(new Date(iso))
        const jDebut = jParis(ev.start.dateTime)
        const jFin = jParis(ev.end.dateTime)
        if (jFin < a.date || jDebut > a.date) continue
        busy.push({
          source: 'google',
          title: ev.summary || '(sans titre)',
          start: jDebut < a.date ? '00:00' : hParis(ev.start.dateTime),
          end: jFin > a.date ? '23:59' : hParis(ev.end.dateTime),
          deborde_avant: jDebut < a.date || undefined,
          deborde_apres: jFin > a.date || undefined,
        })
      }
    } catch (e) {
      googleErreur = e.message
    }

    // Un evenement qui deborde du jour (ex. « REPOS » 20:00 -> 09:30 le lendemain)
    // remonte avec une fin anterieure a son debut : on le borne a la journee.
    for (const b of busy) {
      if (hhmmToMinutes(b.end) <= hhmmToMinutes(b.start)) b.end = '23:59'
    }

    // Les RDV du CRM sont aussi pousses dans Google Agenda : sans dedoublonnage,
    // chacun apparait deux fois.
    //
    // On note au passage lesquels ont bien leur double cote Google. Un RDV du
    // CRM qui n'y figure pas ne s'affichera jamais sur le telephone de Thomas :
    // il bloque un creneau qu'il croit libre. Six rendez-vous crees le 5/09 a
    // 06h16 pour Jeannia Badin etaient dans ce cas — dont un 18h-19h le 8/09
    // que son agenda ne montrait pas.
    const vus = new Map()
    const uniques = []
    for (const b of busy) {
      // Deux evenements journee entiere partagent le meme creneau 00:00-23:59 :
      // sans le titre dans la cle, le second effacerait le premier.
      const cle = b.journee_entiere ? `jour-${b.title}` : `${b.start}-${b.end}`
      const deja = vus.get(cle)
      if (deja) {
        // Meme creneau des deux cotes : le RDV du CRM est bien dans Google.
        if (deja.source === 'crm' && b.source === 'google') deja.dans_google = true
        continue
      }
      vus.set(cle, b)
      uniques.push(b)
    }
    for (const b of uniques) {
      if (b.source === 'crm' && !b.dans_google) b.absent_de_google = true
    }
    busy.length = 0
    busy.push(...uniques)

    busy.sort((x, y) => x.start.localeCompare(y.start))

    // Creneaux libres = fenetres de disponibilite MOINS ce qui est occupe.
    // Avant, la fenetre etait 08:00-20:00 en dur : le systeme a propose 8h a un
    // prospect un mardi ou Thomas n'ouvre qu'a 10h.
    let dispo = { fenetres: [], absent: false, parametres: {} }
    let dispoErreur = null
    try {
      dispo = await disponibilitesDuJour(ctx, a.date)
    } catch (e) {
      dispoErreur = e.message
    }

    const libres = []
    const buffer = dispo.parametres?.buffer_minutes || 0
    for (const f of dispo.fenetres) {
      let curseur = hhmmToMinutes(f.start)
      const fin = hhmmToMinutes(f.end)
      for (const b of busy) {
        // Le buffer elargit l'occupation des deux cotes : ce que le booking
        // refuse, on ne doit pas le proposer a la main non plus.
        const bs = hhmmToMinutes(b.start) - buffer
        const be = hhmmToMinutes(b.end) + buffer
        if (be <= curseur || bs >= fin) continue
        if (bs > curseur) libres.push({ start: minutesToHhmm(curseur), end: minutesToHhmm(Math.min(bs, fin)) })
        curseur = Math.max(curseur, be)
        if (curseur >= fin) break
      }
      if (curseur < fin) libres.push({ start: minutesToHhmm(curseur), end: minutesToHhmm(fin) })
    }

    // Le delai minimum avant reservation ampute le debut de la journee courante.
    const delaiH = dispo.parametres?.delai_min_heures || 0
    let plancher = null
    if (delaiH > 0) {
      const limite = new Date(Date.now() + delaiH * 3600 * 1000)
      const jourLimite = new Intl.DateTimeFormat('fr-CA', {
        timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
      }).format(limite)
      if (jourLimite === a.date) {
        plancher = new Intl.DateTimeFormat('fr-FR', {
          timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit', hour12: false,
        }).format(limite)
      } else if (jourLimite > a.date) {
        plancher = '23:59'   // toute la journee est trop proche
      }
    }

    const retenus = []
    for (const c of libres) {
      let debut = hhmmToMinutes(c.start)
      const fin = hhmmToMinutes(c.end)
      if (plancher) debut = Math.max(debut, hhmmToMinutes(plancher))
      if (fin - debut >= 30) retenus.push({ start: minutesToHhmm(debut), end: minutesToHhmm(fin) })
    }

    const nbRdv = busy.filter((b) => b.source === 'crm').length
    const maxJour = dispo.parametres?.max_rdv_par_jour
    const journeePleine = maxJour != null && nbRdv >= maxJour

    return {
      date: a.date,
      occupe: busy,
      disponibilites: dispo.fenetres,
      creneaux_libres: journeePleine ? [] : retenus,
      parametres_booking: dispo.parametres,
      rdv_du_jour: nbRdv,
      google_agenda: googleErreur ? `indisponible (${googleErreur})` : 'inclus',
      avertissement: [
        googleErreur
          ? "Les blocages personnels de Google Agenda n'ont pas pu etre lus : verifier avant de confirmer un creneau."
          : null,
        dispoErreur
          ? `Disponibilites illisibles (${dispoErreur}) : ne rien proposer sans verifier.`
          : null,
        dispo.absent ? 'Absence declaree sur cette journee : aucun rendez-vous.' : null,
        busy.some((b) => b.absent_de_google)
          ? 'Des rendez-vous du CRM ne figurent pas dans Google Agenda ('
            + busy.filter((b) => b.absent_de_google)
                  .map((b) => `${b.start} ${b.title || 'RDV'}`).join(', ')
            + ') : Thomas ne les voit pas sur son telephone, le signaler.'
          : null,
        !dispoErreur && !dispo.absent && dispo.fenetres.length === 0
          ? 'Aucune disponibilite ce jour-la : ne rien proposer.' : null,
        journeePleine ? `Maximum de ${maxJour} rendez-vous par jour deja atteint.` : null,
        plancher && plancher !== '23:59'
          ? `Delai minimum avant reservation : rien avant ${plancher}.` : null,
      ].filter(Boolean).join(' ') || null,
    }
  },

  async appointment_cancel(ctx, a) {
    if (!a.appointment_id) throw new Error('appointment_id requis.')
    const rdv = (await sbSelect(
      `business_appointments?id=eq.${enc(a.appointment_id)}&user_id=eq.${ctx.owner}` +
      `&select=id,prospect_id,date,time&limit=1`))[0]
    const res = await callApi(ctx, '/api/business', 'appointment-cancel-internal', 'POST', {
      body: { user_id: ctx.owner, appointment_id: a.appointment_id },
    })
    if (rdv?.prospect_id) {
      const quand = `${rdv.date} ${String(rdv.time || '').slice(0, 5)}`
      await journaliser(ctx, rdv.prospect_id, [{
        type: 'appointment_cancelled', field: 'appointment',
        old: quand, new: 'annulé',
      }])
      // Le rendez-vous tombe : la relance repart de zero. Sans ca, le prospect
      // reste ancre a sa premiere mise en « Contacté » — parfois des semaines
      // plus tot — et la 1ere relance s'affiche « a faire » dans la seconde.
      await relancerDeZero(ctx, rdv.prospect_id)
    }
    return res
  },

  async appointment_reschedule(ctx, a) {
    if (!a.appointment_id || !a.date || !a.time) throw new Error('appointment_id, date (YYYY-MM-DD) et time (HH:MM) requis.')
    const avant = (await sbSelect(
      `business_appointments?id=eq.${enc(a.appointment_id)}&user_id=eq.${ctx.owner}` +
      `&select=id,prospect_id,date,time&limit=1`))[0]
    const res = await callApi(ctx, '/api/business', 'appointment-reschedule-internal', 'POST', {
      body: { user_id: ctx.owner, appointment_id: a.appointment_id, date: a.date, time: a.time, timezone: a.timezone || 'Europe/Paris' },
    })
    if (avant?.prospect_id) {
      await journaliser(ctx, avant.prospect_id, [{
        type: 'appointment_rescheduled', field: 'appointment',
        old: `${avant.date} ${String(avant.time || '').slice(0, 5)}`,
        new: `${a.date} ${a.time}`,
      }])
    }
    return res
  },

  async appointment_reassign(ctx, a) {
    if (!a.appointment_id || !a.new_assigned_to) throw new Error('appointment_id et new_assigned_to (id du membre) requis.')
    return await callApi(ctx, '/api/business', 'appointment-reassign', 'POST', {
      body: { user_id: ctx.owner, appointment_id: a.appointment_id, new_assigned_to: a.new_assigned_to, actor_user_id: ctx.owner },
    })
  },

  // ═══ Relances (Contacté + No Show) ═══

  async relances_config_get(ctx) {
    const [contacted, noshow, links] = await Promise.all([
      sbSelect(`business_contacted_reminders?business_owner_id=eq.${ctx.owner}&select=days,is_active,kind&order=days.asc`),
      sbSelect(`business_noshow_relances?business_owner_id=eq.${ctx.owner}&select=position,delay_days,subject,body,booking_link_id,is_active&order=position.asc`),
      sbSelect(`business_booking_links?business_owner_id=eq.${ctx.owner}&select=id,label,slug&order=created_at.desc`),
    ])
    return {
      contacted_reminder_days: contacted.filter((r) => r.kind !== 'call').map((r) => r.days),
      contacted_call_reminder_days: contacted.filter((r) => r.kind === 'call').map((r) => r.days),
      noshow_relances: noshow,
      booking_links_disponibles: links.map((l) => ({ id: l.id, label: l.label, url: `${ctx.base}/book/${l.slug}` })),
      regles: {
        contacted: 'Digest quotidien envoyé au setter (sinon closer) pour les prospects en "Contacté" à relancer. Délais en intervalles : relance 1 N jours après le contact, suivantes N jours après la précédente. Les prospects contactés par appel (first_contact_channel = call) suivent contacted_call_reminder_days (relances d\'appel), les autres contacted_reminder_days.',
        noshow: 'Emails envoyés AU PROSPECT. Relance 1 : delay_days après le passage en No Show ; relances 2-7 : delay_days après la 1re relance.',
      },
    }
  },

  async contacted_reminders_set(ctx, a) {
    const kind = a.kind === 'call' ? 'call' : 'message'
    const days = Array.from(new Set((a.days || []).map((d) => Math.floor(Number(d))).filter((d) => Number.isFinite(d) && d >= 1 && d <= 60))).sort((x, y) => x - y)
    const existing = await sbSelect(`business_contacted_reminders?business_owner_id=eq.${ctx.owner}&kind=eq.${kind}&select=id,days`)
    const keep = new Set(days)
    const have = new Set(existing.map((r) => r.days))
    for (const r of existing) if (!keep.has(r.days)) await sbDelete('business_contacted_reminders', `id=eq.${r.id}`)
    const toInsert = days.filter((d) => !have.has(d)).map((d) => ({ business_owner_id: ctx.owner, days: d, kind }))
    if (toInsert.length) await sbInsert('business_contacted_reminders', toInsert)
    return kind === 'call' ? { contacted_call_reminder_days: days } : { contacted_reminder_days: days }
  },

  async noshow_relances_set(ctx, a) {
    const raw = Array.isArray(a.relances) ? a.relances.slice(0, 7) : []
    const rows = raw.map((r, i) => ({
      business_owner_id: ctx.owner,
      position: i + 1,
      delay_days: Math.min(60, Math.max(0, Math.floor(Number(r?.delay_days)) || 1)),
      subject: String(r?.subject || '').trim().slice(0, 200) || 'On vous a manqué',
      body: String(r?.body || '').slice(0, 5000),
      booking_link_id: r?.booking_link_id || null,
      is_active: r?.is_active !== false,
    }))
    // Liens : uniquement ceux du propriétaire
    for (const row of rows) {
      if (row.booking_link_id) {
        const ok = await sbSelect(`business_booking_links?id=eq.${enc(row.booking_link_id)}&business_owner_id=eq.${ctx.owner}&select=id&limit=1`)
        if (!ok[0]) row.booking_link_id = null
      }
    }
    // Upsert par position (préserve les logs anti-doublon), purge des positions excédentaires
    if (rows.length) await sbUpsert('business_noshow_relances', rows, 'business_owner_id,position')
    await sbDelete('business_noshow_relances', `business_owner_id=eq.${ctx.owner}&position=gt.${rows.length}`)
    return { count: rows.length, noshow_relances: rows.map(({ business_owner_id, ...r }) => r) }
  },

  // ═══ Rappels ═══

  async reminders_manage(ctx, a) {
    const action = a.action || 'list'
    if (action === 'list') {
      let q = `reminders?user_id=eq.${ctx.owner}&business_prospect_id=not.is.null&select=id,title,description,reminder_date,is_done,has_time,business_prospect_id,assigned_to&order=reminder_date.asc&limit=${Math.min(a.limit || 50, 200)}`
      if (a.done === true) q += `&is_done=eq.true`
      if (a.done === false) q += `&is_done=eq.false`
      const rows = await sbSelect(q)
      return { count: rows.length, reminders: rows }
    }
    if (action === 'create') {
      if (!a.prospect_id || !a.title || !a.date) throw new Error('prospect_id, title et date (YYYY-MM-DD) requis.')
      await ownedProspect(ctx, a.prospect_id)
      const hasTime = !!(a.time && /^\d{2}:\d{2}$/.test(a.time))
      const row = {
        user_id: ctx.owner, business_prospect_id: a.prospect_id,
        title: String(a.title).trim(), description: a.description || null,
        reminder_date: parisToIso(a.date, a.time), has_time: hasTime,
        assigned_to: a.assigned_to || null,
      }
      const ins = await sbInsert('reminders', row, true)
      return { reminder: ins[0], note: hasTime ? 'Email automatique 5 min avant l\'heure.' : 'Sans heure précise : pas d\'email, rangé à 09:00.' }
    }
    if (action === 'complete' || action === 'delete') {
      if (!a.id) throw new Error('id requis.')
      const rows = await sbSelect(`reminders?id=eq.${enc(a.id)}&select=id,user_id&limit=1`)
      if (!rows[0] || rows[0].user_id !== ctx.owner) throw new Error('Rappel introuvable sur ce compte.')
      if (action === 'complete') {
        await sbUpdate('reminders', `id=eq.${enc(a.id)}`, { is_done: true })
        return { completed: true, id: a.id }
      }
      await sbDelete('reminders', `id=eq.${enc(a.id)}`)
      return { deleted: true, id: a.id }
    }
    throw new Error("action invalide ('list' | 'create' | 'complete' | 'delete').")
  },

  // ═══ Formules / Objectifs / Sources ═══

  async formulas_manage(ctx, a) {
    const action = a.action || 'list'
    if (action === 'list') return await callApi(ctx, '/api/business', 'formulas-list', 'GET', { query: { user_id: ctx.owner } })
    if (action === 'create') {
      if (!a.name || a.price === undefined) throw new Error('name et price requis.')
      return await callApi(ctx, '/api/business', 'formulas-create', 'POST', {
        body: { user_id: ctx.owner, name: a.name, price: a.price, description: a.description, pitch: a.pitch, billing_type: a.billing_type, billing_interval: a.billing_interval, yearly_price: a.yearly_price, team_id: a.team_id },
      })
    }
    if (action === 'update') {
      if (!a.id) throw new Error('id requis.')
      return await callApi(ctx, '/api/business', 'formulas-update', 'PUT', { body: { user_id: ctx.owner, id: a.id, ...(a.patch || {}) } })
    }
    if (action === 'delete') {
      if (!a.id) throw new Error('id requis.')
      await callApi(ctx, '/api/business', 'formulas-delete', 'DELETE', { query: { id: a.id, user_id: ctx.owner } })
      return { deleted: true, id: a.id }
    }
    throw new Error("action invalide ('list' | 'create' | 'update' | 'delete').")
  },

  async objectives_manage(ctx, a) {
    const action = a.action || 'list'
    if (action === 'list') return await callApi(ctx, '/api/business', 'objectives-list', 'GET', { query: { user_id: ctx.owner } })
    if (action === 'create') {
      if (!a.label || !a.metric || a.target_value === undefined) throw new Error('label, metric et target_value requis.')
      return await callApi(ctx, '/api/business', 'objectives-create', 'POST', {
        body: { user_id: ctx.owner, label: a.label, metric: a.metric, target_value: a.target_value, period: a.period, assigned_to: a.assigned_to, deadline: a.deadline, description: a.description, scope: a.scope, assigned_to_role: a.assigned_to_role, assigned_to_members: a.assigned_to_members },
      })
    }
    if (action === 'update') {
      if (!a.id) throw new Error('id requis.')
      return await callApi(ctx, '/api/business', 'objectives-update', 'PUT', { body: { user_id: ctx.owner, id: a.id, ...(a.patch || {}) } })
    }
    if (action === 'delete') {
      if (!a.id) throw new Error('id requis.')
      await callApi(ctx, '/api/business', 'objectives-delete', 'DELETE', { query: { id: a.id, user_id: ctx.owner } })
      return { deleted: true, id: a.id }
    }
    throw new Error("action invalide ('list' | 'create' | 'update' | 'delete').")
  },

  async sources_manage(ctx, a) {
    const action = a.action || 'list'
    if (action === 'list') return await callApi(ctx, '/api/business', 'sources-list', 'GET', { query: { user_id: ctx.owner } })
    if (action === 'create') {
      if (!a.name) throw new Error('name requis.')
      return await callApi(ctx, '/api/business', 'sources-create', 'POST', { body: { user_id: ctx.owner, name: a.name } })
    }
    throw new Error("action invalide ('list' | 'create').")
  },

  // ═══ Formulaires (builder type Tally) ═══

  async forms_manage(ctx, a) {
    const action = a.action || 'list'
    if (action === 'list') {
      const data = await callApi(ctx, '/api/business-forms', 'forms-list', 'GET', { query: { user_id: ctx.owner } })
      return {
        forms: (data.forms || []).map((f) => ({
          id: f.id, name: f.name, is_active: f.is_active, crm_enabled: f.crm_enabled,
          url: `${ctx.base}/f/${f.slug}`, responses: f.business_form_responses?.[0]?.count || 0,
          blocks_count: Array.isArray(f.blocks) ? f.blocks.length : 0,
        })),
      }
    }
    if (action === 'get') {
      if (!a.id) throw new Error('id requis.')
      return { form: await getFormOrThrow(ctx, a.id) }
    }
    if (action === 'create') {
      if (!a.name) throw new Error('name requis.')
      // Blocs résolus AVANT de créer quoi que ce soit : une source_ref inconnue échoue sans
      // laisser de formulaire vide derrière.
      const patch = buildFormPatch(a, null)
      delete patch.name
      if (patch.blocks) patch.blocks = resolveFormBlocks(patch.blocks, [])
      const created = await callApi(ctx, '/api/business-forms', 'forms-create', 'POST', { body: { user_id: ctx.owner, name: a.name } })
      let form = created.form
      let warnings
      if (Object.keys(patch).length > 0) {
        if (patch.settings) patch.settings = { ...(form.settings || {}), ...patch.settings }
        try {
          const updated = await callApi(ctx, '/api/business-forms', 'forms-update', 'PUT', { body: { user_id: ctx.owner, id: form.id, strict: true, ...patch } })
          form = updated.form
          warnings = updated.warnings
        } catch (e) {
          // Blocs refusés : on retire le formulaire vide créé à l'instant puis on remonte l'erreur.
          await callApi(ctx, '/api/business-forms', 'forms-delete', 'DELETE', { query: { id: form.id, user_id: ctx.owner } }).catch(() => {})
          throw e
        }
      }
      return { form, url: `${ctx.base}/f/${form.slug}`, ...(warnings ? { warnings } : {}) }
    }
    if (action === 'update') {
      if (!a.id) throw new Error('id requis.')
      const current = await getFormOrThrow(ctx, a.id)
      const patch = buildFormPatch(a, current.settings)
      if (Object.keys(patch).length === 0) throw new Error(`Aucun champ à modifier. Champs autorisés : ${[...FORM_WRITABLE].join(', ')}`)
      if (patch.blocks) patch.blocks = resolveFormBlocks(patch.blocks, Array.isArray(current.blocks) ? current.blocks : [])
      const data = await callApi(ctx, '/api/business-forms', 'forms-update', 'PUT', { body: { user_id: ctx.owner, id: a.id, strict: true, ...patch } })
      return { form: data.form, ...(data.warnings ? { warnings: data.warnings } : {}) }
    }
    if (action === 'update_blocks') {
      // Modifie des blocs précis sans renvoyer toute la liste : ids, ordre et conditions des
      // autres blocs restent intacts.
      if (!a.id) throw new Error('id requis.')
      const edits = Array.isArray(a.block_updates) ? a.block_updates : []
      if (!edits.length) throw new Error('block_updates requis : [{ id ou ref, ...champs à modifier }].')
      const current = await getFormOrThrow(ctx, a.id)
      const blocks = (Array.isArray(current.blocks) ? current.blocks : []).map((b) => ({ ...b }))
      for (const edit of edits) {
        const target = blocks.find((b) => (edit.id && b.id === edit.id) || (edit.ref && b.ref === edit.ref))
        if (!target) throw new Error(`Bloc introuvable : ${edit.id || edit.ref || '(ni id ni ref)'}`)
        const { id: _id, ref: _ref, ...fields } = edit
        Object.assign(target, fields)
        if (edit.conditional === null) target.conditional = null
      }
      const resolved = resolveFormBlocks(blocks, blocks)
      const data = await callApi(ctx, '/api/business-forms', 'forms-update', 'PUT', { body: { user_id: ctx.owner, id: a.id, strict: true, blocks: resolved } })
      return { form: data.form, ...(data.warnings ? { warnings: data.warnings } : {}) }
    }
    if (action === 'delete') {
      if (!a.id) throw new Error('id requis.')
      if (a.confirm !== true) throw new Error('Suppression définitive (réponses comprises). Repasse avec confirm=true.')
      await callApi(ctx, '/api/business-forms', 'forms-delete', 'DELETE', { query: { id: a.id, user_id: ctx.owner } })
      return { deleted: true, id: a.id }
    }
    if (action === 'responses') {
      if (!a.id) throw new Error('id requis.')
      return await callApi(ctx, '/api/business-forms', 'forms-responses', 'GET', { query: { form_id: a.id, user_id: ctx.owner } })
    }
    throw new Error("action invalide ('list' | 'get' | 'create' | 'update' | 'update_blocks' | 'delete' | 'responses').")
  },

  // ═══ Liens de tracking (/t/:slug) ═══

  async tracking_links_manage(ctx, a) {
    const action = a.action || 'list'
    if (action === 'list') {
      const data = await callApi(ctx, '/api/track', 'list', 'GET', { query: { user_id: ctx.owner } })
      return {
        tracking_links: (data.links || []).map((l) => ({
          ...l, url: `${ctx.base}/t/${l.slug}`,
          source_links: (l.sources || []).map((s) => ({ key: s.key, name: s.name, url: `${ctx.base}/t/${l.slug}?s=${encodeURIComponent(s.key)}` })),
        })),
      }
    }
    if (action === 'create') {
      if (!a.name || !a.destination_url) throw new Error('name et destination_url requis.')
      const data = await callApi(ctx, '/api/track', 'create', 'POST', {
        body: { user_id: ctx.owner, name: a.name, destination_url: a.destination_url, ...(Array.isArray(a.sources) ? { sources: a.sources } : {}) },
      })
      const link = data.link || data
      return {
        tracking_link: link, url: link.slug ? `${ctx.base}/t/${link.slug}` : undefined,
        source_links: link.slug ? (link.sources || []).map((s) => ({ key: s.key, name: s.name, url: `${ctx.base}/t/${link.slug}?s=${encodeURIComponent(s.key)}` })) : [],
      }
    }
    if (action === 'update') {
      if (!a.id) throw new Error('id requis.')
      return await callApi(ctx, '/api/track', 'update', 'POST', {
        body: { user_id: ctx.owner, id: a.id, ...(a.name !== undefined ? { name: a.name } : {}), ...(a.is_active !== undefined ? { is_active: a.is_active } : {}), ...(Array.isArray(a.sources) ? { sources: a.sources } : {}) },
      })
    }
    if (action === 'delete') {
      if (!a.id) throw new Error('id requis.')
      if (a.confirm !== true) throw new Error('Suppression définitive (historique de clics compris). Repasse avec confirm=true.')
      return await callApi(ctx, '/api/track', 'delete', 'POST', { body: { user_id: ctx.owner, id: a.id } })
    }
    if (action === 'stats') {
      if (!a.id) throw new Error('id requis.')
      return await callApi(ctx, '/api/track', 'stats', 'GET', { query: { user_id: ctx.owner, link_id: a.id } })
    }
    throw new Error("action invalide ('list' | 'create' | 'update' | 'delete' | 'stats').")
  },

  // ═══ Stats ═══

  async acquisition_stats(ctx) {
    return await callApi(ctx, '/api/business', 'acquisition-stats', 'GET', { query: { user_id: ctx.owner } })
  },
}

// ───────── Déclaration des outils ─────────

const obj = (properties, required) => ({ type: 'object', properties, ...(required ? { required } : {}) })
const str = (description) => ({ type: 'string', description })
const num = (description) => ({ type: 'number', description })
const bool = (description) => ({ type: 'boolean', description })

const TOOLS = [
  {
    name: 'business_overview',
    description: "Vue d'ensemble du compte CloseOS Business : propriétaire, membres d'équipe (avec leurs ids pour les assignations), teams, compteurs (prospects, campagnes, formulaires, liens de booking) et liste des stages du pipeline. À appeler en premier pour connaître le contexte.",
    inputSchema: obj({}),
  },
  {
    name: 'pipeline_stats',
    description: 'Statistiques du pipeline CRM : nombre de prospects et valeur cumulée par stage, CA gagné total.',
    inputSchema: obj({}),
  },
  {
    name: 'kpi_report',
    description: "KPI détaillées, avec les MÊMES formules que les pages KPI de l'app — GLOBAL + PAR MEMBRE d'équipe (en tant que closer via assigned_to, et en tant que setter via assigned_setter). Chaque bucket renvoie : prospects, contactés (stage ≠ prospect), ventes (deals gagnés), deals_perdus, no_show, ca_genere (montant d'abonnement Stripe sinon valeur du deal), taux_closing_pct (gagnés / (gagnés + perdus + no-show issus de follow-up)), taux_no_show_pct (no-show / prospects décidés, hors prospect/contacted/unqualified/noanswer). Le global inclut la répartition par stage (by_stage). 'non_assignes' = prospects sans closer. Option period ('1m'|'3m'|'6m'|'12m'|'all', défaut = tout l'historique) pour filtrer sur la date de création. Option revenue=true pour ajouter le CA réel Stripe / MRR / historique mensuel (revenue-summary).",
    inputSchema: obj({
      period: str("Filtre temporel : '1m' | '3m' | '6m' | '12m' | 'all' (défaut : tout l'historique)"),
      revenue: bool('Ajouter le résumé revenu (CA réel Stripe, MRR, historique mensuel)'),
    }),
  },
  {
    name: 'prospects_list',
    description: 'Liste les prospects du CRM. Filtres : stage (prospect, contacted, qualified, unqualified, won, followup, noanswer, noshow, lost), recherche texte (nom/email/téléphone), campagne, membre assigné.',
    inputSchema: obj({ stage: str('Filtrer par stage'), search: str('Recherche nom / email / téléphone'), campaign_id: str('Filtrer par campagne'), assigned_to: str('Filtrer par membre assigné (user_id)'), limit: num('Max 200, défaut 50') }),
  },
  {
    name: 'prospect_get',
    description: "Fiche complète d'un prospect : champs, réponses au questionnaire de qualification de la campagne (scorées, éliminatoires — dans `qualification`, y compris les réponses partielles d'un lead « Incomplet »), réponses au questionnaire avant RDV de la page de confirmation (`pre_meeting_answers`), parcours sur la page de campagne (`campaign_journey` : étapes franchies, question où il s'est arrêté, vidéos de confirmation regardées avec durée et %), tags, 10 derniers RDV et rappels.",
    inputSchema: obj({ id: num('Id du prospect') }, ['id']),
  },
  {
    name: 'prospect_create',
    description: "Crée un prospect dans le CRM. Le passage par certains stages déclenche les automatismes (ex. stage 'contacted' pose contacted_at, 'noshow' arme les relances email).",
    inputSchema: obj({
      contact: str('Nom complet'), email: str('Email'), phone: str('Téléphone'),
      stage: str('Stage initial (défaut: prospect)'), value: num('Valeur du deal en €'),
      source: str('Source (Insta, LinkedIn, ADS, Organique ou source personnalisée)'),
      notes: str('Notes libres'), campaign_id: str('Campagne de rattachement'),
      formula_id: str('Formule/offre'), assigned_to: str('Closer assigné (user_id du membre)'), assigned_setter: str('Setter assigné'),
    }),
  },
  {
    name: 'prospect_update',
    description: "Met à jour un prospect (patch partiel). Changer le stage déclenche les automatismes CRM (contacted_at, relances no-show, historique).",
    inputSchema: obj({ id: num('Id du prospect'), patch: obj({}, undefined) }, ['id', 'patch']),
  },
  {
    name: 'prospect_relance_done',
    description: "Marque une relance « Contacté » comme faite (equivalent du bouton de l'interface) : avance relance_step et redate last_relance_at. Le prospect doit etre en stage 'contacted'. channel : whatsapp | email | phone | dm | sms.",
    inputSchema: obj({ id: num('Id du prospect'), channel: str('Canal utilise (defaut: whatsapp)') }, ['id']),
  },
  {
    name: 'prospect_replied',
    description: "Marque le prospect comme ayant repondu (equivalent du bouton « Répondu ») : compte dans le taux de reponse, met les relances en pause et arme le rappel « Toujours en discussion ? » a +24 h.",
    inputSchema: obj({ id: num('Id du prospect') }, ['id']),
  },
  {
    name: 'prospect_delete',
    description: 'Supprime définitivement un prospect (et ses RDV/rappels/tags liés). Exige confirm=true.',
    inputSchema: obj({ id: num('Id du prospect'), confirm: bool('Doit être true') }, ['id']),
  },
  {
    name: 'prospect_tags',
    description: "Ajoute et/ou retire des tags sur un prospect (créés à la volée s'ils n'existent pas). Renvoie la liste finale.",
    inputSchema: obj({ prospect_id: num('Id du prospect'), add: { type: 'array', items: { type: 'string' } }, remove: { type: 'array', items: { type: 'string' } } }, ['prospect_id']),
  },
  {
    name: 'campaigns_list',
    description: 'Liste les campagnes de capture (avec URL publique et nombre de leads).',
    inputSchema: obj({}),
  },
  {
    name: 'campaign_create',
    description: "Crée une campagne de capture. capture_type : 'with_rdv' (le prospect réserve un créneau) ou 'without_rdv' (simple inscription). booking_with : 'closer' ou 'setter' ; booking_assign_mode : 'all_role' | 'specific' | 'multiple'. Renvoie l'URL publique /capture/<slug>.",
    inputSchema: obj({
      name: str('Nom de la campagne'), capture_type: str("'with_rdv' | 'without_rdv' (défaut with_rdv)"),
      source: str('Source principale des leads (lien sans paramètre)'),
      sources: { type: 'array', items: { type: 'object' }, description: "Sources supplémentaires [{name}] : un lien par source (/capture/<slug>?src=<clé>), vues/leads/CA comptés par source" },
      landing_title: str('Titre de la landing'), landing_subtitle: str('Sous-titre'),
      landing_video_url: str('URL vidéo de la landing'), booking_duration: num('Durée du RDV en minutes'),
      booking_with: str("'closer' | 'setter'"), booking_assign_mode: str("'all_role' | 'specific' | 'multiple'"),
      booking_assigned_members: { type: 'array', items: { type: 'string' }, description: 'Ids membres si specific/multiple' },
      formula_id: str('Formule rattachée'), email_required: bool('Email obligatoire'), phone_required: bool('Téléphone obligatoire'),
      confirmation_page: { type: 'object', description: "Page de confirmation personnalisée (même format que l'outil campaign_confirmation_page ; enabled=true pour l'activer)" },
    }, ['name']),
  },
  {
    name: 'campaign_update',
    description: "Met à jour une campagne (patch partiel : name, is_active, landing_*, booking_*, capture_type, confirmation_page…). Pour modifier finement la page de confirmation (boutons, sections, vidéos, questions), préférer l'outil campaign_confirmation_page.",
    inputSchema: obj({ id: str('Id de la campagne'), patch: obj({}, undefined) }, ['id', 'patch']),
  },
  {
    name: 'campaign_delete',
    description: 'Supprime définitivement une campagne. Exige confirm=true.',
    inputSchema: obj({ id: str('Id de la campagne'), confirm: bool('Doit être true') }, ['id']),
  },
  {
    name: 'campaign_questionnaire',
    description: "Lit ou enregistre le questionnaire de qualification d'une campagne. question_type : 'text' | 'multiple_choice' | 'select' | 'number'. Les réponses éliminatoires disqualifient le lead.",
    inputSchema: obj({
      campaign_id: str('Id de la campagne'), action: str("'get' (défaut) | 'save'"),
      enabled: bool('Questionnaire actif'), required: bool('Obligatoire'), qualifying: bool('Sert à la qualification'),
      max_eliminatory: num('Nb max de réponses éliminatoires tolérées'),
      questions: { type: 'array', description: '[{question_text, question_type, is_required, options[], eliminatory_answers[], counts_in_scoring}]', items: { type: 'object' } },
    }, ['campaign_id']),
  },
  {
    name: 'campaign_confirmation_page',
    description: "Lit, crée et modifie la PAGE DE CONFIRMATION personnalisée d'une campagne (affichée après la prise de RDV / l'inscription). Contenu : enabled (bool — false = page standard), title, message, show_recap (date/heure du RDV), bg_color et accent_color (#rrggbb), video_url + video_title (vidéo de confirmation : YouTube, Loom, Vimeo, Wistia), sections (sections de vidéos, ex. « Éducation » : {id,title,videos:[{id,url,title}]}), buttons ({id,label,url,bg_color,text_color,new_tab}), questionnaire avant RDV ({enabled,title,intro,questions:[{id,label,type,options[],required}]}, type : text | textarea | yes_no | select | multiple_choice — réponses enregistrées sur la fiche prospect), block_order (ordre d'affichage des blocs 'sections' | 'questionnaire' | 'buttons'). Actions : get (défaut) ; update (patch : scalaires, listes complètes remplacées, questionnaire fusionné) ; add_button / update_button / remove_button (button, button_id) ; add_section / update_section / remove_section (section, section_id) ; add_video / remove_video (section_id, video, video_id) ; add_question / update_question / remove_question (question, question_id). Pense à enabled=true pour activer la page. Renvoie la config complète avec les ids.",
    inputSchema: obj({
      campaign_id: str('Id de la campagne'),
      action: str("'get' (défaut) | 'update' | 'add_button' | 'update_button' | 'remove_button' | 'add_section' | 'update_section' | 'remove_section' | 'add_video' | 'remove_video' | 'add_question' | 'update_question' | 'remove_question'"),
      patch: { type: 'object', description: "Pour update : {enabled, title, message, show_recap, bg_color, accent_color, video_url, video_title, buttons[], sections[], block_order[], questionnaire{}}" },
      button: { type: 'object', description: '{label, url, bg_color, text_color, new_tab}' },
      button_id: str('Id du bouton (update/remove)'),
      section: { type: 'object', description: "{title, videos:[{url, title}]}" },
      section_id: str('Id de la section'),
      video: { type: 'object', description: '{url, title}' },
      video_id: str('Id de la vidéo (remove_video)'),
      question: { type: 'object', description: "{label, type: 'text'|'textarea'|'yes_no'|'select'|'multiple_choice', options[], required}" },
      question_id: str('Id de la question (update/remove)'),
    }, ['campaign_id']),
  },
  {
    name: 'campaign_funnel',
    description: "Tracking du parcours d'une campagne : nombre de visites, entonnoir étape par étape (view → info_started → info_done → questionnaire_started → questionnaire_done → booking → slot_selected → payment → done) avec le nombre de visiteurs qui s'arrêtent à chaque étape (stopped), questionnaire de qualification question par question (answered = ont répondu, stopped = se sont arrêtés à cette question), et page de confirmation personnalisée : par vidéo (started, avg_watched en secondes, avg_pct, completed = vue à ≥ 90 %, measurable = false pour Loom/Wistia) et entonnoir du questionnaire avant RDV. Période via days (défaut 30, 0 = tout).",
    inputSchema: obj({ campaign_id: str('Id de la campagne'), days: num('Période en jours (défaut 30, 0 = tout l\'historique)') }, ['campaign_id']),
  },
  {
    name: 'booking_links_manage',
    description: "Gère les liens de booking (pages publiques /book/<slug> reliées au CRM). Actions : list, create (label requis, duration en min, team_member_id pour l'attribuer à un membre), update (patch), delete.",
    inputSchema: obj({
      action: str("'list' (défaut) | 'create' | 'update' | 'delete'"),
      id: str('Id du lien (update/delete)'), label: str('Nom du lien (create)'),
      duration: num('Durée en minutes (défaut 30)'), description: str('Description affichée'),
      team_member_id: str('Membre attribué (null = propriétaire)'), patch: obj({}, undefined),
    }),
  },
  {
    name: 'appointments_list',
    description: "Liste les rendez-vous (avec prospect et campagne). Filtres : status (upcoming, confirmed, pending, completed, cancelled, noshow), from/to (YYYY-MM-DD). **Utilise date_paris et heure_paris, pas date/time** : ces derniers portent parfois l'heure du prospect et non celle de Thomas.",
    inputSchema: obj({ status: str('Filtrer par statut'), from: str('Date min YYYY-MM-DD'), to: str('Date max YYYY-MM-DD'), limit: num('Max 200, défaut 50') }),
  },
  {
    name: 'appointment_create',
    description: 'Crée un rendez-vous (heure en Europe/Paris), optionnellement lié à un prospect et assigné à un membre.',
    inputSchema: obj({
      date: str('YYYY-MM-DD'), time: str('HH:MM (Europe/Paris)'), duration: num('Minutes, défaut 30'),
      title: str('Titre'), prospect_id: num('Id du prospect'), assigned_to: str('Membre assigné (user_id)'), notes: str('Notes'),
    }, ['date', 'time']),
  },
  {
    name: 'agenda_day',
    description: "Agenda reel d'une journee : RDV du CRM, evenements Google Agenda (blocages personnels compris), disponibilites declarees et creneaux reellement proposables. A utiliser AVANT de proposer ou confirmer un horaire : appointments_list seul ne voit pas les blocages personnels. `creneaux_libres` tient deja compte des heures d'ouverture du jour, des absences, du delai minimum avant reservation et du maximum de RDV par jour — une liste vide veut dire qu'il n'y a rien a proposer, pas qu'il faut chercher ailleurs dans la journee. `disponibilites` donne les fenetres brutes, `avertissement` dit pourquoi une journee est fermee.",
    inputSchema: obj({ date: str('YYYY-MM-DD') }, ['date']),
  },
  {
    name: 'appointment_cancel',
    description: "Annule un rendez-vous (même logique que l'app : statut, notifications).",
    inputSchema: obj({ appointment_id: str('Id du RDV') }, ['appointment_id']),
  },
  {
    name: 'appointment_reschedule',
    description: 'Reprogramme un rendez-vous à une nouvelle date/heure (Europe/Paris), avec les notifications de l\'app.',
    inputSchema: obj({ appointment_id: str('Id du RDV'), date: str('YYYY-MM-DD'), time: str('HH:MM') }, ['appointment_id', 'date', 'time']),
  },
  {
    name: 'appointment_reassign',
    description: "Réassigne un rendez-vous à un autre membre de l'équipe (ou au propriétaire).",
    inputSchema: obj({ appointment_id: str('Id du RDV'), new_assigned_to: str('user_id du nouveau membre') }, ['appointment_id', 'new_assigned_to']),
  },
  {
    name: 'relances_config_get',
    description: "Configuration des relances : délais 'Contacté' (digest au closer), séquence email 'No Show' (au prospect, max 7), et liens de booking disponibles pour les emails.",
    inputSchema: obj({}),
  },
  {
    name: 'contacted_reminders_set',
    description: "Remplace les délais de relance 'Contacté' (intervalles en jours, 1-60). kind = message (défaut : relances par message) ou call (relances d'appel, pour les prospects contactés par appel). Ex : [1,3] = demain, puis 3 jours après.",
    inputSchema: obj({ days: { type: 'array', items: { type: 'number' } }, kind: { type: 'string', enum: ['message', 'call'], description: "Séquence : message (défaut) ou call" } }, ['days']),
  },
  {
    name: 'noshow_relances_set',
    description: "Remplace la séquence d'emails 'No Show' (max 7). Relance 1 : delay_days après le passage en No Show ; relances 2+ : delay_days après la 1re relance. body accepte {{lead_name}}. booking_link_id ajoute un bouton de réservation relié au CRM.",
    inputSchema: obj({
      relances: {
        type: 'array', maxItems: 7,
        items: obj({ delay_days: num('Délai en jours'), subject: str('Objet'), body: str('Corps (texte, {{lead_name}} disponible)'), booking_link_id: str('Lien de booking (optionnel)') }, ['delay_days']),
      },
    }, ['relances']),
  },
  {
    name: 'reminders_manage',
    description: "Rappels liés aux prospects. Actions : list (done true/false), create (prospect_id, title, date YYYY-MM-DD, time HH:MM optionnel — avec heure : email automatique 5 min avant), complete, delete.",
    inputSchema: obj({
      action: str("'list' (défaut) | 'create' | 'complete' | 'delete'"),
      id: num('Id du rappel (complete/delete)'), prospect_id: num('Id du prospect (create)'),
      title: str('Titre (create)'), description: str('Description'), date: str('YYYY-MM-DD'), time: str('HH:MM Europe/Paris (optionnel)'),
      assigned_to: str('Membre destinataire'), done: bool('Filtre list'), limit: num('Max 200'),
    }),
  },
  {
    name: 'team_manage',
    description: "Gère l'équipe. Actions : invite (génère un lien d'invitation valable 7 jours ; role : 'Closer' | 'Setter' | 'Setter-Closer' | 'Head of Sales' | 'Admin'), update_member (patch : role, team_id, owner_assignable, can_manage_campaigns), create_team (name).",
    inputSchema: obj({
      action: str("'invite' | 'update_member' | 'create_team'"),
      role: str('Rôle pour invite'), member_id: str('Id business_team_members pour update_member'),
      patch: obj({}, undefined), name: str('Nom de la team pour create_team'),
    }, ['action']),
  },
  {
    name: 'formulas_manage',
    description: "Formules / offres commerciales. Actions : list, create (name, price en €, billing_type 'one_time' | 'subscription'), update (id + patch), delete (id).",
    inputSchema: obj({
      action: str("'list' (défaut) | 'create' | 'update' | 'delete'"),
      id: str('Id (update/delete)'), name: str('Nom'), price: num('Prix en €'),
      description: str('Description'), pitch: str('Pitch de vente'), billing_type: str("'one_time' | 'subscription'"),
      billing_interval: str("'month' | 'year' (si subscription)"), yearly_price: num('Prix annuel'), patch: obj({}, undefined),
    }),
  },
  {
    name: 'objectives_manage',
    description: "Objectifs d'équipe. Actions : list, create (label, metric, target_value, period, scope, assignation), update, delete.",
    inputSchema: obj({
      action: str("'list' (défaut) | 'create' | 'update' | 'delete'"),
      id: str('Id (update/delete)'), label: str('Libellé'), metric: str('Métrique mesurée'),
      target_value: num('Valeur cible'), period: str('Période'), deadline: str('Échéance'),
      scope: str('Portée'), assigned_to: str('Assigné à'), assigned_to_role: str('Ou par rôle'),
      assigned_to_members: { type: 'array', items: { type: 'string' } }, description: str('Description'), patch: obj({}, undefined),
    }),
  },
  {
    name: 'sources_manage',
    description: "Sources d'acquisition personnalisées (en plus de Insta, LinkedIn, ADS, Organique). Actions : list, create (name).",
    inputSchema: obj({ action: str("'list' (défaut) | 'create'"), name: str('Nom de la source') }),
  },
  {
    name: 'forms_manage',
    description: "Formulaires type Tally (pages publiques /f/<slug>, une question par écran, transitions animées). Actions : list, get (blocs complets avec leurs ids/ref), create (name + optionnellement blocks/crm/settings dans le MÊME appel), update (id + champs à modifier ; `blocks` REMPLACE toute la liste), update_blocks (id + block_updates : modifie des blocs précis sans toucher aux autres), delete (confirm=true), responses. PRÉCAPTURE automatique : dès qu'un email ou téléphone valide est saisi, le lead est capturé — fiche prospect créée/complétée SI crm_enabled — avec toutes les réponses déjà remplies, même sans aller au bout. Blocs de SAISIE : short_text, long_text, email (validé), phone (validé, indicatifs internationaux), number, url, date, select, single_choice, multiple_choice (min_choices / max_choices bloquants), rating, linear_scale, yes_no (valeurs « Oui » / « Non »), consent (case à cocher unique : text = phrase de consentement, placeholder = libellé à côté de la case, défaut « J'accepte » ; required=true → doit être cochée pour envoyer), hidden (key=paramètre d'URL). Blocs de CONTENU : heading, subheading, paragraph, divider, image (url), video (YouTube/Vimeo/Drive/mp4 ; required + min_watch=secondes → visionnage OBLIGATOIRE avant de continuer, miniature affichée), page_break (nouvelle étape). QUESTIONS CONDITIONNELLES : donne un `ref` court à la question source (ex. 'montre') et mets sur le bloc dépendant conditional={source_ref:'montre', operator:'in', values:['Autre']} — ça marche dans le même appel create. La source doit être placée AVANT le bloc et être de type select / single_choice / multiple_choice / yes_no (in, not_in, answered) ou number / rating / linear_scale / video (gte, lte, between, answered). Sur un multiple_choice, 'in' = au moins une des cases cochées est dans values. Un bloc dont la source est masquée est masqué aussi (cascade) et les réponses aux blocs masqués ne sont pas enregistrées. IDS : un bloc garde son id s'il est fourni ; en update, un bloc sans id reprend l'id d'un bloc existant de même ref, ou de même type + même libellé — sinon il devient une NOUVELLE question (réponses passées non rattachées). Toute écriture est vérifiée : condition orpheline, valeur absente des options, source mal placée → erreur détaillée, rien n'est enregistré. CRM : passer crm_enabled=true suffit, le mapping email/téléphone/nom est déduit automatiquement des types de blocs.",
    inputSchema: obj({
      action: str("'list' (défaut) | 'get' | 'create' | 'update' | 'update_blocks' | 'delete' | 'responses'"),
      id: str('Id du formulaire (uuid) (get/update/update_blocks/delete/responses)'),
      name: str('Nom du formulaire (create ; modifiable en update)'),
      description: str('Description affichée en tête'),
      blocks: {
        type: 'array',
        description: "Liste ordonnée COMPLÈTE des blocs (create/update). Fournir l'id d'un bloc existant pour le conserver.",
        items: obj({
          id: str("Id d'un bloc existant à conserver (update). Laisser vide pour une nouvelle question."),
          ref: str("Référence courte et unique choisie par toi (ex. 'montre', 'sport_freq'), pour cibler ce bloc dans conditional.source_ref ou block_updates. Conservée en base."),
          type: str('Type de bloc (voir description du tool)'),
          text: str('Libellé de la question (saisie) ou contenu (heading/paragraph…)'),
          required: bool('Champ obligatoire (consent : doit être cochée)'),
          description: str('Sous-texte optionnel'),
          placeholder: str('Placeholder'),
          options: { type: 'array', items: { type: 'string' }, description: 'select / single_choice / multiple_choice' },
          min_choices: num('multiple_choice : nombre minimum de cases à cocher (si répondu)'),
          max_choices: num('multiple_choice : nombre maximum de cases à cocher (bloquant)'),
          min: num('Borne basse (linear_scale)'),
          max: num("Borne haute (linear_scale) / nb d'icônes (rating)"),
          min_label: str('Légende du bas (linear_scale)'),
          max_label: str('Légende du haut (linear_scale)'),
          url: str('URL (image / video)'),
          min_watch: num('Secondes de visionnage obligatoires (video, avec required=true)'),
          key: str("Paramètre d'URL lu (hidden)"),
          conditional: obj({
            source_ref: str("ref (ou id) de la question source, placée AVANT ce bloc"),
            source_id: str('Id de la question source (alternative à source_ref)'),
            operator: str("'in' | 'not_in' | 'answered' (choix) ; 'gte' | 'lte' | 'between' | 'answered' (numérique)"),
            values: { type: 'array', items: { type: ['string', 'number'] }, description: "Valeurs déclenchantes : options EXACTES de la source (in/not_in), [n] (gte/lte), [min,max] (between)" },
            enabled: bool('Défaut true'),
          }),
        }, ['type']),
      },
      block_updates: {
        type: 'array',
        description: "update_blocks : [{ id ou ref du bloc, puis les seuls champs à changer (text, options, required, max_choices, conditional…) }]. conditional=null retire la condition.",
        items: { type: 'object' },
      },
      settings: obj({
        submit_label: str('Texte du bouton d\'envoi (défaut « Envoyer »)'),
        thankyou_title: str('Titre de la page de remerciement'),
        thankyou_text: str('Texte de la page de remerciement'),
        redirect_url: str('URL de redirection après envoi (prioritaire sur la page de remerciement) ; null pour aucune'),
        show_progress: bool('Barre de progression sur les formulaires multi-étapes'),
        accent_color: str('Couleur d\'accent hex (#RRGGBB)'),
        one_at_a_time: bool('Une question par écran'),
      }),
      is_active: bool('Formulaire en ligne (accepte les réponses)'),
      crm_enabled: bool('Relier au CRM : crée une fiche prospect (mapping email/tél/nom auto)'),
      crm_stage: str("Étape des prospects créés (défaut 'prospect')"),
      crm_source: str('Source des prospects créés'),
      crm_campaign_id: str('Campagne à rattacher (uuid, optionnel)'),
      notify_enabled: bool('Notifier par email à chaque réponse'),
      notify_email: str('Email de notification'),
      confirm: bool('Requis pour delete'),
    }),
  },
  {
    name: 'tracking_links_manage',
    description: "Liens de tracking courts (/t/<slug>, page Acquisition) : redirection vers une destination en enregistrant chaque clic (pays, visiteurs uniques/récurrents, referrer, temps sur page). Actions : list, create (name + destination_url [+ sources]), update (name / is_active / sources), delete (confirm=true), stats (id → clics, pays, récurrence, clics par source). sources = [{name}] : un lien par source (/t/<slug>?s=<clé>), le lien sans paramètre reste le lien principal.",
    inputSchema: obj({
      action: str("'list' (défaut) | 'create' | 'update' | 'delete' | 'stats'"),
      id: str('Id du lien (update/delete/stats)'), name: str('Nom du lien'),
      destination_url: str('URL de destination (create)'), is_active: bool('Activer/désactiver (update)'),
      sources: { type: 'array', items: { type: 'object' }, description: 'Sources [{name}] (create/update) : remplace la liste ; garder les {key,name} existants pour ne pas casser les liens déjà partagés' },
      confirm: bool('Requis pour delete'),
    }),
  },
  {
    name: 'acquisition_stats',
    description: 'Statistiques d\'acquisition par campagne (vues, leads, conversion, no-shows, et bySource : détail par source/lien).',
    inputSchema: obj({}),
  },
]

// ───────── JSON-RPC ─────────

async function handleMessage(msg, ctx) {
  if (!msg || msg.jsonrpc !== '2.0' || !msg.method) return undefined
  const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result })
  const fail = (code, message) => ({ jsonrpc: '2.0', id: msg.id, error: { code, message } })
  if (msg.id === undefined || msg.id === null) return undefined // notification
  switch (msg.method) {
    case 'initialize':
      return reply({
        protocolVersion: (msg.params && msg.params.protocolVersion) || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'closeos-business', version: '1.0.0' },
      })
    case 'ping':
      return reply({})
    case 'tools/list':
      return reply({ tools: TOOLS })
    case 'tools/call': {
      const name = msg.params && msg.params.name
      const args = (msg.params && msg.params.arguments) || {}
      const fn = impl[name]
      if (!fn) return fail(-32602, `Outil inconnu : ${name}`)
      try {
        const out = await fn(ctx, args)
        return reply({ content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] })
      } catch (e) {
        return reply({ content: [{ type: 'text', text: 'Erreur : ' + (e.message || String(e)) }], isError: true })
      }
    }
    default:
      return fail(-32601, `Méthode inconnue : ${msg.method}`)
  }
}

// ───────── Handler HTTP (Vercel) ─────────

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization, mcp-session-id, mcp-protocol-version')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  if (req.method === 'OPTIONS') return res.status(204).end()

  // Clé cos_ en query (?key=) ou en Bearer
  const key = String(
    (req.query && req.query.key) ||
    String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''),
  ).trim()

  let owner
  try {
    owner = await resolveOwner(key)
  } catch (e) {
    return res.status(e.http || 401).json({ error: e.message || 'unauthorized' })
  }
  const ctx = { owner, base: selfBaseUrl(req) }

  if (req.method === 'GET') return res.status(405).json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'SSE non supporté (stateless)' } })
  if (req.method !== 'POST') return res.status(405).end()

  let body = req.body
  if (typeof body === 'string') { try { body = JSON.parse(body) } catch { body = null } }
  if (!body) return res.status(400).json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON invalide' } })

  try {
    const batch = Array.isArray(body)
    const messages = batch ? body : [body]
    const out = []
    for (const m of messages) { const r = await handleMessage(m, ctx); if (r !== undefined) out.push(r) }
    if (out.length === 0) return res.status(202).end()
    res.setHeader('Content-Type', 'application/json')
    return res.status(200).json(batch ? out : out[0])
  } catch (e) {
    return res.status(500).json({ jsonrpc: '2.0', id: null, error: { code: -32603, message: e.message || 'Erreur interne' } })
  }
}
