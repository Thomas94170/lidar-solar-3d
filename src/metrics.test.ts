import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { computeUrbanMetrics, formatClassLabel } from './metrics';

function makePointCloud(points: Array<[number, number, number, number]>): THREE.BufferGeometry {
  const positions = new Float32Array(points.length * 3);
  const classifications = new Uint8Array(points.length);
  points.forEach(([x, y, z, cls], i) => {
    positions[i * 3] = x;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = z;
    classifications[i] = cls;
  });

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aClassification', new THREE.BufferAttribute(classifications, 1, false));
  return geometry;
}

describe('computeUrbanMetrics', () => {
  it('computes 2D grid canopy, building, vegetation, and ground percentages', () => {
    // 4 points in 4 distinct 2m x 2m cells
    const geom = makePointCloud([
      [0.5, 12.0, 0.5, 5], // Canopée (5)
      [2.5, 18.5, 0.5, 6], // Bâtiment (6)
      [0.5, 1.0, 2.5, 3], // Végétation basse (3)
      [2.5, 0.0, 2.5, 2], // Sol uniquement (2)
    ]);

    const m = computeUrbanMetrics(geom);
    expect(m.totalPoints).toBe(4);
    expect(m.analyzedAreaM2).toBe(16); // 4 cells * 4 m²
    expect(m.canopyCoverPct).toBeCloseTo(25, 5);
    expect(m.buildingCoverPct).toBeCloseTo(25, 5);
    expect(m.vegCoverPct).toBeCloseTo(50, 5);
    expect(m.groundOnlyPct).toBeCloseTo(25, 5);
    expect(m.maxBuildingHeight).toBeCloseTo(18.5, 5);
    expect(m.maxCanopyHeight).toBeCloseTo(12.0, 5);
  });

  it('avoids LiDAR multi-return bias by aggregating per 2m x 2m cell', () => {
    const pts: Array<[number, number, number, number]> = [];
    // 50 canopy returns in cell (0, 0)
    for (let i = 0; i < 50; i++) {
      pts.push([0.5, 8 + i * 0.1, 0.5, 5]);
    }
    // 1 building return in cell (2, 0)
    pts.push([2.5, 10, 0.5, 6]);

    const m = computeUrbanMetrics(makePointCloud(pts));
    expect(m.canopyCoverPct).toBeCloseTo(50, 5);
    expect(m.buildingCoverPct).toBeCloseTo(50, 5);
  });

  it('formats IGN classification labels', () => {
    expect(formatClassLabel(2)).toBe('Sol (2)');
    expect(formatClassLabel(5)).toBe('Végétation haute / Canopée (5)');
    expect(formatClassLabel(6)).toBe('Bâtiment (6)');
    expect(formatClassLabel(99)).toBe('Autre (99)');
  });
});
