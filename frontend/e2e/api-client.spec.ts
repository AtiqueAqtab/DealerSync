import {expect, test} from '@playwright/test';
import {rejectedWrite} from '../src/features/reconciliation/resultState';
import {ApiError, apiGet, getApiErrorMessage, requestJson} from '../src/api/client';
import {getReconciliationHistory, runReconciliation} from '../src/api/reconciliation';
import {createSkuMapping, getSkuMapping, getSkuMappings, verifySkuMapping} from '../src/api/skuMappings';

// These are client-level tests in Playwright's Node worker, not browser workflows.
// Every request is stubbed; no API, database, browser, or external network is used.
const originalFetch = globalThis.fetch;
const sensitive = 'Password=SYNTHETIC-NEVER-DISPLAY; System.Exception at Server.cs:42';
test.beforeEach(() => {
    globalThis.fetch = async () => { throw new Error(sensitive); };
});
test.afterEach(() => { globalThis.fetch = originalFetch; });

function respond(status: number, body: string, contentType = 'application/json') {
    globalThis.fetch = async () => new Response(body, {status, headers: {'Content-Type': contentType}});
}

async function failure(status: number, kind: string) {
    try {
        await requestJson('/synthetic');
        throw new Error('Expected request failure');
    } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        const apiError = error as ApiError;
        expect(apiError.status).toBe(status);
        expect(apiError.kind).toBe(kind);
        expect(apiError.message).not.toContain(sensitive);
        expect(apiError.message).not.toContain('SYNTHETIC-NEVER-DISPLAY');
        return apiError;
    }
}

for (const [status, message] of [
    [400, 'Check the input'], [401, 'Authentication is required'],
    [403, 'do not have permission'], [409, 'conflicts with existing data'],
    [503, 'API and local database'], [500, 'Request failed (500)'], [502, 'Request failed (502)'],
] as const) {
    test(`HTTP ${status} has a safe, distinguishable fallback`, async () => {
        respond(status, JSON.stringify({error: sensitive}));
        expect((await failure(status, 'http')).message).toContain(message);
    });
}

for (const [status, message] of [
    [400, 'Both CSV files must contain data.'],
    [400, 'Each CSV file must be 10 MB or smaller.'],
    [400, 'Only CSV files are supported.'],
    [400, 'The uploaded CSV files contain invalid CSV data or headers.'],
    [400, 'Inventory reconciliation failed due to conflicting data.'],
    [400, 'Duplicate Shopify CSV headers are ambiguous.'],
    [400, 'Both Lightspeed part number and Shopify SKU are required.'],
    [400, 'SKU identifiers cannot exceed 255 characters.'],
    [409, 'This Lightspeed part number is already mapped.'],
    [409, 'A conflicting SKU mapping already exists.'],
    [404, 'SKU mapping not found.'],
] as const) {
    test(`recognizes supported ${status} message: ${message}`, async () => {
        respond(status, JSON.stringify({error: message}));
        expect((await failure(status, 'http')).message).toBe(message);
    });
}

for (const field of ['SKU', 'part number']) {
    test(`quantity validation retains the row and ${field} without reflecting uploaded text`, async () => {
        respond(400, JSON.stringify({error: `Invalid quantity '${sensitive}' for ${field} '${sensitive}' at CSV row 12.`}));
        expect((await failure(400, 'http')).message).toBe(
            `Invalid quantity for ${field} at CSV row 12. Enter a whole number within the supported range.`);
    });
}

test('recognizes missing SKU and known option alias validation', async () => {
    respond(400, JSON.stringify({error: 'A Shopify SKU is required at CSV row 3.'}));
    expect((await failure(400, 'http')).message).toBe('A Shopify SKU is required at CSV row 3.');
    respond(400, JSON.stringify({error: "Ambiguous Shopify CSV column 'Option2 Value'."}));
    expect((await failure(400, 'http')).message).toContain('conflicting option column aliases');
});

