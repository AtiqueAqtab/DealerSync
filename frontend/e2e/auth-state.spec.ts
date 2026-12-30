import {expect, test} from '@playwright/test';
import {AuthTransport} from '../src/api/auth';
import {AuthController} from '../src/features/auth/AuthController';

const originalFetch = globalThis.fetch;
const session = {username: 'synthetic', idleExpiresAt: '2026-12-12T12:30:00Z',
    absoluteExpiresAt: '2026-12-12T23:00:00Z'};
const credentials = {username: 'synthetic', password: 'test-only'};
const json = (body: unknown, status = 200) => Response.json(body, {status});
const error = (status: number, code: string) => json({error: 'synthetic-secret', code}, status);
const anonymous = () => error(401, 'authentication_required');
const token = () => json({requestToken: 'synthetic_token'});
const create = () => new AuthController(new AuthTransport('https://127.0.0.1:1234'));

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => { resolve = done; });
    return {promise, resolve};
}

test.beforeEach(() => { globalThis.fetch = async () => { throw new Error('unexpected request'); }; });
test.afterEach(() => { globalThis.fetch = originalFetch; });

test('startup blocks protected requests until session and token are confirmed', async () => {
    const response = deferred<Response>();
    globalThis.fetch = async path => path === '/api/auth/session' ? response.promise : token();
    const auth = create();
    expect(auth.getSnapshot().kind).toBe('checking');
    const start = auth.start();
    await expect(auth.request('/api/sku-mappings')).rejects.toMatchObject({code: 'authentication_required'});
    response.resolve(json(session));
    await start;
    expect(auth.getSnapshot()).toMatchObject({kind: 'authenticated', session});
});

test('anonymous startup makes no token request', async () => {
    const calls: string[] = [];
    globalThis.fetch = async path => { calls.push(String(path)); return anonymous(); };
    const auth = create();
    await auth.start();
    expect(auth.getSnapshot().kind).toBe('anonymous');
    expect(calls).toEqual(['/api/auth/session']);
});

test('database outage and malformed session remain uncertain, followed by confirmed recovery', async () => {
    let phase = 0;
    globalThis.fetch = async path => path === '/api/auth/antiforgery' ? token() :
        phase === 0 ? error(503, 'database_unavailable') : phase === 1 ? json({}) : json(session);
    const auth = create();
    await auth.start();
    expect(auth.getSnapshot()).toMatchObject({kind: 'unavailable', recovery: 'session'});
    phase++;
    await auth.checkSession();
    expect(auth.getSnapshot().kind).toBe('unavailable');
    phase++;
    await auth.checkSession();
    expect(auth.getSnapshot()).toMatchObject({kind: 'authenticated', session});
});

test('duplicate login submits once and rotates the token before unlocking protected requests', async () => {
    const calls: string[] = [];
    let signedIn = false;
    const pending = deferred<Response>();
    globalThis.fetch = async path => {
        calls.push(String(path));
        if (path === '/api/auth/session') return signedIn ? json(session) : anonymous();
        if (path === '/api/auth/antiforgery') return token();
        signedIn = true;
        return pending.promise;
    };
    const auth = create();
    await auth.start();
    const first = auth.login(credentials);
    const second = auth.login(credentials);
    expect(first).toBe(second);
    await expect(auth.request('/api/sku-mappings')).rejects.toMatchObject({code: 'authentication_required'});
    pending.resolve(json(session));
    await first;
    expect(auth.getSnapshot().kind).toBe('authenticated');
    expect(calls).toEqual(['/api/auth/session', '/api/auth/antiforgery', '/api/auth/login',
        '/api/auth/session', '/api/auth/antiforgery']);
});

for (const [status, code] of [[401, 'invalid_credentials'], [429, 'login_rate_limited'], [400, 'csrf_invalid']] as const) {
    test(`login rejection ${code} stays anonymous without a second attempt`, async () => {
        let writes = 0;
        globalThis.fetch = async path => {
            if (path === '/api/auth/session') return anonymous();
            if (path === '/api/auth/antiforgery') return token();
            writes++;
            return error(status, code);
        };
        const auth = create();
        await auth.start();
        await auth.login(credentials);
        expect(auth.getSnapshot().kind).toBe('anonymous');
        expect(JSON.stringify(auth.getSnapshot())).not.toContain('synthetic-secret');
        expect(writes).toBe(1);
    });
}

