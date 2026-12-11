import { describe, expect, it } from 'vitest';
import { lambert93ToWgs84, wgs84ToSlippyCoords } from './minimap';

describe('minimap projections', () => {
  it('converts Paris Lambert-93 coordinates to WGS84 accurately', () => {
    const { lon, lat } = lambert93ToWgs84(653070.41, 6861908.04);
    expect(lon).toBeCloseTo(2.36041, 3);
    expect(lat).toBeCloseTo(48.8555, 3);
  });

  it('converts Alsace (Huningue) Lambert-93 coordinates to WGS84 accurately', () => {
    const { lon, lat } = lambert93ToWgs84(1043676.54, 6731285);
    expect(lon).toBeCloseTo(7.57557, 3);
    expect(lat).toBeCloseTo(47.5923, 3);
  });

  it('converts WGS84 to fractional Slippy Map tile coordinates at zoom 15', () => {
    const { tx, ty } = wgs84ToSlippyCoords(2.36041, 48.8555, 15);
    expect(Math.floor(tx)).toBe(16598);
    expect(Math.floor(ty)).toBe(11273);
  });
});
