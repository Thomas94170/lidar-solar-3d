import * as THREE from 'three';

const ROOF_CELL_SIZE_M = 1.5;
const LATITUDE_RAD = THREE.MathUtils.degToRad(48.85); // Latitude moyenne France / IDF
const PV_POWER_KW_PER_M2 = 0.2; // ~200 Wc/m² (rendement panneau standard)

export interface RoofAnalysisData {
  /** Normales (nx, ny, nz) de chaque cellule de toiture valide */
  cellNormals: Float32Array;
  roofCellCount: number;
  cellAreaM2: number;
}

export interface SolarPotentialMetrics {
  sunElevationDeg: number;
  sunAzimuthDeg: number;
  totalRoofAreaM2: number;
  favorableRoofAreaM2: number;
  favorableRatioPct: number;
  estimatedPeakKw: number;
}

/**
 * Calcule la direction unitaire du soleil dans le repère Three.js
 * (+X = Est, +Y = Haut, +Z = Sud, -Z = Nord) pour une heure et un mois donnés.
 */
export function computeSunDirection(hour: number, month: number): {
  direction: THREE.Vector3;
  elevationDeg: number;
  azimuthDeg: number;
} {
  // Jour approximatif de l'année (1..365)
  const dayOfYear = (month - 1) * 30.44 + 15;
  const declination = THREE.MathUtils.degToRad(
    23.44 * Math.sin(((2 * Math.PI) / 365) * (dayOfYear - 81))
  );

  // Heure solaire approximative en France (décalage moyen ~1h)
  const solarHour = hour - 1.0;
  const hourAngle = THREE.MathUtils.degToRad(15 * (solarHour - 12));

  const sinPhi = Math.sin(LATITUDE_RAD);
  const cosPhi = Math.cos(LATITUDE_RAD);
  const sinDec = Math.sin(declination);
  const cosDec = Math.cos(declination);
  const cosH = Math.cos(hourAngle);
  const sinH = Math.sin(hourAngle);

  const x = -cosDec * sinH; // +X = Est (matin), -X = Ouest (après-midi)
  const y = sinPhi * sinDec + cosPhi * cosDec * cosH; // sin(élévation)
  const z = sinPhi * cosDec * cosH - cosPhi * sinDec; // +Z = Sud

  const direction = new THREE.Vector3(x, y, z).normalize();
  const elevationDeg = THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(y, -1, 1)));

  // Azimut depuis le Nord (0° = Nord, 90° = Est, 180° = Sud, 270° = Ouest)
  let azimuthDeg = THREE.MathUtils.radToDeg(Math.atan2(x, -z));
  if (azimuthDeg < 0) azimuthDeg += 360;

  return { direction, elevationDeg, azimuthDeg };
}

/**
 * Estime les normales locales des toitures (classe 6) via une grille 2D de hauteur max
 * et attache l'attribut `aNormal` à la BufferGeometry.
 */
export function computeRoofNormals(geometry: THREE.BufferGeometry): RoofAnalysisData {
  const posAttr = geometry.getAttribute('position') as THREE.BufferAttribute;
  const clsAttr = geometry.getAttribute('aClassification') as THREE.BufferAttribute;

  const { roofData, pointNormals } = computeRoofNormalsFromArrays(
    posAttr.array as Float32Array,
    clsAttr.array as Uint8Array,
    posAttr.count
  );
  geometry.setAttribute('aNormal', new THREE.BufferAttribute(pointNormals, 3));
  return roofData;
}

/**
 * Version pure sur TypedArrays (exécutable dans un Web Worker sans BufferGeometry).
 */
