import {test, expect} from './support';
import type {Page} from '@playwright/test';

test.use({authenticate: false});

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    return {resolve, promise};
}

async function submit(page: Page) {
    const username = process.env.DEALERSYNC_E2E_USERNAME;
    const password = process.env.DEALERSYNC_E2E_PASSWORD;
    if (!username || !password) throw new Error("Use the disposable HTTPS runner.");
    try {
        await page.getByLabel('Username', {exact:true}).fill(username);
        await page.getByLabel('Password', {exact:true}).fill(password);
        await page.getByRole('button', {name:'Sign in', exact:true}).click();
    } catch {
        throw new Error("Synthetic sign-in controls were unavailable.");
    }
}

test('real credentials return to a protected deep link and logout clears Back navigation', async ({page}) => {
    const writes: boolean[] = [];
    page.on('request', request => {
        if (/\/api\/auth\/(login|logout)$/.test(request.url())) {
            writes.push(Boolean(request.headers()['x-csrf-token']));
        }
    });
    await page.goto('/mappings');
    await expect(page).toHaveURL(/\/login$/);
    await submit(page);
    await expect(page.getByRole('heading', {name:'SKU Mappings', exact:true})).toBeVisible();
    await expect(page).toHaveURL(/\/mappings$/);
    await expect(page.locator('header h1')).toBeFocused();
    await page.getByRole('link', {name:'Reconciliation', exact:true}).click();
    await page.getByRole('button', {name:/^Account:/}).click();
    await page.getByRole('button', {name:'Sign out', exact:true}).click();
    await expect(page.getByLabel('Username', {exact:true})).toBeVisible();
    await page.goBack();
    await expect(page.getByLabel('Username', {exact:true})).toBeVisible();
    await expect(page.getByRole('navigation')).toHaveCount(0);
    expect(writes).toEqual([true,true]);
});

test('initial verification gates protected DOM and business reads', async ({page}) => {
    const gate = deferred();
    const calls: string[] = [];
    page.on('request', r => {
        if (/^\/api\/(sku-mappings|reconciliation)/.test(new URL(r.url()).pathname)) calls.push(r.method());
    });
    const token = deferred();
    await page.route('**/api/auth/session', async route => {
        await gate.promise;
        await route.fulfill({json:{username:'synthetic',idleExpiresAt:'2030-03-01T11:00:00Z',
            absoluteExpiresAt:'2030-03-01T12:00:00Z'}});
    });
    const asked = deferred();
    await page.route('**/api/auth/antiforgery', async route => {
        asked.resolve();
        await token.promise;
        await route.fulfill({json:{requestToken:'synthetic_only'}});
    });
    await page.route('**/api/sku-mappings', route => route.fulfill({json:[]}));
    await page.goto('/mappings');
    await expect(page.getByRole('heading', {name:'Checking your session'})).toBeAttached();
    await expect(page.locator('form,nav,header')).toHaveCount(0);
    expect(calls).toEqual([]);
    gate.resolve();
    await asked.promise;
    await expect(page.locator('form,nav,header')).toHaveCount(0);
    expect(calls).toEqual([]);
    token.resolve();
    await expect(page.getByRole('heading', {name:'SKU Mappings', exact:true})).toBeVisible();
    await expect.poll(() => calls.length).toBe(1);
});

test('invalid password clears immediately, leaves username and rejects repeated submission', async ({page}) => {
    const gate = deferred();
    let writes = 0;
    await page.route('**/api/auth/login', async route => {
        writes++;
        await gate.promise;
        await route.fulfill({status:401, json:{code:'invalid_credentials',error:'synthetic-private'}});
    });
    await page.goto('/');
    const password = page.getByLabel('Password', {exact:true});
    await page.getByLabel('Username', {exact:true}).fill('sample');
    await password.fill('synthetic');
    await page.getByRole('button',{name:'Show password'}).click();
    await expect(password).toHaveAttribute('type','text');
    await page.locator('form').evaluate(form => {
        (form as HTMLFormElement).requestSubmit();
        (form as HTMLFormElement).requestSubmit();
    });
    await expect(password).toHaveValue('');
    await expect.poll(() => writes).toBe(1);
    gate.resolve();
    await expect(password).toBeFocused();
    await expect(page.getByLabel('Username',{exact:true})).toHaveValue('sample');
    await expect(page.getByRole('alert')).toContainText('incorrect');
    await expect(page.locator('body')).not.toContainText('synthetic-private');
    expect(writes).toBe(1);
});

