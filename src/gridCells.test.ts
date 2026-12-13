import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { aggregateTileToGridCells } from './gridCells';

describe('aggregateTileToGridCells', () => {
  it('agrège les points en cellules 2m x 2m avec classe dominante, hauteur, pente et irradiance', () => {
    // 3 points dans la même cellule [0..2, 0..2] : 2 bâtiments (6), 1 végétation (5)
    // 1 point dans une autre cellule [4..6, -4..-2]
    const positions = new Float32Array([
      0.5, 10.0, 0.5,
      1.2, 14.0, 1.1,
      0.8, 12.0, 1.5,
      4.5, 2.0, -3.5,
    ]);
    const classifications = new Uint8Array([6, 6, 5, 2]);
    // Normales orientées plein Sud (+Z) inclinées (~30° du zénith) pour les 3 premiers points
    const normals = new Float32Array([
      0, 0.866, 0.5,
      0, 0.866, 0.5,
      0, 0.866, 0.5,
      0, 1.0, 0,
    ]);
    const sunDirection = new THREE.Vector3(0, 0.866, 0.5).normalize();

    const cells = aggregateTileToGridCells({
      positions,
      classifications,
      normals,
      sunDirection,
      originLambertX: 663000,
      originLambertY: 6861000,
      tileId: 'tile_0_0',
    });

    expect(cells).toHaveLength(2);

    const roofCell = cells.find((c) => c.dominant_class === 6);
    expect(roofCell).toBeDefined();
    expect(roofCell!.area_m2).toBe(4);
    expect(roofCell!.height_m).toBeCloseTo(12.0);
    expect(roofCell!.cell_x).toBeCloseTo(663001.0);
    expect(roofCell!.cell_y).toBeCloseTo(6860999.0);
    expect(roofCell!.slope_deg).toBeCloseTo(30, 0);
    expect(roofCell!.aspect_deg).toBeCloseTo(180, 0); // Plein Sud (+Z)
    expect(roofCell!.irradiance).toBeCloseTo(1.0, 2);

    const groundCell = cells.find((c) => c.dominant_class === 2);
    expect(groundCell).toBeDefined();
    expect(groundCell!.height_m).toBeCloseTo(2.0);
    expect(groundCell!.slope_deg).toBeCloseTo(0, 1);
  });

  it('retourne un tableau vide si le nuage est vide', () => {
    const cells = aggregateTileToGridCells({
      positions: new Float32Array(0),
      classifications: new Uint8Array(0),
      sunDirection: new THREE.Vector3(0, 1, 0),
      originLambertX: 663000,
      originLambertY: 6861000,
      tileId: 'empty',
    });
    expect(cells).toEqual([]);
  });
});
