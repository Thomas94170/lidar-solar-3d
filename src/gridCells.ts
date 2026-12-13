import * as THREE from 'three';

export interface GridCell {
  cell_id: string;
  cell_x: number;
  cell_y: number;
  area_m2: number;
  dominant_class: number;
  height_m: number;
  irradiance: number;
  slope_deg: number;
  aspect_deg: number;
  tile_id: string;
  tile_label: string;
}

export interface AggregateGridCellsInput {
  positions: Float32Array;
  classifications: Uint8Array;
  normals?: Float32Array;
  sunDirection: THREE.Vector3;
  originLambertX: number;
  originLambertY: number;
  tileId: string;
  tileLabel?: string;
  cellSizeM?: number;
}

interface CellAccumulator {
  gx: number;
  gz: number;
  count: number;
  sumHeight: number;
  sumNx: number;
  sumNy: number;
  sumNz: number;
  normalCount: number;
  classCounts: Map<number, number>;
}

const DEFAULT_CELL_SIZE_M = 2;

/**
 * Agrège un nuage de points Three.js (Y-up, Nord = -Z) en cellules régulières `2 m × 2 m`
 * prêtes à être requêtées dans DuckDB-Wasm (`grid_cells`).
 */
export function aggregateTileToGridCells(input: AggregateGridCellsInput): GridCell[] {
  const {
    positions,
    classifications,
    normals,
    sunDirection,
    originLambertX,
    originLambertY,
    tileId,
    tileLabel,
    cellSizeM = DEFAULT_CELL_SIZE_M,
  } = input;

  const pointCount = Math.min(Math.floor(positions.length / 3), classifications.length);
  if (pointCount === 0) return [];

  const cellAreaM2 = cellSizeM * cellSizeM;
  const sunNorm = sunDirection.clone().normalize();
  const buckets = new Map<string, CellAccumulator>();

  for (let i = 0; i < pointCount; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;

    const gx = Math.floor(x / cellSizeM);
    const gz = Math.floor(z / cellSizeM);
    const key = `${gx}:${gz}`;

    let acc = buckets.get(key);
    if (!acc) {
      acc = {
        gx,
        gz,
        count: 0,
        sumHeight: 0,
        sumNx: 0,
        sumNy: 0,
        sumNz: 0,
        normalCount: 0,
        classCounts: new Map(),
      };
      buckets.set(key, acc);
    }

    acc.count += 1;
    acc.sumHeight += y;

    const cls = classifications[i];
    acc.classCounts.set(cls, (acc.classCounts.get(cls) ?? 0) + 1);

    if (normals && i * 3 + 2 < normals.length) {
      const nx = normals[i * 3];
      const ny = normals[i * 3 + 1];
      const nz = normals[i * 3 + 2];
      if (Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz)) {
        acc.sumNx += nx;
        acc.sumNy += ny;
        acc.sumNz += nz;
        acc.normalCount += 1;
      }
    }
  }

  const cells: GridCell[] = [];
  for (const [key, acc] of buckets.entries()) {
    let dominantClass = 0;
    let bestCount = -1;
    for (const [cls, cnt] of acc.classCounts.entries()) {
      if (cnt > bestCount) {
        bestCount = cnt;
        dominantClass = cls;
      }
    }

    let nx = 0;
    let ny = 1;
    let nz = 0;
    if (acc.normalCount > 0) {
      const len = Math.hypot(acc.sumNx, acc.sumNy, acc.sumNz);
      if (len > 1e-6) {
        nx = acc.sumNx / len;
        ny = acc.sumNy / len;
        nz = acc.sumNz / len;
      }
    }

    const slopeDeg = THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(ny, -1, 1)));
    // Azimut 0° = Nord (-Z), 90° = Est (+X), 180° = Sud (+Z), 270° = Ouest (-X)
    const rawAspect = THREE.MathUtils.radToDeg(Math.atan2(nx, -nz));
    const aspectDeg = (rawAspect + 360) % 360;

    const irradiance =
      sunNorm.y > 0.05
        ? THREE.MathUtils.clamp(nx * sunNorm.x + ny * sunNorm.y + nz * sunNorm.z, 0, 1)
        : 0;

    const localCenterX = (acc.gx + 0.5) * cellSizeM;
    const localCenterZ = (acc.gz + 0.5) * cellSizeM;

    cells.push({
      cell_id: `${tileId}:${key}`,
      cell_x: originLambertX + localCenterX,
      cell_y: originLambertY - localCenterZ,
      area_m2: cellAreaM2,
      dominant_class: dominantClass,
      height_m: acc.sumHeight / acc.count,
      irradiance,
      slope_deg: slopeDeg,
      aspect_deg: aspectDeg,
      tile_id: tileId,
      tile_label: tileLabel ?? tileId,
    });
  }

  return cells;
}