for (const retry of ['1', '2', '60', '999', 'bad', undefined]) {
    test(`validated cooldown and manual retry only for Retry-After ${retry ?? 'absent'}`,async ({page}) => {
        await page.clock.install();
        let attempts = 0;
        await page.route('**/api/auth/login', async route => {
            attempts++;
            await route.fulfill({status:429,headers:retry ? {'Retry-After':retry} : {},
                json:{code:'login_rate_limited',error:'synthetic'}});
        });
        await page.goto('/');
        const password = page.getByLabel('Password',{exact:true});
        const button = page.getByRole('button',{name:'Sign in',exact:true});
        await page.getByLabel('Username',{exact:true}).fill('sample');
        await password.fill('sample');
        await button.click();
        await expect(page.getByRole('alert')).toContainText('Too many');
        if (retry === '1' || retry === '2' || retry === '60') {
            await expect(button).toBeDisabled();
            await password.fill('sample');
            await password.press('Enter');
            await page.clock.fastForward(Number(retry) * 1000 + 500);
        } else await expect(page.getByText(/Wait a moment/)).toBeVisible();
        await expect(button).toBeEnabled();
        expect(attempts).toBe(1);
    });
}

test('unknown URLs and external return state fall back to the dashboard', async ({page}) => {
    await page.goto('/unknown?from=//external.invalid');
    await expect(page.getByRole('heading',{name:'Sign in'})).toBeVisible();
    await page.evaluate(() => history.replaceState({...history.state,usr:{from:'//external.invalid'}},'', '/login'));
    await page.reload();
    await submit(page);
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('button',{name:/^Account:/})).toBeVisible();
    await page.getByRole('button',{name:/^Account:/}).click();
    await page.getByRole('button',{name:'Sign out',exact:true}).click();
    await expect(page.getByLabel('Username',{exact:true})).toBeVisible();
});

test('verification failure remains public through retry and unknown logout has no retry write',async ({page}) => {
    let offline = true;
    await page.route('**/api/auth/session',route => offline ? route.abort() : route.fallback());
    await page.goto('/inventory');
    await expect(page.getByText('Session could not be verified')).toBeVisible();
    offline = false;
    await page.getByRole('button',{name:'Try again'}).click();
    await submit(page);
    await page.getByRole('button',{name:/^Account:/}).click();
    let writes = 0;
    await page.route('**/api/auth/logout', route => {
        offline = true;
        writes++;
        return route.abort();
    });
    await page.getByRole('button',{name:'Sign out',exact:true}).click();
    await expect(page.getByText('A session may still be active.')).toBeVisible();
    await expect(page.getByRole('button',{name:/Sign out/})).toHaveCount(0);
    await expect(page.locator('nav')).toHaveCount(0);
    offline = false;
    await page.getByRole('button',{name:'Check session status'}).click();
    await expect(page.getByRole('button',{name:/Sign out of/})).toBeVisible();
    expect(writes).toBe(1);
    await page.unroute('**/api/auth/logout');
    await page.getByRole('button',{name:/Sign out of/}).click();
    await expect(page.getByLabel('Username',{exact:true})).toBeVisible();
});

test('a lost real login acknowledgement needs explicit account confirmation', async ({page}) => {
    let posts = 0;
    await page.route('**/api/auth/login',async route => {
        posts++;
        const ack = await route.fetch({maxRedirects:0});
        expect(ack.status()).toBe(200);
        await route.fulfill({response:ack,body:'{',contentType:'application/json'});
    });
    await page.goto('/inventory');
    await submit(page);
    await expect(page.getByRole('heading',{name:'Confirm the active account'})).toBeFocused();
    await expect(page.locator('nav')).toHaveCount(0);
    await page.keyboard.press('Enter');
    await page.getByRole('button',{name:/^Continue as/}).click();
    await page.getByRole('button',{name:/^Account:/}).click();
    await page.getByRole('button',{name:'Sign out',exact:true}).click();
    await expect(page.getByLabel('Username',{exact:true})).toBeVisible();
    expect(posts).toBe(1);
});

test('HTTP bootstrap is public and issues zero API calls', async ({page}) => {
    const calls: string[] = [];
    // Serve the production build in memory. Only this one loopback origin is intercepted.
    const {build} = await import('vite');
    const output = await build({configFile:false,logLevel:'silent',root:process.cwd(),
        plugins:[(await import('@vitejs/plugin-react')).default()],
        build:{write:false, minify:false, rollupOptions:{input:'index.html'}}});
    const files = (Array.isArray(output) ? output : [output]).flatMap(item =>
        'output' in item ? item.output : []);
    await page.route('http://127.0.0.1:5179/**', async route => {
        const path = new URL(route.request().url()).pathname;
        if (path.startsWith('/api/')) calls.push(path);
        const asset = files.find(f => f.fileName === (path === '/' ? 'index.html' : path.slice(1)));
        if (!asset) return route.abort();
        const body = asset.type === 'chunk' ? asset.code : asset.source;
        await route.fulfill({body: Buffer.from(body), contentType: path === '/' ? 'text/html' :
            path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'application/octet-stream'});
    });
    await page.goto('http://127.0.0.1:5179/');
    await expect(page.getByRole('heading',{name:'HTTPS is required'})).toBeVisible();
    await expect(page.locator('form,nav,header,input')).toHaveCount(0);
    expect(calls).toEqual([]);
});
