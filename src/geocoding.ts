import { buildGeocodingUrl, buildWfsUrl } from './config';
import { lambert93ToWgs84 } from './minimap';

export interface AddressCandidate {
  label: string;
  city: string;
  postcode: string;
  /** Coordonnée X Lambert-93 (EPSG:2154) */
  x: number;
  /** Coordonnée Y Lambert-93 (EPSG:2154) */
  y: number;
}

export interface IgnCopcTileInfo {
  copcUrl: string;
  tileCode: string;
  totalPoints: number;
  editionDate: string;
}

const wfsTileCache = new Map<string, IgnCopcTileInfo | null>();
const wfsBboxCache = new Map<string, IgnCopcTileInfo[]>();

/**
 * Recherche une adresse en France via le service de géocodage Géoplateforme IGN
 * (data.geopf.fr/geocodage) et retourne ses coordonnées Lambert-93.
 */
export async function searchFrenchAddress(
  query: string,
  signal?: AbortSignal
): Promise<AddressCandidate[]> {
  const cleaned = query.replace(/[^\p{L}\p{N}\s,'-]/gu, ' ').trim();
  if (cleaned.length < 3) return [];

  const url = buildGeocodingUrl(cleaned);
  const res = await fetch(url, { signal });
  if (!res.ok) {
    throw new Error(`Erreur géocodage IGN (HTTP ${res.status})`);
  }

  const data = (await res.json()) as {
    features?: Array<{
      properties?: {
        label?: string;
        city?: string;
        postcode?: string;
        x?: number;
        y?: number;
      };
    }>;
  };

  const results: AddressCandidate[] = [];
  for (const feat of data.features ?? []) {
    const p = feat.properties;
    if (!p || typeof p.x !== 'number' || typeof p.y !== 'number' || !p.label) continue;
    results.push({
      label: p.label,
      city: p.city ?? '',
      postcode: p.postcode ?? '',
      x: p.x,
      y: p.y,
    });
  }
  return results;
}

/**
 * Interroge le flux WFS de la Géoplateforme IGN (avec cache par kilomètre carré)
 * pour trouver la dalle .copc.laz couvrant les coordonnées Lambert-93 données.
 */
export async function findIgnCopcTile(
  lambertX: number,
  lambertY: number,
  signal?: AbortSignal
): Promise<IgnCopcTileInfo | null> {
  const kmKey = `${Math.floor(lambertX / 1000)}_${Math.floor(lambertY / 1000)}`;
  if (wfsTileCache.has(kmKey)) {
    return wfsTileCache.get(kmKey) ?? null;
  }

  const pad = 5;
  const bbox = `${lambertX - pad},${lambertY - pad},${lambertX + pad},${lambertY + pad},EPSG:2154`;
  const url = buildWfsUrl(bbox, 1);

  const res = await fetch(url, { signal });
  if (!res.ok) {
    throw new Error(`Erreur WFS IGN (HTTP ${res.status})`);
  }

  const data = (await res.json()) as {
    features?: Array<{
      properties?: {
        url_npl?: string;
        coordonnees_nw?: string;
        nombre_points?: number;
        date_edition?: string;
      };
    }>;
  };

  const props = data.features?.[0]?.properties;
  if (!props?.url_npl) {
    wfsTileCache.set(kmKey, null);
    return null;
  }

  const info: IgnCopcTileInfo = {
    copcUrl: props.url_npl,
    tileCode: props.coordonnees_nw ?? 'IGN',
    totalPoints: props.nombre_points ?? 0,
    editionDate: props.date_edition ?? '',
  };
  wfsTileCache.set(kmKey, info);
  return info;
}

/**
 * Retourne toutes les dalles .copc.laz IGN intersectant une BBOX Lambert-93
 * (gère les zones à cheval sur une frontière de dalle 1 km x 1 km).
 */
export async function findIgnCopcTilesInBBox(
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  signal?: AbortSignal
): Promise<IgnCopcTileInfo[]> {
  // Clé de cache basée sur les cellules 1 km touchées
  const kx0 = Math.floor(minX / 1000);
  const ky0 = Math.floor(minY / 1000);
  const kx1 = Math.floor(maxX / 1000);
  const ky1 = Math.floor(maxY / 1000);
  const cacheKey = `${kx0}_${ky0}_${kx1}_${ky1}`;

  if (wfsBboxCache.has(cacheKey)) {
    return wfsBboxCache.get(cacheKey)!;
  }

  const bbox = `${minX},${minY},${maxX},${maxY},EPSG:2154`;
  const url = buildWfsUrl(bbox, 4);

  const res = await fetch(url, { signal });
  if (!res.ok) {
    throw new Error(`Erreur WFS IGN (HTTP ${res.status})`);
  }

  const data = (await res.json()) as {
    features?: Array<{
      properties?: {
        url_npl?: string;
        coordonnees_nw?: string;
        nombre_points?: number;
        date_edition?: string;
      };
    }>;
  };

  const results: IgnCopcTileInfo[] = [];
  const seen = new Set<string>();
  for (const feat of data.features ?? []) {
    const props = feat.properties;
    if (!props?.url_npl || seen.has(props.url_npl)) continue;
    seen.add(props.url_npl);
    results.push({
      copcUrl: props.url_npl,
      tileCode: props.coordonnees_nw ?? 'IGN',
      totalPoints: props.nombre_points ?? 0,
      editionDate: props.date_edition ?? '',
    });
  }

  wfsBboxCache.set(cacheKey, results);
  return results;
}

const reverseGeocodeCache = new Map<string, string>();

/**
 * Géocode inversement une coordonnée Lambert-93 (EPSG:2154) via l'API IGN
 * pour rattacher un `tile_id` à une adresse / rue lisible (avec cache mémoire).
 */
export async function reverseGeocodeLambert93(
  lambertX: number,
  lambertY: number,
  signal?: AbortSignal
): Promise<string> {
  const cacheKey = `${Math.round(lambertX / 50) * 50}_${Math.round(lambertY / 50) * 50}`;
  const cached = reverseGeocodeCache.get(cacheKey);
  if (cached) return cached;

  const fallback = `L93 (${Math.round(lambertX)}, ${Math.round(lambertY)})`;
  try {
    const { lon, lat } = lambert93ToWgs84(lambertX, lambertY);
    const url = `https://data.geopf.fr/geocodage/reverse?lon=${lon.toFixed(6)}&lat=${lat.toFixed(6)}&limit=1`;
    const res = await fetch(url, { signal });
    if (!res.ok) return fallback;

    const data = (await res.json()) as {
      features?: Array<{
        properties?: {
          label?: string;
          name?: string;
          city?: string;
        };
      }>;
    };
    const props = data.features?.[0]?.properties;
    const label = props?.label || (props?.name && props?.city ? `${props.name}, ${props.city}` : '');
    const finalLabel = label || fallback;
    reverseGeocodeCache.set(cacheKey, finalLabel);
    return finalLabel;
  } catch {
    return fallback;
  }
}
