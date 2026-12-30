import {test, expect} from './support';
import {join} from 'node:path';

test.use({authenticate:false});

for (const theme of ['light','dark']) {
    test(`sign-in fits 320px and the split breakpoint with keyboard focus in ${theme} mode`,async ({page}) => {
        await page.emulateMedia({reducedMotion:'reduce'});
        await page.goto('/login');
        const themeButton = page.getByRole('button',{name:/Switch to .* mode/});
        await expect(page.getByLabel('Username',{exact:true})).toBeVisible();
        if (await themeButton.getAttribute('aria-label') === `Switch to ${theme} mode`) await themeButton.click();
        await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^(?!.*dark)/);
        await page.getByLabel('Username',{exact:true}).focus();
        await page.keyboard.press('Tab');
        await expect(page.getByLabel('Password',{exact:true})).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(page.getByRole('button',{name:'Show password'})).toBeFocused();
        await page.keyboard.press('Space');
        await expect(page.getByLabel('Password',{exact:true})).toHaveAttribute('type','text');
        await page.keyboard.press('Tab');
        await expect(page.getByRole('button',{name:'Sign in', exact:true})).toBeFocused();
        await page.evaluate(async () => {await document.fonts.ready;});
        expect(await page.evaluate(() => Array.from(document.fonts).filter(f=>f.status==='loaded').length)).toBeGreaterThanOrEqual(2);
        for (const width of [320,390,560,640,900,901,1440]) {
            await page.setViewportSize({width,height:width === 640 ? 400 : 860});
            const fit = await page.evaluate(() => ({
                fits:document.documentElement.scrollWidth <= innerWidth,
                motion:document.getAnimations().length,
                art:document.querySelector('.ds-art')?.getBoundingClientRect().width !== 0,
                focus:getComputedStyle(document.activeElement!).outlineStyle,
            }));
            expect(fit).toEqual({fits:true,motion:0,art:width > 900,focus:'solid'});
        }
    });
}

