import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { TileManager, type TileManifest } from './tileManager';

function createManifest(): TileManifest {
  const tiles = [];
  for (let iz = -2; iz <= 1; iz++) {
    for (let ix = -2; ix <= 1; ix++) {
      tiles.push({
        id: `${ix}_${iz}`,
        ix,
        iz,
        centerX: (ix + 0.5) * 250,
        centerZ: (iz + 0.5) * 250,
        file: `tile_${ix}_${iz}.bin`,
        pointCount: 100,
      });
    }
  }
  return {
    tileSize: 250,
    globalOriginX: 663000,
    globalOriginY: 6861000,
    globalOriginZ: 30,
    minY: 0,
    maxY: 20,
    tiles,
  };
}

describe('TileManager.hasMissingTilesOutsideManifest', () => {
  it('retourne false au centre de la grille et true dès qu on sort du voisinage couvert', () => {
    const manager = new TileManager(
      createManifest(),
      '/',
      new THREE.ShaderMaterial(),
      vi.fn()
    );

    expect(manager.hasMissingTilesOutsideManifest(new THREE.Vector3(0, 0, 0))).toBe(false);
    // Déplacement à x = 300 m (tuile ix = 1) -> le voisinage 3x3 demande ix = 2 qui n'existe pas
    expect(manager.hasMissingTilesOutsideManifest(new THREE.Vector3(300, 0, 0))).toBe(true);

    manager.dispose();
  });
});
