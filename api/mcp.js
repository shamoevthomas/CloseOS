// ─────────────────────────────────────────────────────────────────────────────
// CloseOS Sign — serveur MCP (Model Context Protocol) pour Claude.ai.
// Transport : Streamable HTTP (JSON-RPC sur POST), stateless (serverless Vercel).
// Auth : clé MCP du propriétaire (sign_users.mcp_key_hash = SHA-256 de la clé), passée en
//   en-tête `Authorization: Bearer <clé>` ou dans l'URL du connecteur
//   https://sign.closeos.fr/api/mcp/<clé> (les connecteurs Claude ne savent passer que l'URL).
//
// AUCUNE dépendance npm importée (pattern éprouvé, cf. ClosersLab) : on tape Supabase en
// REST via fetch() → la fonction ne peut pas crasher au chargement (le bundling de
// @modelcontextprotocol/sdk + pdf-lib faisait échouer l'invocation Vercel).
//
// GARDE-FOU : ne crée QUE des brouillons (status='draft') et refuse de modifier un contrat
// envoyé/signé/verrouillé. Multi-comptes : chaque clé agit pour son seul propriétaire, via la
// clé service-role et un filtre user_id explicite sur chaque requête.
// Note PDF : pages et texte sont lus par api/_lib/sign-pdf.js (bibliothèques chargées à la demande) ;
// si la lecture échoue, repli sur un compte approximatif et des pages A4 (794×1122 px).
// Import, pose de champs, envoi, statut, déblocage et nouveau lien passent par la couche de
// service partagée avec l'API REST (api/_lib/sign-service.js).
// ─────────────────────────────────────────────────────────────────────────────

import { AsyncLocalStorage } from 'node:async_hooks'
import { corsOrigin, extractMcpKey, hashMcpKey } from './_lib/sign-security.js'
import * as svc from './_lib/sign-service.js'
import { measurePdf, readPdfLayout } from './_lib/sign-pdf.js'

export const config = { maxDuration: 30 }

// Contexte propriétaire propre à chaque requête (multi-comptes, isolé même si l'instance
// serverless est réutilisée pour plusieurs requêtes concurrentes).
const als = new AsyncLocalStorage()

const SB_URL = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '')
const SB_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const APP_URL = (process.env.SIGN_APP_URL || 'https://sign.closeos.fr').trim().replace(/\/+$/, '')
const REST = `${SB_URL}/rest/v1`

