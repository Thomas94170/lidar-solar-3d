import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  requestAiCommand,
  requestAiReport,
  requestAiSql,
  type AiReportPayload,
  type AiSceneCommand,
} from './aiClient';
import { sanitizeAiCommand } from './aiCommandParser';
import type { CopcTileManager } from './copcTileManager';
import {
  findIgnCopcTile,
  reverseGeocodeLambert93,
  searchFrenchAddress,
  type AddressCandidate,
} from './geocoding';
import { aggregateTileToGridCells, type GridCell } from './gridCells';
import {
  buildHighlightSqlFromQuery,
  HighlightOverlay,
  type HighlightCellPoint,
} from './highlightOverlay';
import { createKpiDrawer } from './kpiDrawer';
import { DuckDbKpiEngine } from './duckdbEngine';
import { loadLidarBin, type LidarMetadata } from './lidarLoader';
import { computeUrbanMetrics, type UrbanMetrics } from './metrics';
import { createMinimap, type MinimapController, type TileFootprint } from './minimap';
import { createPointPicker, type PointPicker } from './picker';
import { showReportModal } from './reportModal';
import { createSavedViewsStore, type SavedViewEntry } from './savedViews';
import {
  computeRoofNormals,
  computeSunDirection,
  evaluateSolarPotentialBatch,
  lambert93ToLatitudeDeg,
  type RoofAnalysisData,
} from './solar';
import { fetchTileManifest, TileManager } from './tileManager';
import { createUI, type CameraPreset, type ColorModeName } from './ui';
import {
  colorModeToUniform,
  parseViewStateFromSearch,
  serializeViewStateToUrl,
} from './viewState';
import vertexShader from './shaders/point.vert.glsl?raw';
import fragmentShader from './shaders/point.frag.glsl?raw';

