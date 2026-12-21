// Le MCP passe par la même couche de service que l'API REST : mêmes règles, sans email.
import { createHash } from 'node:crypto';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeSupabase } from './fake-supabase';
import { fakeReq, fakeRes } from './helpers';

const KEY = 'sk_' + 'c'.repeat(48);
let handler: (req: any, res: any) => Promise<unknown>;
let fake: FakeSupabase;
let owner: any;
let pdf: Buffer;

beforeAll(async () => {
  vi.stubEnv('SUPABASE_URL', 'https://sb.test');
  vi.stubEnv('VITE_SUPABASE_URL', 'https://sb.test');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role');
  handler = (await import('../../api/mcp.js')).default;
  const d = await PDFDocument.create();
  d.addPage([595.28, 841.89]);
  pdf = Buffer.from(await d.save());
});
beforeEach(() => {
  fake = new FakeSupabase().install();
  owner = fake.seed('sign_users', { email: 'owner@test.fr', mcp_key_hash: createHash('sha256').update(KEY).digest('hex') });
});
afterEach(() => { vi.unstubAllGlobals(); });

async function tool(name: string, args: Record<string, unknown>) {
  const res = fakeRes();
  await handler(fakeReq({ headers: { authorization: `Bearer ${KEY}` }, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } }), res);
  const r = res.body.result;
  if (r.isError) throw new Error(r.content[0].text);
  return JSON.parse(r.content[0].text);
}

