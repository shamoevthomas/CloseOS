import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Base et agenda factices : on interroge la vraie route publique « booking-info ».
const rows: Record<string, any[]> = {
  business_booking_links: [{ id: 'l1', slug: 's', business_owner_id: 'o1', team_member_id: null, duration: 60, label: 'RDV', is_active: true }],
  business_users: [{ id: 'o1', timezone: 'Europe/Paris' }],
  business_settings: [{ timezone: 'Europe/Paris' }],
  business_availability_slots: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ day_of_week: d, start_time: '10:00', end_time: '12:00' })),
  business_google_calendar_tokens: [{ access_token: 't', refresh_token: 'r', expires_at: '2099-01-01T00:00:00Z' }],
};
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (table: string) => {
      const data = rows[table] || [];
      const q: any = new Proxy({}, {
        get: (_t, k) => {
          if (k === 'then') return (ok: any) => Promise.resolve({ data, error: null }).then(ok);
          if (k === 'single' || k === 'maybeSingle') return async () => ({ data: data[0] ?? null, error: null });
          return () => q;
        },
      });
      return q;
    },
  }),
}));

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-22T08:00:00Z')); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

async function days(items: any[]) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ timeZone: 'Europe/Paris', items }))));
  const { default: handler } = await import('../../api/business');
  let body: any;
  const res: any = { setHeader: () => res, status: () => res, json: (b: any) => { body = b; return res; }, end: () => res };
  await handler({ method: 'GET', query: { action: 'booking-info', slug: 's' }, headers: {} } as any, res);
  return new Set(body.slots.map((s: any) => s.date));
}

const off = { status: 'confirmed', start: { date: '2026-12-24' }, end: { date: '2026-12-25' } };

it('un jour entier « occupé » n\'est plus réservable, ses voisins le restent', async () => {
  const d = await days([off]);
  expect([d.has('2026-12-23'), d.has('2026-12-24'), d.has('2026-12-25')]).toEqual([true, false, true]);
});

it('un jour entier « disponible » reste réservable', async () => {
  expect((await days([{ ...off, transparency: 'transparent' }])).has('2026-12-24')).toBe(true);
});
