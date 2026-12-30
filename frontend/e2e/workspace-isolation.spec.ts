import {mountModules} from './workspace-harness';
import {test,expect,createSupplierMapping,uploadInventory,uploadInventoryOnPage} from './support';

import type {createWorkspace} from '../src/features/reconciliation/resultState';

function gate() {
    let release!: () => void;
    const promise = new Promise<void>(done => {release = done;});
    return {promise, release};
}

test('creation lost after commit blocks approval until a fresh read finds the exact mapping',async ({page,inventoryApi,inventory}) => {
    await createSupplierMapping(inventoryApi,inventory.supplierA,inventory.shopifySku,true);
    await uploadInventory(page,inventory,'lightspeed-suppliers.csv');
    await expect(page.getByRole('button',{name:/Download Approved/})).toBeEnabled();
    const nav = page.getByRole('navigation',{name:'Main navigation'});
    await nav.getByRole('link',{name:'SKU Mappings'}).click();
    await page.getByLabel('Lightspeed Part Number',{exact:true}).fill(inventory.supplierB);
    await page.getByLabel('Shopify SKU',{exact:true}).fill(inventory.shopifySku);
    const posted = gate();
    const respond = gate();
    let writes = 0;
    await page.route('**/api/sku-mappings',async route => {
        if (route.request().method() !== 'POST') return route.fallback();
        writes++;
        const response = await route.fetch({maxRedirects:0});
        expect(response.status()).toBe(201);
        posted.release();
        await respond.promise;
        await route.abort();
    });
    await page.getByRole('button',{name:'Create Mapping',exact:true}).click();
    await posted.promise;
    // This list is too early even though the response contains the matching row.
    await page.getByRole('button',{name:'Refresh',exact:true}).click();
    await expect(page.getByRole('row').filter({hasText:inventory.supplierB})).toBeVisible();
    respond.release();
    await expect(page.getByRole('alert')).toBeVisible();
    await nav.getByRole('link',{name:'Reconciliation',exact:true}).click();
    await expect(page.getByRole('status').filter({hasText:/mapping/i})).toBeVisible();
    await expect(page.getByRole('button',{name:/Download/})).toHaveCount(0);
    await nav.getByRole('link',{name:'SKU Mappings'}).click();
    await expect(page.getByRole('row').filter({hasText:inventory.supplierB})).toBeVisible();
    await nav.getByRole('link',{name:'Reconciliation',exact:true}).click();
    await expect(page.getByRole('button',{name:/Download/})).toHaveCount(0);
    await expect(page.getByRole('status').filter({hasText:/mapping/i})).toHaveCount(0);
    expect(writes).toBe(1);
});

