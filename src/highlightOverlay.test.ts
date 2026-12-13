import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { buildHighlightSqlFromQuery, HighlightOverlay } from './highlightOverlay';

describe('buildHighlightSqlFromQuery', () => {
  it('extrait la clause WHERE d une requête agrégée pour cibler les cellules', () => {
    const sql = buildHighlightSqlFromQuery(
      'SELECT ROUND(SUM(area_m2), 0) AS surface_m2 FROM grid_cells WHERE dominant_class = 6 AND irradiance >= 0.70 GROUP BY tile_id LIMIT 200'
    );
    expect(sql).toBe(
      'SELECT cell_x, cell_y, height_m FROM grid_cells WHERE dominant_class = 6 AND irradiance >= 0.70 LIMIT 5000'
    );
  });

  it('gère une requête sans clause WHERE', () => {
    const sql = buildHighlightSqlFromQuery('SELECT COUNT(*) FROM grid_cells LIMIT 200');
    expect(sql).toBe('SELECT cell_x, cell_y, height_m FROM grid_cells LIMIT 5000');
  });
});

describe('HighlightOverlay', () => {
  it('ajoute les points en repère Three.js, décale avec FloatingOrigin et libère le GPU au clear', () => {
    const scene = new THREE.Scene();
    const overlay = new HighlightOverlay(scene);

    const count = overlay.setCells(
      [{ cell_x: 663510, cell_y: 6860480, height_m: 12 }],
      663500,
      6860500,
      { x: 0, z: 0 }
    );

    expect(count).toBe(1);
    expect(overlay.isActive()).toBe(true);
    expect(scene.children).toHaveLength(1);

    const pts = scene.children[0] as THREE.Points;
    const pos = pts.geometry.getAttribute('position');
    expect(pos.getX(0)).toBeCloseTo(10);
    expect(pos.getY(0)).toBeCloseTo(12.5);
    expect(pos.getZ(0)).toBeCloseTo(20); // -(6860480 - 6860500) = +20

    const disposeSpy = vi.spyOn(pts.geometry, 'dispose');
    overlay.shift(100, -50);
    expect(pts.position.x).toBeCloseTo(-100);
    expect(pts.position.z).toBeCloseTo(50);

    overlay.clear();
    expect(overlay.isActive()).toBe(false);
    expect(scene.children).toHaveLength(0);
    expect(disposeSpy).toHaveBeenCalledTimes(1);
  });
});
