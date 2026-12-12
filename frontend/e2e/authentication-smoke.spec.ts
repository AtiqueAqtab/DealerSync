import {expect, test} from '@playwright/test';
import {withHttpsProfile} from './https-profile';

test.use({trace: 'off', screenshot: 'off', video: 'off'});

test('real login and logout over trusted Chromium HTTPS @https-infrastructure', async ({baseURL, headless}) => {
    const username = process.env.DEALERSYNC_SMOKE_USERNAME;
    const password = process.env.DEALERSYNC_SMOKE_PASSWORD;
    if (!username || !password) throw new Error('Run the isolated HTTPS smoke command.');

    // Keep credentials, tokens, and cookies inside the disposable context. Only booleans
    // and status codes reach assertions. Mask call details on unexpected browser errors.
    let outcome: Record<string, boolean | number> | undefined;
    try {
        await withHttpsProfile({baseURL, headless}, true, async context => {
            const page = await context.newPage();
            await page.goto('/api/health');
            const {signedInToken, ...publicResult} = await page.evaluate(async ({username, password}) => {
                const before = await fetch('/api/auth/antiforgery');
                const anonymousToken = (await before.json()).requestToken;
                const login = await fetch('/api/auth/login', {
                    method: 'POST',
                    headers: {'Content-Type': 'application/json', 'X-CSRF-Token': anonymousToken},
                    body: JSON.stringify({username, password}),
                });
                const status = await fetch('/api/auth/session');
                const details = await status.json();
                const after = await fetch('/api/auth/antiforgery');
                const signedInToken = (await after.json()).requestToken;
                const rejected = await fetch('/api/auth/logout', {
                    method: 'POST', headers: {'X-CSRF-Token': anonymousToken},
                });
                return {
                    before: before.status, login: login.status, status: status.status, after: after.status,
                    correctAccount: details.username === username,
                    rotated: anonymousToken !== signedInToken,
                    rejected: rejected.status,
                    signedInToken,
                };
            }, {username, password});
            outcome = publicResult;
            const session = (await context.cookies()).find(cookie => cookie.name === '__Host-DealerSync.Session');
            outcome.cookieIssued = !!session && session.secure && session.httpOnly &&
                session.sameSite === 'Lax' && session.expires === -1;
            Object.assign(outcome, await page.evaluate(async token => {
                const logout = await fetch('/api/auth/logout', {
                    method: 'POST', headers: {'X-CSRF-Token': token},
                });
                const signedOut = await fetch('/api/auth/session');
                return {logout: logout.status, signedOut: signedOut.status};
            }, signedInToken));
            const cookies = await context.cookies();
            outcome.cookiesCleared = !cookies.some(cookie => cookie.name.startsWith('__Host-DealerSync.'));
            if (session) await context.addCookies([session]);
            outcome.replayed = await page.evaluate(async () => (await fetch('/api/auth/session')).status);
        });
    } catch {
        throw new Error('The isolated Chromium authentication workflow did not complete.');
    }
    expect(outcome).toEqual({
        before: 200, login: 200, status: 200, after: 200, correctAccount: true, rotated: true,
        rejected: 400, logout: 204, signedOut: 401, cookiesCleared: true, cookieIssued: true, replayed: 401,
    });
});