async function init(): Promise<void> {
  const container = document.getElementById('app');
  const minimapEl = document.getElementById('minimap');
  const statsEl = document.getElementById('stats');
  const metricsEl = document.getElementById('canopy-metrics');
  const solarMetricsEl = document.getElementById('solar-metrics');
  const inspectorEl = document.getElementById('inspector');
  const legendEl = document.getElementById('legend');
  const sunInfoEl = document.getElementById('sun-info');
  const addressForm = document.getElementById('address-form') as HTMLFormElement | null;
  const addressInput = document.getElementById('address-input') as HTMLInputElement | null;
  const addressSubmit = document.getElementById('address-submit') as HTMLButtonElement | null;
  const suggestionsEl = document.getElementById('address-suggestions') as HTMLUListElement | null;
  const shareBtn = document.getElementById('share-btn') as HTMLButtonElement | null;
  const saveViewBtn = document.getElementById('save-view-btn') as HTMLButtonElement | null;
  const captureBtn = document.getElementById('capture-btn') as HTMLButtonElement | null;
  const aiReportBtn = document.getElementById('ai-report-btn') as HTMLButtonElement | null;
  const kpiSqlBtn = document.getElementById('kpi-sql-btn') as HTMLButtonElement | null;
  const kpiDrawerEl = document.getElementById('kpi-drawer') as HTMLElement | null;
  const aiCmdForm = document.getElementById('ai-cmd-form') as HTMLFormElement | null;
  const aiCmdInput = document.getElementById('ai-cmd-input') as HTMLInputElement | null;
  const aiCmdSubmit = document.getElementById('ai-cmd-submit') as HTMLButtonElement | null;
  const aiCmdReset = document.getElementById('ai-cmd-reset') as HTMLButtonElement | null;
  const aiModalEl = document.getElementById('ai-modal') as HTMLElement | null;
  const aiModalClose = document.getElementById('ai-modal-close') as HTMLButtonElement | null;
  const aiModalCopy = document.getElementById('ai-modal-copy') as HTMLButtonElement | null;
  const aiModalPrint = document.getElementById('ai-modal-print') as HTMLButtonElement | null;
  const savedViewsEl = document.getElementById('saved-views') as HTMLDivElement | null;
  if (
    !container ||
    !statsEl ||
    !metricsEl ||
    !solarMetricsEl ||
    !inspectorEl ||
    !legendEl ||
    !sunInfoEl ||
    !addressForm ||
    !addressInput ||
    !addressSubmit ||
    !suggestionsEl ||
    !shareBtn ||
    !saveViewBtn ||
    !captureBtn ||
    !aiReportBtn ||
    !aiCmdForm ||
    !aiCmdInput ||
    !aiCmdSubmit ||
    !aiCmdReset ||
    !aiModalEl ||
    !aiModalClose ||
    !aiModalCopy ||
    !aiModalPrint ||
    !savedViewsEl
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
  let tileManager: TileManager | CopcTileManager | null = null;
  let pendingOldStatic: TileManager | null = null;
  const highlightOverlay = new HighlightOverlay(scene);
  let singleMesh: THREE.Points | null = null;
  let picker: PointPicker | null = null;
  let minimap: MinimapController | null = null;
  let activateCopcFallbackAtOrigin: (() => void) | null = null;

  const initialUrlState = parseViewStateFromSearch(window.location.search);
  const baseUrl = import.meta.env.BASE_URL;
  let currentHour = initialUrlState.hour;
  let currentMonth = initialUrlState.month;
  let currentColorMode: ColorModeName = initialUrlState.colorMode;
  let currentPeakKw = 0;
  let currentMwhYear = 0;
  let currentFavorableM2 = 0;
  let currentFavorablePct = 0;
  let currentCanopyPct = 0;
  let currentBuildingPct = 0;
  let currentMaxBuildH = 0;
  let currentSunElevDeg = 0;
  let currentLatitudeDeg = 48.85;
  let sceneOriginX = 652000;
  let sceneOriginY = 6862000;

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
        uMinHeightFilter: { value: Math.floor(minY) },
        uMaxHeightFilter: { value: 35 },
        uColorMode: { value: colorModeToUniform(currentColorMode) },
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
      currentCanopyPct = canopyPct;
      currentBuildingPct = buildingPct;
      currentMaxBuildH = maxBuildH;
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

      const sun = computeSunDirection(hour, month, currentLatitudeDeg);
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

      const mwhYear = solar.annualYieldKwhYear / 1000;
      currentPeakKw = solar.estimatedPeakKw;
      currentMwhYear = mwhYear;
      currentFavorableM2 = solar.favorableRoofAreaM2;
      currentFavorablePct = solar.favorableRatioPct;
      currentSunElevDeg = solar.sunElevationDeg;
      solarMetricsEl.innerHTML = `
        <div class="metric-card">
          <span class="label">Toiture Favorable</span>
          <span class="value">${solar.favorableRoofAreaM2.toFixed(0)} m² (${solar.favorableRatioPct.toFixed(0)}%)</span>
        </div>
        <div class="metric-card">
          <span class="label">Potentiel PV</span>
          <span class="value">${solar.estimatedPeakKw.toFixed(0)} kWc · ${mwhYear.toFixed(0)} MWh/an</span>
        </div>
      `;

      sunInfoEl.textContent =
        sun.direction.y > 0.05
          ? `Soleil : élév. ${solar.sunElevationDeg.toFixed(0)}° · azimut ${solar.sunAzimuthDeg.toFixed(0)}°`
          : 'Soleil : sous l’horizon';
    };

    const updateLegend = (mode: ColorModeName) => {
      currentColorMode = mode;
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

    // 1. Deep-link URL (?x=...&y=...) prioritaire : démarre directement en COPC sur la zone partagée
    if (initialUrlState.x !== null && initialUrlState.y !== null) {
      if (initialUrlState.label) {
        addressInput.value = initialUrlState.label;
      }
      fallbackMeta = {
        pointCount: 0,
        minY: 0,
        maxY: 30,
        originX: initialUrlState.x,
        originY: initialUrlState.y,
        originZ: 0,
      };
      await startCopcStreaming(initialUrlState.x, initialUrlState.y, false);
    } else {
      // 2. Sinon tente le mode multi-tuiles local (public/tiles/manifest.json), sinon fallback sample.bin
      try {
        const manifest = await fetchTileManifest(baseUrl);
      sceneOriginX = manifest.globalOriginX;
      sceneOriginY = manifest.globalOriginY;
      currentLatitudeDeg = lambert93ToLatitudeDeg(manifest.globalOriginY);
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

      // Si l'utilisateur navigue au-delà des tuiles statiques locales, bascule sur le streaming COPC infini
      let copcFallbackStarted = false;
      activateCopcFallbackAtOrigin = () => {
        if (copcFallbackStarted || !pointMaterial || !(tileManager instanceof TileManager)) return;
        if (!tileManager.hasMissingTilesOutsideManifest(controls.target)) return;
        copcFallbackStarted = true;
        activateCopcFallbackAtOrigin = null;

        void startCopcStreaming(
          manifest.globalOriginX,
          manifest.globalOriginY,
          false,
          tileManager
        );
      };
    } catch {
      const { geometry, metadata } = await loadLidarBin(`${baseUrl}sample.bin`);
      sceneOriginX = metadata.originX;
      sceneOriginY = metadata.originY;
      currentLatitudeDeg = lambert93ToLatitudeDeg(metadata.originY);
      minY = metadata.minY;
      maxY = metadata.maxY;
      fallbackMeta = metadata;

      pointMaterial.uniforms.uMinY.value = minY;
      pointMaterial.uniforms.uMaxY.value = maxY;
      pointMaterial.uniforms.uMaxHeightFilter.value = Math.ceil(maxY);

      singleMetrics = computeUrbanMetrics(geometry);
      singleRoofData = computeRoofNormals(geometry, currentLatitudeDeg);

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

      // Si on se déplace au-delà de l'extrait initial (ex. sur GitHub Pages), active le streaming COPC continu
      activateCopcFallbackAtOrigin = () => {
        if (!pointMaterial || tileManager) return;
        activateCopcFallbackAtOrigin = null;
        void startCopcStreaming(metadata.originX, metadata.originY, true);
      };
    }
    }

    async function startCopcStreaming(
      originX: number,
      originY: number,
      keepSingleUntilLoaded: boolean,
      oldStaticManager: TileManager | null = null
    ): Promise<void> {
      if (!pointMaterial) return;
      const { CopcTileManager: LazyCopcTileManager } = await import('./copcTileManager');
      if (!pointMaterial) return;

      sceneOriginX = originX;
      sceneOriginY = originY;
      currentLatitudeDeg = lambert93ToLatitudeDeg(originY);

      let copcManager: CopcTileManager | null = null;
      if (oldStaticManager) {
        pendingOldStatic = oldStaticManager;
      } else if (pendingOldStatic) {
        scene.remove(pendingOldStatic.group);
        pendingOldStatic.dispose();
        pendingOldStatic = null;
      }
      const refreshCopcHud = (status?: string) => {
        if (!copcManager || tileManager !== copcManager || !pointMaterial) return;
        const agg = copcManager.getAggregatedStats();

        if (keepSingleUntilLoaded && agg.loadedTileCount > 0 && singleMesh) {
          scene.remove(singleMesh);
          singleMesh.geometry.dispose();
          singleMesh = null;
        }
        if (pendingOldStatic && agg.loadedTileCount >= 4) {
          scene.remove(pendingOldStatic.group);
          pendingOldStatic.dispose();
          pendingOldStatic = null;
        }

        if (Number.isFinite(copcManager.minY) && Number.isFinite(copcManager.maxY)) {
          minY = copcManager.minY;
          maxY = copcManager.maxY;
          pointMaterial.uniforms.uMinY.value = minY;
          pointMaterial.uniforms.uMaxY.value = maxY;
          pointMaterial.uniforms.uMaxHeightFilter.value = Math.ceil(maxY) + 1;
        }

        if (agg.loadedTileCount > 0) {
          renderUrbanMetrics(
            agg.canopyCoverPct,
            agg.buildingCoverPct,
            agg.vegCoverPct,
            agg.maxBuildingHeight
          );
          updateSolar(currentHour, currentMonth);
        }

        statsEl!.textContent = status
          ? `COPC · ${status} (${agg.loadedTileCount} tuiles)`
          : `COPC · ${agg.loadedTileCount} tuiles · ${agg.loadedPoints.toLocaleString('fr-FR')} pts · ${(agg.analyzedAreaM2 / 10000).toFixed(1)} ha`;
      };

      copcManager = new LazyCopcTileManager(
        originX,
        originY,
        baseUrl,
        pointMaterial,
        refreshCopcHud
      );
      if (oldStaticManager) {
        copcManager.floatingOffset.x = oldStaticManager.floatingOffset.x;
        copcManager.floatingOffset.z = oldStaticManager.floatingOffset.z;
      }
      tileManager = copcManager;
      scene.add(copcManager.group);
      copcManager.update(controls.target, camera.position);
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

    if (minimapEl) {
      minimap = createMinimap(minimapEl, (targetLambertX, targetLambertY) => {
        const offsetX = tileManager ? tileManager.floatingOffset.x : 0;
        const offsetZ = tileManager ? tileManager.floatingOffset.z : 0;
        const targetLocalX = targetLambertX - sceneOriginX - offsetX;
        const targetLocalZ = -(targetLambertY - sceneOriginY) - offsetZ;
        const camOffset = camera.position.clone().sub(controls.target);

        const targetLook = new THREE.Vector3(targetLocalX, controls.target.y, targetLocalZ);
        cameraTransition = {
          targetPos: targetLook.clone().add(camOffset),
          targetLook,
        };
      });
    }

    const kpiEngine = new DuckDbKpiEngine();
    const collectAllGridCells = async (selectedTileId?: string | null) => {
      const sun = computeSunDirection(currentHour, currentMonth, currentLatitudeDeg);
      const meshes = tileManager
        ? tileManager.getPointMeshes()
        : singleMesh
          ? [singleMesh]
          : [];

      const tileInfos = await Promise.all(
        meshes.map(async (mesh, idx) => {
          const meta = mesh.userData.tileMetadata as LidarMetadata | undefined;
          const ox = meta?.originX ?? sceneOriginX;
          const oy = meta?.originY ?? sceneOriginY;
          const tileId = meta ? `${Math.round(ox)}_${Math.round(oy)}` : `tile_${idx}`;
          const label = await reverseGeocodeLambert93(ox, oy);
          const posAttr = mesh.geometry.getAttribute('position');
          const clsAttr = mesh.geometry.getAttribute('aClassification');
          const normAttr = mesh.geometry.getAttribute('aNormal');
          return { mesh, ox, oy, tileId, label, posAttr, clsAttr, normAttr };
        })
      );

      const tilesSummary = tileInfos.map((t) => ({
        tileId: t.tileId,
        label: t.label,
        cellCount: t.posAttr ? Math.round(t.posAttr.count) : 0,
      }));

      const allCells: GridCell[] = [];
      for (const t of tileInfos) {
        if (selectedTileId && t.tileId !== selectedTileId) continue;
        if (!t.posAttr || !t.clsAttr) continue;
        const cells = aggregateTileToGridCells({
          positions: t.posAttr.array as Float32Array,
          classifications: t.clsAttr.array as Uint8Array,
          normals: t.normAttr ? (t.normAttr.array as Float32Array) : undefined,
          sunDirection: sun.direction,
          originLambertX: t.ox,
          originLambertY: t.oy,
          tileId: t.tileId,
          tileLabel: t.label,
        });
        for (const c of cells) allCells.push(c);
      }
      return { cells: allCells, tiles: tilesSummary };
    };

    if (kpiDrawerEl && kpiSqlBtn) {
      const kpiDrawer = createKpiDrawer(kpiDrawerEl, {
        syncData: async (selectedTileId) => {
          const { cells, tiles } = await collectAllGridCells(selectedTileId);
          await kpiEngine.replaceGridCells(cells);
          return { cellCount: cells.length, tiles };
        },
        runSql: (sql) => kpiEngine.runSql(sql),
        askAi: (prompt) => requestAiSql(prompt),
        highlightSql: async (executedSql) => {
          const hlSql = buildHighlightSqlFromQuery(executedSql, 5000);
          const res = await kpiEngine.runSql(hlSql, 5000);
          const cells = res.rows as unknown as HighlightCellPoint[];
          const offsetX = tileManager ? tileManager.floatingOffset.x : 0;
          const offsetZ = tileManager ? tileManager.floatingOffset.z : 0;
          return highlightOverlay.setCells(cells, sceneOriginX, sceneOriginY, {
            x: offsetX,
            z: offsetZ,
          });
        },
        clearHighlight: () => highlightOverlay.clear(),
        generateSummary: async (pinned) => {
          const offsetX = tileManager ? tileManager.floatingOffset.x : 0;
          const offsetZ = tileManager ? tileManager.floatingOffset.z : 0;
          const x = sceneOriginX + controls.target.x + offsetX;
          const y = sceneOriginY - (controls.target.z + offsetZ);
          const baseLabel =
            addressInput.value.trim() || `Zone L93 (${Math.round(x)}, ${Math.round(y)})`;
          const kpiSummary =
            pinned.length > 0
              ? ` | KPIs: ${pinned.map((p) => `${p.title}=${p.valueLabel}`).join('; ')}`
              : '';
          const res = await requestAiReport({
            label: `${baseLabel}${kpiSummary}`.slice(0, 220),
            latDeg: Number(currentLatitudeDeg.toFixed(2)),
            x: Number(x.toFixed(2)),
            y: Number(y.toFixed(2)),
            favorableRoofM2: Math.round(currentFavorableM2),
            favorableRatioPct: Math.round(currentFavorablePct),
            peakKw: Math.round(currentPeakKw),
            annualMwh: Math.round(currentMwhYear),
            canopyPct: Number(currentCanopyPct.toFixed(1)),
            buildingPct: Number(currentBuildingPct.toFixed(1)),
            maxBuildingHeightM: Number(currentMaxBuildH.toFixed(1)),
            sunHour: currentHour,
            sunMonth: currentMonth,
            sunElevationDeg: Math.round(currentSunElevDeg),
          });
          return res.report;
        },
        getLocationLabel: () => addressInput.value.trim() || 'Zone LiDAR locale',
        getSolarContextLabel: () => `${currentHour}h · Mois ${currentMonth}`,
        captureSnapshot: () => {
          try {
            renderer.render(scene, camera);
            return renderer.domElement.toDataURL('image/png');
          } catch {
            return null;
          }
        },
      });
      kpiSqlBtn.addEventListener('click', () => {
        kpiDrawer.toggle();
      });
    }

    const gui = createUI({
      material: pointMaterial,
      minY,
      maxY,
      initialHour: currentHour,
      initialMonth: currentMonth,
      initialColorMode: currentColorMode,
      onSunChange: updateSolar,
      onColorModeChange: updateLegend,
      onCameraPreset: setCameraPreset,
    });
    updateLegend(currentColorMode);

    const savedViewsStore = createSavedViewsStore();

    const applySavedView = async (entry: SavedViewEntry) => {
      currentHour = entry.hour;
      currentMonth = entry.month;
      currentColorMode = entry.colorMode;
      pointMaterial!.uniforms.uColorMode.value = colorModeToUniform(entry.colorMode);
      updateLegend(entry.colorMode);
      addressInput.value = entry.label;

      // Synchronise les contrôleurs lil-gui avec la vue restaurée
      for (const ctrl of gui.controllersRecursive()) {
        if (ctrl.property === 'sunHour') ctrl.setValue(entry.hour);
        else if (ctrl.property === 'sunMonth') ctrl.setValue(entry.month);
        else if (ctrl.property === 'colorMode') ctrl.setValue(entry.colorMode);
      }

      if (tileManager) {
        scene.remove(tileManager.group);
        tileManager.dispose();
        tileManager = null;
      }
      if (singleMesh) {
        scene.remove(singleMesh);
        singleMesh.geometry.dispose();
        singleMesh = null;
      }
      grid.position.set(0, -0.05, 0);
      controls.target.set(0, 6, 0);
      camera.position.set(160, 120, 180);
      controls.update();

      await startCopcStreaming(entry.x, entry.y, false);
    };

    const renderSavedViews = () => {
      const items = savedViewsStore.list();
      if (items.length === 0) {
        savedViewsEl.hidden = true;
        savedViewsEl.replaceChildren();
        return;
      }
      savedViewsEl.hidden = false;
      const nodes = items.map((item) => {
        const row = document.createElement('div');
        row.className = 'saved-view-item';

        const linkBtn = document.createElement('button');
        linkBtn.type = 'button';
        linkBtn.className = 'saved-view-link';
        linkBtn.dataset.id = item.id;
        linkBtn.title = item.label;
        const peakSuffix =
          typeof item.peakKw === 'number' && Number.isFinite(item.peakKw) && item.peakKw > 0
            ? ` · ${item.peakKw.toFixed(0)} kWc`
            : '';
        linkBtn.textContent = `${item.label}${peakSuffix}`;

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'saved-view-del';
        delBtn.dataset.del = item.id;
        delBtn.setAttribute('aria-label', 'Supprimer');
        delBtn.textContent = '×';

        row.append(linkBtn, delBtn);
        return row;
      });
      savedViewsEl.replaceChildren(...nodes);
    };

    renderSavedViews();

    saveViewBtn.addEventListener('click', () => {
      const offsetX = tileManager ? tileManager.floatingOffset.x : 0;
      const offsetZ = tileManager ? tileManager.floatingOffset.z : 0;
      const x = sceneOriginX + controls.target.x + offsetX;
      const y = sceneOriginY - (controls.target.z + offsetZ);
      const label =
        addressInput.value.trim() || `Zone (${Math.round(x)}, ${Math.round(y)})`;

      savedViewsStore.save({
        label,
        x,
        y,
        hour: currentHour,
        month: currentMonth,
        colorMode: currentColorMode,
        peakKw: currentPeakKw > 0 ? currentPeakKw : undefined,
        mwhYear: currentMwhYear > 0 ? currentMwhYear : undefined,
      });
      renderSavedViews();
      saveViewBtn.textContent = 'Sauvegardé !';
      window.setTimeout(() => {
        saveViewBtn.textContent = 'Sauvegarder';
      }, 1500);
    });

    savedViewsEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const delId = target.closest<HTMLElement>('[data-del]')?.dataset.del;
      if (delId) {
        savedViewsStore.remove(delId);
        renderSavedViews();
        return;
      }
      const openId = target.closest<HTMLElement>('[data-id]')?.dataset.id;
      if (openId) {
        const entry = savedViewsStore.list().find((item) => item.id === openId);
        if (entry) {
          savedViewsStore.save(entry); // Remonte en tête
          renderSavedViews();
          void applySavedView(entry);
        }
      }
    });

    shareBtn.addEventListener('click', async () => {
      const offsetX = tileManager ? tileManager.floatingOffset.x : 0;
      const offsetZ = tileManager ? tileManager.floatingOffset.z : 0;
      const x = sceneOriginX + controls.target.x + offsetX;
      const y = sceneOriginY - (controls.target.z + offsetZ);
      const shareUrl = serializeViewStateToUrl(window.location.href, {
        x,
        y,
        hour: currentHour,
        month: currentMonth,
        colorMode: currentColorMode,
        label: addressInput.value.trim(),
      });
      window.history.replaceState(null, '', shareUrl);
      try {
        await navigator.clipboard?.writeText(shareUrl);
        shareBtn.textContent = 'Lien copié !';
      } catch {
        shareBtn.textContent = 'URL mise à jour';
      }
      window.setTimeout(() => {
        shareBtn.textContent = 'Partager le lien';
      }, 1800);
    });

    captureBtn.addEventListener('click', () => {
      renderer.render(scene, camera);
      const dataUrl = renderer.domElement.toDataURL('image/png');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const link = document.createElement('a');
      link.href = dataUrl;
      link.download = `lidar-solar-${stamp}.png`;
      link.click();

      captureBtn.textContent = 'PNG exporté !';
      window.setTimeout(() => {
        captureBtn.textContent = 'Capture PNG';
      }, 1500);
    });

    const captureResizedSnapshot = (): string => {
      renderer.render(scene, camera);
      const srcCanvas = renderer.domElement;
      const maxW = 768;
      const scale = Math.min(1, maxW / Math.max(1, srcCanvas.width));
      const tmp = document.createElement('canvas');
      tmp.width = Math.round(srcCanvas.width * scale);
      tmp.height = Math.round(srcCanvas.height * scale);
      const ctx2d = tmp.getContext('2d');
      ctx2d?.drawImage(srcCanvas, 0, 0, tmp.width, tmp.height);
      return tmp.toDataURL('image/jpeg', 0.82);
    };

    aiReportBtn.addEventListener('click', async () => {
      const offsetX = tileManager ? tileManager.floatingOffset.x : 0;
      const offsetZ = tileManager ? tileManager.floatingOffset.z : 0;
      const x = sceneOriginX + controls.target.x + offsetX;
      const y = sceneOriginY - (controls.target.z + offsetZ);
      const label =
        addressInput.value.trim() || `Zone L93 (${Math.round(x)}, ${Math.round(y)})`;

      const screenshot = captureResizedSnapshot();
      const payload: AiReportPayload = {
        label,
        latDeg: Number(currentLatitudeDeg.toFixed(2)),
        x: Number(x.toFixed(2)),
        y: Number(y.toFixed(2)),
        favorableRoofM2: Math.round(currentFavorableM2),
        favorableRatioPct: Math.round(currentFavorablePct),
        peakKw: Math.round(currentPeakKw),
        annualMwh: Math.round(currentMwhYear),
        canopyPct: Number(currentCanopyPct.toFixed(1)),
        buildingPct: Number(currentBuildingPct.toFixed(1)),
        maxBuildingHeightM: Number(currentMaxBuildH.toFixed(1)),
        sunHour: currentHour,
        sunMonth: currentMonth,
        sunElevationDeg: Math.round(currentSunElevDeg),
        imageBase64: screenshot,
      };

      aiReportBtn.disabled = true;
      aiReportBtn.textContent = 'Analyse IA…';
      try {
        const res = await requestAiReport(payload);
        showReportModal(aiModalEl, payload, res.report, res.model, screenshot);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showReportModal(
          aiModalEl,
          payload,
          `## Indisponible\n\n${msg}`,
          '—',
          screenshot
        );
      } finally {
        aiReportBtn.disabled = false;
        aiReportBtn.textContent = 'Rapport IA';
      }
    });

    aiModalClose.addEventListener('click', () => {
      aiModalEl.hidden = true;
    });
    aiModalEl.addEventListener('click', (e) => {
      if (e.target === aiModalEl) aiModalEl.hidden = true;
    });
    aiModalCopy.addEventListener('click', async () => {
      const text = aiModalCopy.dataset.reportText ?? '';
      if (!text) return;
      await navigator.clipboard?.writeText(text).catch(() => undefined);
      aiModalCopy.textContent = 'Copié !';
      window.setTimeout(() => {
        aiModalCopy.textContent = 'Copier le rapport';
      }, 1500);
    });
    aiModalPrint.addEventListener('click', () => {
      window.print();
    });

    const applyAiSceneCommand = async (rawCmd: AiSceneCommand): Promise<boolean> => {
      const cmd = sanitizeAiCommand(rawCmd, { minY, maxY });
      if (Object.keys(cmd).length === 0) {
        return false;
      }
      const ctrls = gui.controllersRecursive();

      if (cmd.colorMode) {
        currentColorMode = cmd.colorMode;
        pointMaterial!.uniforms.uColorMode.value = colorModeToUniform(cmd.colorMode);
        updateLegend(cmd.colorMode);
        ctrls.find((c) => c.property === 'colorMode')?.setValue(cmd.colorMode);
      }
      if (cmd.sunHour !== undefined) {
        currentHour = cmd.sunHour;
        ctrls.find((c) => c.property === 'sunHour')?.setValue(cmd.sunHour);
      }
      if (cmd.sunMonth !== undefined) {
        currentMonth = cmd.sunMonth;
        ctrls.find((c) => c.property === 'sunMonth')?.setValue(cmd.sunMonth);
      }
      if (cmd.sunHour !== undefined || cmd.sunMonth !== undefined) {
        updateSolar(currentHour, currentMonth);
      }
      if (cmd.minHeight !== undefined) {
        pointMaterial!.uniforms.uMinHeightFilter.value = cmd.minHeight;
        ctrls.find((c) => c.property === 'minHeight')?.setValue(cmd.minHeight);
      }
      if (cmd.maxHeight !== undefined) {
        pointMaterial!.uniforms.uMaxHeightFilter.value = cmd.maxHeight;
        ctrls.find((c) => c.property === 'maxHeight')?.setValue(cmd.maxHeight);
      }
      if (cmd.visibleClasses) {
        const map: Record<string, string> = {
          ground: 'showGround',
          lowVeg: 'showLowVeg',
          medVeg: 'showMedVeg',
          highVeg: 'showHighVeg',
          buildings: 'showBuildings',
          water: 'showWater',
          other: 'showOther',
        };
        for (const [k, val] of Object.entries(cmd.visibleClasses)) {
          if (typeof val !== 'boolean') continue;
          const prop = map[k];
          if (prop) ctrls.find((c) => c.property === prop)?.setValue(val);
        }
      }
      if (cmd.searchAddress) {
        const candidates = await searchFrenchAddress(cmd.searchAddress);
        if (candidates.length > 0) {
          await loadAddressScene(candidates[0]);
        }
      }
      return true;
    };

    aiCmdReset.addEventListener('click', () => {
      aiCmdInput.value = '';
      void applyAiSceneCommand({
        colorMode: 'Classification IGN',
        sunHour: 13,
        sunMonth: 6,
        minHeight: Math.floor(minY),
        maxHeight: Math.ceil(maxY) + 1,
        visibleClasses: {
          ground: true,
          lowVeg: true,
          medVeg: true,
          highVeg: true,
          buildings: true,
          water: true,
          other: true,
        },
      });
      statsEl.textContent = 'Filtres réinitialisés.';
    });

    aiCmdForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const prompt = aiCmdInput.value.trim();
      if (!prompt) return;

      aiCmdSubmit.disabled = true;
      aiCmdSubmit.textContent = '…';
      try {
        const cmd = await requestAiCommand(prompt);
        const applied = await applyAiSceneCommand(cmd);
        statsEl.textContent = applied
          ? `Commande IA appliquée : "${prompt}"`
          : 'Commande hors périmètre (aucune action 3D reconnue).';
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        statsEl.textContent = `Commande IA : ${msg}`;
      } finally {
        aiCmdSubmit.disabled = false;
        aiCmdSubmit.textContent = 'IA';
      }
    });

    // Navigation par adresse (Géocodage IGN + WFS + streaming COPC continu par tuiles 200m)
    const loadAddressScene = async (candidate: AddressCandidate) => {
      if (!pointMaterial) return;
      suggestionsEl.hidden = true;
      addressInput.value = candidate.label;
      addressSubmit.disabled = true;

      try {
        statsEl.textContent = `Recherche de la dalle IGN pour ${candidate.city || candidate.label}…`;
        const tileInfo = await findIgnCopcTile(candidate.x, candidate.y);
        if (!tileInfo) {
          statsEl.textContent = `Aucune dalle LiDAR HD IGN disponible pour "${candidate.label}".`;
          return;
        }

        // Nettoyage de la scène précédente (multi-tuiles local, COPC ou mono-fichier)
        activateCopcFallbackAtOrigin = null;
        if (tileManager) {
          scene.remove(tileManager.group);
          tileManager.dispose();
          tileManager = null;
        }
        if (singleMesh) {
          scene.remove(singleMesh);
          singleMesh.geometry.dispose();
          singleMesh = null;
        }

        fallbackMeta = {
          pointCount: 0,
          minY: 0,
          maxY: 30,
          originX: candidate.x,
          originY: candidate.y,
          originZ: 0,
        };

        grid.position.set(0, -0.05, 0);
        controls.target.set(0, 6, 0);
        camera.position.set(160, 120, 180);
        controls.update();

        await startCopcStreaming(candidate.x, candidate.y, false);
        savedViewsStore.save({
          label: candidate.label,
          x: candidate.x,
          y: candidate.y,
          hour: currentHour,
          month: currentMonth,
          colorMode: currentColorMode,
        });
        renderSavedViews();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        statsEl.textContent = `Erreur COPC : ${msg}`;
        console.error(err);
      } finally {
        addressSubmit.disabled = false;
      }
    };

    let debounceTimer: number | undefined;
    let lastCandidates: AddressCandidate[] = [];

    addressInput.addEventListener('input', () => {
      window.clearTimeout(debounceTimer);
      const q = addressInput.value.trim();
      if (q.length < 3) {
        suggestionsEl.hidden = true;
        lastCandidates = [];
        return;
      }
      debounceTimer = window.setTimeout(async () => {
        try {
          lastCandidates = await searchFrenchAddress(q);
          if (lastCandidates.length === 0) {
            suggestionsEl.hidden = true;
            return;
          }
          const items = lastCandidates.map((c, idx) => {
            const li = document.createElement('li');
            li.dataset.idx = String(idx);
            li.textContent = c.label;
            return li;
          });
          suggestionsEl.replaceChildren(...items);
          suggestionsEl.hidden = false;
        } catch {
          suggestionsEl.hidden = true;
        }
      }, 280);
    });

    suggestionsEl.addEventListener('click', (e) => {
      const li = (e.target as HTMLElement).closest('li');
      if (!li) return;
      const idx = Number(li.dataset.idx);
      const candidate = lastCandidates[idx];
      if (candidate) {
        void loadAddressScene(candidate);
      }
    });

    addressForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const q = addressInput.value.trim();
      if (!q) return;
      try {
        const candidates = lastCandidates.length > 0 ? lastCandidates : await searchFrenchAddress(q);
        if (candidates.length > 0) {
          await loadAddressScene(candidates[0]);
        } else {
          statsEl.textContent = `Adresse introuvable : "${q}"`;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        statsEl.textContent = `Erreur géocodage : ${msg}`;
      }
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
  let lastTargetX = controls.target.x;
  let lastTargetZ = controls.target.z;
  let lastCamMoveAt = 0;
  const TILE_LOAD_SETTLE_MS = 600;

  const animate = () => {
    rafId = requestAnimationFrame(animate);
    if (cameraTransition) {
      camera.position.lerp(cameraTransition.targetPos, 0.14);
      controls.target.lerp(cameraTransition.targetLook, 0.14);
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

    if (
      Math.hypot(controls.target.x - lastTargetX, controls.target.z - lastTargetZ) > 1.0 ||
      cameraTransition !== null
    ) {
      lastTargetX = controls.target.x;
      lastTargetZ = controls.target.z;
      lastCamMoveAt = performance.now();
    }

    const isSettled =
      cameraTransition === null && performance.now() - lastCamMoveAt >= TILE_LOAD_SETTLE_MS;

    if (isSettled && activateCopcFallbackAtOrigin) {
      if (tileManager || Math.hypot(controls.target.x, controls.target.z) > 25) {
        activateCopcFallbackAtOrigin();
      }
    }

    if (tileManager) {
      tileManager.update(
        controls.target,
        camera.position,
        (dx, dz) => {
          grid.position.x -= dx;
          grid.position.z -= dz;
          if (pendingOldStatic) {
            pendingOldStatic.group.position.x -= dx;
            pendingOldStatic.group.position.z -= dz;
          }
          highlightOverlay.shift(dx, dz);
          picker?.shiftMarker(dx, dz);
          if (cameraTransition) {
            cameraTransition.targetPos.x -= dx;
            cameraTransition.targetPos.z -= dz;
            cameraTransition.targetLook.x -= dx;
            cameraTransition.targetLook.z -= dz;
          }
          lastTargetX -= dx;
          lastTargetZ -= dz;
        },
        !isSettled
      );
    }

    if (minimap) {
      const offsetX = tileManager ? tileManager.floatingOffset.x : 0;
      const offsetZ = tileManager ? tileManager.floatingOffset.z : 0;
      const targetLambertX = sceneOriginX + controls.target.x + offsetX;
      const targetLambertY = sceneOriginY - (controls.target.z + offsetZ);
      const footprints: TileFootprint[] = tileManager
        ? [
            ...(pendingOldStatic ? pendingOldStatic.getLoadedTileBounds() : []),
            ...tileManager.getLoadedTileBounds(),
          ]
        : singleMesh
          ? [
              {
                minX: sceneOriginX - 150,
                minY: sceneOriginY - 150,
                maxX: sceneOriginX + 150,
                maxY: sceneOriginY + 150,
              },
            ]
          : [];
      minimap.update(targetLambertX, targetLambertY, footprints);
    }

    renderer.render(scene, camera);
  };
  animate();

  window.addEventListener('beforeunload', () => {
    cancelAnimationFrame(rafId);
    window.removeEventListener('resize', onResize);
    picker?.dispose();
    minimap?.dispose();
    highlightOverlay.clear();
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