for (const [name, body, contentType] of [
    ['empty', '', 'application/json'],
    ['HTML', `<pre>${sensitive}</pre>`, 'text/html'],
    ['malformed JSON', `{"error":"${sensitive}`, 'application/json'],
    ['non-string error', '{"error":{"message":"secret"}}', 'application/json'],
    ['array', '["secret"]', 'application/json'],
    ['null', 'null', 'application/json'],
    ['unexpected shape', JSON.stringify({detail: sensitive}), 'application/problem+json'],
    ['oversized error', JSON.stringify({error: sensitive.repeat(100)}), 'application/json'],
    ['JSON in HTML response', '{"error":"Only CSV files are supported."}', 'text/html'],
] as const) {
    test(`${name} error body uses a safe fallback`, async () => {
        respond(400, body, contentType);
        expect((await failure(400, 'http')).message).toContain('Check the input');
    });
}

test('recognized text is limited to its supported HTTP status', async () => {
    for (const status of [401, 403, 409, 500, 503]) {
        respond(status, '{"error":"Only CSV files are supported."}');
        expect((await failure(status, 'http')).message).not.toBe('Only CSV files are supported.');
    }
});

test('validation pattern lookalikes cannot append arbitrary server output', async () => {
    for (const error of [
        `Only CSV files are supported. ${sensitive}`,
        `A Shopify SKU is required at CSV row 3.\n${sensitive}`,
        `Invalid quantity 'abc' for SKU 'test' at CSV row 2. ${sensitive}`,
        `Ambiguous Shopify CSV column '${sensitive}'.`,
    ]) {
        respond(400, JSON.stringify({error}));
        expect((await failure(400, 'http')).message).toContain('Check the input');
    }
});

test('network failures preserve status zero and mask browser exception details', async () => {
    expect((await failure(0, 'network')).message).toContain('Could not reach the API');
});

for (const body of ['', `<html>${sensitive}</html>`, '{invalid']) {
    test(`invalid successful JSON is safe: ${body.slice(0, 10) || 'empty'}`, async () => {
        respond(200, body);
        expect((await failure(200, 'invalid-response')).message).toContain('invalid response');
    });
}

test('successful JSON preserves zero and null and forwards request options', async () => {
    const controller = new AbortController();
    const body = JSON.stringify({quantity: 0});
    globalThis.fetch = async (path, options) => {
        expect(path).toBe('/synthetic');
        expect(options?.method).toBe('POST');
        expect(options?.body).toBe(body);
        expect(options?.signal).toBe(controller.signal);
        const headers = new Headers(options?.headers);
        expect(headers.get('Content-Type')).toBe('application/json');
        expect(headers.get('Accept')).toBe('application/json');
        expect(headers.get('X-Synthetic')).toBe('test');
        return Response.json({quantity: 0, approved: null});
    };
    await expect(requestJson('/synthetic', {method: 'POST', body, signal: controller.signal,
        headers: {'Content-Type': 'application/json', 'X-Synthetic': 'test'}}))
        .resolves.toEqual({quantity: 0, approved: null});
});

test('multipart payload is forwarded without manually setting Content-Type', async () => {
    const body = new FormData();
    body.append('lightspeedFile', new Blob(['synthetic']), 'inventory.csv');
    globalThis.fetch = async (_path, options) => {
        expect(options?.body).toBe(body);
        expect(new Headers(options?.headers).has('Content-Type')).toBe(false);
        expect(new Headers(options?.headers).get('Accept')).toBe('application/json');
        return Response.json({ok: true});
    };
    await expect(requestJson('/synthetic', {method: 'POST', body})).resolves.toEqual({ok: true});
});

test('pre-aborted requests never call fetch', async () => {
    const controller = new AbortController();
    controller.abort();
    let called = false;
    globalThis.fetch = async () => { called = true; return Response.json({}); };
    await expect(requestJson('/synthetic', {signal: controller.signal})).rejects.toBe(controller.signal.reason);
    expect(called).toBe(false);
});

