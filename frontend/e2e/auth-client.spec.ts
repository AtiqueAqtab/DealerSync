import {expect, test} from '@playwright/test';
import {AuthTransport} from '../src/api/auth';
import {ApiError, requestNoContent} from '../src/api/client';

const originalFetch = globalThis.fetch;
const origin = 'https://127.0.0.1:1234';
const session = {username: 'synthetic', idleExpiresAt: '2026-12-12T12:30:00+00:00',
    absoluteExpiresAt: '2026-12-12T23:00:00+00:00'};
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    Response.json(body, {status, headers});
const token = (value = 'synthetic_token') => json({requestToken: value});

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => { resolve = done; });
    return {promise, resolve};
}

test.beforeEach(() => { globalThis.fetch = async () => { throw new Error('unexpected request'); }; });
test.afterEach(() => { globalThis.fetch = originalFetch; });

test('session response is validated and only reviewed fields are retained', async () => {
    globalThis.fetch = async (path, options) => {
        expect(path).toBe('/api/auth/session');
        expect(options).toMatchObject({mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store'});
        return json({...session, sessionId: 'synthetic-extra', password: 'synthetic-extra'});
    };
    expect(await new AuthTransport(origin).readSession()).toEqual(session);
});

for (const [name, body] of [
    ['missing username', {...session, username: undefined}],
    ['empty username', {...session, username: ''}],
    ['invalid deadline', {...session, idleExpiresAt: 'later'}],
    ['inverted deadlines', {...session, idleExpiresAt: '2027-01-01T00:00:00Z'}],
    ['array', [session]],
    ['null', null],
] as const) {
    test(`rejects ${name} in a successful session response`, async () => {
        globalThis.fetch = async () => json(body);
        await expect(new AuthTransport(origin).readSession()).rejects.toMatchObject({kind: 'invalid-response', status: 200});
    });
}

test('auth JSON requires status 200 and a JSON content type', async () => {
    for (const response of [json(session, 201), new Response(JSON.stringify(session), {status: 200})]) {
        globalThis.fetch = async () => response;
        await expect(new AuthTransport(origin).readSession()).rejects.toMatchObject({kind: 'invalid-response'});
    }
});

for (const value of ['', null, 'a b', 'x'.repeat(4097)]) {
    test(`invalid CSRF token shape is rejected (case ${String(value).length})`, async () => {
        globalThis.fetch = async () => json({requestToken: value});
        await expect(new AuthTransport(origin).tokenForRequest()).rejects.toMatchObject({kind: 'invalid-response'});
    });
}

test('login rotates token and logout accepts only 204 without reading JSON', async () => {
    const calls: string[] = [];
    let tokens = 0;
    globalThis.fetch = async (path, options) => {
        calls.push(String(path));
        if (path === '/api/auth/antiforgery') return token('token_' + ++tokens);
        expect(new Headers(options?.headers).get('X-CSRF-Token') === 'token_' + tokens).toBe(true);
        if (path === '/api/auth/login') {
            expect(options?.body === JSON.stringify({username: 'synthetic', password: 'fake'})).toBe(true);
            expect(options).toMatchObject({method: 'POST', redirect: 'error'});
            return json(session);
        }
        return new Response(null, {status: 204});
    };
    const transport = new AuthTransport(origin);
    await transport.login({username: 'synthetic', password: 'fake'});
    await transport.logout();
    expect(calls).toEqual(['/api/auth/antiforgery', '/api/auth/login', '/api/auth/antiforgery', '/api/auth/logout']);
    globalThis.fetch = async () => json({});
    await expect(requestNoContent('/api/auth/logout')).rejects.toMatchObject({kind: 'invalid-response'});
});

for (const value of ['1', '60', '0', '61', '-1', '3.5', 'Wed, 21 Oct 2026 07:28:00 GMT', '1, 2']) {
    test(`login rate metadata validates Retry-After ${value}`, async () => {
        globalThis.fetch = async () => json({error: 'synthetic-secret', code: 'login_rate_limited'}, 429, {'Retry-After': value});
        const error = await new AuthTransport(origin).readSession().catch(e => e as ApiError);
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).retryAfterSeconds).toBe(value === '1' || value === '60' ? Number(value) : undefined);
        expect((error as ApiError).message).not.toContain('synthetic-secret');
    });
}

test('Retry-After does not escape unrelated errors', async () => {
    globalThis.fetch = async () => json({error: 'unknown', code: 'database_unavailable'}, 503, {'Retry-After': '10'});
    await expect(new AuthTransport(origin).readSession()).rejects.toMatchObject({retryAfterSeconds: undefined});
});

test('only same-origin business paths are accepted, with redirects prohibited', async () => {
    let calls = 0;
    globalThis.fetch = async () => { calls++; return json({}); };
    const auth = new AuthTransport(origin);
    for (const path of ['https://external.invalid/api/x', '//external.invalid/api/x', '/api/../outside',
        '/api/auth/login', '/api/AUTH/logout', '/api/%61uth/login', 'http://127.0.0.1:1234/api/x',
        '/api/auth%2flogin']) {
        await expect(auth.request(path, {method: 'POST'})).rejects.toThrow();
    }
    expect(calls).toBe(0);
});

