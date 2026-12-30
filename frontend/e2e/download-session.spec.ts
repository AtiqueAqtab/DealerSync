import {mountModules} from './workspace-harness';
import {createSupplierMapping, expect, test, uploadInventory} from './support';

function barrier() {
    let release!: () => void;
    const wait = new Promise<void>(done => {release = done;});
    return {wait, release};
}

for (const kind of ['Diagnostics', 'Approved Shopify']) {
    test(`${kind} shares one passive status read and preserves the idle deadline and results`,async ({page, inventoryApi,inventory}) => {
        await createSupplierMapping(inventoryApi, inventory.supplierA, inventory.shopifySku, true);
        await uploadInventory(page, inventory, 'lightspeed-suppliers.csv');
        const button = page.getByRole('button',{name:'Download '+kind+' CSV',exact:true});
        await expect(button).toBeEnabled();
        const status = () => page.request.get('/api/auth/session').then(async r => (await r.json()).idleExpiresAt);
        const before = await status();
        expect(typeof before === 'string' && Number.isFinite(Date.parse(before))).toBe(true);
        const gate = barrier();
        let reads = 0;
        await page.route('**/api/auth/session', async route => {
            reads++;
            await gate.wait;
            await route.fallback();
        });
        await page.evaluate(() => {
            const create = URL.createObjectURL.bind(URL);
            const revoke = URL.revokeObjectURL.bind(URL);
            const urls = new Set<string>();
            URL.createObjectURL = blob => {
                const url = create(blob);
                urls.add(url);
                return url;
            };
            URL.revokeObjectURL = url => {urls.delete(url); revoke(url);};
            Object.defineProperty(window, 'pendingFiles', {get: () => urls.size});
        });
        const files:string[] = [];
        page.on('download', file => files.push(file.suggestedFilename()));
        const delivered = page.waitForEvent('download');
        await button.evaluate(node => {
            (node as HTMLButtonElement).click();
            (node as HTMLButtonElement).click();
        });
        await expect.poll(() => reads).toBe(1);
        expect(files).toEqual([]);
        gate.release();
        await delivered;
        expect(await status() === before).toBeTruthy();
        await expect(button).toBeEnabled();
        expect(files).toHaveLength(1);
        expect(reads).toBe(1);
        await expect(page.locator('a[download]')).toHaveCount(0);
        await expect.poll(() => page.evaluate(() => Reflect.get(window, 'pendingFiles'))).toBe(0);
    });

    test(`${kind} never follows a delayed check after leaving the result page`,async ({page,inventoryApi,inventory}) => {
        await createSupplierMapping(inventoryApi,inventory.supplierA,inventory.shopifySku,true);
        await uploadInventory(page,inventory,'lightspeed-suppliers.csv');
        const gate = barrier();
        const held = barrier();
        const done = barrier();
        let clicks = 0;
        await page.exposeFunction('deliveryObserved',() => {clicks++;});
        await page.evaluate(() => {
            document.addEventListener('click',event => {
                if (event.target instanceof HTMLAnchorElement && event.target.download)
                    void Reflect.get(window,'deliveryObserved')();
            },true);
        });
        await page.route('**/api/auth/session',async route => {
            const response = await route.fetch({maxRedirects:0});
            held.release();
            await gate.wait;
            await route.fulfill({response});
            done.release();
        }, {times:1});
        const button = page.getByRole('button',{name:'Download '+kind+' CSV',exact:true});
        await button.click();
        await held.wait;
        await page.getByRole('link',{name:'Inventory',exact:true}).click();
        await expect(button).toHaveCount(0);
        gate.release();
        await done.wait;
        await page.getByRole('link',{name:'Reconciliation',exact:true}).click();
        await expect(button).toBeEnabled();
        expect(clicks).toBe(0);
        const file = page.waitForEvent('download');
        await button.click();
        await file;
        await expect.poll(() => clicks).toBe(1);
    });

    test(`${kind} blocks account replacement, hides approvals and requires a decision`,async ({page,inventoryApi,inventory}) => {
        await createSupplierMapping(inventoryApi,inventory.supplierA,inventory.shopifySku,true);
        await uploadInventory(page,inventory,'lightspeed-suppliers.csv');
        await page.route('**/api/auth/session',async route => {
            const response = await route.fetch({maxRedirects:0});
            await route.fulfill({response,json:{...await response.json(),username:'SyntheticReplacement'}});
        }, {times:1});
        const files:string[] = [];
        page.on('download',file => files.push(file.suggestedFilename()));
        await page.getByRole('button',{name:'Download '+kind+' CSV',exact:true}).click();
        await expect(page.getByRole('button',{name:'Continue as SyntheticReplacement'})).toBeVisible();
        await expect(page.getByRole('navigation')).toHaveCount(0);
        await page.getByRole('button',{name:'Continue as SyntheticReplacement'}).click();
        await expect(page.getByRole('button',{name:'Continue as SyntheticReplacement'})).toHaveCount(0);
        expect(files).toEqual([]);
    });
}