test('lost login response confirms the cookie but requires explicit continuation', async () => {
    let signedIn = false, writes = 0;
    globalThis.fetch = async path => {
        if (path === '/api/auth/session') return signedIn ? json(session) : anonymous();
        if (path === '/api/auth/antiforgery') return token();
        writes++;
        signedIn = true;
        throw new Error('synthetic transport error');
    };
    const auth = create();
    await auth.start();
    await auth.login(credentials);
    expect(auth.getSnapshot()).toMatchObject({kind: 'unavailable', recovery: 'login', session});
    await auth.continueSession();
    expect(auth.getSnapshot().kind).toBe('authenticated');
    expect(writes).toBe(1);
});

test('logout hides the workspace and coalesces concurrent attempts', async () => {
    const pending = deferred<Response>();
    let writes = 0;
    globalThis.fetch = async path => {
        if (path === '/api/auth/session') return json(session);
        if (path === '/api/auth/antiforgery') return token();
        writes++;
        return pending.promise;
    };
    const auth = create();
    await auth.start();
    const first = auth.logout();
    const second = auth.logout();
    expect(first).toBe(second);
    await expect(auth.request('/api/sku-mappings')).rejects.toMatchObject({code: 'authentication_required'});
    pending.resolve(new Response(null, {status: 204}));
    await first;
    expect(auth.getSnapshot().kind).toBe('anonymous');
    expect(writes).toBe(1);
});

test('unconfirmed logout remains hidden and requires explicit retry', async () => {
    let writes = 0;
    globalThis.fetch = async path => {
        if (path === '/api/auth/session') return json(session);
        if (path === '/api/auth/antiforgery') return token();
        if (++writes === 1) throw new Error('lost response');
        return new Response(null, {status: 204});
    };
    const auth = create();
    await auth.start();
    await auth.logout();
    expect(auth.getSnapshot()).toMatchObject({kind: 'unavailable', recovery: 'logout', session});
    await auth.checkSession();
    expect(auth.getSnapshot().kind).toBe('unavailable');
    expect(writes).toBe(1);
    await auth.logout();
    expect(auth.getSnapshot().kind).toBe('anonymous');
    expect(writes).toBe(2);
});

test('401 on protected data clears the generation and confirms anonymity', async () => {
    let signedIn = true;
    globalThis.fetch = async path => {
        if (path === '/api/auth/session') return signedIn ? json(session) : anonymous();
        if (path === '/api/auth/antiforgery') return token();
        return anonymous();
    };
    const auth = create();
    await auth.start();
    const previous = auth.getSnapshot().generation;
    signedIn = false;
    await expect(auth.request('/api/reconciliation/history')).rejects.toMatchObject({status: 401});
    expect(auth.getSnapshot()).toMatchObject({kind: 'anonymous', generation: previous + 1});
});

test('403 is an operation error and never checks or replaces the confirmed session', async () => {
    let reads = 0;
    globalThis.fetch = async path => {
        if (path === '/api/auth/session') { reads++; return json(session); }
        if (path === '/api/auth/antiforgery') return token();
        return error(403, 'access_denied');
    };
    const auth = create();
    await auth.start();
    const before = auth.getSnapshot();
    await expect(auth.request('/api/sku-mappings')).rejects.toMatchObject({status: 403});
    expect(auth.getSnapshot()).toBe(before);
    expect(reads).toBe(1);
});

test('stop and restart ignore stale session responses and obsolete work', async () => {
    const old = deferred<Response>();
    const started = deferred<void>();
    let reads = 0;
    globalThis.fetch = async path => {
        if (path === '/api/auth/antiforgery') return token();
        if (++reads === 1) { started.resolve(); return old.promise; }
        return anonymous();
    };
    const auth = create();
    const first = auth.start();
    await started.promise;
    auth.stop();
    await auth.start();
    old.resolve(json(session));
    await first;
    expect(auth.getSnapshot().kind).toBe('anonymous');
});

test('restart waits for an already dispatched login cookie response before checking the session', async () => {
    const login = deferred<Response>();
    const started = deferred<void>();
    let signedIn = false, reads = 0;
    globalThis.fetch = async path => {
        if (path === '/api/auth/antiforgery') return token();
        if (path === '/api/auth/session') {
            reads++;
            return signedIn ? json(session) : anonymous();
        }
        started.resolve();
        const response = await login.promise;
        signedIn = true;
        return response;
    };
    const auth = create();
    await auth.start();
    const attempt = auth.login(credentials);
    await started.promise;
    auth.stop();
    const restart = auth.start();
    expect(reads).toBe(1);
    login.resolve(json(session));
    await attempt;
    await restart;
    expect(reads).toBe(2);
    expect(auth.getSnapshot()).toMatchObject({kind: 'authenticated', session});
});

