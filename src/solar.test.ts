import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  computeRoofNormals,
  computeSunDirection,
  evaluateSolarPotentialBatch,
} from './solar';

function makeBuildingGrid(
  heightFn: (x: number, z: number) => number,
  size = 9,
  step = 1.5
): THREE.BufferGeometry {
  const pts: Array<[number, number, number, number]> = [];
  for (let x = 0; x <= size; x += step) {
    for (let z = 0; z <= size; z += step) {
      pts.push([x, heightFn(x, z), z, 6]);
    }
  }
  const positions = new Float32Array(pts.length * 3);
  const classifications = new Uint8Array(pts.length);
  pts.forEach(([x, y, z, cls], i) => {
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

describe('solar model', () => {
  it('places the sun high in the South at June solar noon', () => {
    const sun = computeSunDirection(13, 6);
    expect(sun.direction.length()).toBeCloseTo(1, 5);
    expect(sun.elevationDeg).toBeGreaterThan(60);
    expect(sun.direction.z).toBeGreaterThan(0); // +Z = Sud
    expect(sun.azimuthDeg).toBeCloseTo(180, 0);
  });

  it('returns zero favorable area and zero kWc at night', () => {
    const geom = makeBuildingGrid(() => 10);
    const roofData = computeRoofNormals(geom);
    const night = computeSunDirection(23, 12);

    expect(night.direction.y).toBeLessThan(0);
    const result = evaluateSolarPotentialBatch(
      [roofData],
      night.direction,
      night.elevationDeg,
      night.azimuthDeg
    );
    expect(result.totalRoofAreaM2).toBeGreaterThan(0);
    expect(result.favorableRoofAreaM2).toBe(0);
    expect(result.estimatedPeakKw).toBe(0);
  });

  it('estimates favorable m² and 0.20 kWc/m² on a flat roof at summer noon', () => {
    const geom = makeBuildingGrid(() => 12);
    const roofData = computeRoofNormals(geom);
    const sun = computeSunDirection(13, 6);

    const normalAttr = geom.getAttribute('aNormal') as THREE.BufferAttribute;
    expect(normalAttr).toBeDefined();
    expect(normalAttr.getY(0)).toBeCloseTo(1, 5);

    const result = evaluateSolarPotentialBatch(
      [roofData],
      sun.direction,
      sun.elevationDeg,
      sun.azimuthDeg
    );
    expect(result.favorableRatioPct).toBeCloseTo(100, 1);
    expect(result.estimatedPeakKw).toBeCloseTo(result.favorableRoofAreaM2 * 0.2, 5);
  });

  it('gives higher irradiance on South-facing slope than steep North-facing slope in winter', () => {
    // South-facing roof: height decreases as z increases (+Z = South)
    const southRoof = computeRoofNormals(makeBuildingGrid((_x, z) => 15 - 0.6 * z));
    // North-facing roof: height increases as z increases
    const northRoof = computeRoofNormals(makeBuildingGrid((_x, z) => 10 + 0.6 * z));

    const winterNoon = computeSunDirection(13, 12);
    const southEval = evaluateSolarPotentialBatch(
      [southRoof],
      winterNoon.direction,
      winterNoon.elevationDeg,
      winterNoon.azimuthDeg
    );
    const northEval = evaluateSolarPotentialBatch(
      [northRoof],
      winterNoon.direction,
      winterNoon.elevationDeg,
      winterNoon.azimuthDeg
    );

    expect(southEval.favorableRoofAreaM2).toBeGreaterThan(northEval.favorableRoofAreaM2);
  });
});
