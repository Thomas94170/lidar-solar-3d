export interface TileFootprint {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface MinimapController {
  update: (targetLambertX: number, targetLambertY: number, footprints: TileFootprint[]) => void;
  dispose: () => void;
}

// Constantes officielles IGN RGF93 / Lambert-93 (EPSG:2154)
const GRS80_E = 0.0818191910428158;
const L93_N = 0.725607765053267;
const L93_C = 11754255.426096;
const L93_XS = 700000.0;
const L93_YS = 12655612.049876;
const L93_LON0_RAD = (3 * Math.PI) / 180;

/**
 * Convertit des coordonnées Lambert-93 (EPSG:2154) en WGS84 (lon, lat en degrés).
 */
export function lambert93ToWgs84(x: number, y: number): { lon: number; lat: number } {
  const dx = x - L93_XS;
  const dy = L93_YS - y;
  const r = Math.hypot(dx, dy);
  const gamma = Math.atan2(dx, dy);

  const lonRad = L93_LON0_RAD + gamma / L93_N;
  const latIso = -Math.log(Math.abs(r / L93_C)) / L93_N;

  // Résolution itérative de la latitude géodésique depuis la latitude isométrique
  let latRad = 2 * Math.atan(Math.exp(latIso)) - Math.PI / 2;
  for (let i = 0; i < 6; i++) {
    const eSin = GRS80_E * Math.sin(latRad);
    latRad =
      2 *
        Math.atan(
          Math.exp(latIso) * Math.pow((1 + eSin) / (1 - eSin), GRS80_E / 2)
        ) -
      Math.PI / 2;
  }

  return {
    lon: (lonRad * 180) / Math.PI,
    lat: (latRad * 180) / Math.PI,
  };
}

/**
 * Convertit des coordonnées WGS84 en coordonnées fractionnaires de tuiles Slippy Map (OSM).
 */
export function wgs84ToSlippyCoords(
  lon: number,
  lat: number,
  zoom: number
): { tx: number; ty: number } {
  const scale = 1 << zoom;
  const latRad = (lat * Math.PI) / 180;
  const tx = ((lon + 180) / 360) * scale;
  const ty =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * scale;
  return { tx, ty };
}

const MINIMAP_ZOOM = 15;
const TILE_PX = 256;
const DISPLAY_SIZE = 188;

export function createMinimap(
  container: HTMLElement,
  onClickLambert?: (lambertX: number, lambertY: number) => void
): MinimapController {
  const canvas = document.createElement('canvas');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = DISPLAY_SIZE * dpr;
  canvas.height = DISPLAY_SIZE * dpr;
  canvas.style.width = `${DISPLAY_SIZE}px`;
  canvas.style.height = `${DISPLAY_SIZE}px`;
  canvas.title = 'Cliquer pour déplacer la caméra';
  container.appendChild(canvas);

  const ctx = canvas.getContext('2d');
  const tileCache = new Map<string, HTMLImageElement | 'error'>();

  let lastX = NaN;
  let lastY = NaN;
  let lastFootprintsKey = '';
  let currentCenterX = 0;
  let currentCenterY = 0;
  let currentFootprints: TileFootprint[] = [];
  let currentTx = 0;
  let currentTy = 0;
  let currentMetersPerPx = 1;
  let disposed = false;

  const draw = (
    targetX: number,
    targetY: number,
    footprints: TileFootprint[]
  ) => {
    if (!ctx || disposed) return;

    currentCenterX = targetX;
    currentCenterY = targetY;
    currentFootprints = footprints;
    const { lon, lat } = lambert93ToWgs84(targetX, targetY);
    const { tx, ty } = wgs84ToSlippyCoords(lon, lat, MINIMAP_ZOOM);
    currentTx = tx;
    currentTy = ty;

    // Échelle Web Mercator au zoom donné (mètres par pixel)
    currentMetersPerPx =
      (156543.03392 * Math.cos((lat * Math.PI) / 180)) / (1 << MINIMAP_ZOOM);

    ctx.save();
    ctx.scale(dpr, dpr);

    // Fond sombre par défaut (visible si tuiles OSM en cours de chargement / hors-ligne)
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, DISPLAY_SIZE, DISPLAY_SIZE);

    const centerTileX = Math.floor(tx);
    const centerTileY = Math.floor(ty);
    const fracX = (tx - centerTileX) * TILE_PX;
    const fracY = (ty - centerTileY) * TILE_PX;
    const half = DISPLAY_SIZE / 2;

    // Dessin des tuiles OSM environnantes (3x3)
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const ix = centerTileX + dx;
        const iy = centerTileY + dy;
        const key = `${MINIMAP_ZOOM}/${ix}/${iy}`;
        const drawX = half - fracX + dx * TILE_PX;
        const drawY = half - fracY + dy * TILE_PX;

        const cached = tileCache.get(key);
        if (cached && cached !== 'error' && cached.complete && cached.naturalWidth > 0) {
          ctx.drawImage(cached, drawX, drawY, TILE_PX, TILE_PX);
        } else if (!cached) {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.onload = () => {
            if (!disposed) draw(currentCenterX, currentCenterY, currentFootprints);
          };
          img.onerror = () => {
            tileCache.set(key, 'error');
          };
          img.src = `https://tile.openstreetmap.org/${key}.png`;
          tileCache.set(key, img);
        }
      }
    }

    // Voile léger pour faire ressortir les tuiles LiDAR
    ctx.fillStyle = 'rgba(15, 23, 42, 0.35)';
    ctx.fillRect(0, 0, DISPLAY_SIZE, DISPLAY_SIZE);

    // Emprise des tuiles LiDAR actives
    ctx.fillStyle = 'rgba(56, 189, 248, 0.22)';
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
    ctx.lineWidth = 1;

    for (const fp of footprints) {
      const px0 = half + (fp.minX - targetX) / currentMetersPerPx;
      const py0 = half - (fp.maxY - targetY) / currentMetersPerPx;
      const w = (fp.maxX - fp.minX) / currentMetersPerPx;
      const h = (fp.maxY - fp.minY) / currentMetersPerPx;
      ctx.fillRect(px0, py0, w, h);
      ctx.strokeRect(px0, py0, w, h);
    }

    // Réticule central (cible caméra)
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(half, half, 4, 0, Math.PI * 2);
    ctx.moveTo(half - 9, half);
    ctx.lineTo(half - 5, half);
    ctx.moveTo(half + 5, half);
    ctx.lineTo(half + 9, half);
    ctx.moveTo(half, half - 9);
    ctx.lineTo(half, half - 5);
    ctx.moveTo(half, half + 5);
    ctx.lineTo(half, half + 9);
    ctx.stroke();

    // Badge Nord
    ctx.fillStyle = 'rgba(15, 23, 42, 0.8)';
    ctx.fillRect(6, 6, 18, 16);
    ctx.fillStyle = '#e2e8f0';
    ctx.font = 'bold 10px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', 15, 14);

    ctx.restore();
  };

  const onClick = (e: MouseEvent) => {
    if (!onClickLambert || !Number.isFinite(currentCenterX)) return;
    const rect = canvas.getBoundingClientRect();
    const dxPx = e.clientX - rect.left - DISPLAY_SIZE / 2;
    const dyPx = e.clientY - rect.top - DISPLAY_SIZE / 2;
    const targetX = currentCenterX + dxPx * currentMetersPerPx;
    const targetY = currentCenterY - dyPx * currentMetersPerPx;
    void currentTx;
    void currentTy;
    onClickLambert(targetX, targetY);
  };

  canvas.addEventListener('click', onClick);

  return {
    update: (targetLambertX: number, targetLambertY: number, footprints: TileFootprint[]) => {
      const fpKey = footprints
        .map((f) => `${Math.round(f.minX)},${Math.round(f.minY)}`)
        .join('|');
      if (
        Math.abs(targetLambertX - lastX) < 1.5 &&
        Math.abs(targetLambertY - lastY) < 1.5 &&
        fpKey === lastFootprintsKey
      ) {
        return;
      }
      lastX = targetLambertX;
      lastY = targetLambertY;
      lastFootprintsKey = fpKey;
      draw(targetLambertX, targetLambertY, footprints);
    },
    dispose: () => {
      disposed = true;
      canvas.removeEventListener('click', onClick);
      tileCache.clear();
      canvas.remove();
    },
  };
}