test('safe reads omit CSRF and multipart writes retain body and browser-managed headers', async () => {
    const form = new FormData();
    form.set('file', new Blob(['synthetic']), 'test.csv');
    globalThis.fetch = async (path, options) => {
        if (path === '/api/auth/antiforgery') return token();
        const headers = new Headers(options?.headers);
        if (options?.method === 'POST') {
            expect(options.body === form).toBe(true);
            expect(headers.has('Content-Type')).toBe(false);
            expect(headers.has('X-CSRF-Token')).toBe(true);
        } else expect(headers.has('X-CSRF-Token')).toBe(false);
        expect(options?.redirect).toBe('error');
        return json({});
    };
    const auth = new AuthTransport(origin);
    await auth.request('/api/reconciliation', {headers: {'X-CSRF-Token': 'caller-value'}});
    await auth.request('/api/reconciliation', {method: 'POST', body: form});
});

test('concurrent token waiters coalesce and caller cancellation leaves the peer alive', async () => {
    const response = deferred<Response>();
    let requests = 0;
    globalThis.fetch = async () => { requests++; return response.promise; };
    const auth = new AuthTransport(origin);
    const cancelled = new AbortController();
    const one = auth.tokenForRequest(cancelled.signal);
    const two = auth.tokenForRequest();
    cancelled.abort();
    await expect(one).rejects.toMatchObject({name: 'AbortError'});
    response.resolve(token());
    await expect(two).resolves.toBe('synthetic_token');
    expect(requests).toBe(1);
});

test('obsolete token responses cannot overwrite the next generation or race cookie issuance', async () => {
    const started = deferred<void>();
    const obsolete = deferred<Response>();
    let requests = 0;
    globalThis.fetch = async () => {
        if (++requests === 1) { started.resolve(); return obsolete.promise; }
        return token('current');
    };
    const auth = new AuthTransport(origin);
    const first = auth.tokenForRequest();
    await started.promise;
    auth.invalidate();
    const next = auth.tokenForRequest();
    await expect(first).rejects.toMatchObject({name: 'AbortError'});
    expect(requests).toBe(1);
    obsolete.resolve(token('obsolete'));
    await expect(next).resolves.toBe('current');
    await expect(auth.tokenForRequest()).resolves.toBe('current');
    expect(requests).toBe(2);
});

test('csrf rejection is never replayed and next manual request obtains a new token', async () => {
    let issued = 0, writes = 0;
    globalThis.fetch = async path => {
        if (path === '/api/auth/antiforgery') return token('token_' + ++issued);
        return ++writes === 1 ? json({error: 'invalid', code: 'csrf_invalid'}, 400) : json({});
    };
    const auth = new AuthTransport(origin);
    await expect(auth.request('/api/sku-mappings', {method: 'POST'})).rejects.toMatchObject({code: 'csrf_invalid'});
    expect(writes).toBe(1);
    await auth.request('/api/sku-mappings', {method: 'POST'});
    expect([issued, writes]).toEqual([2, 2]);
});

test('invalidation rejects a late parsed protected response', async () => {
    const started = deferred<void>();
    const body = deferred<unknown>();
    globalThis.fetch = async () => {
        const result = json({});
        result.json = () => { started.resolve(); return body.promise; };
        return result;
    };
    const auth = new AuthTransport(origin);
    const result = auth.request('/api/sku-mappings');
    await started.promise;
    auth.invalidate();
    body.resolve({old: true});
    await expect(result).rejects.toMatchObject({name: 'AbortError'});
});

test('impossible calendar day cannot authenticate a session response', async () => {
    globalThis.fetch = async () => json({...session, idleExpiresAt: '2026-11-31T12:00:00Z'});
    await expect(new AuthTransport(origin).readSession()).rejects.toMatchObject({kind: 'invalid-response'});
});

test('failed token acquisition can be retried explicitly without reusing a rejected promise', async () => {
    let requests = 0;
    globalThis.fetch = async () => ++requests === 1
        ? json({error: 'unavailable', code: 'database_unavailable'}, 503) : token();
    const auth = new AuthTransport(origin);
    await expect(auth.tokenForRequest()).rejects.toMatchObject({status: 503});
    await expect(auth.tokenForRequest()).resolves.toBe('synthetic_token');
    expect(requests).toBe(2);
});

for (const [name, idleExpiresAt, absoluteExpiresAt, valid] of [
    ['one tick inverted', '2026-12-12T12:00:00.1234568Z', '2026-12-12T12:00:00.1234567Z', false],
    ['equal at seven digits', '2026-12-12T12:00:00.1234567Z', '2026-12-12T12:00:00.1234567Z', true],
    ['one tick earlier', '2026-12-12T12:00:00.0000001Z', '2026-12-12T12:00:00.0000002Z', true],
    ['missing fraction sorts before a tick', '2026-12-12T12:00:00Z', '2026-12-12T12:00:00.0000001Z', true],
    ['offset crosses midnight', '2026-12-13T01:30:00.1+02:30', '2026-12-12T23:00:00.1000000Z', true],
    ['inverted across offsets', '2026-12-12T18:00:00.1000001-05:00', '2026-12-12T23:00:00.1Z', false],
] as const) {
    test(`session deadline comparison: ${name}`, async () => {
        const body = {...session, idleExpiresAt, absoluteExpiresAt};
        globalThis.fetch = async () => json(body);
        const result = new AuthTransport(origin).readSession();
        if (valid) await expect(result).resolves.toEqual(body);
        else await expect(result).rejects.toMatchObject({kind: 'invalid-response'});
    });
}
