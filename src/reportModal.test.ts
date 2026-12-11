import { describe, expect, it } from 'vitest';
import { renderSimpleMarkdown } from './reportModal';

describe('renderSimpleMarkdown', () => {
  it('renders headings, bold text, and bullet lists safely', () => {
    const html = renderSimpleMarkdown(
      '## Synthèse\n\nPotentiel **élevé** sur cette toiture.\n- 120 kWc\n- 140 MWh/an'
    );
    expect(html).toContain('<h3>Synthèse</h3>');
    expect(html).toContain('<p>Potentiel <strong>élevé</strong> sur cette toiture.</p>');
    expect(html).toContain('<ul>\n<li>120 kWc</li>\n<li>140 MWh/an</li>\n</ul>');
  });

  it('escapes raw HTML tags to prevent XSS', () => {
    const html = renderSimpleMarkdown('<script>alert(1)</script>');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });
});