test('a late mapping list cannot show inventory after a protected challenge',async ({page,inventoryApi,inventory}) => {
    await createSupplierMapping(inventoryApi,inventory.supplierA,inventory.shopifySku,true);
    const ready=gate(), release=gate(), done=gate();
    await page.goto('/settings');
    await page.route('**/api/sku-mappings',async route => {
        const response = await route.fetch({maxRedirects:0});
        ready.release();
        await release.promise;
        try {await route.fulfill({response});} catch (err) {
            if (!route.request().failure()) throw err;
        } finally {done.release();}
    });
    await page.getByRole('link',{name:'SKU Mappings',exact:true}).click();
    await ready.promise;
    await page.route('**/api/auth/session',r => r.fulfill({status:401,json:{code:'authentication_required',error:'test'}}));
    await page.route('**/api/reconciliation/history',r=>r.fulfill({status:401,json:{code:'authentication_required',error:'test'}}));
    await page.getByRole('link',{name:'Dashboard',exact:true}).click();
    await expect(page.getByLabel('Username',{exact:true})).toBeVisible();
    release.release();
    await done.promise;
    await expect(page.getByRole('navigation')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(inventory.supplierA);
});

test('the browser issues its own CSRF header and a stripped create is rejected once',async ({page,inventoryApi,inventory}) => {
    let writes = 0;
    let sent = false;
    await page.route('**/api/sku-mappings',async route => {
        if (route.request().method() !== 'POST') return route.fallback();
        const headers = await route.request().allHeaders();
        sent = !!headers['x-csrf-token'];
        delete headers['x-csrf-token'];
        writes++;
        await route.continue({headers});
    });
    await page.goto('/mappings');
    await page.getByLabel('Lightspeed Part Number',{exact:true}).fill(inventory.supplierA);
    await page.getByLabel('Shopify SKU',{exact:true}).fill(inventory.shopifySku);
    const denied = page.waitForResponse(r=>r.request().method()==='POST' && r.url().endsWith('/api/sku-mappings'));
    await page.getByRole('button',{name:'Create Mapping',exact:true}).click();
    expect((await denied).status()).toBe(400);
    await expect(page.getByLabel('Lightspeed Part Number',{exact:true})).toHaveValue('');
    const list = await inventoryApi.get('/api/sku-mappings');
    expect((await list.json() as {shopifySku:string}[]).some(m=>m.shopifySku===inventory.shopifySku)).toBe(false);
    expect({sent,writes}).toEqual({sent:true,writes:1});
});

for (const [name, status, contentType, body] of [
    ['HTML 409 after commit', 409, 'text/html', '<p>conflict</p>'],
    ['broken JSON 400 after commit', 400, 'application/json', '{"error":'],
    ['invalid create acknowledgement', 201, 'application/json', ''],
] as const) {
    test(name+' clears both files and requires persisted evidence and a new run', async ({page, inventoryApi, inventory}) => {
        await createSupplierMapping(inventoryApi, inventory.supplierA, inventory.shopifySku, true);
        await uploadInventory(page, inventory, 'lightspeed-suppliers.csv');
        await expect(page.getByRole('button',{name:/Download Approved/})).toBeEnabled();
        const nav = page.getByRole('navigation',{name:'Main navigation'});
        const mappings = nav.getByRole('link',{name:'SKU Mappings'});
        const reconcile = nav.getByRole('link',{name:'Reconciliation',exact:true});
        await mappings.click();
        await expect(page.getByRole('row').filter({hasText:inventory.supplierA})).toBeVisible();
        let writes = 0;
        await page.route('**/api/sku-mappings', async route => {
            if (route.request().method() !== 'POST') return route.fallback();
            writes++;
            const response = await route.fetch({maxRedirects:0});
            expect(response.status()).toBe(201);
            const row = await response.json();
            const saved = await inventoryApi.get('/api/sku-mappings/'+row.id);
            expect(await saved.json()).toMatchObject({id:row.id, isVerified:false, lightspeedPartNumber:inventory.supplierB});
            await route.fulfill({status,contentType,body:body || JSON.stringify({...row,isVerified:undefined})});
        });
        await page.getByLabel('Lightspeed Part Number',{exact:true}).fill(inventory.supplierB);
        await page.getByLabel('Shopify SKU',{exact:true}).fill(inventory.shopifySku);
        await page.getByRole('button',{name:'Create Mapping',exact:true}).click();
        await expect(page.getByRole('alert')).toBeVisible();
        await expect(page.getByRole('button',{name:'Create Mapping',exact:true})).toBeEnabled();
        expect(writes).toBe(1);
        await reconcile.click();
        await expect(page.getByRole('status').filter({hasText:/mapping/i})).toBeVisible();
        await expect(page.getByRole('button',{name:/Download/})).toHaveCount(0);
        await page.unroute('**/api/sku-mappings');
        const persisted = await inventoryApi.get('/api/sku-mappings');
        const rows = await persisted.json();
        const invalid = page.waitForResponse(r => r.url().endsWith('/api/sku-mappings') && r.request().method()==='GET');
        await page.route('**/api/sku-mappings', route => route.fulfill({
            status:200,headers:{'x-synthetic-invalid':'yes'},json:[...rows,{...rows[0],id:7}],
        }));
        await mappings.click();
        expect((await invalid).headers()['x-synthetic-invalid']).toBe('yes');
        await expect(page.getByRole('alert')).toBeVisible();
        await expect(page.getByRole('status').filter({hasText:/mapping change/i})).toBeVisible();
        await page.unroute('**/api/sku-mappings');
        await page.getByRole('button',{name:'Refresh',exact:true}).click();
        await expect(page.getByRole('row').filter({hasText:inventory.supplierB})).toBeVisible();
        await reconcile.click();
        await expect(page.getByRole('button',{name:/Download/})).toHaveCount(0);
        await expect(page.getByRole('status').filter({hasText:/mapping/i})).toHaveCount(0);
        await uploadInventoryOnPage(page,inventory,'lightspeed-suppliers.csv');
        await expect(page.getByRole('heading',{name:'Reconciliation Results',exact:true})).toBeVisible();
        await expect(page.getByRole('button',{name:/Download Approved/})).toBeDisabled();
        expect(writes).toBe(1);
    });
}

for (const operation of ['create','verify']) {
    test('returning to Mappings before '+operation+' settles refreshes the current page', async ({page,inventoryApi,inventory}) => {
        if (operation === 'verify') await createSupplierMapping(inventoryApi,inventory.supplierA,inventory.shopifySku,false);
        await page.goto('/mappings');
        const refresh = page.getByRole('button',{name:'Refresh',exact:true});
        await expect(refresh).toBeEnabled();
        const held = gate(), release = gate(), sent = gate();
        const target = operation === 'verify' ? '**/api/sku-mappings/*/verify' : '**/api/sku-mappings';
        let writes = 0;
        await page.route(target, async route => {
            if (route.request().method()==='GET') return route.fallback();
            writes++;
            held.release();
            await release.promise;
            const response = await route.fetch({maxRedirects:0});
            expect(response.status()).toBe(operation === 'verify' ? 200 : 201);
            await route.fulfill({response});
            sent.release();
        });
        const row = page.getByRole('row').filter({hasText:inventory.supplierA});
        if (operation==='create') {
            await page.getByLabel('Lightspeed Part Number',{exact:true}).fill(inventory.supplierA);
            await page.getByLabel('Shopify SKU',{exact:true}).fill(inventory.shopifySku);
            await page.getByRole('button',{name:'Create Mapping',exact:true}).click();
        } else await row.getByRole('button').click();
        try {
            await held.promise;
            const nav = page.getByRole('navigation',{name:'Main navigation'});
            await nav.getByRole('link',{name:'Inventory',exact:true}).click();
            await nav.getByRole('link',{name:'SKU Mappings'}).click();
            await expect(refresh).toBeEnabled();
            if (operation === 'verify') await expect(row).toContainText('Unverified');
            else await expect(row).toHaveCount(0);
            release.release();
            await sent.promise;
            await expect(page.getByRole('button',{name:'Create Mapping',exact:true})).toBeEnabled();
            await expect(row.getByRole('cell').nth(2)).toHaveText(operation === 'verify' ? 'Verified' : 'Unverified');
            expect(writes).toBe(1);
        } finally { release.release(); }
    });
}

// Exercise the real page and hooks using the runner's Vite modules, with no production test endpoint.
test('leaving reconciliation revokes the active upload in the layout cleanup', async ({page}) => {
    await mountModules(page);
    const observed = await page.evaluate(async () => {
        const {h, useLayoutEffect, createRoot, AuthContext, Provider, Reconcile, useReconciliation} =
            await Reflect.get(window,'testModules')();
        const host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);
        let signal!:AbortSignal;
        let complete!: (body:unknown)=>void;
        let sent!:()=>void;
        const started = new Promise<void>(resolve=>{sent=resolve;});
        const request = (_path:string,options: RequestInit) => new Promise(resolve=>{
            signal=options.signal!;
            complete=resolve;
            sent();
        });
        const auth={state:{generation:1},request,isAuthenticatedGeneration:()=>true};
        let mounted!:()=>void;
        const ready = new Promise<void>(resolve=>{mounted=resolve;});
        let observed!:()=>void;
        const committed = new Promise<void>(resolve=>{observed=resolve;});
        let aborted = false;
        let workspace!: ReturnType<typeof createWorkspace>;
        function Watch({left}: {left:boolean}) {
            workspace=useReconciliation().workspace;
            useLayoutEffect(()=>{
                if (left) {
                    aborted=signal.aborted;
                    complete({synthetic:true});
                    observed();
                } else mounted();
            },[left]);
            return null;
        }
        const show=(left:boolean)=>root.render(h(AuthContext.Provider,{value:auth},
            h(Provider,null,left?null:h(Reconcile),h(Watch,{left}))));
        show(false);
        await ready;
        for (const input of Array.from(host.querySelectorAll<HTMLInputElement>('input[type=file]'))) {
            const list = new DataTransfer();
            list.items.add(new File(['a,b'], 'test.csv',{type:'text/csv'}));
            input.files=list.files;
            input.dispatchEvent(new Event('change',{bubbles:true}));
        }
        const run=Array.from(host.querySelectorAll('button')).find(b=>b.textContent?.includes('Run Reconciliation'))!;
        // File state is committed in a discrete React event before submission.
        if (run.disabled) await new Promise<void>(resolve => {
            const observer = new MutationObserver(() => {
                if (!run.disabled) {
                    observer.disconnect();
                    resolve();
                }
            });
            observer.observe(run,{attributes:true,attributeFilter:['disabled']});
        });
        run.click();
        await started;
        show(true);
        await committed;
        // React commits the route change before inspecting the retained provider.
        await new Promise<void>(resolve=>queueMicrotask(resolve));
        root.unmount();
        host.remove();
        return {aborted, discarded: workspace.read().result===null};
    });
    expect(observed.discarded).toBe(true);
    expect(observed.aborted).toBe(true);
});