test('a token endpoint failure after confirmed session cannot claim the user is anonymous', async () => {
    globalThis.fetch = async path => path === '/api/auth/session' ? json(session) : anonymous();
    const auth = create();
    await auth.start();
    expect(auth.getSnapshot()).toMatchObject({kind: 'unavailable', recovery: 'session'});
});

test('a changed account requires explicit sign-out confirmation', async () => {
    let reads = 0, writes = 0;
    globalThis.fetch = async path => {
        if (path === '/api/auth/session') return json({...session, username: ++reads === 1 ? 'synthetic' : 'other'});
        if (path === '/api/auth/antiforgery') return token();
        writes++;
        return new Response(null, {status: 204});
    };
    const auth = create();
    await auth.start();
    await auth.logout();
    expect(auth.getSnapshot()).toMatchObject({kind: 'unavailable', recovery: 'logout', session: {username: 'other'}});
    expect(writes).toBe(0);
    await auth.logout();
    expect(auth.getSnapshot().kind).toBe('anonymous');
    expect(writes).toBe(1);
});

test('bare protected 401 rechecks the session without resending the failed operation', async () => {
    let reads = 0, writes = 0;
    globalThis.fetch = async path => {
        if (path === '/api/auth/session') { reads++; return json(session); }
        if (path === '/api/auth/antiforgery') return token();
        writes++;
        return json({error: 'synthetic-secret'}, 401);
    };
    const auth = create();
    await auth.start();
    await expect(auth.request('/api/sku-mappings', {method: 'POST'})).rejects.toMatchObject({status: 401});
    expect(auth.getSnapshot().kind).toBe('authenticated');
    expect([reads, writes]).toEqual([2, 1]);
});

test('already authenticated conflict presents explicit recovery without repeating credentials', async () => {
    let signedIn = false, writes = 0;
    globalThis.fetch = async path => {
        if (path === '/api/auth/session') return signedIn ? json(session) : anonymous();
        if (path === '/api/auth/antiforgery') return token();
        signedIn = true;
        writes++;
        return error(409, 'already_authenticated');
    };
    const auth = create();
    await auth.start();
    await auth.login(credentials);
    expect(auth.getSnapshot()).toMatchObject({kind: 'unavailable', recovery: 'login', session});
    await auth.continueSession();
    expect(auth.getSnapshot().kind).toBe('authenticated');
    expect(writes).toBe(1);
});

test('pending protected response is discarded after confirmed logout', async () => {
    const response = deferred<Response>();
    const started = deferred<void>();
    globalThis.fetch = async path => {
        if (path === '/api/auth/session') return json(session);
        if (path === '/api/auth/antiforgery') return token();
        if (path === '/api/auth/logout') return new Response(null, {status: 204});
        started.resolve();
        return response.promise;
    };
    const auth = create();
    await auth.start();
    const result = auth.request('/api/sku-mappings');
    await started.promise;
    await auth.logout();
    response.resolve(json({old: true}));
    await expect(result).rejects.toMatchObject({name: 'AbortError'});
    expect(auth.getSnapshot().kind).toBe('anonymous');
});

test('authenticated subscribers can request data when the state is published', async () => {
    globalThis.fetch = async path => path === '/api/auth/session' ? json(session) :
        path === '/api/auth/antiforgery' ? token() : json({ok: true});
    const auth = create();
    let request: Promise<unknown> | undefined;
    const unsubscribe = auth.subscribe(() => {
        if (auth.getSnapshot().kind === 'authenticated') request = auth.request('/api/sku-mappings');
    });
    await auth.start();
    expect(request).toBeDefined();
    await expect(request!).resolves.toEqual({ok: true});
    unsubscribe();
});

const replacement = {...session, username: 'other'};
const renewed = {...session, idleExpiresAt: '2026-12-12T13:00:00Z'};
const equivalent = {...renewed, absoluteExpiresAt: '2026-12-13T00:00:00.0000000+01:00'};
const changedExpiry = {...session, absoluteExpiresAt: '2026-12-12T23:00:00.0000001Z'};
const outage = () => error(503, 'database_unavailable');

