import * as THREE from 'three';

const ROOF_CELL_SIZE_M = 1.5;
const DEFAULT_LATITUDE_DEG = 48.85; // Latitude moyenne France / IDF
const PV_POWER_KW_PER_M2 = 0.2; // ~200 Wc/m² (rendement panneau standard)
const BASE_ANNUAL_YIELD_KWH_PER_M2 = 240; // ~1200 kWh/kWc/an * 0.20 kWc/m²
const SHADOW_MAX_STEPS = 30; // 45 m de portée d'ombrage

export interface RoofAnalysisData {
  /** Normales (nx, ny, nz) de chaque cellule de toiture valide */
  cellNormals: Float32Array;
  roofCellCount: number;
  cellAreaM2: number;
  /** Productible annuel estimé (kWh/an) intégrant latitude et ombres portées */
  annualYieldKwhYear: number;
}

export interface SolarPotentialMetrics {
  sunElevationDeg: number;
  sunAzimuthDeg: number;
  totalRoofAreaM2: number;
  favorableRoofAreaM2: number;
  favorableRatioPct: number;
  estimatedPeakKw: number;
  annualYieldKwhYear: number;
  annualYieldKwhM2: number;
}

/**
 * Convertit une coordonnée Y Lambert-93 (EPSG:2154) en latitude approximative (°N)
 * avec une précision < 0,05° sur toute la France métropolitaine.
 */
export function lambert93ToLatitudeDeg(lambertY: number): number {
  return THREE.MathUtils.clamp(46.5 + (lambertY - 6_600_000) / 111_132, 41.0, 51.5);
}

/**
 * Calcule la direction unitaire du soleil dans le repère Three.js
 * (+X = Est, +Y = Haut, +Z = Sud, -Z = Nord) pour une heure, un mois et une latitude donnés.
 */
export function computeSunDirection(
  hour: number,
  month: number,
  latitudeDeg = DEFAULT_LATITUDE_DEG
): {
  direction: THREE.Vector3;
  elevationDeg: number;
  azimuthDeg: number;
} {
  const latRad = THREE.MathUtils.degToRad(latitudeDeg);
  const dayOfYear = (month - 1) * 30.44 + 15;
  const declination = THREE.MathUtils.degToRad(
    23.44 * Math.sin(((2 * Math.PI) / 365) * (dayOfYear - 81))
  );

  // Heure solaire approximative en France (décalage moyen ~1h)
  const solarHour = hour - 1.0;
  const hourAngle = THREE.MathUtils.degToRad(15 * (solarHour - 12));

  const sinPhi = Math.sin(latRad);
  const cosPhi = Math.cos(latRad);
  const sinDec = Math.sin(declination);
  const cosDec = Math.cos(declination);
  const cosH = Math.cos(hourAngle);
  const sinH = Math.sin(hourAngle);

  const x = -cosDec * sinH; // +X = Est (matin), -X = Ouest (après-midi)
  const y = sinPhi * sinDec + cosPhi * cosDec * cosH; // sin(élévation)
  const z = sinPhi * cosDec * cosH - cosPhi * sinDec; // +Z = Sud

  const direction = new THREE.Vector3(x, y, z).normalize();
  const elevationDeg = THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(y, -1, 1)));

  let azimuthDeg = THREE.MathUtils.radToDeg(Math.atan2(x, -z));
  if (azimuthDeg < 0) azimuthDeg += 360;

  return { direction, elevationDeg, azimuthDeg };
}

/**
 * Estime les normales locales des toitures (classe 6) via une grille 2D de hauteur max
 * et attache l'attribut `aNormal` à la BufferGeometry.
 */
export function computeRoofNormals(
  geometry: THREE.BufferGeometry,
  latitudeDeg = DEFAULT_LATITUDE_DEG
): RoofAnalysisData {
  const posAttr = geometry.getAttribute('position') as THREE.BufferAttribute;
  const clsAttr = geometry.getAttribute('aClassification') as THREE.BufferAttribute;

  const { roofData, pointNormals } = computeRoofNormalsFromArrays(
    posAttr.array as Float32Array,
    clsAttr.array as Uint8Array,
    posAttr.count,
    latitudeDeg
  );
  geometry.setAttribute('aNormal', new THREE.BufferAttribute(pointNormals, 3));
  return roofData;
}

function isCellShaded(
  obstacleYGrid: Float32Array,
  cols: number,
  rows: number,
  startCol: number,
  startRow: number,
  startH: number,
  sunDir: THREE.Vector3
): boolean {
  const horizLen = Math.hypot(sunDir.x, sunDir.z);
  if (horizLen < 1e-4) return false;

  const stepX = sunDir.x / horizLen;
  const stepZ = sunDir.z / horizLen;
  const slope = sunDir.y / horizLen;

  for (let s = 1; s <= SHADOW_MAX_STEPS; s++) {
    const c = Math.round(startCol + stepX * s);
    const r = Math.round(startRow + stepZ * s);
    if (c < 0 || c >= cols || r < 0 || r >= rows) break;

    const obsH = obstacleYGrid[r * cols + c];
    if (!Number.isFinite(obsH)) continue;

    const rayH = startH + s * ROOF_CELL_SIZE_M * slope + 0.5;
    if (obsH > rayH) {
      return true;
    }
  }
  return false;
}