test('a pre-verification GET released after a newer list cannot roll back the row',async ({page,inventoryApi,inventory}) => {
    await createSupplierMapping(inventoryApi,inventory.supplierA,inventory.shopifySku,false);
    await page.goto('/mappings');
    const row = page.getByRole('row').filter({hasText:inventory.supplierA});
    const refresh = page.getByRole('button',{name:'Refresh',exact:true});
    await expect(row).toContainText('Unverified');
    const patch = gate(), commit = gate(), early = gate(), send = gate(), ended = gate();
    await page.route('**/api/sku-mappings/*/verify',async route=>{
        patch.release();
        await commit.promise;
        await route.fulfill({response:await route.fetch({maxRedirects:0})});
    });
    await page.route('**/api/sku-mappings',async route=>{
        const old = await route.fetch({maxRedirects:0});
        early.release();
        await send.promise;
        try {await route.fulfill({response:old});}
        catch (err) {if (!route.request().failure()) throw err;}
        finally {ended.release();}
    },{times:1});
    try {
        await row.getByRole('button').click();
        await patch.promise;
        const nav=page.getByRole('navigation',{name:'Main navigation'});
        await nav.getByRole('link',{name:'Inventory',exact:true}).click();
        await nav.getByRole('link',{name:'SKU Mappings'}).click();
        await early.promise;
        const next = page.waitForResponse(r=>r.request().method()==='GET' && r.url().endsWith('/api/sku-mappings'));
        commit.release();
        expect((await next).status()).toBe(200);
        await expect(row.getByRole('cell').nth(2)).toHaveText('Verified');
        send.release();
        await ended.promise;
        await expect(refresh).toBeEnabled();
        await expect(row.getByRole('cell').nth(2)).toHaveText('Verified');
        await expect(page.getByRole('alert')).toHaveCount(0);
    } finally {commit.release(); send.release();}
});

