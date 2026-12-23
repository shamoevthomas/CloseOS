/** Prospects d'un membre de l'équipe : ceux dont il est le closer OU le setter (comptés une seule fois). */
export function prospectsOfMember<T extends { assigned_to?: string | null; assigned_setter?: string | null }>(prospects: T[], memberId: string): T[] {
  return prospects.filter(p => p.assigned_to === memberId || p.assigned_setter === memberId)
}