test('cancellation during fetch propagates instead of becoming a network failure', async () => {
    const controller = new AbortController();
    globalThis.fetch = async (_path, options) => {
        expect(options?.signal).toBe(controller.signal);
        controller.abort();
        throw controller.signal.reason;
    };
    await expect(requestJson('/synthetic', {signal: controller.signal})).rejects.toBe(controller.signal.reason);
});

for (const status of [200, 400]) {
    test(`cancellation while reading HTTP ${status} body remains cancellation`, async () => {
        const controller = new AbortController();
        let reading!: () => void;
        const started = new Promise<void>((resolve) => { reading = resolve; });
        let stream!: ReadableStreamDefaultController<Uint8Array>;
        const response = new Response(new ReadableStream<Uint8Array>({start(value) { stream = value; }}),
            {status, headers: {'Content-Type': 'application/json'}});
        const readJson = response.json.bind(response);
        response.json = () => { reading(); return readJson(); };
        globalThis.fetch = async () => response;
        const result = requestJson('/synthetic', {signal: controller.signal});
        const cancelled = result.catch((error: unknown) => error);
        // Attach a rejection handler before releasing the held body.
        await started;
        controller.abort();
        stream.error(controller.signal.reason);
        expect(await cancelled).toBe(controller.signal.reason);
    });
}

test('late body completion after abort cannot return a success', async () => {
    const controller = new AbortController();
    const response = Response.json({});
    response.json = async () => { controller.abort(); return {approved: true}; };
    globalThis.fetch = async () => response;
    await expect(requestJson('/synthetic', {signal: controller.signal})).rejects.toMatchObject({name: 'AbortError'});
});

test('AbortError without an explicit signal is preserved', async () => {
    const abort = new DOMException('Aborted', 'AbortError');
    globalThis.fetch = async () => { throw abort; };
    await expect(requestJson('/synthetic')).rejects.toBe(abort);
});

test('safe display uses caller fallbacks for arbitrary errors and thrown values', () => {
    for (const error of [new Error(sensitive), sensitive, null, {message: sensitive}]) {
        expect(getApiErrorMessage(error, 'Safe caller fallback')).toBe('Safe caller fallback');
    }
    expect(getApiErrorMessage(new ApiError(409, 'Reviewed message'), 'fallback')).toBe('Reviewed message');
    expect(new ApiError(0, 'Network').kind).toBe('network');
    expect(new ApiError(409, 'Conflict').kind).toBe('http');
});

test('existing apiGet signature and success behavior remain available', async () => {
    respond(200, '[{"id":"synthetic"}]');
    await expect(apiGet('/synthetic')).resolves.toEqual([{id: 'synthetic'}]);
});


const mappingRequest = {lightspeedPartNumber: 'SYNTHETIC-PART', shopifySku: 'SYNTHETIC-SKU'};
const lightspeedFile = new File(['Part Number,Description,Qty\nSYNTHETIC-PART,Test,7\n'], 'lightspeed.csv');
const shopifyFile = new File(['SKU,Location,On hand (current)\nSYNTHETIC-SKU,Ottawa,2\n'], 'shopify.csv');
const mappingId = '04f0ad48-503a-4ac1-b89c-8bcf42dbd38d';
const mapping = {...mappingRequest, id: mappingId, isVerified: false,
    createdAt: '2026-12-01T01:02:03.123456Z', updatedAt: '2026-12-01T01:02:03.123456Z'};
