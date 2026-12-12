import type {Page} from '@playwright/test';
import {test, expect, createSupplierMapping, uploadInventory} from './support';

const sensitive = 'SYNTHETIC-SECRET-MARKER';
const reference = '0123456789abcdef0123456789abcdef';
const otherReference = 'fedcba9876543210fedcba9876543210';
const unavailable = 'DealerSync is unavailable. Check that the API and local database are running, then try again.';
const mappingsUrl = '**/api/sku-mappings';
const reconcileUrl = '**/api/reconciliation?detailed=true';

async function navigate(page: Page, name: string) {
    await page.getByRole('navigation', {name: 'Main navigation'}).getByRole('link', {name, exact: true}).click();
}

async function safeAlert(page: Page, message: string) {
    await expect(page.getByRole('alert')).toHaveText(message);
    await expect(page.locator('body')).not.toContainText(sensitive);
}

test('mapping list server failure recovers through Refresh', async ({page, inventoryApi: request, inventory}) => {
    await createSupplierMapping(request, inventory.supplierA, inventory.shopifySku, false);
    await page.route(mappingsUrl, (route) => route.fulfill({status: 503, contentType: 'application/json',
        headers: {'X-Correlation-ID': reference},
        body: JSON.stringify({error: `Password=${sensitive}; System.Exception`, code: 'database_unavailable', correlationId: reference})}));
    await page.goto('/mappings');
    await safeAlert(page, unavailable);
    const referenceField = page.getByRole('textbox', {name: 'Error reference', exact: true});
    await expect(referenceField).toHaveValue(reference);
    await expect(referenceField).toHaveAttribute('readonly', '');
    await referenceField.focus();
    expect(await referenceField.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd]))
        .toEqual([0, reference.length]);
    await page.unroute(mappingsUrl);
    const refreshed = page.waitForResponse(mappingsUrl);
    await page.getByRole('button', {name: 'Refresh', exact: true}).click();
    expect((await refreshed).status()).toBe(200);
    await expect(page.getByRole('row').filter({hasText: inventory.supplierA})).toContainText('Unverified');
    await expect(referenceField).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
});

