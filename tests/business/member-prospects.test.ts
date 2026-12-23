import { expect, it } from 'vitest';
import { prospectsOfMember } from '../../src/business/lib/memberProspects';

it('compte les prospects du membre comme setter ou closer, sans doublon', () => {
  const list = [
    { id: 1, assigned_to: null, assigned_setter: 'm' },
    { id: 2, assigned_to: 'm', assigned_setter: null },
    { id: 3, assigned_to: 'm', assigned_setter: 'm' },
    { id: 4, assigned_to: 'autre', assigned_setter: null },
  ];
  expect(prospectsOfMember(list, 'm').map((p) => p.id)).toEqual([1, 2, 3]);
});
