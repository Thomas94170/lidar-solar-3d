function normalizeBase(proxyBaseUrl?: string): string | null {
  const trimmed = proxyBaseUrl?.trim();
  if (!trimmed) return null;
  return trimmed.replace(/\/+$/, '');
}

export function buildGeocodingUrl(
  cleanedQuery: string,
  proxyBaseUrl: string | undefined = import.meta.env.VITE_IGN_PROXY_URL
): string {
  const base = normalizeBase(proxyBaseUrl);
  const qs = `q=${encodeURIComponent(cleanedQuery)}&limit=5`;
  return base
    ? `${base}/geocodage?${qs}`
    : `https://data.geopf.fr/geocodage/search?${qs}`;
}

export function buildWfsUrl(
  bbox: string,
  count: number,
  proxyBaseUrl: string | undefined = import.meta.env.VITE_IGN_PROXY_URL
): string {
  const base = normalizeBase(proxyBaseUrl);
  const qs =
    '?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature' +
    '&TYPENAMES=IGNF_LIDAR-HD_METADONNEE:metadata' +
    `&OUTPUTFORMAT=application/json&COUNT=${count}` +
    `&BBOX=${bbox}`;
  return base ? `${base}/wfs${qs}` : `https://data.geopf.fr/wfs/ows${qs}`;
}

export function buildCopcUrl(
  rawCopcUrl: string,
  proxyBaseUrl: string | undefined = import.meta.env.VITE_IGN_PROXY_URL
): string {
  const base = normalizeBase(proxyBaseUrl);
  return base ? `${base}/copc?url=${encodeURIComponent(rawCopcUrl)}` : rawCopcUrl;
}

export function buildAiEndpointUrl(
  route: '/ai-report' | '/ai-command' | '/ai-sql',
  proxyBaseUrl: string | undefined = import.meta.env.VITE_IGN_PROXY_URL
): string | null {
  const base = normalizeBase(proxyBaseUrl);
  return base ? `${base}${route}` : null;
}
