import {expect, test} from '@playwright/test';
import {ApiError, getApiErrorDisplay, requestJson} from '../src/api/client';

// Client-level tests: all requests are stubbed; no browser or backend is used.
const nativeFetch = globalThis.fetch;
const secret = 'SYNTHETIC-METADATA-SECRET';
const reference = '0123456789abcdef0123456789abcdef';
const otherReference = 'fedcba9876543210fedcba9876543210';
test.afterEach(() => { globalThis.fetch = nativeFetch; });
function respond(status: number, body: unknown, header?: string) {
    globalThis.fetch = async () => Response.json(body, {status,
        headers: header === undefined ? {} : {'X-Correlation-ID': header}});
}
async function failure() {
    const result: unknown = await requestJson('/synthetic').catch((error: unknown) => error);
    expect(result).toBeInstanceOf(ApiError);
    const error = result as ApiError;
    expect(JSON.stringify(getApiErrorDisplay(error, 'Safe fallback'))).not.toContain(secret);
    return error;
}
const pairs = [
    [401, 'invalid_credentials'], [409, 'already_authenticated'], [429, 'login_rate_limited'],
    [400, 'csrf_invalid'], [400, 'https_required'], [401, 'authentication_required'], [403, 'access_denied'],
    [400, 'request_invalid'], [400, 'csv_empty'], [400, 'csv_too_large'], [400, 'csv_file_type_invalid'],
    [400, 'csv_invalid'], [400, 'inventory_data_invalid'], [400, 'reconciliation_conflict'],
    [400, 'mapping_identifiers_required'], [400, 'mapping_identifier_too_long'],
    [404, 'route_not_found'], [404, 'mapping_not_found'], [404, 'reconciliation_run_not_found'],
    [405, 'method_not_allowed'], [409, 'mapping_conflict'], [413, 'request_too_large'],
    [415, 'unsupported_media_type'], [500, 'internal_error'], [503, 'database_unavailable'],
] as const;
for (const [status, code] of pairs) {
    test(`recognizes ${status}/${code} without trusting server text`, async () => {
        respond(status, {error: secret, code, correlationId: reference}, reference);
        const error = await failure();
        expect(error).toMatchObject({status, kind: 'http', code, correlationId: reference});
        expect(error.message).not.toContain(secret);
    });
    test(`rejects ${code} with the wrong HTTP status`, async () => {
        respond(status === 400 ? 409 : 400, {error: 'Only CSV files are supported.', code});
        const error = await failure();
        expect(error.code).toBeUndefined(); expect(error.message).not.toBe('Only CSV files are supported.');
    });
}
for (const status of [400, 401, 403, 404, 409, 413, 415, 500, 503]) {
    test(`unknown code at HTTP ${status} cannot downgrade into legacy handling`, async () => {
        respond(status, {error: 'Only CSV files are supported.', code: 'future_unknown_code'});
        const error = await failure();
        expect(error.code).toBeUndefined(); expect(error.message).not.toBe('Only CSV files are supported.');
    });
}
for (const [name, code] of [
    ['null', null], ['number', 42], ['object', {}], ['array', []], ['empty', ''], ['uppercase', 'CSV_INVALID'],
    ['long', 'a'.repeat(65)], ['hyphen', 'csv-invalid'], ['prototype', '__proto__'],
    ['constructor', 'constructor'], ['sensitive', secret],
] as const) {
    test(`malformed code ${name} uses the safe fallback`, async () => {
        respond(400, {error: 'Only CSV files are supported.', code});
        const error = await failure();
        expect(error.code).toBeUndefined(); expect(error.message).toContain('Check the input');
    });
}
for (const [status, message] of [
    [400, 'Only CSV files are supported.'], [404, 'SKU mapping not found.'],
    [409, 'This Lightspeed part number is already mapped.'],
] as const) {
    test(`legacy HTTP ${status} remains compatible`, async () => {
        respond(status, {error: message});
        const error = await failure();
        expect(error.message).toBe(message); expect(error.code).toBeUndefined(); expect(error.correlationId).toBeUndefined();
    });
}
const cases: {name: string; header?: string; bodyId?: unknown; expected?: string}[] = [
    {name: 'matching', header: reference, bodyId: reference, expected: reference},
    {name: 'header only', header: reference, expected: reference},
    {name: 'body only', bodyId: reference, expected: reference}, {name: 'absent'},
    {name: 'mismatch', header: reference, bodyId: otherReference},
    {name: 'invalid header', header: secret, bodyId: reference},
    {name: 'invalid body', header: reference, bodyId: secret},
    {name: 'null', header: reference, bodyId: null}, {name: 'number', bodyId: 42},
    {name: 'object', bodyId: {id: reference}}, {name: 'uppercase', bodyId: reference.toUpperCase()},
    {name: 'trailing newline', bodyId: `${reference}\n`}, {name: 'whitespace', bodyId: ` ${reference}`}, {name: 'empty header', header: '', bodyId: reference},
    {name: 'oversized', bodyId: reference.repeat(2)},
];
for (const scenario of cases) {
    test(`reference ${scenario.name} obeys strict agreement`, async () => {
        const body: Record<string, unknown> = {error: secret, code: 'internal_error'};
        if ('bodyId' in scenario) body.correlationId = scenario.bodyId;
        respond(500, body, scenario.header);
        const error = await failure();
        expect(error.correlationId).toBe(scenario.expected);
        expect(getApiErrorDisplay(error, 'fallback').correlationId).toBe(scenario.expected);
    });
}
for (const body of [null, [], {error: 42, code: 'csv_empty'}, {code: 'csv_empty'}, {error: '', code: 'csv_empty'}]) {
    test(`malformed envelope ${JSON.stringify(body)} cannot select a message`, async () => {
        respond(400, body);
        const error = await failure();
        expect(error.code).toBeUndefined(); expect(error.message).toContain('Check the input');
    });
}
test('invalid envelope with an ID cannot override a valid header', async () => {
    respond(400, {error: 42, correlationId: reference, code: 'csv_empty'}, reference);
    expect((await failure()).correlationId).toBeUndefined();
});
for (const field of ['SKU', 'part number']) {
    test(`coded inventory validation preserves reviewed ${field} row details only`, async () => {
        const message = `Invalid quantity for ${field} at CSV row 12. Enter a whole number within the supported range.`;
        respond(400, {error: message, code: 'inventory_data_invalid'});
        expect((await failure()).message).toBe(message);
        respond(400, {error: 'Only CSV files are supported.', code: 'inventory_data_invalid'});
        expect((await failure()).message).toContain('inventory input is invalid');
    });
}
test('successful requests do not expose header metadata as errors', async () => {
    respond(200, {approved: 0}, reference);
    await expect(requestJson('/synthetic')).resolves.toEqual({approved: 0});
    expect(getApiErrorDisplay(new Error(secret), 'Safe fallback')).toEqual({message: 'Safe fallback', correlationId: undefined});
});
test('invalid successful JSON can keep a valid header reference for the failed parse', async () => {
    globalThis.fetch = async () => new Response('{invalid', {status: 200, headers: {'X-Correlation-ID': reference}});
    expect(await failure()).toMatchObject({kind: 'invalid-response', correlationId: reference});
});
test('non-JSON failure can use a valid header without displaying the body', async () => {
    globalThis.fetch = async () => new Response(`<pre>${secret}</pre>`, {status: 503,
        headers: {'Content-Type': 'text/html', 'X-Correlation-ID': reference}});
    expect((await failure()).correlationId).toBe(reference);
});
test('constructor compatibility and independent metadata validation are preserved', () => {
    expect(new ApiError(400, 'Reviewed').kind).toBe('http');
    const error = new ApiError(400, 'Reviewed', 'http', {code: secret, correlationId: secret});
    expect(error.code).toBeUndefined(); expect(error.correlationId).toBeUndefined();
    const network = new ApiError(0, 'Network', 'network', {code: 'internal_error', correlationId: reference});
    expect(network.code).toBeUndefined(); expect(network.correlationId).toBeUndefined();
});
test('metadata parsing preserves cancellation during a server-error body read', async () => {
    const controller = new AbortController();
    const response = Response.json({error: secret, code: 'database_unavailable'});
    response.json = async () => { controller.abort(); throw controller.signal.reason; };
    globalThis.fetch = async () => response;
    await expect(requestJson('/synthetic', {signal: controller.signal})).rejects.toMatchObject({name: 'AbortError'});
    await expect(requestJson('/synthetic', {signal: controller.signal})).rejects.toBe(controller.signal.reason);
});
