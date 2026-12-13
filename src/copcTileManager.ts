import * as THREE from 'three';
import { processCopcTileInWorker } from './copcWorkerClient';
import { findIgnCopcTilesInBBox } from './geocoding';
import type { LidarMetadata } from './lidarLoader';
import type { UrbanMetrics } from './metrics';
import type { TileFootprint } from './minimap';
import type { RoofAnalysisData } from './solar';
import type { AggregatedUrbanStats } from './tileManager';

interface LoadedCopcTile {
  ix: number;
  iz: number;
  centerX: number;
  centerZ: number;
  mesh: THREE.Points;
  metrics: UrbanMetrics;
  roofData: RoofAnalysisData;
  metadata: LidarMetadata;
}

const COPC_TILE_SIZE_M = 200;
const LOAD_RADIUS = 1; // Grille 3x3 (600 m x 600 m) autour de la caméra
const UNLOAD_RADIUS = 3; // Conserve un historique plus large avant .dispose()
const FLOATING_ORIGIN_THRESHOLD_M = 400;

/**
 * Streame dynamiquement des tuiles de 200 m x 200 m depuis les fichiers .copc.laz IGN
 * au fil de la navigation caméra (avec Floating Origin et bascule automatique entre dalles WFS).
 */
export class CopcTileManager {
  readonly group = new THREE.Group();
  readonly floatingOffset = { x: 0, z: 0 };

  private readonly originLambertX: number;
  private readonly originLambertY: number;
  private referenceMinZ: number | undefined;
  private readonly baseUrl: string;
  private readonly material: THREE.ShaderMaterial;
  private readonly onTilesChanged: (status?: string) => void;

  private readonly loadedTiles = new Map<string, LoadedCopcTile>();
  private readonly pendingKeys = new Set<string>();
  private readonly failedKeys = new Set<string>();
  private readonly queue: Array<{ ix: number; iz: number }> = [];
  private readonly abortController = new AbortController();
  private currentTileAbort: {
    ix: number;
    iz: number;
    controller: AbortController;
  } | null = null;
  private isProcessingQueue = false;
  private disposed = false;
  private lastCx = 0;
  private lastCz = 0;

  minY = Infinity;
  maxY = -Infinity;

  constructor(
    originLambertX: number,
    originLambertY: number,
    baseUrl: string,
    material: THREE.ShaderMaterial,
    onTilesChanged: (status?: string) => void
  ) {
    this.originLambertX = originLambertX;
    this.originLambertY = originLambertY;
    this.baseUrl = baseUrl;
    this.material = material;
    this.onTilesChanged = onTilesChanged;
  }

