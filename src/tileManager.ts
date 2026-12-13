import * as THREE from 'three';
import { loadLidarBin, type LidarMetadata } from './lidarLoader';
import { computeUrbanMetrics, type UrbanMetrics } from './metrics';
import type { TileFootprint } from './minimap';
import { computeRoofNormals, lambert93ToLatitudeDeg, type RoofAnalysisData } from './solar';

export interface TileDescriptor {
  id: string;
  ix: number;
  iz: number;
  centerX: number;
  centerZ: number;
  file: string;
  pointCount: number;
}

export interface TileManifest {
  tileSize: number;
  globalOriginX: number;
  globalOriginY: number;
  globalOriginZ: number;
  minY: number;
  maxY: number;
  tiles: TileDescriptor[];
}

export interface LoadedTile {
  descriptor: TileDescriptor;
  mesh: THREE.Points;
  metrics: UrbanMetrics;
  roofData: RoofAnalysisData;
  metadata: LidarMetadata;
}

export interface AggregatedUrbanStats {
  loadedTileCount: number;
  totalTileCount: number;
  loadedPoints: number;
  analyzedAreaM2: number;
  canopyCoverPct: number;
  buildingCoverPct: number;
  vegCoverPct: number;
  maxBuildingHeight: number;
  floatingOriginX: number;
  floatingOriginZ: number;
}

const LOAD_RADIUS = 1; // Grille 3x3 autour de la cible (750 m x 750 m)
const UNLOAD_RADIUS = 2; // Décharge au-delà de 2 tuiles de distance
const FLOATING_ORIGIN_THRESHOLD_M = 400;

export async function fetchTileManifest(baseUrl: string): Promise<TileManifest> {
  const res = await fetch(`${baseUrl}tiles/manifest.json`);
  if (!res.ok) {
    throw new Error(`Manifest introuvable (${res.status})`);
  }
  return (await res.json()) as TileManifest;
}

export class TileManager {
  readonly manifest: TileManifest;
  readonly group = new THREE.Group();
  readonly floatingOffset = { x: 0, z: 0 };

  private readonly baseUrl: string;
  private readonly material: THREE.ShaderMaterial;
  private readonly tilesByKey = new Map<string, TileDescriptor>();
  private readonly loadedTiles = new Map<string, LoadedTile>();
  private readonly loadingKeys = new Set<string>();
  private readonly onTilesChanged: () => void;
  private disposed = false;

  constructor(
    manifest: TileManifest,
    baseUrl: string,
    material: THREE.ShaderMaterial,
    onTilesChanged: () => void
  ) {
    this.manifest = manifest;
    this.baseUrl = baseUrl;
    this.material = material;
    this.onTilesChanged = onTilesChanged;

    for (const tile of manifest.tiles) {
      this.tilesByKey.set(`${tile.ix}_${tile.iz}`, tile);
    }
  }

  update(
    controlsTarget: THREE.Vector3,
    cameraPosition: THREE.Vector3,
    onOriginShift?: (dx: number, dz: number) => void,
    skipLoad = false
  ): void {
    if (this.disposed) return;

    // 1. Floating Origin : ramène la caméra près de (0, 0, 0) si elle s'éloigne > 400 m
    if (Math.hypot(controlsTarget.x, controlsTarget.z) > FLOATING_ORIGIN_THRESHOLD_M) {
      const dx = controlsTarget.x;
      const dz = controlsTarget.z;
      this.floatingOffset.x += dx;
      this.floatingOffset.z += dz;

      controlsTarget.x -= dx;
      controlsTarget.z -= dz;
      cameraPosition.x -= dx;
      cameraPosition.z -= dz;

      for (const tile of this.loadedTiles.values()) {
        tile.mesh.position.set(
          tile.descriptor.centerX - this.floatingOffset.x,
          0,
          tile.descriptor.centerZ - this.floatingOffset.z
        );
      }

      onOriginShift?.(dx, dz);
    }

    // 2. Coordonnée de tuile sous controls.target
    const worldX = controlsTarget.x + this.floatingOffset.x;
    const worldZ = controlsTarget.z + this.floatingOffset.z;
    const cx = Math.floor(worldX / this.manifest.tileSize);
    const cz = Math.floor(worldZ / this.manifest.tileSize);

    // 3. Déchargement des tuiles trop éloignées
    let unloadedAny = false;
    for (const [key, tile] of this.loadedTiles.entries()) {
      const dist = Math.max(
        Math.abs(tile.descriptor.ix - cx),
        Math.abs(tile.descriptor.iz - cz)
      );
      if (dist > UNLOAD_RADIUS) {
        this.group.remove(tile.mesh);
        tile.mesh.geometry.dispose();
        this.loadedTiles.delete(key);
        unloadedAny = true;
      }
    }
    if (unloadedAny) {
      this.onTilesChanged();
    }

    if (skipLoad) return;

    // 4. Chargement du voisinage 3x3
    for (let dz = -LOAD_RADIUS; dz <= LOAD_RADIUS; dz++) {
      for (let dx = -LOAD_RADIUS; dx <= LOAD_RADIUS; dx++) {
        const key = `${cx + dx}_${cz + dz}`;
        const desc = this.tilesByKey.get(key);
        if (!desc) continue;
        if (this.loadedTiles.has(key) || this.loadingKeys.has(key)) continue;
        void this.loadTile(key, desc);
      }
    }
  }

