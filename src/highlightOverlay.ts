import * as THREE from 'three';

export interface HighlightCellPoint {
  cell_x: number;
  cell_y: number;
  height_m?: number;
}

/**
 * Construit une requête SELECT retournant les cellules `(cell_x, cell_y, height_m)`
 * correspondant à la clause WHERE d'une requête KPI (même agrégée).
 */
export function buildHighlightSqlFromQuery(executedSql: string, maxCells = 5000): string {
  const whereMatch = /\bWHERE\b([\s\S]*?)(?=\bGROUP\s+BY\b|\bORDER\s+BY\b|\bHAVING\b|\bLIMIT\b|$)/i.exec(
    executedSql
  );
  const whereClause = whereMatch ? whereMatch[1].trim() : '';
  return whereClause
    ? `SELECT cell_x, cell_y, height_m FROM grid_cells WHERE ${whereClause} LIMIT ${maxCells}`
    : `SELECT cell_x, cell_y, height_m FROM grid_cells LIMIT ${maxCells}`;
}

/**
 * Gère un calque 3D `THREE.Points` ambre pour mettre en surbrillance les cellules
 * retournées par une requête SQL, synchronisé avec le Floating Origin.
 */
export class HighlightOverlay {
  private readonly scene: THREE.Scene;
  private points: THREE.Points | null = null;
  private cellCount = 0;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
  }

  isActive(): boolean {
    return this.points !== null;
  }

  getCount(): number {
    return this.cellCount;
  }

  setCells(
    cells: HighlightCellPoint[],
    sceneOriginX: number,
    sceneOriginY: number,
    floatingOffset: { x: number; z: number }
  ): number {
    this.clear();
    if (cells.length === 0) return 0;

    const positions = new Float32Array(cells.length * 3);
    let valid = 0;
    for (const c of cells) {
      if (!Number.isFinite(c.cell_x) || !Number.isFinite(c.cell_y)) continue;
      const lx = c.cell_x - sceneOriginX - floatingOffset.x;
      const ly = (Number.isFinite(c.height_m) ? (c.height_m as number) : 0) + 0.5;
      const lz = -(c.cell_y - sceneOriginY) - floatingOffset.z;
      positions[valid * 3] = lx;
      positions[valid * 3 + 1] = ly;
      positions[valid * 3 + 2] = lz;
      valid++;
    }

    if (valid === 0) return 0;

    const trimmed = valid === cells.length ? positions : positions.subarray(0, valid * 3);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(trimmed, 3));
    geometry.computeBoundingSphere();

    const material = new THREE.PointsMaterial({
      color: 0xa66bff,
      size: 4.0,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.95,
    });

    this.points = new THREE.Points(geometry, material);
    this.cellCount = valid;
    this.scene.add(this.points);
    return valid;
  }

  shift(dx: number, dz: number): void {
    if (!this.points) return;
    this.points.position.x -= dx;
    this.points.position.z -= dz;
  }

  clear(): void {
    if (!this.points) return;
    this.scene.remove(this.points);
    this.points.geometry.dispose();
    if (Array.isArray(this.points.material)) {
      this.points.material.forEach((m) => m.dispose());
    } else {
      this.points.material.dispose();
    }
    this.points = null;
    this.cellCount = 0;
  }
}
