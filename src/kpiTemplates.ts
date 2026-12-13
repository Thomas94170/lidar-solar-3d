export interface KpiTemplate {
  id: string;
  label: string;
  title: string;
  unit: string;
  sql: string;
}

export const KPI_TEMPLATES: KpiTemplate[] = [
  {
    id: 'favorable-roofs',
    label: 'Toits exploitables (> 70%)',
    title: 'Surface de toitures favorables (> 70 %)',
    unit: 'm²',
    sql: `SELECT ROUND(SUM(area_m2), 0) AS surface_m2,
       COUNT(*) AS nb_cellules,
       ROUND(AVG(irradiance) * 100, 1) AS potentiel_pct
FROM grid_cells
WHERE dominant_class = 6
  AND irradiance >= 0.70
  AND height_m >= 6.0`,
  },
  {
    id: 'tree-shade',
    label: 'Impact ombre (< 35%)',
    title: 'Toitures faiblement exposées (< 35 %)',
    unit: 'm²',
    sql: `SELECT tile_label AS secteur,
       tile_id,
       ROUND(SUM(area_m2), 0) AS surface_m2,
       ROUND(AVG(irradiance) * 100, 1) AS potentiel_pct
FROM grid_cells
WHERE dominant_class = 6
  AND irradiance < 0.35
GROUP BY tile_label, tile_id
ORDER BY surface_m2 DESC
LIMIT 10`,
  },
  {
    id: 'height-buckets',
    label: 'Répartition hauteurs bâti',
    title: 'Surface bâtie par tranche de hauteur',
    unit: 'm²',
    sql: `SELECT CASE
         WHEN height_m < 10 THEN '0 - 10 m'
         WHEN height_m < 20 THEN '10 - 20 m'
         ELSE '> 20 m'
       END AS tranche,
       ROUND(SUM(area_m2), 0) AS surface_m2,
       ROUND(AVG(irradiance) * 100, 1) AS potentiel_pct
FROM grid_cells
WHERE dominant_class = 6
GROUP BY tranche
ORDER BY MIN(height_m)`,
  },
];