// ───────── Supabase REST (service-role → bypass RLS) ─────────
function H(extra) {
  return { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'content-type': 'application/json', ...(extra || {}) }
}
async function sbSelect(pathAndQuery) {
  if (!SB_URL || !SB_KEY) throw new Error('Configuration serveur incomplète (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY manquant).')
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
async function sbUpdate(table, query, patch) {
  const r = await fetch(`${REST}/${table}?${query}`, { method: 'PATCH', headers: H({ Prefer: 'return=minimal' }), body: JSON.stringify(patch) })
  if (!r.ok) throw new Error(`Supabase update (${r.status}) : ${await r.text()}`)
}
async function sbDelete(table, query) {
  const r = await fetch(`${REST}/${table}?${query}`, { method: 'DELETE', headers: H({ Prefer: 'return=minimal' }) })
  if (!r.ok) throw new Error(`Supabase delete (${r.status}) : ${await r.text()}`)
}

// Contexte propriétaire PAR REQUÊTE (multi-comptes, sûr en concurrence via AsyncLocalStorage).
async function ownerId() {
  const s = als.getStore()
  if (!s || !s.ownerId) throw new Error('Compte MCP non résolu (clé invalide).')
  return s.ownerId
}
function ownerEmailCtx() { const s = als.getStore(); return (s && s.ownerEmail) || '' }
// Contexte de la couche de service : PDF en base64 dans la ligne (éditeur actuel), aucun email.
async function svcCtx() {
  return { ownerId: await ownerId(), ownerEmail: ownerEmailCtx(), via: 'mcp', appUrl: APP_URL, storage: 'inline', measurePdf, readPdfLayout }
}

// Résout le propriétaire à partir de sa clé : recherche par empreinte SHA-256 (sign_users.mcp_key_hash).
// Repli transitoire sur l'ancienne colonne en clair, le temps que la migration 20260927_sign_security
// convertisse les clés existantes ; il ne trouve plus rien une fois la migration appliquée.
async function resolveOwnerByKey(key) {
  if (!key || key.length < 16) return null
  let rows = null
  try {
    rows = await sbSelect(`sign_users?mcp_key_hash=eq.${hashMcpKey(key)}&select=id,email&limit=1`)
  } catch { rows = null } // colonne absente tant que la migration n'est pas appliquée
  if (!rows || !rows[0]) rows = await sbSelect(`sign_users?mcp_key=eq.${encodeURIComponent(key)}&select=id,email&limit=1`)
  if (rows && rows[0]) return { ownerId: rows[0].id, ownerEmail: rows[0].email || '' }
  return null
}
async function getOwnedContract(id, cols) {
  const uid = await ownerId()
  const rows = await sbSelect(`sign_contracts?id=eq.${encodeURIComponent(id)}&select=${cols}&limit=1`)
  if (!rows || !rows[0]) throw new Error(`Contrat ${id} introuvable.`)
  const c = rows[0]
  if (c.user_id !== uid) throw new Error(`Le contrat ${id} n'appartient pas à ton compte.`)
  return c
}
async function getOwnedFolder(id) {
  const uid = await ownerId()
  const rows = await sbSelect(`sign_contract_folders?id=eq.${encodeURIComponent(id)}&select=id,user_id,name,parent_id&limit=1`)
  if (!rows || !rows[0]) throw new Error(`Dossier ${id} introuvable.`)
  if (rows[0].user_id !== uid) throw new Error(`Le dossier ${id} n'appartient pas à ton compte.`)
  return rows[0]
}

// Token aléatoire (Web Crypto global, zéro import).
function randHex(bytes) {
  const a = new Uint8Array(bytes)
  crypto.getRandomValues(a)
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('')
}

// Valeur à écrire dans un champ 'owner' selon son type (signature + préremplissage profil).
function ownerFieldValue(type, signature, prof, today) {
  switch (type) {
    case 'signature': case 'initials': return signature
    case 'name': return prof.full_name || null
    case 'email': return prof.email || null
    case 'tel': return prof.phone || null
    case 'address': return prof.address || null
    case 'city': return prof.city || null
    case 'siret': return prof.siret || null
    case 'siren': return prof.siren || null
    case 'tva': return prof.tva || null
    case 'company_id': return prof.company_id || null
    case 'ape': return prof.ape || null
    case 'date': return today.toLocaleDateString('fr-FR')
    case 'time': return today.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
    case 'checkbox': return '1'
    default: return null
  }
}

const VERIF_METHODS = new Set(['none', 'email', 'sms', 'email_sms', 'pay'])

// ───────── Implémentation des outils ─────────
async function assertOwnsTemplateMcp(uid, templateId) {
  const rows = await sbSelect(`sign_contracts?id=eq.${encodeURIComponent(templateId)}&select=id,user_id,is_template,title&limit=1`)
  if (!rows || !rows[0]) throw new Error(`Modèle ${templateId} introuvable.`)
  if (!rows[0].is_template) throw new Error(`Le contrat ${templateId} n'est pas un modèle (template).`)
  if (rows[0].user_id !== uid) throw new Error(`Ce modèle ne t'appartient pas.`)
  return rows[0]
}
async function resolveTeamMemberMcp(uid, args) {
  if (args.team_member_id) {
    const rows = await sbSelect(`sign_team_members?id=eq.${encodeURIComponent(args.team_member_id)}&select=id,owner_id,email&limit=1`)
    if (!rows || !rows[0]) throw new Error(`Équipier introuvable.`)
    if (rows[0].owner_id !== uid) throw new Error(`Cet équipier n'appartient pas à ton équipe.`)
    return rows[0]
  }
  if (args.member_email) {
    const rows = await sbSelect(`sign_team_members?owner_id=eq.${uid}&email=ilike.${encodeURIComponent(String(args.member_email).trim())}&select=id,owner_id,email&limit=1`)
    if (!rows || !rows[0]) throw new Error(`Aucun équipier avec l'email ${args.member_email} dans ton équipe.`)
    return rows[0]
  }
  throw new Error('Fournir team_member_id ou member_email.')
}

const impl = {
  async sign_list_templates(args) {
    const uid = await ownerId()
    const limit = Math.min(Math.max(Number(args.limit) || 100, 1), 200)
    const rows = await sbSelect(`sign_contracts?user_id=eq.${uid}&is_template=eq.true&select=id,title,created_at&order=title.asc&limit=${limit}`)
    return { count: (rows || []).length, templates: rows || [] }
  },
  async sign_list_team(args) {
    const uid = await ownerId()
    let q = `sign_team_members?owner_id=eq.${uid}&select=id,first_name,last_name,email,status,source,created_at&order=created_at.asc`
    if (!args.include_revoked) q += `&status=neq.revoked`
    const rows = await sbSelect(q)
    const members = (rows || []).map((m) => ({ id: m.id, name: `${m.first_name || ''} ${m.last_name || ''}`.trim() || m.email, email: m.email, status: m.status, source: m.source }))
    return { count: members.length, members }
  },
  async sign_assign_template(args) {
    const uid = await ownerId()
    const tpl = await assertOwnsTemplateMcp(uid, args.template_id)
    const member = await resolveTeamMemberMcp(uid, args)
    try {
      await sbInsert('sign_template_members', [{ template_id: args.template_id, team_member_id: member.id }], false)
    } catch (e) {
      const m = String(e.message || '')
      if (!m.includes('23505') && !m.toLowerCase().includes('duplicate')) throw e
      return { assigned: true, already: true, template: { id: tpl.id, title: tpl.title }, member: { id: member.id, email: member.email } }
    }
    return { assigned: true, template: { id: tpl.id, title: tpl.title }, member: { id: member.id, email: member.email } }
  },
  async sign_unassign_template(args) {
    const uid = await ownerId()
    await assertOwnsTemplateMcp(uid, args.template_id)
    const member = await resolveTeamMemberMcp(uid, args)
    await sbDelete('sign_template_members', `template_id=eq.${args.template_id}&team_member_id=eq.${member.id}`)
    return { unassigned: true, template_id: args.template_id, member: { id: member.id, email: member.email } }
  },
  async sign_import_contract(args) {
    const contract = await svc.createContract(await svcCtx(), args)
    return {
      contract_id: contract.id, status: contract.status, source_type: contract.source_type,
      page_count: contract.page_count, pages: svc.pageGeometry(contract).map((p) => ({ page: p.page, width_px: p.width_px, height_px: p.height_px })),
      editor_url: `${APP_URL}/sign/app/contrat/${contract.id}`,
      next: 'Pour un PDF : sign_read_document pour lire les pages, puis sign_place_fields (anchor_text recommandé).',
    }
  },

  async sign_place_fields(args) {
    if (!args.contract_id) throw new Error('contract_id requis.')
    await getOwnedContract(args.contract_id, 'id,user_id')
    const out = await svc.placeFields(await svcCtx(), args.contract_id, args)
    return { ...out, editor_url: `${APP_URL}/sign/app/contrat/${out.contract_id}`, note: "Si le contrat est ouvert dans l'éditeur, l'onglet doit être rechargé avant toute modification, sinon il écrase ces champs." }
  },

  async sign_read_document(args) {
    if (!args.contract_id) throw new Error('contract_id requis.')
    await getOwnedContract(args.contract_id, 'id,user_id')
    return await svc.readDocument(await svcCtx(), args.contract_id, args.page)
  },

  async sign_get_status(args) {
    if (!args.contract_id) throw new Error('contract_id requis.')
    await getOwnedContract(args.contract_id, 'id,user_id')
    const c = await svc.getContract(await svcCtx(), args.contract_id)
    const allSigned = c.signers.length > 0 && c.signers.every((s) => s.status === 'signed')
    return {
      contract_id: c.id, title: c.title, status: c.status, fully_signed: c.completed || allSigned,
      signed_at: c.signed_at, sent_at: c.sent_at, viewed_at: c.viewed_at, field_count: c.fields.length,
      signers: c.signers.map((s) => ({ index: s.index, name: s.name, email: s.email, status: s.status, signed: s.status === 'signed', viewed_at: s.viewed_at, signed_at: s.signed_at, verification_locked: s.verification_locked, link_expires_at: s.link_expires_at })),
    }
  },

  async sign_list_contracts(args) {
    const uid = await ownerId()
    const limit = Math.min(Math.max(Number(args.limit) || 25, 1), 100)
    let q = `sign_contracts?user_id=eq.${uid}&is_template=is.false&select=id,title,status,signer_count,created_at,updated_at,signed_at&order=created_at.desc&limit=${limit}`
    if (args.status) q += `&status=eq.${encodeURIComponent(args.status)}`
    const rows = await sbSelect(q)
    return { count: (rows || []).length, contracts: rows || [] }
  },

  async sign_get_contract(args) {
    if (!args.contract_id) throw new Error('contract_id requis.')
    const c = await getOwnedContract(args.contract_id, 'id,user_id,title,status,source_type,page_count,page_sizes,pdf_path,signer_count,signing_order,locked,created_at,updated_at')
    const layout = await svc.contractLayout(await svcCtx(), c)
    const pages = layout.pages.map((p) => ({ page: p.page, width_px: p.width_px, height_px: p.height_px }))
    const signers = await sbSelect(`sign_contract_signers?contract_id=eq.${c.id}&select=signer_index,name,email,phone,status,signed_at&order=signer_index.asc`)
    const fields = await sbSelect(`sign_contract_fields?contract_id=eq.${c.id}&select=id,field_type,page,pos_x,pos_y,width,height,assignee,signer_index,label,value,placement&order=sort_order.asc`)
    return {
      contract: { id: c.id, title: c.title, status: c.status, source_type: c.source_type, page_count: pages.length, signer_count: c.signer_count, signing_order: c.signing_order, locked: c.locked, created_at: c.created_at, updated_at: c.updated_at },
      pages, signers: signers || [],
      fields: (fields || []).map((f) => ({ id: f.id, type: f.field_type, page: f.page, x: f.pos_x, y: f.pos_y, w: f.width, h: f.height, assignee: f.assignee, signer_index: f.signer_index, label: f.label, value: String(f.value ?? '').startsWith('data:') ? '[image de signature]' : f.value, placement: f.placement })),
      editor_url: `${APP_URL}/sign/app/contrat/${c.id}`,
    }
  },

  // ── Configuration (vérification, paiement, modèle, ordre, signataires) ──
  async sign_configure_contract(args) {
    if (!args.contract_id) throw new Error('contract_id requis.')
    const c = await getOwnedContract(args.contract_id, 'id,user_id,status,locked,signer_count')
    if (c.locked) throw new Error('Contrat verrouillé (déjà signé côté propriétaire).')
    const patch = {}
    const vm = args.verification_method
    if (vm) { if (!VERIF_METHODS.has(vm)) throw new Error('verification_method invalide (none|email|sms|email_sms|pay).'); patch.verification_method = vm }
    if (args.is_template !== undefined) patch.is_template = !!args.is_template
    if (args.signing_order) { if (!['parallel', 'sequential'].includes(args.signing_order)) throw new Error('signing_order invalide (parallel|sequential).'); patch.signing_order = args.signing_order }
    if (args.payment && typeof args.payment === 'object') {
      const p = args.payment
      patch.payment_enabled = true
      if (p.mode) { if (!['one_shot', 'subscription'].includes(p.mode)) throw new Error('payment.mode invalide (one_shot|subscription).'); patch.payment_mode = p.mode }
      if (p.amount != null) patch.payment_amount = Math.round(Number(p.amount) * 100) // euros → centimes
      if (p.interval) patch.payment_interval = p.interval
      if (p.duration_months != null) patch.payment_duration_months = p.duration_months
      if (p.trial_days != null) patch.payment_trial_days = p.trial_days
      if (p.tva_rate != null) patch.payment_tva_rate = p.tva_rate
      if (p.currency) patch.currency = p.currency
      if (!patch.verification_method) patch.verification_method = 'pay'
    } else if (args.payment === false) {
      patch.payment_enabled = false
    }
    if (Array.isArray(args.signers) && args.signers.length) {
      const n = args.signers.length
      patch.signer_count = n
      const existing = await sbSelect(`sign_contract_signers?contract_id=eq.${c.id}&select=signer_index`)
      const have = new Set((existing || []).map((s) => s.signer_index))
      const toCreate = []
      for (let i = 1; i <= n; i++) if (!have.has(i)) toCreate.push({ contract_id: c.id, signer_index: i, status: 'pending' })
      if (toCreate.length) await sbInsert('sign_contract_signers', toCreate)
      const method = patch.verification_method || vm
      for (let i = 0; i < n; i++) {
        const s = args.signers[i]
        const ps = { name: s.name ?? null, email: s.email ?? null }
        if (s.phone) ps.phone = s.phone
        if (method === 'email' && s.email) ps.verification_emails = [s.email]
        if (method === 'sms' && s.phone) ps.verification_phones = [s.phone]
        if (method === 'email_sms' && s.email && s.phone) ps.verification_pairs = [{ email: s.email, phone: s.phone }]
        if (patch.payment_enabled) ps.payment_required = true
        await sbUpdate('sign_contract_signers', `contract_id=eq.${c.id}&signer_index=eq.${i + 1}`, ps)
      }
    }
    if (Object.keys(patch).length) await sbUpdate('sign_contracts', `id=eq.${c.id}`, patch)
    return { contract_id: c.id, configured: patch, signers: (args.signers || []).map((s, i) => ({ index: i + 1, name: s.name, email: s.email })) }
  },

  // ── Envoi : comme « Envoyer » dans l'app (empreinte, statuts, journal) mais SANS email ──
  // Contrat déjà envoyé : renvoie simplement ses liens.
  async sign_send_contract(args) {
    if (!args.contract_id) throw new Error('contract_id requis.')
    const c = await getOwnedContract(args.contract_id, 'id,user_id,is_template')
    if (c.is_template) throw new Error("C'est un modèle : utilise sign_add_closer, ou génère une instance côté app.")
    const out = await svc.sendContract(await svcCtx(), c.id, { idempotent: true, expires_in_days: args.expires_in_days })
    return {
      contract_id: c.id, status: out.status,
      signer_links: out.signer_links.map((l) => ({ signer_index: l.signer_index, name: l.name, email: l.email, url: l.url })),
      ...(out.link_expires_at ? { link_expires_at: out.link_expires_at } : {}),
      note: out.already_sent ? 'Contrat déjà envoyé : voici ses liens.' : 'Aucun email envoyé — transmets ces liens toi-même.',
    }
  },

  // ── Modèle : ajoute un closer (nom+email) → lien /sign/rep/<token> ──
  async sign_add_closer(args) {
    if (!args.template_id || !args.email || !args.name) throw new Error('template_id, email et name requis.')
    const uid = await ownerId()
    const c = await getOwnedContract(args.template_id, 'id,user_id,is_template')
    if (!c.is_template) throw new Error("Ce contrat n'est pas un modèle (mets is_template=true via sign_configure_contract).")
    const token = randHex(16)
    const ins = await sbInsert('sign_template_reps', { template_id: c.id, user_id: uid, label: args.name, email: args.email, access_token: token, status: 'active' }, true)
    const row = Array.isArray(ins) ? ins[0] : ins
    return { template_id: c.id, closer: { name: args.name, email: args.email }, rep_link: `${APP_URL}/sign/rep/${(row && row.access_token) || token}` }
  },

  // ── Signature propriétaire : ÉTAPE 1 — crée la session, renvoie le lien d'autorisation ──
  async sign_owner_authorize(args) {
    const uid = await ownerId()
    const ids = Array.isArray(args.contract_ids) ? args.contract_ids.filter(Boolean) : []
    if (!ids.length) throw new Error('contract_ids (liste des contrats à signer) requis.')
    const idList = ids.map((x) => `"${x}"`).join(',')
    const rows = await sbSelect(`sign_contracts?id=in.(${idList})&select=id,user_id,title,status`)
    const owned = (rows || []).filter((r) => r.user_id === uid)
    if (!owned.length) throw new Error("Aucun contrat t'appartenant dans contract_ids.")
    const ownedIds = owned.map((r) => r.id)
    const ownerFields = await sbSelect(`sign_contract_fields?contract_id=in.(${ownedIds.map((x) => `"${x}"`).join(',')})&assignee=eq.owner&select=contract_id`)
    const withOwner = new Set((ownerFields || []).map((f) => f.contract_id))
    const token = randHex(24)
    await sbInsert('sign_owner_sign_sessions', {
      token, owner_id: uid, owner_email: ownerEmailCtx(), contract_ids: ownedIds, status: 'pending',
      expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    })
    return {
      session_token: token,
      authorize_url: `${APP_URL}/sign/owner/${token}`,
      contracts: owned.map((r) => ({ id: r.id, title: r.title, status: r.status, has_owner_fields: withOwner.has(r.id) })),
      instructions: "Ouvre authorize_url : entre le code reçu par email puis fournis ta signature. Ensuite rappelle sign_owner_sign avec ce session_token. (1 autorisation = 1 signature.)",
    }
  },

  // ── Signature propriétaire : ÉTAPE 2 — applique la signature aux champs 'owner' ──
  async sign_owner_sign(args) {
    if (!args.session_token) throw new Error('session_token requis (obtenu via sign_owner_authorize).')
    const uid = await ownerId()
    const sess = (await sbSelect(`sign_owner_sign_sessions?token=eq.${encodeURIComponent(args.session_token)}&limit=1`))[0]
    if (!sess) throw new Error('Session introuvable.')
    if (sess.owner_id !== uid) throw new Error('Session non autorisée.')
    if (sess.status === 'consumed') throw new Error('Session déjà utilisée (1 autorisation = 1 signature). Relance sign_owner_authorize.')
    if (sess.expires_at && new Date(sess.expires_at).getTime() < Date.now()) throw new Error('Session expirée. Relance sign_owner_authorize.')
    if (sess.status !== 'ready' || !sess.signature_value) throw new Error("En attente : ouvre le lien d'autorisation, entre le code email et fournis ta signature, puis réessaie.")

    const prof = (await sbSelect(`sign_users?id=eq.${uid}&select=full_name,email,phone,address,city,siret,siren,tva,company_id,ape&limit=1`))[0] || {}
    const today = new Date()
    const results = []
    for (const cid of sess.contract_ids || []) {
      try {
        const c = (await sbSelect(`sign_contracts?id=eq.${cid}&select=id,user_id,title,status,locked,is_template&limit=1`))[0]
        if (!c || c.user_id !== uid) { results.push({ contract_id: cid, error: 'introuvable ou non autorisé' }); continue }
        const fields = await sbSelect(`sign_contract_fields?contract_id=eq.${cid}&assignee=eq.owner&select=id,field_type,value`)
        let filled = 0
        for (const f of fields || []) {
          if (f.value) continue
          const v = ownerFieldValue(f.field_type, sess.signature_value, prof, today)
          if (v != null) { await sbUpdate('sign_contract_fields', `id=eq.${f.id}`, { value: v, filled_at: new Date().toISOString() }); filled++ }
        }
        const links = c.is_template ? [] : await svc.signerLinks(await svcCtx(), cid)
        const patch = { locked: true }
        if (!c.is_template && (c.status === 'draft' || c.status === 'pending')) { patch.status = 'sent'; patch.sent_at = new Date().toISOString() }
        await sbUpdate('sign_contracts', `id=eq.${cid}`, patch)
        results.push({ contract_id: cid, title: c.title, owner_fields_filled: filled, status: patch.status || c.status, signer_links: links })
      } catch (e) { results.push({ contract_id: cid, error: e.message || String(e) }) }
    }
    await sbUpdate('sign_owner_sign_sessions', `token=eq.${encodeURIComponent(args.session_token)}`, { status: 'consumed' })
    return { signed: results, note: 'Signature propriétaire appliquée. Transmets les signer_links au(x) client(s).' }
  },

  // ── Modifier un contrat EN BROUILLON (titre, contenu, thème, ou remplacement du PDF) ──
  async sign_update_contract(args) {
    if (!args.contract_id) throw new Error('contract_id requis.')
    const c = await getOwnedContract(args.contract_id, 'id,user_id,status,locked,source_type')
    if (c.locked) throw new Error('Contrat verrouillé (signé côté propriétaire) — non modifiable.')
    if (c.status !== 'draft') throw new Error(`Seuls les brouillons sont modifiables (statut actuel : '${c.status}').`)
    const patch = {}
    if (args.title != null) patch.title = String(args.title)
    if (args.theme != null) patch.theme = String(args.theme)
    if (args.pdf_base64 || args.pdf_url) {
      const bytes = await svc.loadPdfBytes(args)
      patch.source_type = 'pdf'; patch.pdf_data = `data:application/pdf;base64,${bytes.toString('base64')}`; patch.content_html = null
      patch.page_count = (await measurePdf(bytes).catch(() => null))?.length || svc.roughPageCount(bytes); patch.page_sizes = null
    } else if (args.html != null) {
      patch.source_type = 'text'; patch.content_html = String(args.html) || '<p><br></p>'; patch.pdf_data = null; patch.page_count = 1
    }
    if (!Object.keys(patch).length) throw new Error('Rien à modifier (fournis title, html, theme ou un PDF).')
    patch.updated_at = new Date().toISOString()
    await sbUpdate('sign_contracts', `id=eq.${c.id}`, patch)
    return { contract_id: c.id, updated: Object.keys(patch).filter((k) => k !== 'pdf_data'), editor_url: `${APP_URL}/sign/app/contrat/${c.id}` }
  },

  // ── Supprimer un contrat (jamais un contrat signé, payé, certifié ou sous conservation) ──
  async sign_delete_contract(args) {
    if (!args.contract_id) throw new Error('contract_id requis.')
    const c = await getOwnedContract(args.contract_id, 'id,user_id,title,status,certificate_id,purge_hold')
    if (c.purge_hold) throw new Error(`Le contrat « ${c.title} » est sous conservation légale : suppression impossible.`)
    if (c.status === 'signed' || c.status === 'paid' || c.certificate_id) {
      throw new Error(`Le contrat « ${c.title} » est '${c.status}'${c.certificate_id ? '/certifié' : ''} : c'est une preuve juridique, il ne peut pas être supprimé par le connecteur.`)
    }
    for (const t of ['sign_contract_fields', 'sign_contract_signers', 'sign_signature_events', 'sign_verification_codes', 'sign_otp_codes']) {
      try { await sbDelete(t, `contract_id=eq.${c.id}`) } catch (e) { /* table sans contract_id ou déjà vide */ }
    }
    await sbDelete('sign_contracts', `id=eq.${c.id}`)
    return { deleted: true, contract_id: c.id, title: c.title }
  },

  // ── Récupérer les liens de signature d'un contrat (/sign/s/<token>) ──
  async sign_get_signer_links(args) {
    if (!args.contract_id) throw new Error('contract_id requis.')
    const c = await getOwnedContract(args.contract_id, 'id,user_id,title,status,is_template')
    if (c.is_template) throw new Error("C'est un modèle : utilise sign_list_closers pour les liens closers.")
    const links = await svc.signerLinks(await svcCtx(), c.id)
    if (!links.length) throw new Error('Aucun signataire (configure-les via sign_configure_contract).')
    return { contract_id: c.id, title: c.title, status: c.status, signer_links: links }
  },

  // ── Débloquer un signataire verrouillé après trop d'échecs de vérification ──
  // Remet ses essais à zéro et efface ses codes en cours ; son lien actuel redevient utilisable.
  async sign_unlock_signer(args) {
    if (!args.contract_id) throw new Error('contract_id requis.')
    const out = await svc.unlockSigner(await svcCtx(), args.contract_id, { index: args.signer_index || 1 })
    return { contract_id: args.contract_id, signer_index: out.signer_index, unlocked: true, note: 'Le lien existant fonctionne de nouveau. Aucun email envoyé.' }
  },

  // ── Nouveau lien pour un signataire (l'ancien cesse de fonctionner) ──
  async sign_renew_signer_link(args) {
    if (!args.contract_id) throw new Error('contract_id requis.')
    const out = await svc.renewSignerLink(await svcCtx(), args.contract_id, { index: args.signer_index || 1 })
    return { contract_id: args.contract_id, signer_index: out.signer_index, url: out.url, note: "Ancien lien invalidé. Aucun email envoyé : transmets ce lien toi-même." }
  },

  // ── Récupérer les liens des closers d'un modèle (/sign/rep/<token>) ──
  async sign_list_closers(args) {
    if (!args.template_id) throw new Error('template_id requis.')
    const uid = await ownerId()
    const c = await getOwnedContract(args.template_id, 'id,user_id,title,is_template')
    const reps = await sbSelect(`sign_template_reps?template_id=eq.${c.id}&user_id=eq.${uid}&select=id,label,email,access_token,status,created_at&order=created_at.asc`)
    return {
      template_id: c.id,
      title: c.title,
      is_template: !!c.is_template,
      closers: (reps || []).map((r) => ({ name: r.label, email: r.email, status: r.status, rep_link: `${APP_URL}/sign/rep/${r.access_token}` })),
    }
  },

  // ── Dossiers de rangement (arborescence) ──
  async sign_list_folders() {
    const uid = await ownerId()
    const folders = await sbSelect(`sign_contract_folders?user_id=eq.${uid}&select=id,name,parent_id,created_at&order=name.asc`)
    return { count: (folders || []).length, folders: (folders || []).map((f) => ({ id: f.id, name: f.name, parent_id: f.parent_id ?? null })) }
  },

  async sign_create_folder(args) {
    if (!args.name || !String(args.name).trim()) throw new Error('name requis.')
    const uid = await ownerId()
    const parent_id = args.parent_id ?? null
    if (parent_id) await getOwnedFolder(parent_id)
    const ins = await sbInsert('sign_contract_folders', { user_id: uid, name: String(args.name).trim(), parent_id }, true)
    const f = Array.isArray(ins) ? ins[0] : ins
    return { folder_id: f.id, name: f.name, parent_id: f.parent_id ?? null }
  },

  async sign_update_folder(args) {
    if (!args.folder_id) throw new Error('folder_id requis.')
    const f = await getOwnedFolder(args.folder_id)
    const patch = {}
    if (args.name != null && String(args.name).trim()) patch.name = String(args.name).trim()
    if (args.parent_id !== undefined) {
      const newParent = args.parent_id ?? null
      if (newParent) {
        if (newParent === f.id) throw new Error('Un dossier ne peut pas être son propre parent.')
        await getOwnedFolder(newParent)
        const all = await sbSelect(`sign_contract_folders?user_id=eq.${await ownerId()}&select=id,parent_id`)
        const byId = new Map((all || []).map((x) => [x.id, x.parent_id ?? null]))
        let cur = newParent
        while (cur) { if (cur === f.id) throw new Error('Déplacement impossible (cycle).'); cur = byId.get(cur) ?? null }
      }
      patch.parent_id = newParent
    }
    if (!Object.keys(patch).length) throw new Error('Rien à modifier (fournis name et/ou parent_id).')
    await sbUpdate('sign_contract_folders', `id=eq.${f.id}`, patch)
    return { folder_id: f.id, updated: patch }
  },

  async sign_delete_folder(args) {
    if (!args.folder_id) throw new Error('folder_id requis.')
    const f = await getOwnedFolder(args.folder_id)
    const parent = f.parent_id ?? null
    // sous-dossiers et contrats du dossier remontent d'un niveau
    await sbUpdate('sign_contract_folders', `parent_id=eq.${f.id}`, { parent_id: parent })
    await sbUpdate('sign_contracts', `folder_id=eq.${f.id}`, { folder_id: parent })
    await sbDelete('sign_contract_folders', `id=eq.${f.id}`)
    return { deleted: true, folder_id: f.id, name: f.name, contents_moved_to: parent }
  },

  async sign_move_contract(args) {
    if (!args.contract_id) throw new Error('contract_id requis.')
    const c = await getOwnedContract(args.contract_id, 'id,user_id,title')
    const folder_id = args.folder_id ?? null
    if (folder_id) await getOwnedFolder(folder_id)
    await sbUpdate('sign_contracts', `id=eq.${c.id}`, { folder_id })
    return { contract_id: c.id, title: c.title, folder_id }
  },
}

// ───────── Schémas des outils (exposés à Claude) ─────────
const FIELD_ITEM = {
  type: 'object',
  properties: {
    type: { type: 'string', description: 'signature | initials | name | date | time | email | tel | address | city | siret | siren | tva | company_id | ape | checkbox | text' },
    anchor_text: { type: 'string', description: "RECOMMANDÉ pour un PDF : texte exact présent dans le document (ex. « Signature du client »). Le champ est placé par rapport à lui ; page et position sont calculées." },
    anchor_position: { type: 'string', enum: ['below', 'right', 'above', 'over'], description: 'Où poser le champ par rapport à anchor_text : below = dessous (défaut), right = à droite, above = au-dessus, over = à la place (ex. pointillés).' },
    anchor_occurrence: { type: 'integer', description: 'Si anchor_text apparaît plusieurs fois : laquelle (1 = première). « page » limite aussi la recherche.' },
    page: { type: 'integer', description: 'Page (1-based, défaut 1)' },
    x_pct: { type: 'number', description: 'X du coin GAUCHE du champ, en fraction de la largeur (0=gauche,1=droite).' },
    y_pct: { type: 'number', description: 'Y du HAUT du champ, en fraction de la hauteur (0=haut,1=bas).' },
    x: { type: 'number', description: 'X en pixels (repère largeur 794), si x_pct absent' },
    y: { type: 'number', description: 'Y en pixels, si y_pct absent' },
    w: { type: 'number' }, h: { type: 'number' },
    assignee: { type: 'string', enum: ['owner', 'signer'], description: "'signer' (destinataire, défaut) ou 'owner'" },
    signer_index: { type: 'integer', description: 'Numéro du signataire 1..N si assignee=signer (défaut 1)' },
    label: { type: 'string' }, value: { type: 'string', description: 'Valeur pré-remplie (optionnel)' },
  },
  required: ['type'],
}
const TOOLS = [
  { name: 'sign_list_templates', description: 'Liste les modèles (templates) du propriétaire (id, titre). Utile pour récupérer les template_id à assigner.', inputSchema: { type: 'object', properties: { limit: { type: 'integer', description: 'Défaut 100, max 200' } } } },
  { name: 'sign_list_team', description: 'Liste les équipiers du propriétaire (id, nom, email, statut). Un équipier peut se voir assigner des modèles.', inputSchema: { type: 'object', properties: { include_revoked: { type: 'boolean', description: 'Inclure les membres révoqués' } } } },
  { name: 'sign_assign_template', description: "Autorise un équipier (compte réel) à générer un modèle depuis son espace. Identifie l'équipier par team_member_id OU member_email.", inputSchema: { type: 'object', properties: { template_id: { type: 'string', description: 'UUID du modèle (voir sign_list_templates)' }, team_member_id: { type: 'string', description: "UUID de l'équipier (voir sign_list_team)" }, member_email: { type: 'string', description: "Email de l'équipier (alternative)" } }, required: ['template_id'] } },
  { name: 'sign_unassign_template', description: "Retire l'accès d'un équipier à un modèle. Identifie l'équipier par team_member_id OU member_email.", inputSchema: { type: 'object', properties: { template_id: { type: 'string' }, team_member_id: { type: 'string' }, member_email: { type: 'string' } }, required: ['template_id'] } },
  {
    name: 'sign_import_contract',
    description: "Crée un contrat CloseOS Sign EN BROUILLON (status='draft'). Fournir SOIT un PDF (pdf_base64 ou pdf_url), SOIT du contenu texte/HTML (html). Jamais envoyé ni signé. Retourne l'id, les dimensions de page (A4 approx pour un PDF) et l'URL d'éditeur.",
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Titre du contrat' },
        pdf_base64: { type: 'string', description: 'PDF en base64 (avec ou sans préfixe data:)' },
        pdf_url: { type: 'string', description: 'URL publique d’un PDF à télécharger' },
        html: { type: 'string', description: 'Contenu HTML (voie « feuille blanche »). Ignoré si un PDF est fourni.' },
        contact_email: { type: 'string', description: 'Email du signataire principal (optionnel, reste en brouillon)' },
        contact_name: { type: 'string', description: 'Nom du signataire principal (optionnel)' },
      },
      required: ['title'],
    },
  },
  {
    name: 'sign_place_fields',
    description: "Ajoute des champs positionnés (signature, date, texte, checkbox, coordonnées…) à un contrat EN BROUILLON. Pour un PDF, lis d'abord le document avec sign_read_document, puis place chaque champ avec anchor_text, ou page + x_pct/y_pct ∈ [0,1] (coin haut-gauche du champ). Vérifie covers_text dans la réponse : le champ recouvre ce texte. REFUSE si le contrat n'est pas 'draft' ou verrouillé.",
    inputSchema: {
      type: 'object',
      properties: {
        contract_id: { type: 'string', description: 'UUID du contrat brouillon' },
        fields: { type: 'array', description: 'Champs à poser', items: FIELD_ITEM },
        mode: { type: 'string', enum: ['append', 'replace'], description: 'append = ajoute (défaut) ; replace = remplace tous les champs libres' },
        signers: { type: 'array', description: 'Renseigne nom/email/téléphone des signataires (aucun envoi).', items: { type: 'object', properties: { index: { type: 'integer' }, name: { type: 'string' }, email: { type: 'string' }, phone: { type: 'string' } }, required: ['index'] } },
      },
      required: ['contract_id', 'fields'],
    },
  },
  { name: 'sign_read_document', description: "Lit le contenu d'un contrat : pour un PDF, chaque ligne de texte avec sa page et sa position (fractions x_pct/y_pct). À appeler avant sign_place_fields pour savoir où vont les champs.", inputSchema: { type: 'object', properties: { contract_id: { type: 'string' }, page: { type: 'integer', description: 'Limiter à une page (défaut : toutes)' } }, required: ['contract_id'] } },
  { name: 'sign_get_status', description: "Statut de signature d'un contrat : global (draft/sent/viewed/signed/paid) + détail par signataire. Indique fully_signed.", inputSchema: { type: 'object', properties: { contract_id: { type: 'string' } }, required: ['contract_id'] } },
  { name: 'sign_list_contracts', description: 'Liste les contrats du propriétaire (id, titre, statut, dates). Filtre optionnel par statut.', inputSchema: { type: 'object', properties: { status: { type: 'string', enum: ['draft', 'sent', 'viewed', 'signed', 'paid'] }, limit: { type: 'integer', description: 'Défaut 25, max 100' } } } },
  { name: 'sign_get_contract', description: 'Détail d’un contrat : signataires, champs posés, dimensions de page.', inputSchema: { type: 'object', properties: { contract_id: { type: 'string' } }, required: ['contract_id'] } },
  {
    name: 'sign_configure_contract',
    description: "Configure un contrat avant signature/envoi : méthode de vérification, paiement, modèle, ordre de signature, signataires (nom+email+téléphone). Écrit les colonnes et les listes blanches de vérification par signataire.",
    inputSchema: {
      type: 'object',
      properties: {
        contract_id: { type: 'string' },
        verification_method: { type: 'string', enum: ['none', 'email', 'sms', 'email_sms', 'pay'], description: "Vérification du signataire avant signature. 'pay' = paiement obligatoire." },
        payment: {
          type: 'object',
          description: 'Active un paiement à la signature (Stripe). Omettre = pas de paiement ; false = désactive.',
          properties: {
            mode: { type: 'string', enum: ['one_shot', 'subscription'], description: 'Paiement unique ou abonnement' },
            amount: { type: 'number', description: 'Montant en EUROS (ex. 1500 = 1 500 €) — converti en centimes' },
            interval: { type: 'string', enum: ['month', 'quarter', 'year'], description: 'Si abonnement' },
            duration_months: { type: 'integer', description: 'Durée en mois (abonnement ; omettre = à vie)' },
            trial_days: { type: 'integer', description: "Jours d'essai gratuit (abonnement)" },
            tva_rate: { type: 'number', description: 'Taux de TVA (ex. 20). Omettre = non assujetti' },
            currency: { type: 'string', description: "Devise (défaut 'eur')" },
          },
        },
        is_template: { type: 'boolean', description: 'true = transforme le contrat en modèle réutilisable' },
        signing_order: { type: 'string', enum: ['parallel', 'sequential'], description: 'Ordre de signature multi-signataires' },
        signers: { type: 'array', description: 'Signataires (destinataires). Configure aussi leur liste blanche de vérification selon verification_method.', items: { type: 'object', properties: { name: { type: 'string' }, email: { type: 'string' }, phone: { type: 'string' } } } },
      },
      required: ['contract_id'],
    },
  },
  {
    name: 'sign_send_contract',
    description: "Prépare l'envoi d'un contrat : génère un lien de signature par signataire (/sign/s/<token>) et passe le contrat en 'sent'. N'ENVOIE PAS d'email — te renvoie les liens à transmettre toi-même.",
    inputSchema: { type: 'object', properties: { contract_id: { type: 'string' }, expires_in_days: { type: 'integer', description: 'Optionnel : les liens expirent après ce nombre de jours (1 à 365). Par défaut, pas d\'expiration.' } }, required: ['contract_id'] },
  },
  {
    name: 'sign_add_closer',
    description: "Ajoute un closer (commercial) à un MODÈLE : fournir email + nom → configure tout et renvoie son lien d'espace closer (/sign/rep/<token>).",
    inputSchema: { type: 'object', properties: { template_id: { type: 'string', description: 'UUID du modèle (is_template=true)' }, email: { type: 'string' }, name: { type: 'string' } }, required: ['template_id', 'email', 'name'] },
  },
  {
    name: 'sign_owner_authorize',
    description: "SIGNATURE PROPRIÉTAIRE — étape 1. Crée une session de signature pour les contrats indiqués et renvoie un lien d'autorisation. Le propriétaire ouvre le lien, reçoit un code par email, le valide, puis fournit sa signature. Une autorisation = une signature (par prompt).",
    inputSchema: { type: 'object', properties: { contract_ids: { type: 'array', items: { type: 'string' }, description: 'Liste des UUID de contrats à signer côté propriétaire' } }, required: ['contract_ids'] },
  },
  {
    name: 'sign_owner_sign',
    description: "SIGNATURE PROPRIÉTAIRE — étape 2. Une fois la page d'autorisation validée (code + signature), applique ta signature à tous tes champs 'owner' des contrats de la session, génère les liens signataires et te les renvoie. À appeler avec le session_token de sign_owner_authorize.",
    inputSchema: { type: 'object', properties: { session_token: { type: 'string' } }, required: ['session_token'] },
  },
  {
    name: 'sign_update_contract',
    description: "Modifie un contrat EN BROUILLON uniquement : titre, contenu HTML (bascule en contrat texte), thème, ou remplacement du PDF (pdf_base64/pdf_url). Refuse si le contrat n'est pas 'draft' ou est verrouillé.",
    inputSchema: {
      type: 'object',
      properties: {
        contract_id: { type: 'string' },
        title: { type: 'string', description: 'Nouveau titre' },
        html: { type: 'string', description: 'Nouveau contenu HTML (remplace, bascule en contrat texte)' },
        theme: { type: 'string' },
        pdf_base64: { type: 'string', description: 'Remplace par ce PDF (base64)' },
        pdf_url: { type: 'string', description: 'Remplace par ce PDF (URL)' },
      },
      required: ['contract_id'],
    },
  },
  {
    name: 'sign_delete_contract',
    description: "Supprime définitivement un contrat non signé (et ses champs, signataires, événements). Refusé pour un contrat signé, payé, certifié ou sous conservation légale : c'est une preuve juridique.",
    inputSchema: { type: 'object', properties: { contract_id: { type: 'string' }, confirm: { type: 'boolean', description: 'Ignoré (conservé pour compatibilité).' } }, required: ['contract_id'] },
  },
  {
    name: 'sign_get_signer_links',
    description: "Récupère les liens de signature (/sign/s/<token>) d'un contrat, un par signataire (génère le token s'il manque, sans marquer 'envoyé'). Pour copier/transmettre les liens.",
    inputSchema: { type: 'object', properties: { contract_id: { type: 'string' } }, required: ['contract_id'] },
  },
  {
    name: 'sign_unlock_signer',
    description: "Débloque un signataire verrouillé après trop d'échecs au code de vérification : essais remis à zéro, il recommence la vérification avec son lien actuel. Écrit l'événement au journal. Refusé si le signataire a déjà signé. N'envoie pas d'email.",
    inputSchema: { type: 'object', properties: { contract_id: { type: 'string' }, signer_index: { type: 'integer', minimum: 1, description: 'N° du signataire (1 par défaut)' } }, required: ['contract_id'] },
  },
  {
    name: 'sign_renew_signer_link',
    description: "Génère un nouveau lien de signature pour un signataire (non verrouillé, essais remis à zéro) et invalide l'ancien. Écrit l'événement au journal. Refusé si le signataire a déjà signé. N'envoie pas d'email : renvoie le lien.",
    inputSchema: { type: 'object', properties: { contract_id: { type: 'string' }, signer_index: { type: 'integer', minimum: 1, description: 'N° du signataire (1 par défaut)' } }, required: ['contract_id'] },
  },
  {
    name: 'sign_list_closers',
    description: "Liste les closers d'un modèle avec leur lien d'espace closer (/sign/rep/<token>), leur nom, email et statut. Pour copier/transmettre les liens des closers.",
    inputSchema: { type: 'object', properties: { template_id: { type: 'string', description: 'UUID du modèle' } }, required: ['template_id'] },
  },
  {
    name: 'sign_list_folders',
    description: 'Liste les dossiers de rangement (id, nom, parent_id). parent_id=null = à la racine. Utile pour connaître les id avant de créer/déplacer.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'sign_create_folder',
    description: "Crée un dossier de rangement. Fournir parent_id pour l'imbriquer dans un dossier existant (sinon à la racine).",
    inputSchema: { type: 'object', properties: { name: { type: 'string' }, parent_id: { type: 'string', description: 'UUID du dossier parent (optionnel = racine)' } }, required: ['name'] },
  },
  {
    name: 'sign_update_folder',
    description: 'Modifie un dossier : renommer (name) et/ou le déplacer dans un autre dossier (parent_id ; null = racine). Empêche les cycles.',
    inputSchema: { type: 'object', properties: { folder_id: { type: 'string' }, name: { type: 'string' }, parent_id: { type: ['string', 'null'], description: 'Nouveau parent (null = racine)' } }, required: ['folder_id'] },
  },
  {
    name: 'sign_delete_folder',
    description: "Supprime un dossier. Son contenu (sous-dossiers et contrats) remonte d'un niveau (dans le dossier parent, ou à la racine).",
    inputSchema: { type: 'object', properties: { folder_id: { type: 'string' } }, required: ['folder_id'] },
  },
  {
    name: 'sign_move_contract',
    description: 'Range un contrat dans un dossier. folder_id = UUID du dossier, ou null pour le remettre à la racine.',
    inputSchema: { type: 'object', properties: { contract_id: { type: 'string' }, folder_id: { type: ['string', 'null'], description: 'UUID du dossier (null = racine)' } }, required: ['contract_id'] },
  },
]

