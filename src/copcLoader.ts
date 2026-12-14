import * as THREE from 'three';
import { Copc, type Getter, type Hierarchy } from 'copc';
import { createLazPerf, type LazPerf } from 'laz-perf';
import { buildCopcUrl } from './config';
import type { LidarCloudData, LidarMetadata } from './lidarLoader';

export interface CopcRawData {
  positions: Float32Array;
  classifications: Uint8Array;
  metadata: LidarMetadata;
}

let lazPerfPromise: Promise<LazPerf> | null = null;

function getLazPerf(baseUrl: string): Promise<LazPerf> {
  if (!lazPerfPromise) {
    lazPerfPromise = createLazPerf({
      locateFile: (file: string) =>
        file.endsWith('.wasm') ? `${baseUrl}laz-perf.wasm` : file,
    });
  }
  return lazPerfPromise!;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// File globale pour tous les Range requests vers data.geopf.fr afin d'éviter les 429
let globalQueue: Promise<unknown> = Promise.resolve();
let lastRequestAt = 0;
const MIN_GAP_MS = 35;

function createRateLimitedGetter(
  url: string,
  onProgress?: (status: string) => void,
  signal?: AbortSignal
): Getter {
  const fetchRange = async (begin: number, end: number): Promise<Uint8Array> => {
    throwIfAborted(signal);
    const expectedLength = end - begin;
    if (expectedLength <= 0) return new Uint8Array(0);

    const maxRetries = 4;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      throwIfAborted(signal);
      const waitGap = MIN_GAP_MS - (performance.now() - lastRequestAt);
      if (waitGap > 0) {
        await sleep(waitGap, signal);
      }
      lastRequestAt = performance.now();

      const timeoutSignal = AbortSignal.timeout(12_000);
      const reqSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

      const res = await fetch(buildCopcUrl(url), {
        headers: { Range: `bytes=${begin}-${end - 1}` },
        signal: reqSignal,
      });

      if (
        res.status === 429 ||
        res.status === 502 ||
        res.status === 503 ||
        res.status === 504 ||
        res.status === 524
      ) {
        if (attempt === maxRetries) {
          throw new Error(
            `Serveur IGN saturé (HTTP ${res.status}). Réessaie dans quelques secondes.`
          );
        }
        const retryAfter = Number(res.headers.get('Retry-After'));
        const delayMs =
          Number.isFinite(retryAfter) && retryAfter > 0
            ? retryAfter * 1000
            : 800 * Math.pow(2, attempt);
        onProgress?.(`Limite IGN (429), pause ${(delayMs / 1000).toFixed(1)}s…`);
        await sleep(delayMs, signal);
        continue;
      }

      if (!res.ok) {
        throw new Error(`Erreur HTTP ${res.status} lors de la lecture COPC`);
      }

      const buf = await res.arrayBuffer();
      if (buf.byteLength !== expectedLength && res.status === 206) {
        throw new Error(
          `Bloc COPC incomplet (${buf.byteLength}/${expectedLength} octets)`
        );
      }
      return new Uint8Array(buf, 0, Math.min(buf.byteLength, expectedLength));
    }

    throw new Error('Échec de lecture COPC après plusieurs tentatives.');
  };

  return (begin: number, end: number): Promise<Uint8Array> => {
    const task = globalQueue.then(() => fetchRange(begin, end));
    globalQueue = task.catch(() => undefined);
    return task;
  };
}

interface ParsedNodeKey {
  key: string;
  depth: number;
  ix: number;
  iy: number;
  iz: number;
  node: Hierarchy.Node;
}

interface CachedCopcIndex {
  copc: Copc;
  pages: Map<string, Hierarchy.Subtree>;
}

const copcIndexCache = new Map<string, CachedCopcIndex>();

function parseNodeKey(key: string): { depth: number; ix: number; iy: number; iz: number } {
  const [d, x, y, z] = key.split('-').map(Number);
  return { depth: d, ix: x, iy: y, iz: z };
}

function nodeIntersects2DBox(
  cube: number[],
  depth: number,
  ix: number,
  iy: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number
): boolean {
  const rootSpan = cube[3] - cube[0];
  const cellSize = rootSpan / (1 << depth);
  const nMinX = cube[0] + ix * cellSize;
  const nMaxX = nMinX + cellSize;
  const nMinY = cube[1] + iy * cellSize;
  const nMaxY = nMinY + cellSize;

  return nMaxX >= minX && nMinX <= maxX && nMaxY >= minY && nMinY <= maxY;
}

/**
 * Stream un voisinage depuis un fichier .copc.laz distant via HTTP Range Requests
 * + décompression laz-perf WASM, et retourne les TypedArrays bruts (compatibles Web Worker Transferable).
 */