test('a passive database outage blocks download through recovery and requires new input',async ({page,inventory}) => {
    await uploadInventory(page,inventory,'lightspeed-suppliers.csv');
    const attempts:string[] = [];
    page.on('download',file => attempts.push(file.suggestedFilename()));
    await page.route('**/api/auth/session',r=>r.fulfill({status:503,json:{code:'database_unavailable',error:'synthetic'}}),
        {times:1});
    await page.getByRole('button',{name:'Download Diagnostics CSV'}).click();
    await page.getByRole('button',{name:'Try again'}).click();
    await expect(page.locator('input[type=file]')).toHaveCount(2);
    await expect(page.getByRole('button',{name:/Download/})).toHaveCount(0);
    expect(attempts).toEqual([]);
});

test.describe('explicit logout owns the real session teardown', () => {
    test.use({authenticate: false});
    for (const kind of ['Diagnostics', 'Approved Shopify']) {
        test(kind+' cannot follow a late passive answer after explicit logout',async ({page,inventoryApi,inventory}) => {
            const username = process.env.DEALERSYNC_E2E_USERNAME;
            const password = process.env.DEALERSYNC_E2E_PASSWORD;
            if (!username || !password) throw new Error('Run the disposable HTTPS fixture.');
            await page.goto('/login');
            try {
                await page.getByLabel('Username',{exact:true}).fill(username);
                await page.getByLabel('Password',{exact:true}).fill(password);
                await page.getByRole('button',{name:'Sign in',exact:true}).click();
            } catch {throw new Error('Could not submit the disposable credentials.');}
            await expect(page.getByRole('button',{name:/^Account:/})).toBeVisible();
            // This test owns its login and logout, so setup gets a separate session-bound token.
            const csrf = await inventoryApi.get('/api/auth/antiforgery');
            const headers = {'X-CSRF-Token': (await csrf.json()).requestToken};
            const mapping = await inventoryApi.post('/api/sku-mappings', {headers,data:{
                lightspeedPartNumber:inventory.supplierA, shopifySku:inventory.shopifySku}});
            expect(mapping.status()).toBe(201);
            const verified = await inventoryApi.patch('/api/sku-mappings/'+(await mapping.json()).id+'/verify',{headers});
            expect(verified.status()).toBe(200);
            await uploadInventory(page,inventory,'lightspeed-suppliers.csv');
            const gate = barrier(), held = barrier(), done = barrier();
            // Capture the real positive reply before sign-out changes the server's session.
            await page.route('**/api/auth/session', async route => {
                const response = await route.fetch({maxRedirects:0});
                expect(response.status()).toBe(200);
                held.release();
                await gate.wait;
                try {await route.fulfill({response});}
                catch (err) {if (!route.request().failure()) throw err;}
                finally {done.release();}
            }, {times:1});
            await page.evaluate(() => {
                const create = URL.createObjectURL.bind(URL);
                let files = 0;
                URL.createObjectURL = blob => {files++; return create(blob);};
                Object.defineProperty(window,'attemptedFiles',{get:()=>files});
            });
            await page.getByRole('button',{name:'Download '+kind+' CSV',exact:true}).click();
            try {
                await held.wait;
                await page.getByRole('button',{name:/^Account:/}).click();
                const logout = page.waitForResponse('**/api/auth/logout');
                await page.getByRole('button',{name:'Sign out',exact:true}).click();
                expect((await logout).status()).toBe(204);
                await expect(page.getByLabel('Username',{exact:true})).toBeVisible();
            } finally {gate.release();}
            await done.wait;
            await expect(page.getByLabel('Username',{exact:true})).toBeVisible();
            expect(await page.evaluate(()=>Reflect.get(window,'attemptedFiles'))).toBe(0);
            await expect(page.locator('a[download],nav')).toHaveCount(0);
        });

    }
});