export function computeRoofNormalsFromArrays(
  positions: Float32Array,
  classifications: Uint8Array,
  count: number
): { roofData: RoofAnalysisData; pointNormals: Float32Array } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < count; i++) {
    const x = positions[i * 3];
    const z = positions[i * 3 + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  if (count === 0) {
    minX = maxX = minZ = maxZ = 0;
  }

  const cols = Math.max(1, Math.ceil((maxX - minX) / ROOF_CELL_SIZE_M) + 1);
  const rows = Math.max(1, Math.ceil((maxZ - minZ) / ROOF_CELL_SIZE_M) + 1);

  const maxYGrid = new Float32Array(cols * rows).fill(-Infinity);

  // Passe 1 : hauteur max par cellule pour les points bâtiment (classe 6)
  for (let i = 0; i < count; i++) {
    if (classifications[i] !== 6) continue;
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];

    const col = Math.min(cols - 1, Math.max(0, Math.floor((x - minX) / ROOF_CELL_SIZE_M)));
    const row = Math.min(rows - 1, Math.max(0, Math.floor((z - minZ) / ROOF_CELL_SIZE_M)));
    const idx = row * cols + col;
    if (y > maxYGrid[idx]) {
      maxYGrid[idx] = y;
    }
  }

  // Passe 2 : calcul des normales par différences finies sur la grille de toiture
  const gridNormals = new Float32Array(cols * rows * 3);
  const validRoofCell = new Uint8Array(cols * rows);
  let roofCellCount = 0;

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const idx = row * cols + col;
      const hC = maxYGrid[idx];
      if (!Number.isFinite(hC)) continue;

      const hL = col > 0 ? maxYGrid[idx - 1] : -Infinity;
      const hR = col < cols - 1 ? maxYGrid[idx + 1] : -Infinity;
      const hU = row > 0 ? maxYGrid[idx - cols] : -Infinity;
      const hD = row < rows - 1 ? maxYGrid[idx + cols] : -Infinity;

      let dydx = 0;
      if (Number.isFinite(hL) && Number.isFinite(hR)) {
        dydx = (hR - hL) / (2 * ROOF_CELL_SIZE_M);
      } else if (Number.isFinite(hR)) {
        dydx = (hR - hC) / ROOF_CELL_SIZE_M;
      } else if (Number.isFinite(hL)) {
        dydx = (hC - hL) / ROOF_CELL_SIZE_M;
      }

      let dydz = 0;
      if (Number.isFinite(hU) && Number.isFinite(hD)) {
        dydz = (hD - hU) / (2 * ROOF_CELL_SIZE_M);
      } else if (Number.isFinite(hD)) {
        dydz = (hD - hC) / ROOF_CELL_SIZE_M;
      } else if (Number.isFinite(hU)) {
        dydz = (hC - hU) / ROOF_CELL_SIZE_M;
      }

      const len = Math.hypot(-dydx, 1, -dydz);
      const nx = -dydx / len;
      const ny = 1 / len;
      const nz = -dydz / len;

      // On ignore les bordures quasi-verticales (pente > ~70°)
      if (ny > 0.35) {
        gridNormals[idx * 3] = nx;
        gridNormals[idx * 3 + 1] = ny;
        gridNormals[idx * 3 + 2] = nz;
        validRoofCell[idx] = 1;
        roofCellCount++;
      }
    }
  }

  // Passe 3 : attribution de aNormal à chaque point de la géométrie
  const pointNormals = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    if (classifications[i] !== 6) {
      pointNormals[i * 3] = 0;
      pointNormals[i * 3 + 1] = 1;
      pointNormals[i * 3 + 2] = 0;
      continue;
    }

    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    const col = Math.min(cols - 1, Math.max(0, Math.floor((x - minX) / ROOF_CELL_SIZE_M)));
    const row = Math.min(rows - 1, Math.max(0, Math.floor((z - minZ) / ROOF_CELL_SIZE_M)));
    const idx = row * cols + col;

    // On ne marque comme toiture que les points proches du sommet de la cellule (exclut les façades)
    if (validRoofCell[idx] && y >= maxYGrid[idx] - 1.2) {
      pointNormals[i * 3] = gridNormals[idx * 3];
      pointNormals[i * 3 + 1] = gridNormals[idx * 3 + 1];
      pointNormals[i * 3 + 2] = gridNormals[idx * 3 + 2];
    } else {
      // Façade ou mur : normale nulle (signalée au shader pour ne pas colorer en potentiel solaire)
      pointNormals[i * 3] = 0;
      pointNormals[i * 3 + 1] = 0;
      pointNormals[i * 3 + 2] = 0;
    }
  }

  const cellNormals = new Float32Array(roofCellCount * 3);
  let cursor = 0;
  for (let idx = 0; idx < validRoofCell.length; idx++) {
    if (!validRoofCell[idx]) continue;
    cellNormals[cursor * 3] = gridNormals[idx * 3];
    cellNormals[cursor * 3 + 1] = gridNormals[idx * 3 + 1];
    cellNormals[cursor * 3 + 2] = gridNormals[idx * 3 + 2];
    cursor++;
  }

  return {
    roofData: {
      cellNormals,
      roofCellCount,
      cellAreaM2: ROOF_CELL_SIZE_M * ROOF_CELL_SIZE_M,
    },
    pointNormals,
  };
}

/**
 * Évalue la surface de toiture favorable et le potentiel photovoltaïque (kWc)
 * pour une direction solaire donnée.
 */
export function evaluateSolarPotential(
  roofData: RoofAnalysisData,
  sunDir: THREE.Vector3,
  elevationDeg: number,
  azimuthDeg: number
): SolarPotentialMetrics {
  return evaluateSolarPotentialBatch([roofData], sunDir, elevationDeg, azimuthDeg);
}

export function evaluateSolarPotentialBatch(
  roofDatasets: RoofAnalysisData[],
  sunDir: THREE.Vector3,
  elevationDeg: number,
  azimuthDeg: number
): SolarPotentialMetrics {
  let totalRoofAreaM2 = 0;
  let favorableRoofAreaM2 = 0;
  const isDaylight = sunDir.y > 0.05;

  for (const roofData of roofDatasets) {
    totalRoofAreaM2 += roofData.roofCellCount * roofData.cellAreaM2;
    if (!isDaylight || roofData.roofCellCount === 0) continue;

    let favorableCells = 0;
    const normals = roofData.cellNormals;
    for (let i = 0; i < roofData.roofCellCount; i++) {
      const nx = normals[i * 3];
      const ny = normals[i * 3 + 1];
      const nz = normals[i * 3 + 2];
      const cosTheta = nx * sunDir.x + ny * sunDir.y + nz * sunDir.z;
      if (cosTheta >= 0.45) {
        favorableCells++;
      }
    }
    favorableRoofAreaM2 += favorableCells * roofData.cellAreaM2;
  }

  const favorableRatioPct =
    totalRoofAreaM2 > 0 ? (favorableRoofAreaM2 / totalRoofAreaM2) * 100 : 0;

  return {
    sunElevationDeg: elevationDeg,
    sunAzimuthDeg: azimuthDeg,
    totalRoofAreaM2,
    favorableRoofAreaM2,
    favorableRatioPct,
    estimatedPeakKw: favorableRoofAreaM2 * PV_POWER_KW_PER_M2,
  };
}