test('history ignores success, error and final loading updates after a live generation change', async ({page}) => {
    await mountModules(page);
    for (const scenario of ['failure','success','unmount']) {
        const state = await page.evaluate(async scenario => {
            const {h,createRoot,AuthContext,useLayoutEffect,useReconciliationHistory} =
                await Reflect.get(window, 'testModules')();
            const host=document.createElement('section');
            document.body.appendChild(host);
            const root=createRoot(host);
            let generation=1, signal!:AbortSignal;
            let finish!:()=>void, started!:()=>void;
            const sent=new Promise<void>(resolve=>{started=resolve;});
            const request=(_url:string,options:RequestInit) => new Promise((resolve,reject)=>{
                signal=options.signal!;
                finish=()=>scenario==='failure'?reject(new Error('synthetic')):resolve([{id:'obsolete'}]);
                started();
            });
            let last!:ReturnType<typeof useReconciliationHistory>;
            function History() {
                const current=useReconciliationHistory();
                useLayoutEffect(()=>{last=current;});
                return null;
            }
            const auth={state:{generation:1},request,isAuthenticatedGeneration:(id:number)=>id===generation};
            root.render(h(AuthContext.Provider,{value:auth},h(History)));
            await sent;
            if (scenario==='unmount') root.unmount();
            else generation++;
            const cancelled=signal.aborted;
            finish();
            // The next committed render is the observation point for all three promise branches.
            if (scenario!=='unmount') {
                await new Promise<void>(resolve => {
                    function Complete() {
                        useLayoutEffect(resolve,[]);
                        return null;
                    }
                    root.render(h(AuthContext.Provider,{value:auth},h(History),h(Complete)));
                });
                root.unmount();
            }
            host.remove();
            return {cancelled, stale:!!last.error || last.runs.length>0 || !last.loading};
        },scenario);
        expect(state).toEqual({cancelled:scenario==='unmount',stale:false});
    }
});