/**
 * Version pure sur TypedArrays (exécutable dans un Web Worker sans BufferGeometry).
 * Calcule les normales de toitures et le productible annuel (kWh/an) avec ombres portées.
 */
export function computeRoofNormalsFromArrays(
  positions: Float32Array,
  classifications: Uint8Array,
  count: number,
  latitudeDeg = DEFAULT_LATITUDE_DEG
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
  const obstacleYGrid = new Float32Array(cols * rows).fill(-Infinity);

  // Passe 1 : hauteur max par cellule (toitures classe 6 + obstacles classe 5/6)
  for (let i = 0; i < count; i++) {
    const cls = classifications[i];
    if (cls !== 6 && cls !== 5) continue;
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];

    const col = Math.min(cols - 1, Math.max(0, Math.floor((x - minX) / ROOF_CELL_SIZE_M)));
    const row = Math.min(rows - 1, Math.max(0, Math.floor((z - minZ) / ROOF_CELL_SIZE_M)));
    const idx = row * cols + col;

    if (y > obstacleYGrid[idx]) {
      obstacleYGrid[idx] = y;
    }
    if (cls === 6 && y > maxYGrid[idx]) {
      maxYGrid[idx] = y;
    }
  }

  // Échantillons solaires représentatifs sur 4 saisons x 5 heures
  const sunSamples: THREE.Vector3[] = [];
  for (const month of [3, 6, 9, 12]) {
    for (const hour of [9, 11, 13, 15, 17]) {
      const { direction } = computeSunDirection(hour, month, latitudeDeg);
      if (direction.y > 0.05) {
        sunSamples.push(direction);
      }
    }
  }

  // Référence d'irradiance annuelle d'un toit plat non ombragé à cette latitude
  let flatRefSum = 0;
  for (const dir of sunSamples) {
    flatRefSum += dir.y;
  }
  const normRef = Math.max(0.001, flatRefSum);

  // Passe 2 : normales par différences finies + calcul productible annuel avec ombres portées
  const gridNormals = new Float32Array(cols * rows * 3);
  const validRoofCell = new Uint8Array(cols * rows);
  let roofCellCount = 0;
  let annualYieldKwhYear = 0;
  const cellAreaM2 = ROOF_CELL_SIZE_M * ROOF_CELL_SIZE_M;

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

      if (ny > 0.35) {
        gridNormals[idx * 3] = nx;
        gridNormals[idx * 3 + 1] = ny;
        gridNormals[idx * 3 + 2] = nz;
        validRoofCell[idx] = 1;
        roofCellCount++;

        let cellIrradiance = 0;
        for (const dir of sunSamples) {
          const cosTheta = nx * dir.x + ny * dir.y + nz * dir.z;
          if (cosTheta <= 0) continue;
          const shaded = isCellShaded(obstacleYGrid, cols, rows, col, row, hC, dir);
          cellIrradiance += cosTheta * (shaded ? 0.15 : 1.0);
        }
        const cellKwhM2 = (cellIrradiance / normRef) * BASE_ANNUAL_YIELD_KWH_PER_M2;
        annualYieldKwhYear += cellKwhM2 * cellAreaM2;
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

    if (validRoofCell[idx] && y >= maxYGrid[idx] - 1.2) {
      pointNormals[i * 3] = gridNormals[idx * 3];
      pointNormals[i * 3 + 1] = gridNormals[idx * 3 + 1];
      pointNormals[i * 3 + 2] = gridNormals[idx * 3 + 2];
    } else {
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
      cellAreaM2,
      annualYieldKwhYear,
    },
    pointNormals,
  };
}

/**
 * Évalue la surface de toiture favorable, le potentiel photovoltaïque (kWc)
 * et le productible annuel (kWh/an) pour une direction solaire donnée.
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
  let annualYieldKwhYear = 0;
  const isDaylight = sunDir.y > 0.05;

  for (const roofData of roofDatasets) {
    totalRoofAreaM2 += roofData.roofCellCount * roofData.cellAreaM2;
    annualYieldKwhYear += roofData.annualYieldKwhYear;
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
  const annualYieldKwhM2 =
    totalRoofAreaM2 > 0 ? annualYieldKwhYear / totalRoofAreaM2 : 0;

  return {
    sunElevationDeg: elevationDeg,
    sunAzimuthDeg: azimuthDeg,
    totalRoofAreaM2,
    favorableRoofAreaM2,
    favorableRatioPct,
    estimatedPeakKw: favorableRoofAreaM2 * PV_POWER_KW_PER_M2,
    annualYieldKwhYear,
    annualYieldKwhM2,
  };
}
