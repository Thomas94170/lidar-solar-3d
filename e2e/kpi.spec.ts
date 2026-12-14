import { expect, test } from '@playwright/test';

test.describe('Module KPI SQL — E2E WebGL + DuckDB-Wasm', () => {
  test('exécute un template 1-clic, édite le SQL, surligne en 3D et épingle au rapport PDF', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const errors: string[] = [];

    await page.route('https://data.geopf.fr/geocodage/reverse**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          features: [{ properties: { label: '12 Rue des Arts, Le Perreux-sur-Marne' } }],
        }),
      })
    );

    page.on('pageerror', (err) => {
      errors.push(`pageerror: ${err.message}`);
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        errors.push(`console.error: ${msg.text()}`);
      }
    });

    await page.goto('/');
    await expect(page.locator('#stats')).toContainText(/pts|points/, { timeout: 15_000 });

    // 1. Ouvre le drawer KPI SQL (chargement lazy DuckDB-Wasm)
    await page.getByRole('button', { name: 'KPI SQL' }).click();
    const drawer = page.locator('#kpi-drawer');
    await expect(drawer).toBeVisible();

    // Attend l'exécution du premier template
    await expect(drawer).toContainText('cellules grid_cells', { timeout: 20_000 });
    await expect(drawer.locator('.kpi-value')).toBeVisible({ timeout: 20_000 });

    // 2. Ouvre l'éditeur SQL, modifie et ré-exécute
    await drawer.getByRole('button', { name: 'Voir / Éditer le SQL' }).click();
    const sqlEditor = drawer.getByLabel('Éditeur SQL');
    await sqlEditor.fill(
      'SELECT COUNT(*) AS nb_toits FROM grid_cells WHERE dominant_class = 6'
    );
    await drawer.getByRole('button', { name: 'Ré-exécuter SQL' }).click();
    await expect(drawer.locator('.kpi-table')).toContainText('nb_toits', { timeout: 10_000 });

    // 3. Surbrillance 3D puis nettoyage
    await drawer.getByRole('button', { name: 'Surligner en 3D' }).click();
    await expect(drawer.getByRole('button', { name: /Effacer 3D/ })).toBeVisible({
      timeout: 10_000,
    });
    await drawer.getByRole('button', { name: /Effacer 3D/ }).click();
    await expect(drawer.getByRole('button', { name: 'Surligner en 3D' })).toBeVisible();

    // 4. Épinglage dans l'aperçu PDF + vérification du tableau et des observations pré-remplies
    await drawer.getByRole('button', { name: 'Épingler au rapport' }).click();
    await expect(drawer).toContainText('Scénarios & KPIs épinglés (1)');
    await expect(drawer.locator('.kpi-pdf-table')).toBeVisible();
    await expect(drawer.locator('.kpi-pdf-notes')).not.toHaveValue('');

    expect(errors).toEqual([]);
  });
});
