import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { loadLidarBin, type LidarMetadata } from './lidarLoader';
import { computeUrbanMetrics, type UrbanMetrics } from './metrics';
import { createPointPicker, type PointPicker } from './picker';
import {
  computeRoofNormals,
  computeSunDirection,
  evaluateSolarPotentialBatch,
  type RoofAnalysisData,
} from './solar';
import { fetchTileManifest, TileManager } from './tileManager';
import { createUI, type CameraPreset, type ColorModeName } from './ui';
import vertexShader from './shaders/point.vert.glsl?raw';
import fragmentShader from './shaders/point.frag.glsl?raw';

async function init(): Promise<void> {
  const container = document.getElementById('app');
  const statsEl = document.getElementById('stats');
  const metricsEl = document.getElementById('canopy-metrics');
  const solarMetricsEl = document.getElementById('solar-metrics');
  const inspectorEl = document.getElementById('inspector');
  const legendEl = document.getElementById('legend');
  const sunInfoEl = document.getElementById('sun-info');
  if (
    !container ||
    !statsEl ||
    !metricsEl ||
    !solarMetricsEl ||
    !inspectorEl ||
    !legendEl ||
    !sunInfoEl
  ) {
    return;
  }

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#0b1120');

  const camera = new THREE.PerspectiveCamera(
    55,
    window.innerWidth / window.innerHeight,
    0.5,
    3000
  );
  camera.position.set(160, 120, 180);

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    powerPreference: 'high-performance',
  });
  const pixelRatio = Math.min(window.devicePixelRatio, 2);
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  container.appendChild(renderer.domElement);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.06;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.target.set(0, 6, 0);
  controls.update();

  let cameraTransition: {
    targetPos: THREE.Vector3;
    targetLook: THREE.Vector3;
  } | null = null;

  const cancelCameraTransition = () => {
    cameraTransition = null;
  };
  controls.addEventListener('start', cancelCameraTransition);

  const setCameraPreset = (preset: CameraPreset) => {
    const cx = controls.target.x;
    const cz = controls.target.z;
    if (preset === 'overview') {
      cameraTransition = {
        targetPos: new THREE.Vector3(cx + 160, 120, cz + 180),
        targetLook: new THREE.Vector3(cx, 6, cz),
      };
    } else if (preset === 'top') {
      cameraTransition = {
        targetPos: new THREE.Vector3(cx, 270, cz + 1),
        targetLook: new THREE.Vector3(cx, 0, cz),
      };
    } else {
      cameraTransition = {
        targetPos: new THREE.Vector3(cx + 110, 38, cz + 125),
        targetLook: new THREE.Vector3(cx, 12, cz),
      };
    }
  };

  const grid = new THREE.GridHelper(1000, 40, 0x334155, 0x1e293b);
  grid.position.y = -0.05;
  scene.add(grid);

  const sunSphereGeom = new THREE.SphereGeometry(5, 16, 16);
  const sunSphereMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
  const sunSphere = new THREE.Mesh(sunSphereGeom, sunSphereMat);
  scene.add(sunSphere);

  let pointMaterial: THREE.ShaderMaterial | null = null;
  let tileManager: TileManager | null = null;
  let singleMesh: THREE.Points | null = null;
  let picker: PointPicker | null = null;

  const baseUrl = import.meta.env.BASE_URL;
  let currentHour = 13.0;
  let currentMonth = 6;

  try {
    let minY = 0;
    let maxY = 30;
    let fallbackMeta: LidarMetadata;
    let singleMetrics: UrbanMetrics | null = null;
    let singleRoofData: RoofAnalysisData | null = null;

    const initialSun = computeSunDirection(currentHour, currentMonth);

    pointMaterial = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        uPointSize: { value: 2.4 },
        uPixelRatio: { value: pixelRatio },
        uMinY: { value: minY },
        uMaxY: { value: maxY },
        uMaxHeightFilter: { value: 35 },
        uColorMode: { value: 0 },
        uClassVisibility: { value: [1, 1, 1, 1, 1, 1, 1] },
        uSunDir: { value: initialSun.direction.clone() },
      },
    });

    const renderUrbanMetrics = (
      canopyPct: number,
      buildingPct: number,
      vegPct: number,
      maxBuildH: number
    ) => {
      metricsEl.innerHTML = `
        <div class="metric-card">
          <span class="label">Indice Canopée</span>
          <span class="value">${canopyPct.toFixed(1)} %</span>
        </div>
        <div class="metric-card">
          <span class="label">Emprise Bâtie</span>
          <span class="value">${buildingPct.toFixed(1)} %</span>
        </div>
        <div class="metric-card">
          <span class="label">Végétation Totale</span>
          <span class="value">${vegPct.toFixed(1)} %</span>
        </div>
        <div class="metric-card">
          <span class="label">Hauteur Max Bâti</span>
          <span class="value">${maxBuildH.toFixed(1)} m</span>
        </div>
      `;
    };

    const updateSolar = (hour: number, month: number) => {
      if (!pointMaterial) return;
      currentHour = hour;
      currentMonth = month;

      const sun = computeSunDirection(hour, month);
      (pointMaterial.uniforms.uSunDir.value as THREE.Vector3).copy(sun.direction);
      sunSphere.position
        .copy(sun.direction)
        .multiplyScalar(210)
        .add(new THREE.Vector3(controls.target.x, 0, controls.target.z));
      sunSphere.visible = sun.direction.y > 0;

      const roofDatasets = tileManager
        ? tileManager.getLoadedRoofData()
        : singleRoofData
          ? [singleRoofData]
          : [];

      const solar = evaluateSolarPotentialBatch(
        roofDatasets,
        sun.direction,
        sun.elevationDeg,
        sun.azimuthDeg
      );

      solarMetricsEl.innerHTML = `
        <div class="metric-card">
          <span class="label">Toiture Favorable</span>
          <span class="value">${solar.favorableRoofAreaM2.toFixed(0)} m² (${solar.favorableRatioPct.toFixed(0)}%)</span>
        </div>
        <div class="metric-card">
          <span class="label">Potentiel PV</span>
          <span class="value">${solar.estimatedPeakKw.toFixed(0)} kWc</span>
        </div>
      `;

      sunInfoEl.textContent =
        sun.direction.y > 0.05
          ? `Soleil : élév. ${solar.sunElevationDeg.toFixed(0)}° · azimut ${solar.sunAzimuthDeg.toFixed(0)}°`
          : 'Soleil : sous l’horizon';
    };

    const updateLegend = (mode: ColorModeName) => {
      if (mode === 'Classification IGN') {
        legendEl.className = 'legend';
        legendEl.innerHTML = `
          <span><i style="background:#f97316"></i>Bâtiments (6)</span>
          <span><i style="background:#15803d"></i>Végétation haute (5)</span>
          <span><i style="background:#22c55e"></i>Végétation moy. (4)</span>
          <span><i style="background:#84cc16"></i>Végétation basse (3)</span>
          <span><i style="background:#7c7468"></i>Sol (2)</span>
          <span><i style="background:#0ea5e9"></i>Eau (9)</span>
        `;
      } else if (mode === 'Altitude') {
        legendEl.className = 'legend-gradient';
        legendEl.innerHTML = `
          <div class="legend-bar altitude"></div>
          <div class="legend-labels">
            <span>${minY.toFixed(1)} m</span>
            <span>Altitude locale</span>
            <span>${maxY.toFixed(1)} m</span>
          </div>
        `;
      } else {
        legendEl.className = 'legend-gradient';
        legendEl.innerHTML = `
          <div class="legend-bar solar"></div>
          <div class="legend-labels">
            <span>Ombre / Nord</span>
            <span>Irradiance toiture</span>
            <span>Optimal</span>
          </div>
        `;
      }
    };

    // Tente d'abord le mode multi-tuiles (public/tiles/manifest.json), sinon fallback sample.bin
    try {
      const manifest = await fetchTileManifest(baseUrl);
      minY = manifest.minY;
      maxY = manifest.maxY;
      pointMaterial.uniforms.uMinY.value = minY;
      pointMaterial.uniforms.uMaxY.value = maxY;
      pointMaterial.uniforms.uMaxHeightFilter.value = Math.ceil(maxY);

      fallbackMeta = {
        pointCount: 0,
        minY,
        maxY,
        originX: manifest.globalOriginX,
        originY: manifest.globalOriginY,
        originZ: manifest.globalOriginZ,
      };

      const refreshTileHud = () => {
        if (!tileManager) return;
        const agg = tileManager.getAggregatedStats();
        renderUrbanMetrics(
          agg.canopyCoverPct,
          agg.buildingCoverPct,
          agg.vegCoverPct,
          agg.maxBuildingHeight
        );
        statsEl.textContent =
          `Tuiles ${agg.loadedTileCount}/${agg.totalTileCount} · ` +
          `${agg.loadedPoints.toLocaleString('fr-FR')} pts · ` +
          `${(agg.analyzedAreaM2 / 10000).toFixed(1)} ha`;
        updateSolar(currentHour, currentMonth);
      };

      tileManager = new TileManager(manifest, baseUrl, pointMaterial, refreshTileHud);
      scene.add(tileManager.group);
      tileManager.update(controls.target, camera.position);
      refreshTileHud();
    } catch {
      const { geometry, metadata } = await loadLidarBin(`${baseUrl}sample.bin`);
      minY = metadata.minY;
      maxY = metadata.maxY;
      fallbackMeta = metadata;

      pointMaterial.uniforms.uMinY.value = minY;
      pointMaterial.uniforms.uMaxY.value = maxY;
      pointMaterial.uniforms.uMaxHeightFilter.value = Math.ceil(maxY);

      singleMetrics = computeUrbanMetrics(geometry);
      singleRoofData = computeRoofNormals(geometry);

      singleMesh = new THREE.Points(geometry, pointMaterial);
      scene.add(singleMesh);

      renderUrbanMetrics(
        singleMetrics.canopyCoverPct,
        singleMetrics.buildingCoverPct,
        singleMetrics.vegCoverPct,
        singleMetrics.maxBuildingHeight
      );
      statsEl.textContent =
        `${metadata.pointCount.toLocaleString('fr-FR')} points · ` +
        `Surface ${(singleMetrics.analyzedAreaM2 / 10000).toFixed(2)} ha · ` +
        `Alt. ${metadata.minY.toFixed(1)}m → ${metadata.maxY.toFixed(1)}m`;
      updateSolar(currentHour, currentMonth);
    }

    picker = createPointPicker(
      scene,
      camera,
      renderer.domElement,
      () => (tileManager ? tileManager.getPointMeshes() : singleMesh ? [singleMesh] : []),
      pointMaterial,
      fallbackMeta,
      inspectorEl
    );

    createUI({
      material: pointMaterial,
      minY,
      maxY,
      initialHour: currentHour,
      initialMonth: currentMonth,
      onSunChange: updateSolar,
      onColorModeChange: updateLegend,
      onCameraPreset: setCameraPreset,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    statsEl.textContent = `Erreur : ${message}`;
    console.error(err);
  }

  const onResize = () => {
    const pr = Math.min(window.devicePixelRatio, 2);
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(pr);
    renderer.setSize(window.innerWidth, window.innerHeight);
    if (pointMaterial) {
      pointMaterial.uniforms.uPixelRatio.value = pr;
    }
  };
  window.addEventListener('resize', onResize);

  let rafId = 0;
  const animate = () => {
    rafId = requestAnimationFrame(animate);
    if (cameraTransition) {
      camera.position.lerp(cameraTransition.targetPos, 0.1);
      controls.target.lerp(cameraTransition.targetLook, 0.1);
      if (
        camera.position.distanceTo(cameraTransition.targetPos) < 0.25 &&
        controls.target.distanceTo(cameraTransition.targetLook) < 0.25
      ) {
        camera.position.copy(cameraTransition.targetPos);
        controls.target.copy(cameraTransition.targetLook);
        cameraTransition = null;
      }
    }
    controls.update();

    if (tileManager) {
      tileManager.update(controls.target, camera.position, (dx, dz) => {
        grid.position.x -= dx;
        grid.position.z -= dz;
        picker?.shiftMarker(dx, dz);
      });
    }

    renderer.render(scene, camera);
  };
  animate();

  window.addEventListener('beforeunload', () => {
    cancelAnimationFrame(rafId);
    window.removeEventListener('resize', onResize);
    picker?.dispose();
    tileManager?.dispose();
    controls.removeEventListener('start', cancelCameraTransition);
    controls.dispose();
    sunSphereGeom.dispose();
    sunSphereMat.dispose();
    singleMesh?.geometry.dispose();
    pointMaterial?.dispose();
    renderer.dispose();
  });
}

init();
