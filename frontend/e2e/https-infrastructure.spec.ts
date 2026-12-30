import {readFileSync} from 'node:fs';
import {createServer} from 'node:https';
import {expect, test} from '@playwright/test';
import {withHttpsProfile} from './https-profile';

// Keep antiforgery response bodies and cookies out of browser artifacts.
test.use({trace: 'off', screenshot: 'off', video: 'off'});

test.describe('isolated HTTPS @https-infrastructure', () => {

    test('trusted Chromium reaches the API via Vite and observes its anonymous security boundary', async ({baseURL, headless}) => {
        await withHttpsProfile({baseURL, headless}, true, async context => {
            const page = await context.newPage();
            const health = await page.goto('/api/health');
            expect(health?.status()).toBe(200);
            const response = await page.goto('/api/auth/antiforgery');
            expect(response?.status()).toBe(200);
            expect(response?.headers()['cache-control']).toContain('no-store');
            expect(typeof (await response!.json()).requestToken).toBe('string');

            const cookies = await context.cookies();
            const cookie = cookies.find(item => item.name === '__Host-DealerSync.Antiforgery');
            // Assertion values must not contain the cookie or request token.
            expect(cookie ? {secure: cookie.secure, httpOnly: cookie.httpOnly, sameSite: cookie.sameSite,
                path: cookie.path, domain: cookie.domain} : undefined).toEqual({
                secure: true, httpOnly: true, sameSite: 'Lax', path: '/', domain: '127.0.0.1',
            });
            const denied = await page.goto('/api/reconciliation/history');
            expect(denied?.status()).toBe(401);
            const body = await denied!.json();
            expect(body.code).toBe('authentication_required');
            expect(body.correlationId).toBe(denied?.headers()['x-correlation-id']);
        });
    });

    test('a fresh Chromium profile rejects the Vite chain without its test CA', async ({baseURL, headless}) => {
        await withHttpsProfile({baseURL, headless}, false, async context => {
            const page = await context.newPage();
            await expect(page.goto('/api/health')).rejects.toThrow('ERR_CERT_AUTHORITY_INVALID');
        });
    });

    test('Chromium rejects a trusted issuer when the leaf SAN does not match the URL', async ({headless}) => {
        const server = createServer({
            key: readFileSync(process.env.DEALERSYNC_E2E_MISMATCH_KEY!),
            cert: readFileSync(process.env.DEALERSYNC_E2E_MISMATCH_CERT!),
        }, (_request, response) => response.end('unexpected'));
        await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
        try {
            const address = server.address();
            if (!address || typeof address === 'string') throw new Error('Missing loopback TLS listener.');
            await withHttpsProfile({headless}, true, async context => {
                const page = await context.newPage();
                await expect(page.goto(`https://127.0.0.1:${address.port}`)).rejects.toThrow('ERR_CERT_COMMON_NAME_INVALID');
            });
        } finally {
            await new Promise<void>(resolve => server.close(() => resolve()));
        }
    });

    test('Vite rejects the real API certificate when its upstream agent has an unrelated CA', async ({headless}) => {
        const url = process.env.DEALERSYNC_E2E_BAD_PROXY_URL;
        expect(url).toMatch(/^https:\/\/127\.0\.0\.1:\d+$/);
        await withHttpsProfile({baseURL: url, headless}, true, async context => {
            const page = await context.newPage();
            expect((await page.goto('/@vite/client'))?.status()).toBe(200);
            const response = await page.evaluate(async () => {
                const result = await fetch('/api/health');
                return {status: result.status, correlation: result.headers.get('x-correlation-id')};
            });
            expect(response).toEqual({status: 502, correlation: null});
        });
    });
});