const publicClients = [
    {name: 'apiGet', path: '/synthetic', invoke: () => apiGet('/synthetic')},
    {name: 'history', path: '/api/reconciliation/history', invoke: () => getReconciliationHistory(requestJson)},
    {name: 'mapping list', path: '/api/sku-mappings', invoke: () => getSkuMappings(requestJson)},
    {name: 'mapping detail', path: '/api/sku-mappings/' + mappingId, invoke: () => getSkuMapping(requestJson, mappingId)},
    {name: 'mapping creation', path: '/api/sku-mappings', method: 'POST', invoke: () => createSkuMapping(requestJson, mappingRequest)},
    {name: 'mapping verification', path: '/api/sku-mappings/' + mappingId + '/verify', method: 'PATCH', invoke: () => verifySkuMapping(requestJson, mappingId)},
    {name: 'reconciliation', path: '/api/reconciliation?detailed=true', method: 'POST', invoke: () => runReconciliation(requestJson, lightspeedFile, shopifyFile)},
];

for (const client of publicClients) {
    test(`${client.name} preserves its request contract and response`, async () => {
        const result = client.name === 'mapping list' ? [mapping] :
            client.name === 'mapping verification' ? {...mapping, isVerified: true} :
            client.name.startsWith('mapping ') ? mapping : {id: 'synthetic', quantity: 0, approved: null};
        let calls = 0;
        globalThis.fetch = async (path, options) => {
            calls++;
            expect(path).toBe(client.path);
            expect(options?.method ?? 'GET').toBe('method' in client ? client.method : 'GET');
            const headers = new Headers(options?.headers);
            expect(headers.get('Accept')).toBe(client.name === 'reconciliation' ? '*/*' : 'application/json');
            if (client.name === 'mapping creation') {
                expect(headers.get('Content-Type')).toBe('application/json');
                expect(options?.body).toBe(JSON.stringify(mappingRequest));
            } else {
                expect(headers.has('Content-Type')).toBe(false);
                if (client.name === 'reconciliation') {
                    expect(options?.body).toBeInstanceOf(FormData);
                    const form = options?.body as FormData;
                    expect([...form.keys()]).toEqual(['lightspeedFile', 'shopifyFile']);
                    expect(form.get('lightspeedFile')).toBe(lightspeedFile);
                    expect(form.get('shopifyFile')).toBe(shopifyFile);
                } else expect(options?.body).toBeUndefined();
            }
            return Response.json(result, {status: client.name === 'mapping creation' ? 201 : 200});
        };
        await expect(client.invoke()).resolves.toEqual(result);
        expect(calls).toBe(1);
    });

    test(`${client.name} uses shared safe HTTP, network, and invalid-response handling without retries`, async () => {
        for (const status of [400, 401, 403, 404, 409, 503, 500]) {
            let calls = 0;
            globalThis.fetch = async () => {
                calls++;
                return Response.json({error: sensitive}, {status});
            };
            const error: unknown = await client.invoke().catch((error: unknown) => error);
            expect(error).toBeInstanceOf(ApiError);
            expect(error).toMatchObject({status, kind: 'http'});
            expect(getApiErrorMessage(error, 'fallback')).not.toContain('SYNTHETIC-NEVER-DISPLAY');
            expect(calls).toBe(1);
        }
        for (const body of ['', '<html>synthetic error</html>', '{invalid']) {
            respond(400, body);
            await expect(client.invoke()).rejects.toMatchObject({status: 400, kind: 'http'});
        }
        respond(200, '{invalid');
        await expect(client.invoke()).rejects.toMatchObject({status: 200, kind: 'invalid-response'});
        let calls = 0;
        globalThis.fetch = async () => { calls++; throw new Error(sensitive); };
        await expect(client.invoke()).rejects.toMatchObject({status: 0, kind: 'network'});
        expect(calls).toBe(1);
    });
}

