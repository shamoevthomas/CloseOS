import { describe, expect, it } from 'vitest';
import { toBusyIntervals } from '../../api/_lib/google-busy';

const off = { summary: 'Off — Réveillon de Noël', status: 'confirmed', start: { date: '2026-12-24' }, end: { date: '2026-12-25' } };

describe('toBusyIntervals', () => {
  it('bloque toute la journée, dans le fuseau de l\'agenda', () => {
    expect(toBusyIntervals([off], 'Europe/Paris')).toEqual([{ start: '2026-12-23T23:00:00.000Z', end: '2026-12-24T23:00:00.000Z' }]);
    expect(toBusyIntervals([off], 'Indian/Reunion')[0].start).toBe('2026-12-23T20:00:00.000Z');
  });
  it('couvre plusieurs jours et le changement d\'heure', () => {
    expect(toBusyIntervals([{ ...off, start: { date: '2027-03-27' }, end: { date: '2027-03-29' } }], 'Europe/Paris'))
      .toEqual([{ start: '2027-03-26T23:00:00.000Z', end: '2027-03-28T22:00:00.000Z' }]);
  });
  it('ignore « disponible », annulé, anniversaire, lieu de travail et invitation déclinée', () => {
    expect(toBusyIntervals([
      { ...off, transparency: 'transparent' }, { ...off, status: 'cancelled' }, { ...off, eventType: 'birthday' },
      { ...off, eventType: 'workingLocation' }, { ...off, attendees: [{ self: true, responseStatus: 'declined' }] },
    ])).toEqual([]);
  });
  it('garde les événements horaires tels quels', () => {
    const e = { start: { dateTime: '2026-12-24T20:00:00+01:00' }, end: { dateTime: '2026-12-25T09:30:00+01:00' } };
    expect(toBusyIntervals([e])).toEqual([{ start: e.start.dateTime, end: e.end.dateTime }]);
  });
});
