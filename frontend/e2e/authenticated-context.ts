import type {APIRequestContext, BrowserContext, Route} from '@playwright/test';

const csrfHeader = 'X-CSRF-Token';
const safeMethods = ['GET', 'HEAD', 'OPTIONS', 'TRACE'];
const sessions = new WeakMap<BrowserContext, {origin: string; token: string; autoCsrf: boolean}>();

function apiUrl(url: string, origin: string) {
    const destination = new URL(url, origin);
    if (destination.origin !== origin || !destination.pathname.startsWith('/api/')) {
        throw new Error('Authenticated fixture requests must stay inside the isolated API.');
    }
    return destination;
}

function csrfHeaders(
    context: BrowserContext, url: URL, method: string, headers: Record<string, string>,
) {
    const session = sessions.get(context);
    if (!session?.autoCsrf || url.origin !== session.origin || !url.pathname.startsWith('/api/') ||
        safeMethods.includes(method.toUpperCase()) ||
        Object.keys(headers).some(name => name.toLowerCase() === csrfHeader.toLowerCase())) return headers;
    return {...headers, [csrfHeader]: session.token};
}

type RequestOptions = NonNullable<Parameters<APIRequestContext['fetch']>[1]>;

async function requestApi(context: BrowserContext, origin: string, url: string, options: RequestOptions = {}) {
    const destination = apiUrl(url, origin);
    try {
        return await context.request.fetch(destination.href, {...options, maxRedirects: 0});
    } catch {
        throw new Error(`The isolated API request did not complete (${options.method ?? 'GET'}).`);
    }
}

export type InventoryRequest = Pick<APIRequestContext, 'get' | 'post' | 'patch'>;

export function inventoryRequest(context: BrowserContext, origin: string): InventoryRequest {
    const send = (method: string) => (url: string, options: RequestOptions = {}) =>
        requestApi(context, origin, url, {
            ...options, method, headers: csrfHeaders(context, apiUrl(url, origin), method, options.headers ?? {}),
        });
    return {get: send('GET'), post: send('POST'), patch: send('PATCH')};
}

async function antiforgeryToken(context: BrowserContext, origin: string) {
    const response = await requestApi(context, origin, '/api/auth/antiforgery');
    if (response.status() !== 200) throw new Error(`Test CSRF issuance returned HTTP ${response.status()}.`);
    let token: unknown;
    try {
        token = (await response.json()).requestToken;
    } catch {
        throw new Error('Test CSRF issuance returned invalid JSON.');
    }
    if (typeof token !== 'string' || !token) throw new Error('Test CSRF issuance returned no token.');
    return token;
}

export async function withAuthenticatedSession(
    context: BrowserContext, origin: string, autoCsrf: boolean, provide: () => Promise<void>,
) {
    const username = process.env.DEALERSYNC_E2E_USERNAME;
    const password = process.env.DEALERSYNC_E2E_PASSWORD;
    if (!username || !password) throw new Error('Start the isolated E2E runner to provision a synthetic account.');

    const anonymousToken = await antiforgeryToken(context, origin);
    const login = await requestApi(context, origin, '/api/auth/login', {
        method: 'POST', headers: {[csrfHeader]: anonymousToken}, data: {username, password},
    });
    if (login.status() !== 200) throw new Error(`Test login returned HTTP ${login.status()}.`);
    const token = await antiforgeryToken(context, origin);
    sessions.set(context, {origin, token, autoCsrf});
    let logoutStatus: number;
    try {
        await provide();
    } finally {
        sessions.delete(context);
        const logout = await requestApi(context, origin, '/api/auth/logout', {
            method: 'POST', headers: {[csrfHeader]: token},
        });
        logoutStatus = logout.status();
    }
    if (logoutStatus !== 204) throw new Error(`Test logout returned HTTP ${logoutStatus}.`);
}

async function routeHeaders(route: Route, context: BrowserContext) {
    const request = route.request();
    const original = await request.allHeaders();
    return csrfHeaders(context, new URL(request.url()), request.method(), original);
}

export async function continueInventoryRoute(route: Route, context: BrowserContext) {
    const request = route.request();
    const original = await request.allHeaders();
    const headers = csrfHeaders(context, new URL(request.url()), request.method(), original);
    await route.continue(headers === original ? undefined : {headers});
}

export async function fetchAuthorized(route: Route) {
    const context = route.request().frame().page().context();
    const session = sessions.get(context);
    if (!session) throw new Error('Authenticated route forwarding requires the inventory fixture.');
    apiUrl(route.request().url(), session.origin);
    try {
        return await route.fetch({headers: await routeHeaders(route, context), maxRedirects: 0});
    } catch {
        throw new Error('The isolated upstream request did not complete.');
    }
}