test('migrated reconciliation and mapping clients retain supported validation and conflict messages', async () => {
    respond(400, JSON.stringify({error: "Invalid quantity 'abc' for SKU 'SYNTHETIC-SKU' at CSV row 2."}));
    await expect(runReconciliation(requestJson, lightspeedFile, shopifyFile)).rejects.toMatchObject({
        status: 400, message: 'Invalid quantity for SKU at CSV row 2. Enter a whole number within the supported range.',
    });
    respond(409, JSON.stringify({error: 'This Lightspeed part number is already mapped.'}));
    await expect(createSkuMapping(requestJson, mappingRequest)).rejects.toMatchObject({
        status: 409, message: 'This Lightspeed part number is already mapped.',
    });
    respond(404, JSON.stringify({error: 'SKU mapping not found.'}));
    await expect(verifySkuMapping(requestJson, 'synthetic')).rejects.toMatchObject({status: 404, message: 'SKU mapping not found.'});
});

for (const phase of ['before fetch', 'during fetch', 'during body reading'] as const) {
    test(`migrated reconciliation preserves cancellation ${phase}`, async () => {
        const controller = new AbortController();
        let calls = 0;
        if (phase === 'before fetch') controller.abort();
        globalThis.fetch = async (_path, options) => {
            calls++;
            expect(options?.signal).toBe(controller.signal);
            if (phase === 'during fetch') {
                controller.abort();
                throw controller.signal.reason;
            }
            const response = Response.json({});
            response.json = async () => {
                controller.abort();
                throw controller.signal.reason;
            };
            return response;
        };
        await expect(runReconciliation(requestJson, lightspeedFile, shopifyFile, controller.signal))
            .rejects.toMatchObject({name: 'AbortError'});
        expect(calls).toBe(phase === 'before fetch' ? 0 : 1);
    });
}


for (const field of ['SKU', 'part number']) {
    test(`recognizes the safe backend quantity message for ${field}`, async () => {
        const message = `Invalid quantity for ${field} at CSV row 2. Enter a whole number within the supported range.`;
        respond(400, JSON.stringify({error: message}));
        expect((await failure(400, 'http')).message).toBe(message);
    });
}
test('recognizes the safe backend option alias message', async () => {
    const message = 'Shopify CSV contains conflicting option column aliases. Keep only one header for each field.';
    respond(400, JSON.stringify({error: message}));
    expect((await failure(400, 'http')).message).toBe(message);
});

test('create refuses an acknowledgement missing the verification flag', async () => {
    respond(201, JSON.stringify({...mapping, isVerified: undefined}));
    await expect(createSkuMapping(requestJson, mappingRequest)).rejects.toMatchObject({kind: 'invalid-response'});
});

test('a truthy numeric ID cannot acknowledge a create', async () => {
    respond(201, JSON.stringify({...mapping, id: 1}));
    await expect(createSkuMapping(requestJson, mappingRequest)).rejects.toMatchObject({kind: 'invalid-response'});
});

test('verification requires the requested row identity and true state', async () => {
    respond(200, JSON.stringify({...mapping, isVerified: true, id: '15390f8c-32b3-4645-868a-6b2973533543'}));
    await expect(verifySkuMapping(requestJson, mappingId)).rejects.toMatchObject({kind: 'invalid-response'});
});

test('mapping list rejects a matching row beside a malformed row', async () => {
    respond(200, JSON.stringify([mapping, {...mapping, id: true}]));
    await expect(getSkuMappings(requestJson)).rejects.toMatchObject({kind: 'invalid-response'});
});

test('creation and reads enforce their own success status', async () => {
    respond(200, JSON.stringify(mapping));
    await expect(createSkuMapping(requestJson, mappingRequest)).rejects.toMatchObject({kind: 'invalid-response'});
    respond(201, JSON.stringify(mapping));
    await expect(getSkuMapping(requestJson, mappingId)).rejects.toMatchObject({kind: 'invalid-response'});
});

