import { describe, expect, it } from 'vitest';
import { parseViewStateFromSearch, serializeViewStateToUrl } from './viewState';

describe('viewState URL deep-link', () => {
  it('parses valid Lambert-93 coordinates, solar settings, and color mode', () => {
    const parsed = parseViewStateFromSearch(
      '?x=653070.41&y=6861908.04&hour=15.5&month=9&mode=solar&label=10%20Rue%20de%20Rivoli'
    );

    expect(parsed.x).toBeCloseTo(653070.41, 2);
    expect(parsed.y).toBeCloseTo(6861908.04, 2);
    expect(parsed.hour).toBe(15.5);
    expect(parsed.month).toBe(9);
    expect(parsed.colorMode).toBe('Potentiel Solaire');
    expect(parsed.label).toBe('10 Rue de Rivoli');
  });

  it('clamps out-of-range hour/month and rejects invalid or missing coordinates', () => {
    const parsed = parseViewStateFromSearch('?x=abc&y=6861908&hour=99&month=0&mode=unknown');

    expect(parsed.x).toBeNull();
    expect(parsed.y).toBeNull();
    expect(parsed.hour).toBe(21);
    expect(parsed.month).toBe(1);
    expect(parsed.colorMode).toBe('Classification IGN');
  });

  it('rejects coordinates outside metropolitan France Lambert-93 bounds', () => {
    const parsed = parseViewStateFromSearch('?x=10&y=20');
    expect(parsed.x).toBeNull();
    expect(parsed.y).toBeNull();
  });

  it('serializes and round-trips view state cleanly', () => {
    const url = serializeViewStateToUrl('https://thomas94170.github.io/lidar-solar-3d/', {
      x: 1043676.543,
      y: 6731285.128,
      hour: 13.25,
      month: 6,
      colorMode: 'Altitude',
      label: 'Huningue',
    });

    const parsedUrl = new URL(url);
    const roundTrip = parseViewStateFromSearch(parsedUrl.search);
    expect(roundTrip.x).toBeCloseTo(1043676.54, 2);
    expect(roundTrip.y).toBeCloseTo(6731285.13, 2);
    expect(roundTrip.hour).toBe(13.25);
    expect(roundTrip.month).toBe(6);
    expect(roundTrip.colorMode).toBe('Altitude');
    expect(roundTrip.label).toBe('Huningue');
  });

  it('keeps default hour/month when query param is empty and strips control chars from label', () => {
    const parsed = parseViewStateFromSearch('?hour=&month=&label=Paris%00%0A');
    expect(parsed.hour).toBe(13);
    expect(parsed.month).toBe(6);
    expect(parsed.label).toBe('Paris');
  });
});
