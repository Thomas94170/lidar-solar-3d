# Proxy-Cache IGN (Cloudflare Worker)

Ce Worker optionnel protège l'application contre les limites de débit (`HTTP 429`) de `data.geopf.fr` en production en mettant en cache :
- Les requêtes de géocodage (`/geocodage`, 1h)
- Les métadonnées WFS (`/wfs`, 24h)
- Les requêtes HTTP `Range` sur les fichiers `.copc.laz` (`/copc?url=...`, 7 jours)

## Déploiement

```bash
npx wrangler deploy proxy/ign-cache-worker.ts --name lidar-solar-ign-proxy
npx wrangler secret put GROQ_API_KEY --name lidar-solar-ign-proxy
```

Pour tester en local avec `wrangler dev`, crée un fichier `proxy/.dev.vars` (ignoré par Git) contenant :
```
GROQ_API_KEY=gsk_...
```

## Activation côté frontend

Définir la variable d'environnement Vite au moment du build :

```bash
VITE_IGN_PROXY_URL=https://lidar-solar-ign-proxy.<ton-compte>.workers.dev npm run build
```

Si `VITE_IGN_PROXY_URL` n'est pas définie, l'application interroge directement `https://data.geopf.fr` comme en développement local.