describe('api/mcp.js sur la couche de service', () => {
  it('importe en base64 dans la ligne (éditeur inchangé), pose les champs, envoie comme l\'app sans email', async () => {
    const imp = await tool('sign_import_contract', { title: 'Devis', pdf_base64: pdf.toString('base64'), contact_name: 'Marie', contact_email: 'marie@x.fr' });
    expect(imp.pages).toEqual([{ page: 1, width_px: 794, height_px: 1123 }]); // hauteur réelle du PDF
    const row = fake.table('sign_contracts')[0];
    expect(row.pdf_data).toMatch(/^data:application\/pdf;base64,/);
    expect(row.pdf_path).toBeUndefined();
    expect(fake.storage.size).toBe(0);

    const placed = await tool('sign_place_fields', { contract_id: imp.contract_id, fields: [{ type: 'signature', x_pct: 0.5, y_pct: 0.5 }] });
    expect(placed.fields_added).toBe(1);

    const sent = await tool('sign_send_contract', { contract_id: imp.contract_id });
    expect(sent.status).toBe('sent');
    expect(sent.signer_links[0].url).toMatch(/\/sign\/s\/[0-9a-f]{32}$/);
    expect(fake.table('sign_contract_signers')[0].status).toBe('sent');
    expect(fake.table('sign_contracts')[0].document_hash).toBe(createHash('sha256').update(row.pdf_data).digest('hex'));
    expect(fake.table('sign_signature_events')[0]).toMatchObject({ event_type: 'sent', metadata: { via: 'mcp', signer_index: 1 } });
    expect(fake.table('sign_contract_signers')[0].link_expires_at).toBeNull();
    expect(fake.emails).toHaveLength(0);

    // Second appel : renvoie les liens sans rien réécrire
    const again = await tool('sign_send_contract', { contract_id: imp.contract_id });
    expect(again.note).toMatch(/déjà envoyé/);
    expect(fake.table('sign_signature_events')).toHaveLength(1);

    const st = await tool('sign_get_status', { contract_id: imp.contract_id });
    expect(st).toMatchObject({ status: 'sent', fully_signed: false, field_count: 1 });
    expect(st.signers[0]).toMatchObject({ index: 1, email: 'marie@x.fr', status: 'sent', verification_locked: false });
  });

  it("n'envoie jamais un contrat déjà signé à nouveau (l'ancien outil le repassait en 'sent')", async () => {
    const c = fake.seed('sign_contracts', { user_id: owner.id, title: 'Signé', status: 'signed' });
    fake.seed('sign_contract_signers', { contract_id: c.id, signer_index: 1, status: 'signed', access_token: 't'.repeat(32) });
    const out = await tool('sign_send_contract', { contract_id: c.id });
    expect(out.status).toBe('signed');
    expect(fake.table('sign_contracts')[0].status).toBe('signed');
  });

  it('accepte une expiration optionnelle', async () => {
    const imp = await tool('sign_import_contract', { title: 'Devis', pdf_base64: pdf.toString('base64'), contact_email: 'm@x.fr' });
    await tool('sign_send_contract', { contract_id: imp.contract_id, expires_in_days: 5 });
    const exp = Date.parse(fake.table('sign_contract_signers')[0].link_expires_at) - Date.now();
    expect(exp).toBeGreaterThan(4.9 * 86400000);
  });

  describe('placement des champs', () => {
    async function multi(objectStreams = true) {
      const d = await PDFDocument.create();
      const font = await d.embedFont(StandardFonts.Helvetica);
      for (let i = 1; i <= 6; i++) {
        const p = d.addPage([595.28, 841.89]);
        p.drawText(`Article ${i} - Objet du contrat`, { x: 60, y: 760, size: 12, font });
        if (i === 6) {
          p.drawText('Signature du client', { x: 60, y: 300, size: 12, font });
          p.drawText('Signature du prestataire', { x: 350, y: 300, size: 12, font });
        }
      }
      return Buffer.from(await d.save({ useObjectStreams: objectStreams }));
    }
    const seedApp = (bytes: Buffer) => {
      const c = fake.seed('sign_contracts', { user_id: owner.id, title: 'App', source_type: 'pdf', page_count: 1, pdf_data: `data:application/pdf;base64,${bytes.toString('base64')}` });
      fake.seed('sign_contract_signers', { contract_id: c.id, signer_index: 1 });
      return c;
    };

    it("pose un champ page 6 d'un PDF importé dans l'app et noté « 1 page »", async () => {
      const c = seedApp(await multi());
      const out = await tool('sign_place_fields', { contract_id: c.id, fields: [{ type: 'signature', page: 6, x_pct: 0.1, y_pct: 0.7 }] });
      expect(out.fields[0]).toMatchObject({ page: 6, x: 79, y: 786 });
      expect(fake.table('sign_contracts')[0].page_count).toBe(6);
      await expect(tool('sign_place_fields', { contract_id: c.id, fields: [{ type: 'date', page: 7 }] })).rejects.toThrow(/hors limites \(6/);
      expect((await tool('sign_get_contract', { contract_id: c.id })).pages).toHaveLength(6);
    });

    it("compte juste les pages d'un PDF compressé à l'import", async () => {
      const imp = await tool('sign_import_contract', { title: 'X', pdf_base64: (await multi()).toString('base64') });
      expect(imp.page_count).toBe(6);
    });

    it('lit le document et place par rapport au texte, colonnes comprises', async () => {
      const c = seedApp(await multi());
      const doc = await tool('sign_read_document', { contract_id: c.id, page: 6 });
      expect(doc.pages[0].lines.map((l: any) => l.text)).toEqual(['Article 6 - Objet du contrat', 'Signature du client', 'Signature du prestataire']);
      const out = await tool('sign_place_fields', { contract_id: c.id, fields: [
        { type: 'signature', anchor_text: 'signature du CLIENT' },
        { type: 'signature', anchor_text: 'Signature du prestataire', assignee: 'owner' },
      ] });
      const k = 794 / 595.28;
      const [client, presta] = out.fields;
      expect(client.page).toBe(6);
      expect(Math.abs(client.x - 60 * k)).toBeLessThan(2);
      expect(Math.abs(presta.x - 350 * k)).toBeLessThan(2);
      const baseline = (841.89 - 300) * k;
      expect(client.y).toBeGreaterThan(baseline);
      expect(client.y).toBeLessThan(baseline + 15);
      expect(client.covers_text).toBeUndefined();
    });

    it('refuse un texte absent ou ambigu, sans rien écrire', async () => {
      const c = seedApp(await multi());
      const place = (f: any) => tool('sign_place_fields', { contract_id: c.id, mode: 'replace', fields: [{ type: 'date', ...f }] });
      await expect(place({ anchor_text: 'Bon pour accord' })).rejects.toThrow(/introuvable/);
      await expect(place({ anchor_text: 'Objet du contrat' })).rejects.toThrow(/apparaît 6 fois/);
      expect(fake.table('sign_contract_fields')).toHaveLength(0);
      expect((await place({ anchor_text: 'Objet du contrat', anchor_occurrence: 3 })).fields[0].page).toBe(3);
      expect((await place({ page: 1, x_pct: 0.1, y_pct: 0.08 })).fields[0].covers_text).toEqual(['Article 1 - Objet du contrat']);
    });

    it('contrat rédigé : page 2 = suite de la surface continue', async () => {
      const imp = await tool('sign_import_contract', { title: 'T', html: '<p>Texte</p>' });
      await tool('sign_place_fields', { contract_id: imp.contract_id, fields: [{ type: 'signature', page: 2, x_pct: 0, y_pct: 0 }] });
      expect(fake.table('sign_contract_fields')[0]).toMatchObject({ page: 1, pos_y: 1123 });
    });
  });
});