export async function loadCopcNeighborhoodRaw(
  copcUrls: string | string[],
  targetX: number,
  targetY: number,
  baseUrl: string,
  options?: {
    radiusM?: number;
    maxPoints?: number;
    referenceMinZ?: number;
    signal?: AbortSignal;
    onProgress?: (status: string) => void;
  }
): Promise<CopcRawData> {
  const signal = options?.signal;
  throwIfAborted(signal);

  const urls = Array.isArray(copcUrls) ? copcUrls : [copcUrls];
  const radiusM = options?.radiusM ?? 100;
  const maxPoints = options?.maxPoints ?? 100_000;
  const onProgress = options?.onProgress;

  const minX = targetX - radiusM;
  const maxX = targetX + radiusM;
  const minY = targetY - radiusM;
  const maxY = targetY + radiusM;

  const lazPerf = await getLazPerf(baseUrl);
  throwIfAborted(signal);

  const rawX: number[] = [];
  const rawY: number[] = [];
  const rawZ: number[] = [];
  const rawCls: number[] = [];

  const maxPointsPerUrl = Math.ceil(maxPoints / Math.max(1, urls.length));

  for (const copcUrl of urls) {
    throwIfAborted(signal);
    const getter = createRateLimitedGetter(copcUrl, onProgress, signal);

    let cached = copcIndexCache.get(copcUrl);
    if (!cached) {
      onProgress?.('Lecture de l’en-tête COPC…');
      const copc = await Copc.create(getter);
      cached = { copc, pages: new Map() };
      copcIndexCache.set(copcUrl, cached);
    }

    const { copc, pages } = cached;
    const collectedNodes: ParsedNodeKey[] = [];
    const pendingPages: Array<{ key: string; page: Hierarchy.Page }> = [
      { key: '0-0-0-0', page: copc.info.rootHierarchyPage },
    ];

    while (pendingPages.length > 0 && collectedNodes.length < 300) {
      throwIfAborted(signal);
      const current = pendingPages.shift()!;
      let subtree = pages.get(current.key);
      if (!subtree) {
        subtree = await Copc.loadHierarchyPage(getter, current.page);
        pages.set(current.key, subtree);
      }

      for (const [k, node] of Object.entries(subtree.nodes)) {
        if (!node || node.pointCount <= 0) continue;
        const parsed = parseNodeKey(k);
        if (
          nodeIntersects2DBox(
            copc.info.cube,
            parsed.depth,
            parsed.ix,
            parsed.iy,
            minX,
            maxX,
            minY,
            maxY
          )
        ) {
          collectedNodes.push({ key: k, ...parsed, node });
        }
      }

      for (const [pk, page] of Object.entries(subtree.pages)) {
        if (!page) continue;
        const parsed = parseNodeKey(pk);
        if (
          nodeIntersects2DBox(
            copc.info.cube,
            parsed.depth,
            parsed.ix,
            parsed.iy,
            minX,
            maxX,
            minY,
            maxY
          )
        ) {
          pendingPages.push({ key: pk, page });
        }
      }
    }

    collectedNodes.sort((a, b) => a.depth - b.depth);
    let urlCollectedPoints = 0;

    for (let i = 0; i < collectedNodes.length; i++) {
      throwIfAborted(signal);
      if (urlCollectedPoints >= maxPointsPerUrl || rawX.length >= maxPoints) break;
      onProgress?.(`Streaming COPC (${i + 1}/${collectedNodes.length} blocs)…`);

      let view;
      try {
        view = await Copc.loadPointDataView(getter, copc, collectedNodes[i].node, {
          lazPerf,
          include: ['X', 'Y', 'Z', 'Classification'],
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          throw err;
        }
        lazPerfPromise = null;
        throw err;
      }

      const getX = view.getter('X');
      const getY = view.getter('Y');
      const getZ = view.getter('Z');
      const getCls = view.getter('Classification');

      for (let p = 0; p < view.pointCount; p++) {
        const px = getX(p);
        const py = getY(p);
        if (px < minX || px > maxX || py < minY || py > maxY) continue;

        rawX.push(px);
        rawY.push(py);
        rawZ.push(getZ(p));
        rawCls.push(getCls(p));
        urlCollectedPoints++;
        if (urlCollectedPoints >= maxPointsPerUrl || rawX.length >= maxPoints) break;
      }
    }
  }

  const pointCount = rawX.length;
  if (pointCount === 0) {
    throw new Error('Aucun point LiDAR dans cette zone.');
  }

  let refZ = options?.referenceMinZ;
  if (refZ === undefined) {
    refZ = Infinity;
    for (let i = 0; i < pointCount; i++) {
      if (rawZ[i] < refZ) refZ = rawZ[i];
    }
  }

  const positions = new Float32Array(pointCount * 3);
  const classifications = new Uint8Array(pointCount);
  let minYLocal = Infinity;
  let maxYLocal = -Infinity;

  for (let i = 0; i < pointCount; i++) {
    const lx = rawX[i] - targetX;
    const ly = rawZ[i] - refZ;
    const lz = -(rawY[i] - targetY);

    positions[i * 3] = lx;
    positions[i * 3 + 1] = ly;
    positions[i * 3 + 2] = lz;
    classifications[i] = rawCls[i];

    if (ly < minYLocal) minYLocal = ly;
    if (ly > maxYLocal) maxYLocal = ly;
  }

  return {
    positions,
    classifications,
    metadata: {
      pointCount,
      minY: minYLocal,
      maxY: maxYLocal,
      originX: targetX,
      originY: targetY,
      originZ: refZ,
    },
  };
}

export async function loadCopcNeighborhood(
  copcUrls: string | string[],
  targetX: number,
  targetY: number,
  baseUrl: string,
  options?: {
    radiusM?: number;
    maxPoints?: number;
    referenceMinZ?: number;
    signal?: AbortSignal;
    onProgress?: (status: string) => void;
  }
): Promise<LidarCloudData> {
  const { positions, classifications, metadata } = await loadCopcNeighborhoodRaw(
    copcUrls,
    targetX,
    targetY,
    baseUrl,
    options
  );

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute(
    'aClassification',
    new THREE.BufferAttribute(classifications, 1, false)
  );
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();

  return { geometry, metadata };
}
