import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadLidarBin } from './lidarLoader';

describe('Intégration Python -> TypeScript (public/sample.bin)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('charge et valide le vrai fichier public/sample.bin généré par data-prep', async () => {
    const binPath = resolve(process.cwd(), 'public/sample.bin');
    const fileBytes = readFileSync(binPath);
    const arrayBuffer = fileBytes.buffer.slice(
      fileBytes.byteOffset,
      fileBytes.byteOffset + fileBytes.byteLength
    );

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        arrayBuffer: async () => arrayBuffer,
      })
    );

    const { geometry, metadata } = await loadLidarBin('/sample.bin');

    expect(metadata.pointCount).toBeGreaterThan(0);
    expect(metadata.minY).toBeLessThan(metadata.maxY);
    expect(Number.isFinite(metadata.originX)).toBe(true);
    expect(Number.isFinite(metadata.originY)).toBe(true);
    expect(Number.isFinite(metadata.originZ)).toBe(true);

    const posAttr = geometry.getAttribute('position');
    const classAttr = geometry.getAttribute('aClassification');

    expect(posAttr.count).toBe(metadata.pointCount);
    expect(classAttr.count).toBe(metadata.pointCount);

    // Vérifie qu'aucune coordonnée n'est NaN ou infinie sur un échantillon de points
    const sampleStep = Math.max(1, Math.floor(metadata.pointCount / 1000));
    for (let i = 0; i < metadata.pointCount; i += sampleStep) {
      expect(Number.isFinite(posAttr.getX(i))).toBe(true);
      expect(Number.isFinite(posAttr.getY(i))).toBe(true);
      expect(Number.isFinite(posAttr.getZ(i))).toBe(true);
    }

    geometry.dispose();
  });
});
