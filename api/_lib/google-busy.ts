import { fromZonedTime } from 'date-fns-tz'

/**
 * Événements Google → plages occupées, pour savoir quels créneaux proposer.
 * Une journée entière (start.date, sans heure) marquée « occupé » bloque tout le jour, dans le fuseau de
 * l'agenda ; end.date est exclusif côté Google. « Disponible » ne bloque jamais.
 */
export function toBusyIntervals(items: any[], calendarTimeZone?: string): { start: string; end: string }[] {
  const tz = calendarTimeZone || 'Europe/Paris'
  const midnight = (date: string) => fromZonedTime(`${date}T00:00:00`, tz).toISOString()
  const busy: { start: string; end: string }[] = []
  for (const item of items || []) {
    if (item.status === 'cancelled' || item.transparency === 'transparent') continue
    if (item.start?.dateTime && item.end?.dateTime) {
      busy.push({ start: item.start.dateTime, end: item.end.dateTime })
    } else if (item.start?.date && item.end?.date) {
      // Anniversaires, lieu de travail, invitation déclinée : ce ne sont pas des absences.
      if (item.eventType === 'birthday' || item.eventType === 'workingLocation') continue
      if (item.attendees?.some((a: any) => a.self && a.responseStatus === 'declined')) continue
      busy.push({ start: midnight(item.start.date), end: midnight(item.end.date) })
    }
  }
  return busy
}