  /**
   * Indique si au moins une tuile du voisinage 3x3 autour de `controlsTarget`
   * sort du manifeste statique (permet de basculer vers le streaming COPC infini).
   */
  hasMissingTilesOutsideManifest(controlsTarget: THREE.Vector3): boolean {
    if (this.disposed) return false;
    const worldX = controlsTarget.x + this.floatingOffset.x;
    const worldZ = controlsTarget.z + this.floatingOffset.z;
    const cx = Math.floor(worldX / this.manifest.tileSize);
    const cz = Math.floor(worldZ / this.manifest.tileSize);

    for (let dz = -LOAD_RADIUS; dz <= LOAD_RADIUS; dz++) {
      for (let dx = -LOAD_RADIUS; dx <= LOAD_RADIUS; dx++) {
        if (!this.tilesByKey.has(`${cx + dx}_${cz + dz}`)) {
          return true;
        }
      }
    }
    return false;
  }

  private async loadTile(key: string, desc: TileDescriptor): Promise<void> {
    this.loadingKeys.add(key);
    try {
      const { geometry, metadata } = await loadLidarBin(`${this.baseUrl}tiles/${desc.file}`);
      if (this.disposed) {
        geometry.dispose();
        return;
      }

      const metrics = computeUrbanMetrics(geometry);
      const roofData = computeRoofNormals(geometry, lambert93ToLatitudeDeg(metadata.originY));

      const mesh = new THREE.Points(geometry, this.material);
      mesh.position.set(
        desc.centerX - this.floatingOffset.x,
        0,
        desc.centerZ - this.floatingOffset.z
      );
      mesh.userData.tileMetadata = metadata;

      this.group.add(mesh);
      this.loadedTiles.set(key, {
        descriptor: desc,
        mesh,
        metrics,
        roofData,
        metadata,
      });
      this.onTilesChanged();
    } catch (err) {
      console.error(`Erreur chargement tuile ${desc.file}:`, err);
    } finally {
      this.loadingKeys.delete(key);
    }
  }

  getPointMeshes(): THREE.Points[] {
    return Array.from(this.loadedTiles.values(), (t) => t.mesh);
  }

  getLoadedRoofData(): RoofAnalysisData[] {
    return Array.from(this.loadedTiles.values(), (t) => t.roofData);
  }

  getLoadedTileBounds(): TileFootprint[] {
    const half = this.manifest.tileSize * 0.5;
    return Array.from(this.loadedTiles.values(), (t) => ({
      minX: t.metadata.originX - half,
      minY: t.metadata.originY - half,
      maxX: t.metadata.originX + half,
      maxY: t.metadata.originY + half,
    }));
  }

  getAggregatedStats(): AggregatedUrbanStats {
    let loadedPoints = 0;
    let analyzedAreaM2 = 0;
    let canopyArea = 0;
    let buildingArea = 0;
    let vegArea = 0;
    let maxBuildingHeight = 0;

    for (const tile of this.loadedTiles.values()) {
      const m = tile.metrics;
      loadedPoints += m.totalPoints;
      analyzedAreaM2 += m.analyzedAreaM2;
      canopyArea += (m.canopyCoverPct / 100) * m.analyzedAreaM2;
      buildingArea += (m.buildingCoverPct / 100) * m.analyzedAreaM2;
      vegArea += (m.vegCoverPct / 100) * m.analyzedAreaM2;
      if (m.maxBuildingHeight > maxBuildingHeight) {
        maxBuildingHeight = m.maxBuildingHeight;
      }
    }

    const denom = Math.max(1, analyzedAreaM2);
    return {
      loadedTileCount: this.loadedTiles.size,
      totalTileCount: this.manifest.tiles.length,
      loadedPoints,
      analyzedAreaM2,
      canopyCoverPct: (canopyArea / denom) * 100,
      buildingCoverPct: (buildingArea / denom) * 100,
      vegCoverPct: (vegArea / denom) * 100,
      maxBuildingHeight,
      floatingOriginX: this.floatingOffset.x,
      floatingOriginZ: this.floatingOffset.z,
    };
  }

  dispose(): void {
    this.disposed = true;
    for (const tile of this.loadedTiles.values()) {
      this.group.remove(tile.mesh);
      tile.mesh.geometry.dispose();
    }
    this.loadedTiles.clear();
    this.loadingKeys.clear();
  }
}