test('mapping creation network failure retains inputs and permits one manual retry', async ({page, inventoryApi: request, inventory}) => {
    let attempts = 0;
    await page.route(mappingsUrl, (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        attempts++;
        return attempts === 1 ? route.abort('failed') : route.fallback();
    });
    await page.goto('/mappings');
    const part = page.getByLabel('Lightspeed Part Number', {exact: true});
    const sku = page.getByLabel('Shopify SKU', {exact: true});
    const create = page.getByRole('button', {name: 'Create Mapping', exact: true});
    await part.fill(inventory.supplierA); await sku.fill(inventory.shopifySku);
    await create.click();
    await safeAlert(page, 'Could not reach the API. Check that DealerSync is running and try again.');
    await expect(part).toHaveValue(inventory.supplierA);
    await expect(sku).toHaveValue(inventory.shopifySku);
    await expect(create).toBeEnabled();
    expect(attempts).toBe(1);
    const before = await request.get('/api/sku-mappings');
    expect((await before.json() as {lightspeedPartNumber: string}[])
        .some((mapping) => mapping.lightspeedPartNumber === inventory.supplierA)).toBe(false);
    const saved = page.waitForResponse((response) => response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/sku-mappings');
    await create.click();
    const response = await saved;
    expect(response.status()).toBe(201);
    const mapping = await response.json();
    const persisted = await request.get(`/api/sku-mappings/${mapping.id}`);
    expect(await persisted.json()).toMatchObject({lightspeedPartNumber: inventory.supplierA, isVerified: false});
    await expect(page.getByRole('status').filter({hasText: 'Mapping created successfully.'})).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(attempts).toBe(2);
});

test('mapping verification server failure permits a successful manual verification', async ({page, inventoryApi: request, inventory}) => {
    await createSupplierMapping(request, inventory.supplierA, inventory.shopifySku, false);
    let attempts = 0;
    await page.route('**/api/sku-mappings/*/verify', (route) => {
        attempts++;
        return attempts === 1 ? route.fulfill({status: 503, contentType: 'application/json',
            body: JSON.stringify({error: `Connection string Password=${sensitive}`})}) : route.fallback();
    });
    await page.goto('/mappings');
    const row = page.getByRole('row').filter({hasText: inventory.supplierA});
    const verify = row.getByRole('button', {name: `Verify mapping from ${inventory.supplierA} to ${inventory.shopifySku}`, exact: true});
    await verify.click();
    await safeAlert(page, unavailable);
    await expect(row).toContainText('Unverified');
    await expect(verify).toBeEnabled();
    expect(attempts).toBe(1);
    const verified = page.waitForResponse('**/api/sku-mappings/*/verify');
    await verify.click();
    const response = await verified;
    expect(response.status()).toBe(200);
    const mapping = await response.json();
    const persisted = await request.get(`/api/sku-mappings/${mapping.id}`);
    expect(await persisted.json()).toMatchObject({isVerified: true});
    await expect(row.getByRole('button')).toHaveCount(0);
    await expect(page.getByRole('status').filter({hasText: `Verified ${inventory.supplierA}`})).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(attempts).toBe(2);
});

for (const [status, message] of [
    [401, 'Authentication is required to complete this request.'],
    [403, 'You do not have permission to complete this request.'],
] as const) {
    test(`HTTP ${status} is safe and does not introduce a login redirect`, async ({page}) => {
        await page.route(mappingsUrl, (route) => route.fulfill({status, contentType: 'application/json',
            headers: {'X-Correlation-ID': reference},
            body: JSON.stringify({error: sensitive, correlationId: status === 401 ? otherReference : sensitive})}));
        await page.goto('/mappings');
        await safeAlert(page, message);
        await expect(page.getByRole('textbox', {name: 'Error reference', exact: true})).toHaveCount(0);
        await expect(page).toHaveURL(/\/mappings$/);
        await page.unroute(mappingsUrl);
        const refreshed = page.waitForResponse(mappingsUrl);
        await page.getByRole('button', {name: 'Refresh', exact: true}).click();
        expect((await refreshed).status()).toBe(200);
        await expect(page.getByRole('alert')).toHaveCount(0);
    });
}

for (const [name, status, contentType, body, message] of [
    ['HTML error', 400, 'text/html', `<pre>${sensitive}</pre>`, 'The request could not be accepted. Check the input and try again.'],
    ['malformed success JSON', 200, 'application/json', `{"error":"${sensitive}`, 'DealerSync returned an invalid response. Try again; if the problem continues, contact the application maintainer.'],
] as const) {
    test(`${name} clears approved downloads and recovers with the selected files`, async ({page, inventoryApi: request, inventory}) => {
        await createSupplierMapping(request, inventory.supplierA, inventory.shopifySku, true);
        await uploadInventory(page, inventory, 'lightspeed-suppliers.csv');
        const approved = page.getByRole('button', {name: 'Download Approved Shopify CSV', exact: true});
        await expect(approved).toBeEnabled();
        await page.route(reconcileUrl, (route) => route.fulfill({status, contentType, body,
            headers: status === 200 ? {'X-Correlation-ID': reference} : {}}));
        await page.getByRole('button', {name: 'Run Reconciliation', exact: true}).click();
        await safeAlert(page, message);
        if (status === 200) await expect(page.getByRole('textbox', {name: 'Error reference', exact: true})).toHaveValue(reference);
        else await expect(page.getByRole('textbox', {name: 'Error reference', exact: true})).toHaveCount(0);
        await expect(approved).toHaveCount(0);
        await expect(page.getByRole('heading', {name: 'Reconciliation Results', exact: true})).toHaveCount(0);
        await expect(page.getByText('lightspeed-suppliers.csv', {exact: true})).toBeVisible();
        await expect(page.getByText('shopify-suppliers.csv', {exact: true})).toBeVisible();
        await page.unroute(reconcileUrl);
        const fresh = page.waitForResponse(reconcileUrl);
        await page.getByRole('button', {name: 'Run Reconciliation', exact: true}).click();
        const response = await fresh;
        expect(response.status()).toBe(200);
        expect((await response.json()).matches[0].proposedQuantity).toBe(3);
        await expect(approved).toBeEnabled();
        await expect(page.getByRole('textbox', {name: 'Error reference', exact: true})).toHaveCount(0);
        await expect(page.getByRole('alert')).toHaveCount(0);
    });
}

test('dashboard history server failure recovers through sidebar re-entry', async ({page, inventoryApi: request, inventory}) => {
    await createSupplierMapping(request, inventory.supplierA, inventory.shopifySku, true);
    await uploadInventory(page, inventory, 'lightspeed-suppliers.csv');
    const historyUrl = '**/api/reconciliation/history';
    await page.route(historyUrl, (route) => route.fulfill({status: 503, contentType: 'application/json',
        body: JSON.stringify({error: `System.Exception ${sensitive}`})}));
    await navigate(page, 'Dashboard');
    await safeAlert(page, unavailable);
    await navigate(page, 'SKU Mappings');
    await page.unroute(historyUrl);
    const history = page.waitForResponse(historyUrl);
    await navigate(page, 'Dashboard');
    const response = await history;
    expect(response.status()).toBe(200);
    expect((await response.json()).length).toBeGreaterThan(0);
    await expect(page.getByRole('heading', {name: 'Recent Reconciliations', exact: true})).toBeVisible();
    await expect(page.getByText('Loading reconciliation history...', {exact: true})).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(sensitive);
});
