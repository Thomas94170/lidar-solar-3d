import * as THREE from 'three';
import { loadCopcNeighborhoodRaw } from './copcLoader';
import type { LidarMetadata } from './lidarLoader';
import { computeUrbanMetricsFromArrays, type UrbanMetrics } from './metrics';
import { computeRoofNormalsFromArrays, lambert93ToLatitudeDeg, type RoofAnalysisData } from './solar';
import type { CopcWorkerResponse } from './workers/copcWorker';

export interface ProcessedCopcTile {
  geometry: THREE.BufferGeometry;
  metadata: LidarMetadata;
  metrics: UrbanMetrics;
  roofData: RoofAnalysisData;
}

let sharedWorker: Worker | null = null;
let nextJobId = 1;

interface PendingJob {
  resolve: (result: ProcessedCopcTile) => void;
  reject: (err: Error) => void;
  onProgress?: (status: string) => void;
  cleanup: () => void;
}

const pendingJobs = new Map<number, PendingJob>();

function getWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (!sharedWorker) {
    sharedWorker = new Worker(new URL('./workers/copcWorker.ts', import.meta.url), {
      type: 'module',
    });
    sharedWorker.addEventListener('message', (event: MessageEvent<CopcWorkerResponse>) => {
      const msg = event.data;
      const job = pendingJobs.get(msg.id);
      if (!job) return;

      if (msg.type === 'progress') {
        job.onProgress?.(msg.status);
        return;
      }

      pendingJobs.delete(msg.id);
      job.cleanup();

      if (msg.type === 'error') {
        if (msg.name === 'AbortError') {
          job.reject(new DOMException(msg.message, 'AbortError'));
        } else {
          job.reject(new Error(msg.message));
        }
        return;
      }

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(msg.positions, 3));
      geometry.setAttribute(
        'aClassification',
        new THREE.BufferAttribute(msg.classifications, 1, false)
      );
      geometry.setAttribute('aNormal', new THREE.BufferAttribute(msg.pointNormals, 3));
      geometry.computeBoundingSphere();
      geometry.computeBoundingBox();

      job.resolve({
        geometry,
        metadata: msg.metadata,
        metrics: msg.metrics,
        roofData: msg.roofData,
      });
    });
  }
  return sharedWorker;
}

/**
 * Décode et pré-calcule une tuile COPC (positions, classifications, métriques, normales)
 * dans un Web Worker avec transfert zero-copy, ou en fallback sur le thread principal si Worker indisponible.
 */
export async function processCopcTileInWorker(
  copcUrls: string[],
  targetX: number,
  targetY: number,
  baseUrl: string,
  options: {
    radiusM: number;
    maxPoints: number;
    referenceMinZ?: number;
    signal?: AbortSignal;
    onProgress?: (status: string) => void;
  }
): Promise<ProcessedCopcTile> {
  if (options.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const worker = getWorker();
  if (!worker) {
    const raw = await loadCopcNeighborhoodRaw(copcUrls, targetX, targetY, baseUrl, options);
    const metrics = computeUrbanMetricsFromArrays(
      raw.positions,
      raw.classifications,
      raw.metadata.pointCount
    );
    const latitudeDeg = lambert93ToLatitudeDeg(targetY);
    const { roofData, pointNormals } = computeRoofNormalsFromArrays(
      raw.positions,
      raw.classifications,
      raw.metadata.pointCount,
      latitudeDeg
    );

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(raw.positions, 3));
    geometry.setAttribute(
      'aClassification',
      new THREE.BufferAttribute(raw.classifications, 1, false)
    );
    geometry.setAttribute('aNormal', new THREE.BufferAttribute(pointNormals, 3));
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();

    return { geometry, metadata: raw.metadata, metrics, roofData };
  }

  const id = nextJobId++;
  return new Promise<ProcessedCopcTile>((resolve, reject) => {
    const onAbort = () => {
      pendingJobs.delete(id);
      worker.postMessage({ type: 'cancel', id });
      reject(new DOMException('Aborted', 'AbortError'));
    };

    const cleanup = () => {
      options.signal?.removeEventListener('abort', onAbort);
    };

    options.signal?.addEventListener('abort', onAbort, { once: true });
    pendingJobs.set(id, {
      resolve,
      reject,
      onProgress: options.onProgress,
      cleanup,
    });

    worker.postMessage({
      type: 'load',
      id,
      copcUrls,
      targetX,
      targetY,
      baseUrl,
      radiusM: options.radiusM,
      maxPoints: options.maxPoints,
      referenceMinZ: options.referenceMinZ,
    });
  });
}
