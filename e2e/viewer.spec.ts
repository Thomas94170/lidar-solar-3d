import { expect, test } from '@playwright/test';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test.describe('LiDAR Solar 3D — E2E WebGL', () => {
  test.beforeEach(async ({ page }) => {
    // Évite les erreurs réseau externes sur les tuiles OSM en CI/headless
    await page.route('https://tile.openstreetmap.org/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'image/png',
        body: Buffer.from(TINY_PNG_BASE64, 'base64'),
      })
    );
  });

  test('charge la scène 3D, la mini-carte 2D, les métriques solaires et les contrôles sans erreur', async ({
    page,
  }) => {
    const errors: string[] = [];

    page.on('pageerror', (err) => {
      errors.push(`pageerror: ${err.message}`);
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        errors.push(`console.error: ${msg.text()}`);
      }
    });

    await page.goto('/');

    // Le HUD doit afficher les statistiques et le productible annuel
    const stats = page.locator('#stats');
    await expect(stats).toContainText(/pts|points/, { timeout: 15_000 });
    await expect(stats).toContainText('ha');
    await expect(page.locator('#solar-metrics')).toContainText('MWh/an');

    // Le canvas WebGL et la mini-carte 2D doivent être rendus
    const canvas = page.locator('#app canvas');
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(100);
    expect(box!.height).toBeGreaterThan(100);

    const minimapCanvas = page.locator('#minimap canvas');
    await expect(minimapCanvas).toBeVisible();

    // Bascule vers le mode Potentiel Solaire et vérifie la légende dynamique
    await expect(page.getByText('Contrôles LiDAR')).toBeVisible();
    const colorSelect = page.locator('.lil-gui select').first();
    await colorSelect.selectOption('Potentiel Solaire');
    await expect(page.locator('#legend')).toContainText('Irradiance toiture');

    const buildingsToggle = page.getByLabel('Bâtiments (6)');
    await expect(buildingsToggle).toBeChecked();
    await buildingsToggle.uncheck();
    await expect(buildingsToggle).not.toBeChecked();

    expect(errors).toEqual([]);
  });

  test('affiche les suggestions de recherche d’adresse via géocodage mocké', async ({ page }) => {
    await page.route(/geocodage/, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          type: 'FeatureCollection',
          features: [
            {
              properties: {
                label: '10 Rue de Rivoli 75004 Paris',
                city: 'Paris',
                postcode: '75004',
                x: 653070.41,
                y: 6861908.04,
              },
            },
          ],
        }),
      })
    );

    await page.goto('/');
    await expect(page.locator('#stats')).toContainText(/pts|points/, { timeout: 15_000 });

    const input = page.locator('#address-input');
    await input.click();
    await input.fill('10 rue de Rivoli');

    const suggestion = page.locator('#address-suggestions li').first();
    await expect(suggestion).toContainText('10 Rue de Rivoli 75004 Paris', { timeout: 10_000 });
  });

  test('sauvegarde/supprime une zone et exporte une capture PNG sans erreur', async ({ page }) => {
    test.setTimeout(45_000);
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await page.goto('/');
    await expect(page.locator('#stats')).toContainText(/pts|points/, { timeout: 15_000 });

    // Sauvegarde de la vue courante
    await page.locator('#save-view-btn').click();
    const savedItem = page.locator('#saved-views .saved-view-item').first();
    await expect(savedItem).toBeVisible({ timeout: 10_000 });

    // Capture PNG -> déclenche un téléchargement .png
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#capture-btn').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^lidar-solar-.*\.png$/);

    // Suppression de la vue sauvegardée
    await savedItem.locator('.saved-view-del').click();
    await expect(page.locator('#saved-views')).toBeHidden();

    expect(errors).toEqual([]);
  });

  test('restaure le mode solaire et le label depuis un deep-link URL', async ({ page }) => {
    await page.route('https://data.geopf.fr/wfs/ows**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ type: 'FeatureCollection', features: [] }),
      })
    );

    await page.goto('/?x=653070.41&y=6861908.04&hour=15&month=9&mode=solar&label=TestRivoli');
    await expect(page.locator('#address-input')).toHaveValue('TestRivoli');
    await expect(page.locator('#legend')).toContainText('Irradiance toiture');
  });

  test('affiche la modale Rapport IA (mockée) et permet de copier/fermer', async ({ page }) => {
    await page.route('**/ai-report', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          report: '## Synthèse\n\nPotentiel solaire favorable sur cette zone.',
          model: 'llama-4-scout-17b',
        }),
      })
    );

    await page.goto('/');
    await expect(page.locator('#stats')).toContainText(/pts|points/, { timeout: 15_000 });

    await page.locator('#ai-report-btn').click();
    const modal = page.locator('#ai-modal');
    await expect(modal).toBeVisible();
    await expect(page.locator('#ai-modal-body')).not.toBeEmpty();

    await page.locator('#ai-modal-close').click();
    await expect(modal).toBeHidden();
  });

  test('soumet une commande IA en langage naturel sans erreur console', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await page.goto('/');
    await expect(page.locator('#stats')).toContainText(/pts|points/, { timeout: 15_000 });

    await page.locator('#ai-cmd-input').fill('Bâtiments > 15m en mode solaire');
    await page.locator('#ai-cmd-submit').click();
    await expect(page.locator('#stats')).toContainText('Commande IA', { timeout: 5_000 });

    await page.locator('#ai-cmd-reset').click();
    await expect(page.locator('#ai-cmd-input')).toHaveValue('');
    await expect(page.locator('#stats')).toContainText('Filtres réinitialisés');

    expect(errors).toEqual([]);
  });
});