for (const [name, failure] of [
    ['database outage', outage],
    ['bare 401', () => new Response(null, {status: 401})],
    ['malformed 401', () => new Response('{', {status: 401, headers: {'Content-Type': 'application/json'}})],
] as const) {
    test(`${name} verifies passively, keeps the generation and requires manual retry`, async () => {
        let reads = 0, writes = 0, tokens = 0;
        globalThis.fetch = async path => {
            if (path === '/api/auth/session') return json(++reads === 1 ? session : equivalent);
            if (path === '/api/auth/antiforgery') { tokens++; return token(); }
            return ++writes === 1 ? failure() : json({ok: true});
        };
        const auth = create();
        await auth.start();
        const before = auth.getSnapshot();
        const submit = () => auth.request('/api/sku-mappings', {method: 'POST'});
        await expect(submit()).rejects.toMatchObject({status: name === 'database outage' ? 503 : 401});
        expect([reads, writes, tokens]).toEqual([2, 1, 1]);
        expect(auth.getSnapshot()).toMatchObject({kind: 'authenticated', generation: before.generation, session: equivalent});
        await expect(submit()).resolves.toEqual({ok: true});
        expect(writes).toBe(2);
    });
}

for (const [name, verify, kind] of [
    ['confirmed anonymous', anonymous, 'anonymous'],
    ['unavailable database', outage, 'unavailable'],
    ['invalid response', () => json({}), 'unavailable'],
    ['unreachable service', () => { throw new Error('synthetic-secret'); }, 'unavailable'],
    ['different username', () => json(replacement), 'unavailable'],
    ['different absolute expiry', () => json(changedExpiry), 'unavailable'],
] as const) {
    test(`database outage blocks access on ${name} and preserves the operation error`, async () => {
        let reads = 0, writes = 0;
        globalThis.fetch = async path => {
            if (path === '/api/auth/session') return ++reads === 1 ? json(session) : verify();
            if (path === '/api/auth/antiforgery') return token();
            writes++;
            return outage();
        };
        const auth = create();
        await auth.start();
        const generation = auth.getSnapshot().generation;
        await expect(auth.request('/api/sku-mappings', {method: 'POST'})).rejects.toMatchObject({code: 'database_unavailable'});
        expect(auth.getSnapshot()).toMatchObject({kind, generation: generation + 1});
        await expect(auth.request('/api/sku-mappings')).rejects.toMatchObject({status: 401});
        expect([reads, writes]).toEqual([2, 1]);
        if (name.startsWith('different')) {
            await auth.checkSession();
            expect(auth.getSnapshot()).toMatchObject({kind: 'unavailable', recovery: 'login'});
        }
    });
}

for (const action of ['logout', 'explicit check', 'stop', 'explicit 401', 'concurrent failures'] as const) {
    test(`pending passive verification respects ${action}`, async () => {
        const started = deferred<void>();
        const late = deferred<Response>();
        let reads = 0, writes = 0, failures = 0;
        globalThis.fetch = async path => {
            if (path === '/api/auth/antiforgery') return token();
            if (path === '/api/auth/logout') { writes++; return new Response(null, {status: 204}); }
            if (path === '/api/auth/session') {
                if (++reads === 1) return json(session);
                if (reads === 2) { started.resolve(); return late.promise; }
                return action === 'logout' ? json(session) : anonymous();
            }
            failures++;
            return path === '/api/reconciliation/history' ? anonymous() : outage();
        };
        const auth = create();
        await auth.start();
        const before = auth.getSnapshot();
        const first = auth.request('/api/sku-mappings').catch(reason => reason);
        await Promise.race([started.promise, first]);
        expect(reads).toBe(2);
        expect(auth.getSnapshot()).toBe(before);
        if (action === 'logout') {
            const logout = auth.logout();
            expect(auth.getSnapshot().kind).toBe('signingOut');
            await logout;
            expect(writes).toBe(1);
        } else if (action === 'explicit check') {
            await auth.checkSession();
        } else if (action === 'stop') {
            auth.stop();
        } else if (action === 'explicit 401') {
            await expect(auth.request('/api/reconciliation/history')).rejects.toMatchObject({status: 401});
        } else {
            const second = auth.request('/api/sku-mappings').catch(reason => reason);
            await Promise.resolve();
            late.resolve(json(renewed));
            expect(await second).toMatchObject({status: 503});
            expect(failures).toBe(2);
        }
        late.resolve(json(renewed));
        expect(await first).toMatchObject({status: 503});
        expect(reads).toBe(action === 'stop' || action === 'concurrent failures' ? 2 : 3);
        expect(auth.getSnapshot()).toMatchObject({
            kind: action === 'stop' ? 'checking' : action === 'concurrent failures' ? 'authenticated' : 'anonymous',
            generation: before.generation + (action === 'concurrent failures' ? 0 : 1),
        });
    });
}