  update(
    controlsTarget: THREE.Vector3,
    cameraPosition: THREE.Vector3,
    onOriginShift?: (dx: number, dz: number) => void,
    skipLoad = false
  ): void {
    if (this.disposed) return;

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
          tile.centerX - this.floatingOffset.x,
          0,
          tile.centerZ - this.floatingOffset.z
        );
      }

      onOriginShift?.(dx, dz);
    }

    const worldX = controlsTarget.x + this.floatingOffset.x;
    const worldZ = controlsTarget.z + this.floatingOffset.z;
    const cx = Math.floor(worldX / COPC_TILE_SIZE_M);
    const cz = Math.floor(worldZ / COPC_TILE_SIZE_M);
    this.lastCx = cx;
    this.lastCz = cz;

    let unloadedAny = false;
    for (const [key, tile] of this.loadedTiles.entries()) {
      const dist = Math.max(Math.abs(tile.ix - cx), Math.abs(tile.iz - cz));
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

    // Annule immédiatement la tuile en cours de téléchargement si la caméra s'en est éloignée
    if (
      this.currentTileAbort &&
      Math.max(Math.abs(this.currentTileAbort.ix - cx), Math.abs(this.currentTileAbort.iz - cz)) >
        UNLOAD_RADIUS
    ) {
      this.currentTileAbort.controller.abort();
      this.currentTileAbort = null;
    }

    // Purge la file d'attente des tuiles qui ne sont plus dans le rayon 3x3 actuel
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const q = this.queue[i];
      if (Math.max(Math.abs(q.ix - cx), Math.abs(q.iz - cz)) > LOAD_RADIUS) {
        this.pendingKeys.delete(`${q.ix}_${q.iz}`);
        this.queue.splice(i, 1);
      }
    }

    if (skipLoad) return;

    // Ajoute les tuiles manquantes dans le rayon 3x3 (triées du centre vers l'extérieur)
    const candidates: Array<{ ix: number; iz: number; dist: number }> = [];
    for (let dz = -LOAD_RADIUS; dz <= LOAD_RADIUS; dz++) {
      for (let dx = -LOAD_RADIUS; dx <= LOAD_RADIUS; dx++) {
        const ix = cx + dx;
        const iz = cz + dz;
        const key = `${ix}_${iz}`;
        if (
          this.loadedTiles.has(key) ||
          this.pendingKeys.has(key) ||
          this.failedKeys.has(key)
        ) {
          continue;
        }
        candidates.push({ ix, iz, dist: dx * dx + dz * dz });
      }
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => a.dist - b.dist);
      for (const c of candidates) {
        const key = `${c.ix}_${c.iz}`;
        this.pendingKeys.add(key);
        this.queue.push({ ix: c.ix, iz: c.iz });
      }
      void this.processQueue();
    }
  }

  private async processQueue(): Promise<void> {
    if (this.isProcessingQueue || this.disposed) return;
    this.isProcessingQueue = true;

    try {
      while (this.queue.length > 0 && !this.disposed) {
        const next = this.queue.shift()!;
        const key = `${next.ix}_${next.iz}`;
        const centerX = (next.ix + 0.5) * COPC_TILE_SIZE_M;
        const centerZ = (next.iz + 0.5) * COPC_TILE_SIZE_M;

        const targetLambertX = this.originLambertX + centerX;
        const targetLambertY = this.originLambertY - centerZ;

        const tileController = new AbortController();
        this.currentTileAbort = { ix: next.ix, iz: next.iz, controller: tileController };
        const tileSignal = AbortSignal.any([this.abortController.signal, tileController.signal]);

        try {
          const half = COPC_TILE_SIZE_M * 0.5;
          const tilesInfo = await findIgnCopcTilesInBBox(
            targetLambertX - half,
            targetLambertY - half,
            targetLambertX + half,
            targetLambertY + half,
            tileSignal
          );
          if (this.disposed) return;
          if (tilesInfo.length === 0) {
            this.failedKeys.add(key);
            continue;
          }

          const tileLabel = tilesInfo.map((t) => t.tileCode).join('+');
          const processed = await processCopcTileInWorker(
            tilesInfo.map((t) => t.copcUrl),
            targetLambertX,
            targetLambertY,
            this.baseUrl,
            {
              radiusM: half,
              maxPoints: 65_000,
              referenceMinZ: this.referenceMinZ,
              signal: tileSignal,
              onProgress: (msg) => this.onTilesChanged(`${tileLabel} · ${msg}`),
            }
          );

          if (this.disposed) {
            processed.geometry.dispose();
            return;
          }

          // Si la caméra s'est déjà éloignée pendant le téléchargement, on jette cette tuile obsolète
          if (Math.max(Math.abs(next.ix - this.lastCx), Math.abs(next.iz - this.lastCz)) > UNLOAD_RADIUS) {
            processed.geometry.dispose();
            continue;
          }

          if (this.referenceMinZ === undefined) {
            this.referenceMinZ = processed.metadata.originZ;
          }

          if (processed.metadata.minY < this.minY) this.minY = processed.metadata.minY;
          if (processed.metadata.maxY > this.maxY) this.maxY = processed.metadata.maxY;

          const mesh = new THREE.Points(processed.geometry, this.material);
          mesh.position.set(
            centerX - this.floatingOffset.x,
            0,
            centerZ - this.floatingOffset.z
          );
          mesh.userData.tileMetadata = processed.metadata;

          this.group.add(mesh);
          this.loadedTiles.set(key, {
            ix: next.ix,
            iz: next.iz,
            centerX,
            centerZ,
            mesh,
            metrics: processed.metrics,
            roofData: processed.roofData,
            metadata: processed.metadata,
          });
          this.onTilesChanged();
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            if (this.disposed) return;
            continue;
          }
          console.error(`Erreur tuile COPC ${key}:`, err);
        } finally {
          if (this.currentTileAbort?.controller === tileController) {
            this.currentTileAbort = null;
          }
          this.pendingKeys.delete(key);
        }
      }
    } finally {
      this.isProcessingQueue = false;
      if (!this.disposed) {
        this.onTilesChanged();
      }
    }
  }

  getPointMeshes(): THREE.Points[] {
    return Array.from(this.loadedTiles.values(), (t) => t.mesh);
  }

  getLoadedRoofData(): RoofAnalysisData[] {
    return Array.from(this.loadedTiles.values(), (t) => t.roofData);
  }

  getLoadedTileBounds(): TileFootprint[] {
    const half = COPC_TILE_SIZE_M * 0.5;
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
      totalTileCount: this.loadedTiles.size + this.pendingKeys.size,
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
    this.abortController.abort();
    this.queue.length = 0;
    for (const tile of this.loadedTiles.values()) {
      this.group.remove(tile.mesh);
      tile.mesh.geometry.dispose();
    }
    this.loadedTiles.clear();
    this.pendingKeys.clear();
  }
}
