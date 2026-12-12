import {writeFile} from 'node:fs/promises';
import {get} from 'node:https';
import {join} from 'node:path';

export async function createTestCertificates(directory, run) {
    async function createAuthority(name) {
        const key = join(directory, name + '.key');
        const cert = join(directory, name + '.pem');
        await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-sha256',
            '-subj', '/CN=DealerSync disposable ' + name, '-keyout', key, '-out', cert], {capture: true});
        return {key, cert};
    }

    const authority = await createAuthority('test-ca');
    const unrelated = await createAuthority('unrelated-ca');

    async function createLeaf(name, san) {
        const key = join(directory, name + '.key');
        const cert = join(directory, name + '.pem');
        const request = join(directory, name + '.csr');
        const extensions = join(directory, name + '.ext');
        await writeFile(extensions, 'basicConstraints=critical,CA:FALSE\n' +
            'extendedKeyUsage=serverAuth\nsubjectAltName=' + san + '\n');
        await run('openssl', ['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=DealerSync test server',
            '-keyout', key, '-out', request], {capture: true});
        await run('openssl', ['x509', '-req', '-days', '1', '-sha256', '-in', request, '-CA', authority.cert,
            '-CAkey', authority.key, '-CAcreateserial', '-extfile', extensions, '-out', cert], {capture: true});
        return {key, cert};
    }

    const api = await createLeaf('api', 'IP:127.0.0.1');
    const frontend = await createLeaf('frontend', 'IP:127.0.0.1');
    const mismatch = await createLeaf('mismatch', 'DNS:localhost');
    return {ca: authority.cert, unrelatedCa: unrelated.cert, api, frontend, mismatch};
}

export function getHttpsResponse(url, ca) {
    return new Promise((resolve, reject) => {
        get(url, {ca, rejectUnauthorized: true, signal: AbortSignal.timeout(2_000)}, response => {
            response.resume();
            response.once('end', () => resolve(response.statusCode));
            response.once('error', reject);
        }).once('error', reject);
    });
}
