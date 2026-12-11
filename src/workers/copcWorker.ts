import { loadCopcNeighborhoodRaw } from '../copcLoader';
import type { LidarMetadata } from '../lidarLoader';
import { computeUrbanMetricsFromArrays, type UrbanMetrics } from '../metrics';
import { computeRoofNormalsFromArrays, lambert93ToLatitudeDeg, type RoofAnalysisData } from '../solar';

export interface CopcWorkerLoadRequest {
  type: 'load';
  id: number;
  copcUrls: string[];
  targetX: number;
  targetY: number;
  baseUrl: string;
  radiusM: number;
  maxPoints: number;
  referenceMinZ?: number;
}

export interface CopcWorkerCancelRequest {
  type: 'cancel';
  id: number;
}

export type CopcWorkerRequest = CopcWorkerLoadRequest | CopcWorkerCancelRequest;

export type CopcWorkerResponse =
  | { type: 'progress'; id: number; status: string }
  | {
      type: 'result';
      id: number;
      positions: Float32Array;
      classifications: Uint8Array;
      pointNormals: Float32Array;
      metadata: LidarMetadata;
      metrics: UrbanMetrics;
      roofData: RoofAnalysisData;
    }
  | { type: 'error'; id: number; name: string; message: string };

const activeControllers = new Map<number, AbortController>();

self.addEventListener('message', async (event: MessageEvent<CopcWorkerRequest>) => {
  const msg = event.data;

  if (msg.type === 'cancel') {
    activeControllers.get(msg.id)?.abort();
    activeControllers.delete(msg.id);
    return;
  }

  const controller = new AbortController();
  activeControllers.set(msg.id, controller);

  try {
    const raw = await loadCopcNeighborhoodRaw(
      msg.copcUrls,
      msg.targetX,
      msg.targetY,
      msg.baseUrl,
      {
        radiusM: msg.radiusM,
        maxPoints: msg.maxPoints,
        referenceMinZ: msg.referenceMinZ,
        signal: controller.signal,
        onProgress: (status) => {
          self.postMessage({ type: 'progress', id: msg.id, status } satisfies CopcWorkerResponse);
        },
      }
    );

    const metrics = computeUrbanMetricsFromArrays(
      raw.positions,
      raw.classifications,
      raw.metadata.pointCount
    );
    const latitudeDeg = lambert93ToLatitudeDeg(msg.targetY);
    const { roofData, pointNormals } = computeRoofNormalsFromArrays(
      raw.positions,
      raw.classifications,
      raw.metadata.pointCount,
      latitudeDeg
    );

    const response: CopcWorkerResponse = {
      type: 'result',
      id: msg.id,
      positions: raw.positions,
      classifications: raw.classifications,
      pointNormals,
      metadata: raw.metadata,
      metrics,
      roofData,
    };

    const transfers: Transferable[] = [
      raw.positions.buffer,
      raw.classifications.buffer,
      pointNormals.buffer,
      roofData.cellNormals.buffer,
    ];
    self.postMessage(response, { transfer: transfers });
  } catch (err) {
    const name = err instanceof Error ? err.name : 'Error';
    const message = err instanceof Error ? err.message : String(err);
    self.postMessage({ type: 'error', id: msg.id, name, message } satisfies CopcWorkerResponse);
  } finally {
    activeControllers.delete(msg.id);
  }
});
