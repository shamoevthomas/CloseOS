import { expect, it } from 'vitest';
import { buildBubbleCode } from '../../src/business/lib/captureBubble';

const base = { url: 'https://x.fr/capture/a?embed=true', color: '#2563eb', background: '#ffffff', radius: 12, openLabel: 'Ouvrir', closeLabel: 'Fermer' };

it('produit un script valide', () => {
  const code = buildBubbleCode({ ...base, text: "S'inscrire" });
  expect(() => new Function(code.replace(/^[\s\S]*?<script>/, '').replace('</script>', ''))).not.toThrow();
  expect(code).toContain(base.url);
});

it('un texte ne peut pas sortir du script', () => {
  const code = buildBubbleCode({ ...base, text: '</script><img src=x>"' });
  expect(code.match(/<\/script>/g)).toHaveLength(1);
  expect(code).not.toContain('<img');
});