for (const [name, verify, kind] of [
    ['anonymous', anonymous, 'anonymous'],
    ['active session', () => json(session), 'unavailable'],
    ['outage', outage, 'unavailable'],
] as const) {
    test(`login CSRF failure checks for ${name} before another submission`, async () => {
        let reads = 0, writes = 0, tokens = 0;
        const status = deferred<Response>();
        const started = deferred<void>();
        globalThis.fetch = async path => {
            if (path === '/api/auth/session') {
                if (++reads === 1) return anonymous();
                started.resolve();
                return status.promise;
            }
            if (path === '/api/auth/antiforgery') return json({requestToken: 'synthetic_' + ++tokens});
            writes++;
            return error(400, 'csrf_invalid');
        };
        const auth = create();
        await auth.start();
        const login = auth.login(credentials);
        await Promise.race([started.promise, login]);
        expect(reads).toBe(2);
        expect(auth.login(credentials)).toBe(login);
        status.resolve(verify());
        await login;
        expect(auth.getSnapshot().kind).toBe(kind);
        expect(writes).toBe(1);
        if (kind === 'anonymous') {
            await auth.login(credentials);
            expect([tokens, writes]).toEqual([2, 2]);
        } else {
            await auth.login(credentials);
            expect(writes).toBe(1);
            expect(auth.getSnapshot()).toMatchObject({kind: 'unavailable', recovery: 'login'});
        }
    });
}

for (const source of ['login', 'continuation'] as const) {
    for (const [name, next, allowed] of [
        ['different account', replacement, false],
        ['same username with changed absolute expiry', changedExpiry, false],
        ['equivalent absolute expiry with new idle deadline', equivalent, true],
    ] as const) {
        test(`${source} checks server identity for ${name}`, async () => {
            let reads = 0, writes = 0;
            globalThis.fetch = async path => {
                if (path === '/api/auth/antiforgery') return token();
                if (path === '/api/auth/session') {
                    if (++reads === 1) return anonymous();
                    if (source === 'continuation' && reads === 2) return json(session);
                    return json(next);
                }
                writes++;
                return source === 'login' ? json(session) : error(409, 'already_authenticated');
            };
            const auth = create();
            await auth.start();
            await auth.login({...credentials, username: 'SYNTHETIC'});
            if (source === 'continuation') await auth.continueSession();
            if (!allowed) {
                expect(auth.getSnapshot()).toMatchObject({kind: 'unavailable', recovery: 'login', session: next});
                await expect(auth.request('/api/sku-mappings')).rejects.toMatchObject({status: 401});
                await auth.continueSession();
            }
            expect(auth.getSnapshot()).toMatchObject({kind: 'authenticated', session: next});
            expect(writes).toBe(1);
        });
    }
}

test('a failed login confirmation keeps the issued account for the next explicit check', async () => {
    let reads = 0, writes = 0;
    globalThis.fetch = async path => {
        if (path === '/api/auth/antiforgery') return token();
        if (path === '/api/auth/session') {
            if (++reads === 1) return anonymous();
            return reads === 2 ? outage() : json(replacement);
        }
        writes++;
        return json(session);
    };
    const auth = create();
    await auth.start();
    await auth.login(credentials);
    expect(auth.getSnapshot().kind).toBe('unavailable');
    await auth.checkSession();
    expect(auth.getSnapshot()).toMatchObject({kind: 'unavailable', recovery: 'login', session: replacement});
    expect(writes).toBe(1);
});

test('logout checks a changed absolute expiry before sending any sign-out write', async () => {
    let reads = 0, writes = 0;
    globalThis.fetch = async path => {
        if (path === '/api/auth/session') return json(++reads === 1 ? session : changedExpiry);
        if (path === '/api/auth/antiforgery') return token();
        writes++;
        return new Response(null, {status: 204});
    };
    const auth = create();
    await auth.start();
    await auth.logout();
    expect(auth.getSnapshot()).toMatchObject({kind: 'unavailable', recovery: 'logout', session: changedExpiry});
    expect(writes).toBe(0);
    await auth.logout();
    expect(writes).toBe(1);
    expect(auth.getSnapshot().kind).toBe('anonymous');
});

