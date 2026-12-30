import {X509Certificate} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from '@playwright/test';
import type {BrowserContext, BrowserContextOptions} from '@playwright/test';

export async function withHttpsProfile(
    options: BrowserContextOptions & {headless?: boolean},
    trustTestCa: boolean,
    runWithContext: (context: BrowserContext) => Promise<void>,
) {
    const parent = process.env.DEALERSYNC_E2E_TEMP;
    const caPath = process.env.DEALERSYNC_E2E_CA;
    if (!parent || !caPath) throw new Error('Start the isolated HTTPS runner to use a Chromium test profile.');
    const profile = await mkdtemp(join(parent, 'chromium-'));
    try {
        if (trustTestCa) {
            const certificate = new X509Certificate(await readFile(caPath));
            const preferences = join(profile, 'Default');
            await mkdir(preferences);
            // Chromium reads these trust anchors for this profile only. Normal TLS validation still applies.
            await writeFile(join(preferences, 'Preferences'), JSON.stringify({
                certificates: {ca_certificates: [certificate.raw.toString('base64')]},
            }));
        }
        const context = await chromium.launchPersistentContext(profile, {
            ...options,
            channel: 'chromium',
            ignoreHTTPSErrors: false,
        });
        try {
            await runWithContext(context);
        } finally {
            await context.close();
        }
    } finally {
        await rm(profile, {recursive: true, force: true});
    }
}
