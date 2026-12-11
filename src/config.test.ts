import { describe, expect, it } from 'vitest';
import { buildCopcUrl, buildGeocodingUrl, buildWfsUrl } from './config';

describe('IGN endpoint & proxy configuration', () => {
  it('uses direct data.geopf.fr URLs when VITE_IGN_PROXY_URL is unset', () => {
    expect(buildGeocodingUrl('10 rue de Rivoli', '')).toBe(
      'https://data.geopf.fr/geocodage/search?q=10%20rue%20de%20Rivoli&limit=5'
    );
    expect(buildWfsUrl('653000,6861000,654000,6862000,EPSG:2154', 4, '')).toContain(
      'https://data.geopf.fr/wfs/ows?'
    );
    expect(buildCopcUrl('https://data.geopf.fr/tile.copc.laz', '')).toBe(
      'https://data.geopf.fr/tile.copc.laz'
    );
  });

  it('routes geocoding, WFS, and COPC through the configured proxy URL', () => {
    const proxy = 'https://proxy.example.workers.dev/';
    expect(buildGeocodingUrl('Paris', proxy)).toBe(
      'https://proxy.example.workers.dev/geocodage?q=Paris&limit=5'
    );
    expect(buildWfsUrl('0,0,1,1,EPSG:2154', 1, proxy)).toContain(
      'https://proxy.example.workers.dev/wfs?'
    );
    expect(buildCopcUrl('https://data.geopf.fr/tile.copc.laz', proxy)).toBe(
      'https://proxy.example.workers.dev/copc?url=https%3A%2F%2Fdata.geopf.fr%2Ftile.copc.laz'
    );
  });
});
