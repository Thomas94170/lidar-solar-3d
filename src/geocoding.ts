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

/**
 * Recherche une adresse en France via la Base Adresse Nationale (api-adresse.data.gouv.fr)
 * et retourne ses coordonnées Lambert-93 directement exploitables pour le LiDAR IGN.
 */
export async function searchFrenchAddress(query: string): Promise<AddressCandidate[]> {
  const trimmed = query.trim();
  if (trimmed.length < 3) return [];

  const url = `https://api-adresse.data.gouv.fr/search/?q=${encodeURIComponent(trimmed)}&limit=5`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Erreur géocodage BAN (HTTP ${res.status})`);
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
 * Interroge le flux WFS de la Géoplateforme IGN pour trouver la dalle .copc.laz
 * couvrant les coordonnées Lambert-93 données.
 */
export async function findIgnCopcTile(
  lambertX: number,
  lambertY: number
): Promise<IgnCopcTileInfo | null> {
  const pad = 5;
  const bbox = `${lambertX - pad},${lambertY - pad},${lambertX + pad},${lambertY + pad},EPSG:2154`;
  const url =
    'https://data.geopf.fr/wfs/ows' +
    '?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature' +
    '&TYPENAMES=IGNF_LIDAR-HD_METADONNEE:metadata' +
    '&OUTPUTFORMAT=application/json&COUNT=1' +
    `&BBOX=${bbox}`;

  const res = await fetch(url);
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
  if (!props?.url_npl) return null;

  return {
    copcUrl: props.url_npl,
    tileCode: props.coordonnees_nw ?? 'IGN',
    totalPoints: props.nombre_points ?? 0,
    editionDate: props.date_edition ?? '',
  };
}
