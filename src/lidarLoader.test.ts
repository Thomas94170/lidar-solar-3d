import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadLidarBin } from './lidarLoader';

const MAGIC_LIDR = 0x5244494c;
const HEADER_BYTES = 48;

interface SamplePoint {
  x: number;
  y: number;
  z: number;
  classification: number;
}

function buildLidrBuffer(
  points: SamplePoint[],
  options?: {
    magic?: number;
    version?: number;
    minY?: number;
    maxY?: number;
    originX?: number;
    originY?: number;
    originZ?: number;
  }
): ArrayBuffer {
  const count = points.length;
  const positionsBytes = count * 3 * Float32Array.BYTES_PER_ELEMENT;
  const buffer = new ArrayBuffer(HEADER_BYTES + positionsBytes + count);
  const view = new DataView(buffer);

  view.setUint32(0, options?.magic ?? MAGIC_LIDR, true);
  view.setUint32(4, options?.version ?? 1, true);
  view.setUint32(8, count, true);
  view.setFloat32(12, options?.minY ?? 0, true);
  view.setFloat32(16, options?.maxY ?? 15, true);
  view.setUint32(20, 0, true);
  view.setFloat64(24, options?.originX ?? 663000, true);
  view.setFloat64(32, options?.originY ?? 6861000, true);
  view.setFloat64(40, options?.originZ ?? 35, true);

  const positions = new Float32Array(buffer, HEADER_BYTES, count * 3);
  const classifications = new Uint8Array(buffer, HEADER_BYTES + positionsBytes, count);

  points.forEach((pt, idx) => {
    positions[idx * 3] = pt.x;
    positions[idx * 3 + 1] = pt.y;
    positions[idx * 3 + 2] = pt.z;
    classifications[idx] = pt.classification;
  });

  return buffer;
}

function mockFetchBuffer(buffer: ArrayBuffer, ok = true, status = 200): void {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok,
      status,
      arrayBuffer: async () => buffer,
    })
  );
}

describe('loadLidarBin', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('parse un buffer LIDR v1 valide et construit la BufferGeometry', async () => {
    const buffer = buildLidrBuffer(
      [
        { x: -10, y: 0, z: 5, classification: 2 },
        { x: 12.5, y: 14.5, z: -8, classification: 6 },
      ],
      { minY: 0, maxY: 14.5, originX: 663123, originY: 6861456, originZ: 42 }
    );
    mockFetchBuffer(buffer);

    const { geometry, metadata } = await loadLidarBin('/sample.bin');

    expect(metadata).toEqual({
      pointCount: 2,
      minY: 0,
      maxY: 14.5,
      originX: 663123,
      originY: 6861456,
      originZ: 42,
    });

    const posAttr = geometry.getAttribute('position');
    const classAttr = geometry.getAttribute('aClassification');

    expect(posAttr.count).toBe(2);
    expect(posAttr.itemSize).toBe(3);
    expect(posAttr.getX(1)).toBeCloseTo(12.5);
    expect(posAttr.getY(1)).toBeCloseTo(14.5);
    expect(posAttr.getZ(1)).toBeCloseTo(-8);

    expect(classAttr.count).toBe(2);
    expect(classAttr.getX(0)).toBe(2);
    expect(classAttr.getX(1)).toBe(6);

    geometry.dispose();
  });

  it('rejette une réponse HTTP en erreur', async () => {
    mockFetchBuffer(new ArrayBuffer(0), false, 404);
    await expect(loadLidarBin('/missing.bin')).rejects.toThrow('HTTP 404');
  });

  it('rejette un en-tête trop court', async () => {
    mockFetchBuffer(new ArrayBuffer(16));
    await expect(loadLidarBin('/short.bin')).rejects.toThrow('en-tête trop court');
  });

  it('rejette une signature magic invalide', async () => {
    const buffer = buildLidrBuffer([], { magic: 0xdeadbeef });
    mockFetchBuffer(buffer);
    await expect(loadLidarBin('/bad-magic.bin')).rejects.toThrow('Signature .bin invalide');
  });

  it('rejette une version non supportée', async () => {
    const buffer = buildLidrBuffer([], { version: 2 });
    mockFetchBuffer(buffer);
    await expect(loadLidarBin('/bad-version.bin')).rejects.toThrow('Version .bin non supportée : 2');
  });

  it('rejette un fichier tronqué', async () => {
    const valid = buildLidrBuffer([{ x: 1, y: 2, z: 3, classification: 6 }]);
    const truncated = valid.slice(0, valid.byteLength - 2);
    mockFetchBuffer(truncated);
    await expect(loadLidarBin('/truncated.bin')).rejects.toThrow('Fichier .bin tronqué');
  });
});
