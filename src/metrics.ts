import * as THREE from 'three';

export interface UrbanMetrics {
  totalPoints: number;
  classCounts: Record<number, number>;
  canopyCoverPct: number;
  buildingCoverPct: number;
  vegCoverPct: number;
  groundOnlyPct: number;
  maxBuildingHeight: number;
  maxCanopyHeight: number;
  analyzedAreaM2: number;
}

const CELL_SIZE_M = 2.0;

/**
 * Calcule l'indice de canopée et l'occupation du sol sur une grille 2D (2 m x 2 m)
 * afin d'éviter le biais lié aux retours multiples du LiDAR dans la végétation.
 */
export function computeUrbanMetrics(geometry: THREE.BufferGeometry): UrbanMetrics {
  const posAttr = geometry.getAttribute('position') as THREE.BufferAttribute;
  const clsAttr = geometry.getAttribute('aClassification') as THREE.BufferAttribute;
  return computeUrbanMetricsFromArrays(
    posAttr.array as Float32Array,
    clsAttr.array as Uint8Array,
    posAttr.count
  );
}

/**
 * Version pure sur TypedArrays (utilisable dans un Web Worker sans BufferGeometry).
 */
export function computeUrbanMetricsFromArrays(
  positions: Float32Array,
  classifications: Uint8Array,
  totalPoints: number
): UrbanMetrics {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < totalPoints; i++) {
    const x = positions[i * 3];
    const z = positions[i * 3 + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  if (totalPoints === 0) {
    minX = maxX = minZ = maxZ = 0;
  }

  const cols = Math.max(1, Math.ceil((maxX - minX) / CELL_SIZE_M) + 1);
  const rows = Math.max(1, Math.ceil((maxZ - minZ) / CELL_SIZE_M) + 1);

  // Bitmask par cellule : 1=sol(2), 2=veg basse/moy(3,4), 4=canopée(5), 8=bâti(6), 16=eau(9)
  const cellFlags = new Uint8Array(cols * rows);
  const classCounts: Record<number, number> = {};

  let maxBuildingHeight = 0;
  let maxCanopyHeight = 0;

  for (let i = 0; i < totalPoints; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    const cls = classifications[i];

    classCounts[cls] = (classCounts[cls] ?? 0) + 1;

    const col = Math.min(cols - 1, Math.max(0, Math.floor((x - minX) / CELL_SIZE_M)));
    const row = Math.min(rows - 1, Math.max(0, Math.floor((z - minZ) / CELL_SIZE_M)));
    const cellIdx = row * cols + col;

    if (cls === 2) {
      cellFlags[cellIdx] |= 1;
    } else if (cls === 3 || cls === 4) {
      cellFlags[cellIdx] |= 2;
    } else if (cls === 5) {
      cellFlags[cellIdx] |= 4;
      if (y > maxCanopyHeight) maxCanopyHeight = y;
    } else if (cls === 6) {
      cellFlags[cellIdx] |= 8;
      if (y > maxBuildingHeight) maxBuildingHeight = y;
    } else if (cls === 9) {
      cellFlags[cellIdx] |= 16;
    }
  }

  let occupiedCells = 0;
  let canopyCells = 0;
  let buildingCells = 0;
  let vegCells = 0;
  let groundOnlyCells = 0;

  for (let i = 0; i < cellFlags.length; i++) {
    const f = cellFlags[i];
    if (f === 0) continue;
    occupiedCells++;
    if ((f & 4) !== 0) canopyCells++;
    if ((f & (2 | 4)) !== 0) vegCells++;
    if ((f & 8) !== 0) buildingCells++;
    if (f === 1) groundOnlyCells++;
  }

  const denom = Math.max(1, occupiedCells);
  const cellArea = CELL_SIZE_M * CELL_SIZE_M;

  return {
    totalPoints,
    classCounts,
    canopyCoverPct: (canopyCells / denom) * 100,
    buildingCoverPct: (buildingCells / denom) * 100,
    vegCoverPct: (vegCells / denom) * 100,
    groundOnlyPct: (groundOnlyCells / denom) * 100,
    maxBuildingHeight,
    maxCanopyHeight,
    analyzedAreaM2: occupiedCells * cellArea,
  };
}

export function formatClassLabel(cls: number): string {
  switch (cls) {
    case 2:
      return 'Sol (2)';
    case 3:
      return 'Végétation basse (3)';
    case 4:
      return 'Végétation moyenne (4)';
    case 5:
      return 'Végétation haute / Canopée (5)';
    case 6:
      return 'Bâtiment (6)';
    case 9:
      return 'Eau (9)';
    default:
      return `Autre (${cls})`;
  }
}
