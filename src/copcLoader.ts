import * as THREE from 'three';
import { Copc, type Hierarchy } from 'copc';
import { createLazPerf, type LazPerf } from 'laz-perf';
import type { LidarCloudData } from './lidarLoader';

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

interface ParsedNodeKey {
  key: string;
  depth: number;
  ix: number;
  iy: number;
  iz: number;
  node: Hierarchy.Node;
}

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
 * Stream un voisinage (par défaut 350 m x 350 m) depuis un fichier .copc.laz distant
 * via HTTP Range Requests + décompression laz-perf WASM, et retourne une BufferGeometry
 * recentrée autour de (targetX, targetY) en Lambert-93.
 */
export async function loadCopcNeighborhood(
  copcUrl: string,
  targetX: number,
  targetY: number,
  baseUrl: string,
  options?: {
    radiusM?: number;
    maxPoints?: number;
    onProgress?: (status: string) => void;
  }
): Promise<LidarCloudData> {
  const radiusM = options?.radiusM ?? 175;
  const maxPoints = options?.maxPoints ?? 450_000;
  const onProgress = options?.onProgress;

  onProgress?.('Lecture de l’en-tête COPC…');
  const [copc, lazPerf] = await Promise.all([Copc.create(copcUrl), getLazPerf(baseUrl)]);

  const minX = targetX - radiusM;
  const maxX = targetX + radiusM;
  const minY = targetY - radiusM;
  const maxY = targetY + radiusM;

  onProgress?.('Exploration de l’octree spatial…');
  const collectedNodes: ParsedNodeKey[] = [];
  const pendingPages: Array<{ key: string; page: Hierarchy.Page }> = [
    { key: '0-0-0-0', page: copc.info.rootHierarchyPage },
  ];

  // Charge les pages d'octree qui intersectent la zone cible
  while (pendingPages.length > 0 && collectedNodes.length < 300) {
    const current = pendingPages.shift()!;
    const subtree = await Copc.loadHierarchyPage(copcUrl, current.page);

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

  // Tri par profondeur croissante (LOD grossier -> fin) pour remplir rapidement jusqu'à maxPoints
  collectedNodes.sort((a, b) => a.depth - b.depth);

  const selectedNodes: ParsedNodeKey[] = [];
  let estimatedRawPoints = 0;
  for (const item of collectedNodes) {
    selectedNodes.push(item);
    estimatedRawPoints += item.node.pointCount;
    if (estimatedRawPoints >= maxPoints * 1.35) break;
  }

  if (selectedNodes.length === 0) {
    throw new Error('Aucun nœud COPC trouvé autour de cette adresse.');
  }

  const rawX: number[] = [];
  const rawY: number[] = [];
  const rawZ: number[] = [];
  const rawCls: number[] = [];

  const BATCH_SIZE = 4;
  for (let i = 0; i < selectedNodes.length; i += BATCH_SIZE) {
    const batch = selectedNodes.slice(i, i + BATCH_SIZE);
    onProgress?.(
      `Streaming COPC (${Math.min(i + batch.length, selectedNodes.length)}/${selectedNodes.length} blocs)…`
    );

    const views = await Promise.all(
      batch.map((item) =>
        Copc.loadPointDataView(copcUrl, copc, item.node, {
          lazPerf,
          include: ['X', 'Y', 'Z', 'Classification'],
        })
      )
    );

    for (const view of views) {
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
        if (rawX.length >= maxPoints) break;
      }
      if (rawX.length >= maxPoints) break;
    }
    if (rawX.length >= maxPoints) break;
  }

  const pointCount = rawX.length;
  if (pointCount === 0) {
    throw new Error('Aucun point LiDAR dans le rayon autour de cette adresse.');
  }

  let minIgnZ = Infinity;
  for (let i = 0; i < pointCount; i++) {
    if (rawZ[i] < minIgnZ) minIgnZ = rawZ[i];
  }

  const positions = new Float32Array(pointCount * 3);
  const classifications = new Uint8Array(pointCount);
  let minYLocal = Infinity;
  let maxYLocal = -Infinity;

  for (let i = 0; i < pointCount; i++) {
    const lx = rawX[i] - targetX;
    const ly = rawZ[i] - minIgnZ;
    const lz = -(rawY[i] - targetY);

    positions[i * 3] = lx;
    positions[i * 3 + 1] = ly;
    positions[i * 3 + 2] = lz;
    classifications[i] = rawCls[i];

    if (ly < minYLocal) minYLocal = ly;
    if (ly > maxYLocal) maxYLocal = ly;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute(
    'aClassification',
    new THREE.BufferAttribute(classifications, 1, false)
  );
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();

  return {
    geometry,
    metadata: {
      pointCount,
      minY: minYLocal,
      maxY: maxYLocal,
      originX: targetX,
      originY: targetY,
      originZ: minIgnZ,
    },
  };
}