test('a confirmed protected challenge hides access before the session check resolves', async () => {
    const status = deferred<Response>();
    const started = deferred<void>();
    let reads = 0;
    globalThis.fetch = async path => {
        if (path === '/api/auth/antiforgery') return token();
        if (path === '/api/auth/session') {
            if (++reads === 1) return json(session);
            started.resolve();
            return status.promise;
        }
        return anonymous();
    };
    const auth = create();
    await auth.start();
    const previous = auth.getSnapshot().generation;
    const result = auth.request('/api/sku-mappings').catch(reason => reason);
    await started.promise;
    expect(auth.getSnapshot()).toEqual({kind: 'checking', generation: previous + 1});
    await expect(auth.request('/api/sku-mappings')).rejects.toMatchObject({status: 401});
    status.resolve(anonymous());
    expect(await result).toMatchObject({code: 'authentication_required'});
    expect(auth.getSnapshot().kind).toBe('anonymous');
});

test('a delayed account replacement cannot overwrite a newer authenticated generation', async () => {
    const old = deferred<Response>();
    const started = deferred<void>();
    let reads = 0;
    globalThis.fetch = async path => {
        if (path === '/api/auth/antiforgery') return token();
        if (path !== '/api/auth/session') return outage();
        if (++reads === 1) return json(session);
        if (reads === 2) { started.resolve(); return old.promise; }
        return json(renewed);
    };
    const auth = create();
    await auth.start();
    const request = auth.request('/api/sku-mappings').catch(reason => reason);
    await Promise.race([started.promise, request]);
    expect(reads).toBe(2);
    await auth.checkSession();
    const current = auth.getSnapshot();
    expect(current).toMatchObject({kind: 'authenticated', session: renewed});
    old.resolve(json(replacement));
    expect(await request).toMatchObject({status: 503});
    expect(auth.getSnapshot()).toBe(current);
});

test('CSRF login recovery can explicitly continue a verified account without sending credentials again', async () => {
    let reads = 0, writes = 0, tokens = 0;
    globalThis.fetch = async path => {
        if (path === '/api/auth/antiforgery') return json({requestToken: 'synthetic_' + ++tokens});
        if (path === '/api/auth/session') return ++reads === 1 ? anonymous() : json(session);
        writes++;
        return error(400, 'csrf_invalid');
    };
    const auth = create();
    await auth.start();
    await auth.login(credentials);
    expect(auth.getSnapshot()).toMatchObject({kind: 'unavailable', recovery: 'login', session});
    await auth.continueSession();
    expect(auth.getSnapshot().kind).toBe('authenticated');
    expect([reads, writes, tokens]).toEqual([3, 1, 2]);
});

test('CSV checks join a passive read and require a live positive answer', async () => {
    const held = deferred<Response>();
    let reads = 0;
    globalThis.fetch = async url => String(url).endsWith('/session')
        ? (++reads === 1 ? json(session) : held.promise) : token();
    const auth = create();
    await auth.start();
    const {generation} = auth.getSnapshot();
    const checks = [auth.verifyForDownload(generation), auth.verifyForDownload(generation)];
    held.resolve(json({...session, idleExpiresAt: session.absoluteExpiresAt}));
    expect(await Promise.all(checks)).toEqual([true, true]);
    expect(reads).toBe(2);
    expect(auth.isAuthenticatedGeneration(generation)).toBe(true);
    auth.stop();
    expect(await auth.verifyForDownload(generation)).toBe(false);
});

test('an obsolete positive CSV response cannot pass after logout starts', async () => {
    const held = deferred<Response>();
    const started = deferred<void>();
    let reads = 0;
    globalThis.fetch = async url => {
        if (!String(url).endsWith('/session')) return token();
        if (++reads !== 2) return reads === 1 ? json(session) : anonymous();
        started.resolve();
        return held.promise;
    };
    const auth = create();
    await auth.start();
    const pending = auth.verifyForDownload(auth.getSnapshot().generation);
    await started.promise;
    await auth.logout();
    held.resolve(json(session));
    expect(await pending).toBe(false);
    expect(auth.getSnapshot().kind).toBe('anonymous');
    auth.stop();
});
