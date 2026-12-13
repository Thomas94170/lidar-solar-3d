import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CopcTileManager } from './copcTileManager';

const findIgnCopcTilesInBBoxMock = vi.fn();
const processCopcTileInWorkerMock = vi.fn();

vi.mock('./geocoding', () => ({
  findIgnCopcTilesInBBox: (...args: unknown[]) => findIgnCopcTilesInBBoxMock(...args),
}));

vi.mock('./copcWorkerClient', () => ({
  processCopcTileInWorker: (...args: unknown[]) => processCopcTileInWorkerMock(...args),
}));

function makeProcessedTile(originX: number, originY: number) {
  const geometry = new THREE.BufferGeometry();
  const disposeSpy = vi.spyOn(geometry, 'dispose');
  return {
    geometry,
    disposeSpy,
    metadata: {
      pointCount: 10,
      minY: 0,
      maxY: 10,
      originX,
      originY,
      originZ: 35,
    },
    metrics: {
      totalPoints: 10,
      analyzedAreaM2: 400,
      canopyCoverPct: 20,
      buildingCoverPct: 30,
      vegCoverPct: 25,
      maxBuildingHeight: 12,
    },
    roofData: {
      cellNormals: new Float32Array(0),
      roofCellCount: 0,
      cellAreaM2: 2.25,
      annualYieldKwhYear: 0,
    },
  };
}

describe('CopcTileManager — verrouillage du chargement dynamique', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('annule la tuile en cours si la caméra s éloigne au-delà de UNLOAD_RADIUS et passe à la nouvelle zone', async () => {
    findIgnCopcTilesInBBoxMock.mockResolvedValue([
      { copcUrl: 'https://example.com/a.copc.laz', tileCode: '0663-6860', totalPoints: 100, editionDate: '2025' },
    ]);

    let firstSignal: AbortSignal | undefined;
    let resolveFirst!: (val: ReturnType<typeof makeProcessedTile>) => void;

    processCopcTileInWorkerMock.mockImplementationOnce(
      (_urls: string[], _tx: number, _ty: number, _base: string, opts: { signal?: AbortSignal }) => {
        firstSignal = opts.signal;
        return new Promise((resolve, reject) => {
          resolveFirst = resolve;
          opts.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      }
    );
    processCopcTileInWorkerMock.mockImplementation(async (_urls: string[], tx: number, ty: number) =>
      makeProcessedTile(tx, ty)
    );

    const manager = new CopcTileManager(
      663500,
      6860500,
      '/',
      new THREE.ShaderMaterial(),
      vi.fn()
    );

    // 1. Démarre le chargement en (0, 0)
    manager.update(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 100, 100));
    await vi.waitFor(() => expect(firstSignal).toBeDefined());
    expect(firstSignal!.aborted).toBe(false);

    // 2. La caméra saute à 1000 m (> UNLOAD_RADIUS * 200 m) pendant le téléchargement
    manager.update(new THREE.Vector3(1000, 0, 0), new THREE.Vector3(1000, 100, 100));

    // La tuile obsolète en cours doit être annulée immédiatement
    expect(firstSignal!.aborted).toBe(true);
    void resolveFirst;

    // La file continue avec la nouvelle position sans rester bloquée
    await vi.waitFor(() => expect(manager.getAggregatedStats().loadedTileCount).toBeGreaterThan(0));
    manager.dispose();
  });

  it('ne blackliste pas définitivement une tuile après une erreur réseau transitoire', async () => {
    findIgnCopcTilesInBBoxMock.mockResolvedValue([
      { copcUrl: 'https://example.com/a.copc.laz', tileCode: '0663-6860', totalPoints: 100, editionDate: '2025' },
    ]);

    // Toutes les tuiles du 1er passage échouent (erreur transitoire)
    processCopcTileInWorkerMock.mockRejectedValue(new Error('HTTP 503'));

    const manager = new CopcTileManager(
      663500,
      6860500,
      '/',
      new THREE.ShaderMaterial(),
      vi.fn()
    );

    manager.update(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 100, 100));
    await vi.waitFor(() => expect(processCopcTileInWorkerMock).toHaveBeenCalledTimes(9));
    expect(manager.getAggregatedStats().loadedTileCount).toBe(0);

    // Au passage suivant, le réseau revient : les tuiles doivent pouvoir être retentées
    processCopcTileInWorkerMock.mockImplementation(async (_urls: string[], tx: number, ty: number) =>
      makeProcessedTile(tx, ty)
    );
    manager.update(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 100, 100));
    await vi.waitFor(() => expect(manager.getAggregatedStats().loadedTileCount).toBe(9));

    manager.dispose();
  });
});
