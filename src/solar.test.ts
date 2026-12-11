import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  computeRoofNormals,
  computeRoofNormalsFromArrays,
  computeSunDirection,
  evaluateSolarPotentialBatch,
  lambert93ToLatitudeDeg,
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

  it('adapts sun elevation to dynamic latitude derived from Lambert-93', () => {
    const latMarseille = lambert93ToLatitudeDeg(6247000);
    const latDunkerque = lambert93ToLatitudeDeg(7104000);
    expect(latMarseille).toBeCloseTo(43.3, 0);
    expect(latDunkerque).toBeCloseTo(51.0, 0);

    const sunMarseille = computeSunDirection(13, 12, latMarseille);
    const sunDunkerque = computeSunDirection(13, 12, latDunkerque);
    expect(sunMarseille.elevationDeg).toBeGreaterThan(sunDunkerque.elevationDeg + 5);
  });

  it('penalizes annual kWh/m²/year when a taller obstacle to the South casts a shadow', () => {
    // Scène 1 : toit plat dégagé à y=6
    const ptsOpen: number[] = [];
    const clsOpen: number[] = [];
    for (let x = 0; x <= 6; x += 1.5) {
      for (let z = 0; z <= 6; z += 1.5) {
        ptsOpen.push(x, 6, z);
        clsOpen.push(6);
      }
    }

    // Scène 2 : même toit à y=6, mais avec un immeuble de 26 m juste au Sud (+Z = 9..15)
    const ptsShaded = [...ptsOpen];
    const clsShaded = [...clsOpen];
    for (let x = -3; x <= 9; x += 1.5) {
      for (let z = 9; z <= 15; z += 1.5) {
        ptsShaded.push(x, 26, z);
        clsShaded.push(6);
      }
    }

    const openRoof = computeRoofNormalsFromArrays(
      new Float32Array(ptsOpen),
      new Uint8Array(clsOpen),
      clsOpen.length,
      48.85
    ).roofData;

    const shadedRoof = computeRoofNormalsFromArrays(
      new Float32Array(ptsShaded),
      new Uint8Array(clsShaded),
      clsShaded.length,
      48.85
    ).roofData;

    const sun = computeSunDirection(13, 6, 48.85);
    const openEval = evaluateSolarPotentialBatch([openRoof], sun.direction, sun.elevationDeg, sun.azimuthDeg);
    const shadedEval = evaluateSolarPotentialBatch([shadedRoof], sun.direction, sun.elevationDeg, sun.azimuthDeg);

    expect(openEval.annualYieldKwhM2).toBeGreaterThan(150);
    expect(shadedEval.annualYieldKwhM2).toBeLessThan(openEval.annualYieldKwhM2 * 0.9);
  });
});