for (const kind of ['Diagnostics', 'Approved Shopify']) {
    test(kind+' rejects a malformed session and requires a fresh gesture after recovery',async ({page,inventoryApi,inventory}) => {
        await createSupplierMapping(inventoryApi,inventory.supplierA,inventory.shopifySku,true);
        await uploadInventory(page,inventory,'lightspeed-suppliers.csv');
        const files: string[] = [];
        page.on('download', file => files.push(file.suggestedFilename()));
        await page.route('**/api/auth/session',r=>r.fulfill({status:200,json:{username:'synthetic'}}),{times:1});
        await page.getByRole('button',{name:'Download '+kind+' CSV',exact:true}).click();
        await expect(page.getByRole('heading',{name:'Session could not be verified'})).toBeVisible();
        await page.getByRole('button',{name:'Try again'}).click();
        await expect(page.locator('input[type=file]')).toHaveCount(2);
        await expect(page.getByRole('button',{name:/Download/})).toHaveCount(0);
        await uploadInventory(page,inventory,'lightspeed-suppliers.csv');
        const retry = page.getByRole('button',{name:'Download '+kind+' CSV',exact:true});
        await expect(retry).toBeEnabled();
        expect(files).toEqual([]);
        const manual = page.waitForEvent('download');
        await retry.click();
        await manual;
        expect(files).toHaveLength(1);
    });

    test(kind+' removes its anchor and revokes its URL exactly once when click throws',async ({page,inventoryApi,inventory}) => {
        await createSupplierMapping(inventoryApi,inventory.supplierA,inventory.shopifySku,true);
        await uploadInventory(page,inventory,'lightspeed-suppliers.csv');
        const button = page.getByRole('button',{name:'Download '+kind+' CSV',exact:true});
        await expect(button).toBeEnabled();
        const initial = new Date('2030-01-02T00:00:00Z');
        await page.clock.install({time:initial});
        await page.clock.pauseAt(new Date(initial.getTime()+60_000));
        await page.evaluate(()=>{
            const click=HTMLAnchorElement.prototype.click;
            const create=URL.createObjectURL.bind(URL);
            const revoke=URL.revokeObjectURL.bind(URL);
            const urls = new Map<string,number>();
            let attempted=0;
            URL.createObjectURL = blob => {
                const url=create(blob);
                urls.set(url,0);
                return url;
            };
            URL.revokeObjectURL = url => {
                if (urls.has(url)) urls.set(url,urls.get(url)!+1);
                revoke(url);
            };
            HTMLAnchorElement.prototype.click=function () {
                if (this.download && attempted++ === 0) throw new Error('synthetic click failure');
                click.call(this);
            };
            Object.defineProperty(window,'handoff',{get:()=>({attempted,revocations:[...urls.values()]})});
        });
        const evidence = () => page.evaluate(()=>Reflect.get(window,'handoff'));
        await button.evaluate(el=>(el as HTMLButtonElement).click());
        await expect(page.getByRole('alert')).toContainText(/download/i);
        await expect(button).toBeEnabled();
        await expect(page.locator('a[download]')).toHaveCount(0);
        expect(await evidence()).toEqual({attempted:1,revocations:[0]});
        await page.clock.runFor(1000);
        expect(await evidence()).toEqual({attempted:1,revocations:[1]});
        const file = page.waitForEvent('download');
        await button.evaluate(el=>(el as HTMLButtonElement).click());
        await file;
        await expect(button).toBeEnabled();
        await page.clock.runFor(2000);
        expect(await evidence()).toEqual({attempted:2,revocations:[1,1]});
        await expect(page.locator('a[download]')).toHaveCount(0);
        await expect(page.getByRole('alert')).toHaveCount(0);
    });
}

