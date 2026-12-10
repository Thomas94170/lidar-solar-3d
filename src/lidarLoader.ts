import * as THREE from 'three';

const MAGIC_LIDR = 0x5244494c; // "LIDR" en little-endian
const HEADER_BYTES = 48;

export interface LidarMetadata {
  pointCount: number;
  minY: number;
  maxY: number;
  originX: number;
  originY: number;
  originZ: number;
}

export interface LidarCloudData {
  geometry: THREE.BufferGeometry;
  metadata: LidarMetadata;
}

/**
 * Charge un fichier .bin généré par data-prep/prepare_lidar.py (ou generate_sample.py)
 * et construit une BufferGeometry optimisée pour le rendu GPU.
 */
export async function loadLidarBin(url: string): Promise<LidarCloudData> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Impossible de charger ${url} (HTTP ${response.status})`);
  }

  const buffer = await response.arrayBuffer();
  if (buffer.byteLength < HEADER_BYTES) {
    throw new Error('Fichier .bin invalide : en-tête trop court.');
  }

  const view = new DataView(buffer);
  const magic = view.getUint32(0, true);
  if (magic !== MAGIC_LIDR) {
    throw new Error(`Signature .bin invalide (reçu 0x${magic.toString(16)})`);
  }

  const version = view.getUint32(4, true);
  if (version !== 1) {
    throw new Error(`Version .bin non supportée : ${version}`);
  }

  const pointCount = view.getUint32(8, true);
  const minY = view.getFloat32(12, true);
  const maxY = view.getFloat32(16, true);
  const originX = view.getFloat64(24, true);
  const originY = view.getFloat64(32, true);
  const originZ = view.getFloat64(40, true);

  const positionsByteLength = pointCount * 3 * Float32Array.BYTES_PER_ELEMENT;
  const expectedSize = HEADER_BYTES + positionsByteLength + pointCount;
  if (buffer.byteLength < expectedSize) {
    throw new Error(
      `Fichier .bin tronqué : attendu ${expectedSize} octets, reçu ${buffer.byteLength}`
    );
  }

  const positions = new Float32Array(buffer, HEADER_BYTES, pointCount * 3);
  const classifications = new Uint8Array(
    buffer,
    HEADER_BYTES + positionsByteLength,
    pointCount
  );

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
      minY,
      maxY,
      originX,
      originY,
      originZ,
    },
  };
}
