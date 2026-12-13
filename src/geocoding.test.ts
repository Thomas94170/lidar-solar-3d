import { afterEach, describe, expect, it, vi } from 'vitest';
import { reverseGeocodeLambert93 } from './geocoding';

describe('reverseGeocodeLambert93', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('résout une coordonnée Lambert-93 en libellé d adresse et met en cache', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          features: [{ properties: { label: '12 Rue des Arts, Le Perreux-sur-Marne' } }],
        }),
        { status: 200 }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const first = await reverseGeocodeLambert93(663500, 6860500);
    const second = await reverseGeocodeLambert93(663500, 6860500);

    expect(first).toBe('12 Rue des Arts, Le Perreux-sur-Marne');
    expect(second).toBe('12 Rue des Arts, Le Perreux-sur-Marne');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retourne un libellé L93 de repli en cas d erreur réseau', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    const label = await reverseGeocodeLambert93(664100, 6861200);
    expect(label).toBe('L93 (664100, 6861200)');
  });
});