test('a malformed verification after commit stays unresolved across absence until the verified ID returns', async ({page,inventoryApi,inventory}) => {
    await createSupplierMapping(inventoryApi,inventory.supplierA,inventory.shopifySku,false);
    await page.goto('/mappings');
    const row=page.getByRole('row').filter({hasText:inventory.supplierA});
    let writes=0;
    await page.route('**/api/sku-mappings/*/verify',async route => {
        writes++;
        const response = await route.fetch({maxRedirects:0});
        const stored = await response.json();
        expect(stored.isVerified).toBe(true);
        await route.fulfill({response,json:{...stored, id:1}});
    });
    await row.getByRole('button').click();
    await expect(page.getByRole('alert')).toBeVisible();
    const blocked = page.getByRole('status').filter({hasText:/mapping change/i});
    await expect(blocked).toBeVisible();
    const refresh=page.getByRole('button',{name:'Refresh',exact:true});
    await page.route('**/api/sku-mappings',route => route.fulfill({json:[]}),{times:2});
    for (let i=0;i<2;i++) {
        const read = page.waitForResponse('**/api/sku-mappings');
        await refresh.click();
        expect((await read).status()).toBe(200);
        await expect(refresh).toBeEnabled();
        await expect(row).toHaveCount(0);
        await expect(blocked).toBeVisible();
    }
    await refresh.click();
    await expect(row.getByRole('cell').nth(2)).toHaveText('Verified');
    await expect(blocked).toHaveCount(0);
    expect(writes).toBe(1);
});

test('departure aborts a held history read and a late failure cannot overwrite the remounted dashboard',async ({page,inventory})=>{
    await uploadInventory(page,inventory,'lightspeed-suppliers.csv');
    const held=gate(), release=gate(), ended=gate();
    const history='**/api/reconciliation/history';
    await page.route(history,async route=>{
        const response=await route.fetch({maxRedirects:0});
        expect(response.status()).toBe(200);
        held.release();
        await release.promise;
        try {await route.fulfill({status:500,json:{error:'synthetic'}});}
        catch(error) {if (!route.request().failure()) throw error;}
        finally {ended.release();}
    },{times:1});
    const nav = page.getByRole('navigation',{name:'Main navigation'});
    const home=nav.getByRole('link',{name:'Dashboard',exact:true});
    const recent=page.getByRole('heading',{name:'Recent Reconciliations',exact:true});
    try {
        await home.click();
        await held.promise;
        await nav.getByRole('link',{name:'Inventory',exact:true}).click();
        const read=page.waitForResponse(history);
        await home.click();
        expect((await read).status()).toBe(200);
        await expect(recent).toBeVisible();
        release.release();
        await ended.promise;
        await expect(recent).toBeVisible();
        await expect(page.getByRole('alert')).toHaveCount(0);
        await expect(page.getByText('Loading reconciliation history...', {exact:true})).toHaveCount(0);
    } finally {release.release();}
});

test('verification announces success without competing with its pending list refresh', async ({page, inventoryApi, inventory}) => {
    await createSupplierMapping(inventoryApi, inventory.supplierA, inventory.shopifySku, false);
    await page.goto('/mappings');
    const row = page.getByRole('row').filter({hasText: inventory.supplierA});
    await expect(row).toContainText('Unverified');
    const held = gate();
    const release = gate();
    await page.route('**/api/sku-mappings', async route => {
        const response = await route.fetch({maxRedirects: 0});
        held.release();
        await release.promise;
        await route.fulfill({response});
    }, {times: 1});
    const status = page.getByRole('status');
    try {
        await row.getByRole('button').click();
        await held.promise;
        await expect(status.filter({hasText: 'Loading SKU mappings'})).toBeVisible();
        expect(await status.count()).toBe(1);
    } finally {
        release.release();
    }
    await expect(status).toHaveText(
        `Verified ${inventory.supplierA} for ${inventory.shopifySku}. Run reconciliation again to use this mapping.`);
    await expect(row.getByRole('cell').nth(2)).toHaveText('Verified');
});
