import {expect, type Page} from '@playwright/test';

// Load the actual Vite modules already used by this page. Keep all instrumentation in this isolated context.
export async function mountModules(page: Page) {
    await page.goto('/settings');
    await expect(page.locator('header')).toBeVisible();
    await page.evaluate(() => {
        Object.defineProperty(window,'testModules',{value:async () => {
            const load = (path:string) => import(path);
            const moduleUrl = (name: string) => {
                const url = performance.getEntriesByType('resource').map(r => new URL(r.name))
                    .find(u => u.pathname.endsWith('/'+name+'.js'));
                if (!url) throw new Error('Missing '+name);
                return url.href;
            };
            const {createElement:h, useLayoutEffect} = (await load(moduleUrl('react'))).default;
            const {createRoot} = (await load(moduleUrl('react-dom_client'))).default;
            const {AuthContext} = await load('/src/features/auth/AuthContext.ts');
            const {default:Provider} = await load('/src/features/reconciliation/ReconciliationProvider.tsx');
            const {default:Reconcile} = await load('/src/features/reconciliation/ReconciliationPage.tsx');
            const {useReconciliation} = await load('/src/hooks/useReconciliation.ts');
            const {useVerifiedDownload} = await load('/src/features/reconciliation/useVerifiedDownload.ts');
            const {useReconciliationHistory} = await load('/src/hooks/useReconciliationHistory.ts');
            return {h, useLayoutEffect, createRoot, AuthContext, Provider, Reconcile, useReconciliation,
                useVerifiedDownload, useReconciliationHistory};
        }});
    });
}