for (const kind of ['Diagnostics', 'Approved Shopify']) {
    test(kind+' drops a replacement result inside a held verification on the same page',async ({page,inventoryApi,inventory}) => {
        await createSupplierMapping(inventoryApi,inventory.supplierA,inventory.shopifySku,true);
        const submitted = await uploadInventory(page, inventory, 'lightspeed-suppliers.csv');
        const data = await submitted.json();
        expect(typeof data.approvedInventoryExport.csv).toBe('string');
        await expect(page.getByRole('button',{name:'Download '+kind+' CSV',exact:true})).toBeEnabled();
        // Exercise the production hook on the same mount. Normal input controls are locked during the check.
        await mountModules(page);
        const evidence = await page.evaluate(async ({approved, data}) => {
            const {h, useLayoutEffect, createRoot, AuthContext, Provider, useReconciliation, useVerifiedDownload} =
                await Reflect.get(window,'testModules')();
            const host = document.createElement('section');
            document.body.appendChild(host);
            const root = createRoot(host);
            function defer<T>() {
                let resolve!: (value:T)=>void;
                const promise = new Promise<T>(done=>{resolve=done;});
                return {promise, resolve};
            }
            const late = defer<boolean>();
            const held = defer<void>();
            const ready = defer<void>();
            const changed = defer<void>();
            let reads=0;
            let clicks=0;
            const auth = {state:{generation:12},isAuthenticatedGeneration:(id:number)=>id===12,
                verifyForDownload:() => {
                    reads++;
                    held.resolve();
                    return reads===1 ? late.promise : Promise.resolve(true);
                }};
            const original = HTMLAnchorElement.prototype.click;
            HTMLAnchorElement.prototype.click = function () {
                if (this.download) clicks++;
                else original.call(this);
            };
            let start!: (approved:boolean)=>Promise<void>;
            let replace!:()=>void;
            const newer = {...data,approvedInventoryExport:{...data.approvedInventoryExport,csv:'synthetic-replacement'}};
            function Harness() {
                const {workspace,result}=useReconciliation();
                const {download}=useVerifiedDownload();
                useLayoutEffect(()=>{
                    start=download;
                    replace=()=>workspace.setResult(newer);
                    if (!result) workspace.setResult(data);
                    else if (result===newer) changed.resolve();
                    else ready.resolve();
                });
                return null;
            }
            try {
                root.render(h(AuthContext.Provider,{value:auth},h(Provider,null,h(Harness))));
                await ready.promise;
                const operation=start(approved);
                await held.promise;
                replace();
                await changed.promise;
                late.resolve(true);
                await operation;
                const early=clicks;
                await start(approved);
                return {reads,early,clicks};
            } finally {
                root.unmount();
                host.remove();
                HTMLAnchorElement.prototype.click=original;
            }
        },{approved:kind==='Approved Shopify',data});
        expect(evidence).toEqual({reads:2,early:0,clicks:1});
    });
}