test('keyboard disclosure shows the confirmed deadline, closes with Escape and returns focus',async ({page}) => {
    const username = 'Staff-'+'a'.repeat(240);
    const end = '2030-04-09T23:00:00.0000001Z';
    await page.route('**/api/auth/session',route => route.fulfill({json:{
        username,idleExpiresAt:'2030-04-09T22:00:00Z',absoluteExpiresAt:end}}));
    await page.route('**/api/auth/antiforgery',route => route.fulfill({json:{requestToken:'synthetic_only'}}));
    await page.goto('/settings');
    const trigger = page.getByRole('button',{name:'Account: '+username});
    await trigger.press('Enter');
    const details = page.getByRole('group',{name:'Account details'});
    await expect(details.locator('time')).toHaveAttribute('datetime',end);
    await expect(details.getByText(username,{exact:true})).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(details.getByRole('button')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await expect(details).toBeHidden();
    await trigger.press('Space');
    await page.locator('header h1').click();
    await expect(details).toBeHidden();
    await expect(trigger).toBeFocused();
    await trigger.press('Enter');
    const themeButton = page.locator('header button').first();
    await themeButton.click();
    await expect(themeButton).toBeFocused();
    await expect(details).toBeHidden();
});

test('synthetic design review covers both themes, recovery, limits and narrow widths',async ({page}) => {
    // The synthetic account and screens below never contain the runner credentials.
    const folder = process.env.DEALERSYNC_E2E_TEMP ?? "";
    if (!folder) throw new Error("Run the isolated browser suite.");
    const user = 'sample.staff';
    let mode = 'anonymous';
    await page.route('**/api/auth/session',route => {
        if (mode === 'offline') return route.abort();
        return mode === 'anonymous' ? route.fulfill({status:401,json:{code:'authentication_required',error:'test'}}) :
            route.fulfill({json:{username:user,idleExpiresAt:'2030-02-03T04:00:00Z',absoluteExpiresAt:'2030-02-03T09:00:00Z'}});
    });
    await page.route('**/api/auth/antiforgery',route => route.fulfill({json:{requestToken:'synthetic_only'}}));
    await page.route('**/api/auth/login',r => r.fulfill({status:401,json:{code:'invalid_credentials',error:'test'}}));
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.goto('/login');
    async function capture(name:string) {
        await expect(page.getByRole('heading').first()).toBeVisible();
        await page.evaluate(async () => {
            await document.fonts.ready;
            await Promise.all(document.getAnimations().filter(animation =>
                animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished));
            const layout = () => Array.from(document.querySelectorAll('main,form,input,header,h1,button'),
                node => node.getBoundingClientRect().toJSON());
            let before = JSON.stringify(layout());
            for (let frame = 0; frame < 120; frame++) {
                await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
                const after = JSON.stringify(layout());
                if (before === after) return;
                before = after;
            }
            throw new Error("Authentication layout did not settle");
        });
        if (!process.env.CI) await page.screenshot({path:join(folder,name+'.png'),animations:'disabled',fullPage:true});
    }
    for (const theme of ['light','dark']) {
        await page.setViewportSize({width:1440,height:900});
        const toggle = page.getByRole('button',{name:/Switch to .* mode/});
        if (await toggle.getAttribute('aria-label') === `Switch to ${theme} mode`) await toggle.click();
        await page.getByLabel('Username',{exact:true}).focus();
        await capture(theme+'-sign-in');
        await page.setViewportSize({width:390,height:844});
        await capture(theme+'-mobile');
        await page.setViewportSize({width:820,height:980});
        await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^(?!.*dark)/);
        await expect(page.getByRole('heading',{name:'Sign in',exact:true})).toBeVisible();
        await expect(page.getByRole('alert')).toHaveCount(0);
        await expect(page.locator('input[type=password]')).toHaveValue('');
        await capture(theme+'-tablet');
        await page.setViewportSize({width:1440,height:900});
        await page.getByLabel('Username',{exact:true}).fill(user);
        await page.getByLabel('Password',{exact:true}).fill('synthetic-only');
        await page.getByRole('button',{name:'Sign in',exact:true}).click();
        await expect(page.getByRole('alert')).toBeVisible();
        await capture(theme+'-invalid');
        await page.setViewportSize({width:320,height:760});
        await capture(theme+'-320');
        await page.setViewportSize({width:640,height:400});
        await capture(theme+'-compact');
        mode='offline';
        await page.goto('/login');
        await expect(page.getByRole('heading',{name:'Session could not be verified'})).toBeVisible();
        await capture(theme+'-recovery');
        mode='active';
        await page.setViewportSize({width:1440,height:900});
        await page.goto('/settings');
        await page.getByRole('button',{name:'Account: '+user}).click();
        await expect(page.locator('time')).toBeVisible();
        await capture(theme+'-account');
        mode='anonymous';
        await page.goto('/login');
        await expect(page.getByLabel('Password',{exact:true})).toBeVisible();
    }
});

test('blocked local fonts preserve native form behavior without third-party requests', async ({page, baseURL}) => {
    let unavailable = 0;
    let remote = false;
    page.on('request', request => {
        const url = new URL(request.url());
        if (url.protocol.startsWith('http') && url.origin !== baseURL) remote = true;
    });
    await page.route('**/*.woff2*', route => {
        unavailable++;
        return route.abort();
    });
    await page.setViewportSize({width: 320, height: 380});
    await page.goto('/login');
    const password = page.getByLabel('Password', {exact: true});
    await expect(password).toBeVisible();
    await page.evaluate(async () => { await document.fonts.ready; });
    await expect(password).toHaveAttribute('autocomplete', 'current-password');
    await expect(page.getByLabel('Username', {exact: true})).toHaveAttribute('autocomplete', 'username');
    expect(unavailable).toBeGreaterThanOrEqual(2);
    expect(remote).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