const referenceId = '0123456789abcdef0123456789abcdef';
for (const [name, status, code, header, operation, accepted] of [
    ['duplicate', 409, 'mapping_conflict', referenceId, 'create', true],
    ['unrelated write', 409, 'mapping_conflict', referenceId, 'verify', false],
    ['missing row', 404, 'mapping_not_found', referenceId, 'verify', true],
    ['wrong operation', 404, 'mapping_not_found', referenceId, 'create', false],
    ['missing header', 409, 'mapping_conflict', '', 'create', false],
    ['contradictory reference', 409, 'mapping_conflict', '1'.repeat(32), 'create', false],
    ['legacy status', 409, undefined, referenceId, 'create', false],
    ['generic rejection', 400, 'request_invalid', referenceId, 'create', false],
    ['required', 400, 'mapping_identifiers_required', referenceId, 'create', true],
    ['too long', 400, 'mapping_identifier_too_long', referenceId, 'create', true],
] as const) {
    test('write evidence: '+name, async () => {
        globalThis.fetch = async () => Response.json({error: 'synthetic', code, correlationId: referenceId},
            {status, headers: header ? {'X-Correlation-ID':header} : {}});
        const error = await requestJson('/api/sku-mappings').catch((err: unknown) => err);
        expect(error).toBeInstanceOf(ApiError);
        expect(rejectedWrite(error, operation)).toBe(accepted);
    });
}

test('mapping responses reject invalid contract fields and inconsistent verification', async () => {
    for (const patch of [
        {id: ''}, {id: 'bad'}, {id:'00000000-0000-0000-0000-000000000000'}, {isVerified: 1},
        {lightspeedPartNumber: ' '}, {shopifySku: 45}, {shopifySku: 'a'.repeat(256)}, {updatedAt: null},
        {createdAt:'2026-02-30T11:11:11Z'}, {createdAt:''},
    ]) {
        respond(200, JSON.stringify([{...mapping, ...patch}]));
        await expect(getSkuMappings(requestJson)).rejects.toMatchObject({kind:'invalid-response'});
    }
    for (const rows of [mapping, null, [mapping,mapping], [mapping,{...mapping,shopifySku:'unrelated'}]]) {
        respond(200, JSON.stringify(rows));
        await expect(getSkuMappings(requestJson)).rejects.toMatchObject({kind:'invalid-response'});
    }
    respond(201, JSON.stringify({...mapping, isVerified:true}));
    await expect(createSkuMapping(requestJson,mappingRequest)).rejects.toMatchObject({kind:'invalid-response'});
    respond(201, JSON.stringify({...mapping, shopifySku:'other'}));
    await expect(createSkuMapping(requestJson,mappingRequest)).rejects.toMatchObject({kind:'invalid-response'});
    respond(200, JSON.stringify(mapping));
    await expect(verifySkuMapping(requestJson,mappingId)).rejects.toMatchObject({kind:'invalid-response'});
    respond(200, JSON.stringify({...mapping,isVerified:true}), 'text/html');
    await expect(verifySkuMapping(requestJson,mappingId)).rejects.toMatchObject({kind:'invalid-response'});
});

test('one source may display a reference but cannot prove a mapping rejection', async () => {
    respond(409, JSON.stringify({error:'synthetic',code:'mapping_conflict',correlationId:referenceId}));
    const error = await createSkuMapping(requestJson, mappingRequest).catch((e:unknown) => e);
    expect(error).toMatchObject({status:409,code:'mapping_conflict',correlationId:referenceId});
    expect(rejectedWrite(error,'create')).toBe(false);
});

test('unusual caller ids remain URL encoded even when the server declines the request', async () => {
    const seen: string[] = [];
    globalThis.fetch = async url => {
        seen.push(String(url));
        return Response.json({error:'synthetic'}, {status:404});
    };
    await expect(getSkuMapping(requestJson,'synthetic/id')).rejects.toMatchObject({status:404});
    await expect(verifySkuMapping(requestJson,'synthetic/id')).rejects.toMatchObject({status:404});
    expect(seen).toEqual(['/api/sku-mappings/synthetic%2Fid','/api/sku-mappings/synthetic%2Fid/verify']);
});
