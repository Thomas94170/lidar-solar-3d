import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadCopcNeighborhood } from './copcLoader';
import { CopcTileManager } from './copcTileManager';
import { computeUrbanMetricsFromArrays } from './metrics';
import { computeRoofNormalsFromArrays } from './solar';

describe('worker array helpers', () => {
  it('computes urban metrics directly from TypedArrays without BufferGeometry', () => {
    const positions = new Float32Array([
      0.5, 12.0, 0.5, // Canopy (5)
      2.5, 18.0, 0.5, // Building (6)
    ]);
    const classifications = new Uint8Array([5, 6]);

    const m = computeUrbanMetricsFromArrays(positions, classifications, 2);
    expect(m.totalPoints).toBe(2);
    expect(m.canopyCoverPct).toBeCloseTo(50, 5);
    expect(m.buildingCoverPct).toBeCloseTo(50, 5);
    expect(m.maxBuildingHeight).toBeCloseTo(18, 5);
  });

  it('computes roof normals and pointNormals buffer directly from TypedArrays', () => {
    const positions = new Float32Array([
      0, 10, 0,
      1.5, 10, 0,
      0, 10, 1.5,
      1.5, 10, 1.5,
    ]);
    const classifications = new Uint8Array([6, 6, 6, 6]);

    const { roofData, pointNormals } = computeRoofNormalsFromArrays(
      positions,
      classifications,
      4
    );
    expect(roofData.roofCellCount).toBe(4);
    expect(pointNormals.length).toBe(12);
    expect(pointNormals[1]).toBeCloseTo(1, 5); // ny = 1 pour toit plat
  });
});

describe('AbortSignal cancellation for COPC streaming', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects immediately with AbortError when signal is already aborted', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const controller = new AbortController();
    controller.abort();

    await expect(
      loadCopcNeighborhood('https://example.com/tile.copc.laz', 652000, 6862000, '/', {
        signal: controller.signal,
      })
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does not add any mesh to CopcTileManager.group when disposed mid-flight', async () => {
    const fetchSpy = vi.fn((_url: string, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    });
    vi.stubGlobal('fetch', fetchSpy);

    const material = new THREE.ShaderMaterial();
    const onTilesChanged = vi.fn();
    const manager = new CopcTileManager(652000, 6862000, '/', material, onTilesChanged);

    manager.update(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 100, 100));
    expect(fetchSpy).toHaveBeenCalled();

    manager.dispose();
    await new Promise((r) => setTimeout(r, 20));

    expect(manager.group.children).toHaveLength(0);
    material.dispose();
  });

  it('defers tile loading while skipLoad is true', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const material = new THREE.ShaderMaterial();
    const manager = new CopcTileManager(652000, 6862000, '/', material, vi.fn());

    manager.update(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 100, 100), undefined, true);
    expect(fetchSpy).not.toHaveBeenCalled();

    manager.dispose();
    material.dispose();
  });
});