// ───────── JSON-RPC (un message) ─────────
async function handleMessage(msg) {
  if (!msg || msg.jsonrpc !== '2.0' || !msg.method) return undefined
  const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result })
  const fail = (code, message) => ({ jsonrpc: '2.0', id: msg.id, error: { code, message } })
  if (msg.id === undefined || msg.id === null) return undefined // notification → pas de réponse
  switch (msg.method) {
    case 'initialize':
      return reply({ protocolVersion: (msg.params && msg.params.protocolVersion) || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'closeos-sign', version: '1.0.0' } })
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
        const out = await fn(args)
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
  // Appelé de serveur à serveur : pas de CORS ouvert, seulement les origines Sign.
  const origin = corsOrigin(req.headers && req.headers.origin)
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type, mcp-session-id, mcp-protocol-version')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  }
  if (req.method === 'OPTIONS') return res.status(204).end()

  // Clé en en-tête Bearer, ou dans l'URL du connecteur (toléré : les connecteurs Claude n'ont que l'URL).
  const { key } = extractMcpKey(req)
  let ctx = null
  try { ctx = await resolveOwnerByKey(key) } catch { ctx = null }
  if (!ctx) return res.status(401).json({ error: 'unauthorized' })

  if (req.method === 'GET') return res.status(405).json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'SSE non supporté (stateless)' } })
  if (req.method !== 'POST') return res.status(405).end()

  let body = req.body
  if (typeof body === 'string') { try { body = JSON.parse(body) } catch { body = null } }
  if (!body) return res.status(400).json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON invalide' } })

  try {
    const batch = Array.isArray(body)
    const messages = batch ? body : [body]
    const out = await als.run(ctx, async () => {
      const acc = []
      for (const m of messages) { const r = await handleMessage(m); if (r !== undefined) acc.push(r) }
      return acc
    })
    if (out.length === 0) return res.status(202).end()
    res.setHeader('Content-Type', 'application/json')
    return res.status(200).json(batch ? out : out[0])
  } catch (e) {
    return res.status(500).json({ jsonrpc: '2.0', id: null, error: { code: -32603, message: e.message || 'Erreur interne' } })
  }
}
