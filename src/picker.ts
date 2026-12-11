import * as THREE from 'three';
import type { LidarMetadata } from './lidarLoader';
import { formatClassLabel } from './metrics';

function classToVisibilityIndex(cls: number): number {
  switch (cls) {
    case 2:
      return 0;
    case 3:
      return 1;
    case 4:
      return 2;
    case 5:
      return 3;
    case 6:
      return 4;
    case 9:
      return 5;
    default:
      return 6;
  }
}

export interface PointPicker {
  shiftMarker: (dx: number, dz: number) => void;
  dispose: () => void;
}

/**
 * Inspecte un point LiDAR au clic via THREE.Raycaster sur une ou plusieurs tuiles,
 * en respectant les filtres actifs et sans interférer avec OrbitControls.
 */
export function createPointPicker(
  scene: THREE.Scene,
  camera: THREE.Camera,
  domElement: HTMLElement,
  getTargets: () => THREE.Points[],
  material: THREE.ShaderMaterial,
  fallbackMetadata: LidarMetadata,
  inspectorEl: HTMLElement
): PointPicker {
  const raycaster = new THREE.Raycaster();
  raycaster.params.Points.threshold = 1.2;

  const markerGeom = new THREE.SphereGeometry(1.1, 16, 16);
  const markerMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    wireframe: true,
  });
  const marker = new THREE.Mesh(markerGeom, markerMat);
  marker.visible = false;
  scene.add(marker);

  const pointerDownPos = new THREE.Vector2();
  const ndc = new THREE.Vector2();

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    pointerDownPos.set(e.clientX, e.clientY);
  };

  const onPointerUp = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const dx = e.clientX - pointerDownPos.x;
    const dy = e.clientY - pointerDownPos.y;
    if (dx * dx + dy * dy > 25) return;

    const targets = getTargets();
    if (targets.length === 0) return;

    const rect = domElement.getBoundingClientRect();
    ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

    raycaster.setFromCamera(ndc, camera);
    const intersects = raycaster.intersectObjects(targets, false);

    const visibility = material.uniforms.uClassVisibility.value as number[];
    const minHeight = (material.uniforms.uMinHeightFilter?.value as number | undefined) ?? -Infinity;
    const maxHeight = material.uniforms.uMaxHeightFilter.value as number;

    const hit = intersects.find((item) => {
      if (item.index === undefined) return false;
      const mesh = item.object as THREE.Points;
      const posAttr = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      const clsAttr = mesh.geometry.getAttribute('aClassification') as THREE.BufferAttribute;
      const y = posAttr.getY(item.index);
      const cls = clsAttr.getX(item.index);
      const visIdx = classToVisibilityIndex(cls);
      return visibility[visIdx] >= 0.5 && y >= minHeight && y <= maxHeight;
    });

    if (!hit || hit.index === undefined) {
      marker.visible = false;
      inspectorEl.innerHTML =
        '<span class="muted">Clique sur un point (toit, arbre, sol) pour l\'inspecter.</span>';
      return;
    }

    const hitMesh = hit.object as THREE.Points;
    const posAttr = hitMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const clsAttr = hitMesh.geometry.getAttribute('aClassification') as THREE.BufferAttribute;
    const meta = (hitMesh.userData.tileMetadata as LidarMetadata | undefined) ?? fallbackMetadata;

    const idx = hit.index;
    const lx = posAttr.getX(idx);
    const ly = posAttr.getY(idx);
    const lz = posAttr.getZ(idx);
    const cls = clsAttr.getX(idx);

    marker.position.set(
      hitMesh.position.x + lx,
      hitMesh.position.y + ly,
      hitMesh.position.z + lz
    );
    marker.visible = true;

    const l93X = meta.originX + lx;
    const l93Y = meta.originY - lz;
    const altIgn69 = meta.originZ + ly;

    inspectorEl.innerHTML = `
      <div><strong>Classe :</strong> ${formatClassLabel(cls)}</div>
      <div><strong>Hauteur locale :</strong> ${ly.toFixed(2)} m (IGN69 : ${altIgn69.toFixed(2)} m)</div>
      <div><strong>Lambert-93 :</strong> X ${l93X.toFixed(2)} · Y ${l93Y.toFixed(2)}</div>
    `;
  };

  domElement.addEventListener('pointerdown', onPointerDown);
  domElement.addEventListener('pointerup', onPointerUp);

  return {
    shiftMarker: (dx: number, dz: number) => {
      if (marker.visible) {
        marker.position.x -= dx;
        marker.position.z -= dz;
      }
    },
    dispose: () => {
      domElement.removeEventListener('pointerdown', onPointerDown);
      domElement.removeEventListener('pointerup', onPointerUp);
      scene.remove(marker);
      markerGeom.dispose();
      markerMat.dispose();
    },
  };
}
