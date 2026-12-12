import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {pbkdf2Sync, randomBytes, randomUUID} from 'node:crypto';
import {mkdir, mkdtemp, readFile, readdir, realpath, rm} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {dirname, isAbsolute, join, relative, resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {createTestCertificates, getHttpsResponse} from './tls.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const frontend = join(root, 'frontend');
const runId = randomUUID();
const containerName = `dealersync-e2e-${runId}`;
const database = `dealersync_e2e_${runId.replaceAll('-', '')}`;
const username = 'dealersync_e2e';
const password = randomBytes(24).toString('hex');
const children = [];
const reservedPorts = [];
let containerId;
let containerCreationAttempted = false;
let temporaryDirectory;
let interrupted = 0;

// Do not inherit development connection strings, ASP.NET launch settings, VITE_*
// values, or NODE_OPTIONS (which could preload an environment-file loader).
const environment = Object.fromEntries(
    ['PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'DOTNET_ROOT',
        'DOTNET_CLI_HOME', 'NUGET_PACKAGES', 'DOCKER_HOST', 'DOCKER_CONTEXT',
        'DOCKER_CONFIG', 'CI', 'TERM', 'LANG'].flatMap((key) =>
        process.env[key] === undefined ? [] : [[key, process.env[key]]]),
);
Object.assign(environment, {
    DOTNET_ENVIRONMENT: 'Testing',
    ASPNETCORE_ENVIRONMENT: 'Testing',
    DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    DOTNET_NOLOGO: '1',
    DOTNET_GENERATE_ASPNET_CERTIFICATE: 'false',
    NODE_TLS_REJECT_UNAUTHORIZED: '1',
});

function start(command, args, {cwd = root, env = environment, capture = false, quiet = false, input} = {}) {
    if (interrupted) throw new Error('Test run interrupted.');
    const child = spawn(command, args, {
        cwd, env, detached: true,
        stdio: capture ? [input === undefined ? 'ignore' : 'pipe', 'pipe', quiet ? 'ignore' : 'inherit'] : 'inherit',
    });
    if (input !== undefined) {
        child.stdin.on('error', () => { /* The process exit reports write failures. */ });
        child.stdin.end(input);
    }
    let stdout = '';
    if (capture) child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    const entry = {child, finished: false};
    entry.done = new Promise((resolveDone) => {
        child.once('error', (error) => {
            entry.finished = true;
            resolveDone({code: 1, error, stdout});
        });
        child.once('close', (code, signal) => {
            entry.finished = true;
            resolveDone({code, signal, stdout});
        });
    });
    children.push(entry);
    return entry;
}

async function run(command, args, options) {
    const result = await start(command, args, options).done;
    if (result.error) throw result.error;
    if (result.code !== 0) throw new Error(`${command} exited unsuccessfully (${result.code ?? result.signal}).`);
    return result.stdout.trim();
}

function signalGroup(entry, signal) {
    if (!entry.child.pid) return;
    try { process.kill(-entry.child.pid, signal); }
    catch (error) {
        if (error.code === 'ESRCH') return;
        // A reaped group leader may leave a protected Chromium helper briefly behind
        // on macOS. Keep cleaning owned resources after the child itself has exited.
        if (error.code === 'EPERM' && entry.finished) return;
        throw error;
    }
}

for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    process.on(signal, () => {
        interrupted = code;
        // Let the normal finally block clean up after the active command exits.
        for (const entry of children) signalGroup(entry, 'SIGTERM');
    });
}

async function reservePort() {
    const server = createServer();
    await new Promise((resolveListen, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolveListen);
    });
    const reservation = {
        port: server.address().port,
        release: () => server.listening
            ? new Promise((resolveClose) => server.close(resolveClose))
            : Promise.resolve(),
    };
    reservedPorts.push(reservation);
    return reservation;
}

async function waitUntil(check, description, service) {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
        if (interrupted) throw new Error('Test run interrupted.');
        if (service?.finished) throw new Error(`${description}: process exited before readiness.`);
        try { if (await check()) return; }
        catch { /* Retry readiness checks; do not retry a browser assertion. */ }
        await delay(200);
    }
    throw new Error(`Timed out waiting for ${description}.`);
}

async function inspectOwnedContainer() {
    const [container] = JSON.parse(await run('docker', ['inspect', containerName], {capture: true}));
    assert.equal(container.Name, `/${containerName}`);
    assert.equal(container.Config.Labels['com.dealersync.e2e.run'], runId);
    if (containerId) assert.equal(container.Id, containerId);
    assert(container.Config.Env.includes(`POSTGRES_DB=${database}`));
    assert(container.Config.Env.includes(`POSTGRES_USER=${username}`));
    assert(container.Mounts.some((mount) => mount.Type === 'tmpfs' && mount.Destination === '/var/lib/postgresql/data'));
    assert(container.Mounts.every((mount) => mount.Type === 'tmpfs'));
    return container;
}

async function cleanup() {
    for (const reservation of reservedPorts) await reservation.release();
    // Stop our process groups before removing the database they were using.
    for (const entry of [...children].reverse()) {
        signalGroup(entry, 'SIGTERM');
        if (!entry.finished) await Promise.race([entry.done, delay(5_000, undefined, {ref: false})]);
        signalGroup(entry, 'SIGKILL');
        await entry.done;
    }
    // Signal handling must not prevent the cleanup commands themselves from running.
    const exitSignal = interrupted;
    interrupted = 0;
    try {
        if (!containerId && containerCreationAttempted) {
            // Docker may finish creating the container just before an interruption.
            const found = await run('docker', [
                'ps', '--all', '--quiet', '--no-trunc',
                '--filter', `name=^/${containerName}$`,
                '--filter', `label=com.dealersync.e2e.run=${runId}`,
            ], {capture: true});
            if (found) containerId = found;
        }
        if (containerId) {
            const owned = await inspectOwnedContainer();
            await run('docker', ['rm', '--force', owned.Id], {capture: true});
            console.log('[e2e] Removed the owned PostgreSQL container; no volumes were removed.');
        }
    } finally {
        interrupted = exitSignal;
        if (temporaryDirectory) await rm(temporaryDirectory, {recursive: true, force: true});
    }
}

try {
    if (process.platform === 'win32') throw new Error('This first runner supports macOS and Linux process groups.');
    const args = process.argv.slice(2);
    if (args.some(arg => !['--headed', '--smoke'].includes(arg))) {
        throw new Error('Supported options are --headed and --smoke.');
    }
    const smoke = args.includes('--smoke');
    const tempRoot = await realpath(tmpdir());
    const relativeTemp = relative(await realpath(root), tempRoot);
    if (!isAbsolute(relativeTemp) && relativeTemp !== '..' && !relativeTemp.startsWith('../')) {
        throw new Error('Select a temporary directory outside the repository.');
    }
    temporaryDirectory = await mkdtemp(join(tempRoot, 'dealersync-e2e-'));
    const tls = await createTestCertificates(temporaryDirectory,
        (command, arguments_, options) => run(command, arguments_, {...options, quiet: true}));
    const ca = await readFile(tls.ca);
    const apiHome = join(temporaryDirectory, 'api-home');
    await mkdir(apiHome);
    console.log(`[e2e] Creating ${containerName} (PostgreSQL 17, temporary memory-backed storage).`);
    containerCreationAttempted = true;
    containerId = await run('docker', [
        'create', '--name', containerName, '--label', `com.dealersync.e2e.run=${runId}`,
        '--mount', 'type=tmpfs,destination=/var/lib/postgresql/data',
        '--publish', '127.0.0.1::5432',
        '--env', `POSTGRES_DB=${database}`, '--env', `POSTGRES_USER=${username}`,
        '--env', `POSTGRES_PASSWORD=${password}`, 'postgres:17',
    ], {capture: true});
    await inspectOwnedContainer();
    await run('docker', ['start', containerId], {capture: true});
    await waitUntil(async () => {
        const result = await start('docker', [
            'exec', containerId, 'pg_isready', '-h', '127.0.0.1', '-U', username, '-d', database,
        ], {capture: true}).done;
        return result.code === 0;
    }, 'PostgreSQL');
    const container = await inspectOwnedContainer();
    const [binding] = container.NetworkSettings.Ports['5432/tcp'];
    assert.equal(binding.HostIp, '127.0.0.1');
    const connection = `Host=127.0.0.1;Port=${Number(binding.HostPort)};Database=${database};Username=${username};Password=${password}`;
    // Verify the live database identity before migrations. No reset/drop SQL is used.
    const actualDatabase = await run('docker', [
        'exec', containerId, 'psql', '-U', username, '-d', database,
        '-Atc', 'SELECT current_database();',
    ], {capture: true});
    assert.equal(actualDatabase, database);
    const apiEnvironment = {
        ...environment, ConnectionStrings__DefaultConnection: connection,
        Logging__LogLevel__Default: 'Warning',
        // All isolated browser contexts share one loopback proxy peer.
        LoginLimits__PerSourcePerMinute: '100',
        LoginLimits__GlobalPerMinute: '100',
    };
    console.log('[e2e] Building the API and applying existing migrations to the verified test database.');
    await run('dotnet', ['build', 'backend/DealerSync.Api', '--verbosity', 'quiet', '-nodeReuse:false'], {env: apiEnvironment});
    for (const context of ['DealerSyncDbContext', 'DealerSyncIdentityDbContext']) {
        await run('dotnet', [
            'ef', 'database', 'update', '--no-build', '--context', context,
            '--project', 'backend/DealerSync.Infrastructure',
            '--startup-project', 'backend/DealerSync.Api', '--connection', connection,
        ], {env: apiEnvironment});
    }

    const schemaReady = await run('docker', [
        'exec', containerId, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', username, '-d', database, '-Atc',
        `SELECT current_database() = '${database}'
            AND to_regclass('public."SkuMappings"') IS NOT NULL
            AND to_regclass('public."ReconciliationRuns"') IS NOT NULL
            AND to_regclass('identity."AspNetUsers"') IS NOT NULL
            AND to_regclass('identity."StaffSessions"') IS NOT NULL
            AND to_regclass('identity."AdministratorBootstrap"') IS NOT NULL;`,
    ], {capture: true});
    assert.equal(schemaReady, 't', 'Disposable PostgreSQL schema readiness check failed.');

    const apiPort = await reservePort();
    const frontendPort = await reservePort();
    const apiUrl = `https://127.0.0.1:${apiPort.port}`;
    const baseUrl = `https://127.0.0.1:${frontendPort.port}`;
    await apiPort.release();
    const api = start('dotnet', [
        join(root, 'backend/DealerSync.Api/bin/Debug/net10.0/DealerSync.Api.dll'),
        '--urls', apiUrl,
    ], {cwd: temporaryDirectory, env: {
        ...apiEnvironment, HOME: apiHome,
        Kestrel__Certificates__Default__Path: tls.api.cert,
        Kestrel__Certificates__Default__KeyPath: tls.api.key,
    }});
    const healthy = async url => await getHttpsResponse(url + '/api/health', ca) === 200;
    await waitUntil(() => healthy(apiUrl), 'HTTPS API liveness', api);

    const viteEnvironment = {
        ...environment, DEALERSYNC_E2E_RUN_ID: runId,
        DEALERSYNC_E2E_API_URL: apiUrl, DEALERSYNC_E2E_BASE_URL: baseUrl,
        DEALERSYNC_E2E_CA: tls.ca,
        DEALERSYNC_E2E_VITE_CERT: tls.frontend.cert, DEALERSYNC_E2E_VITE_KEY: tls.frontend.key,
    };
    const startVite = env => start(process.execPath, [
        'node_modules/vite/bin/vite.js', '--config', 'e2e/vite.config.ts', '--mode', 'test',
    ], {cwd: frontend, env});
    await frontendPort.release();
    const vite = startVite(viteEnvironment);
    await waitUntil(() => healthy(baseUrl), 'verified HTTPS frontend proxy', vite);

    const browserEnvironment = {
        ...environment, DEALERSYNC_E2E_RUN_ID: runId, DEALERSYNC_E2E_BASE_URL: baseUrl,
        DEALERSYNC_E2E_CA: tls.ca, DEALERSYNC_E2E_TEMP: temporaryDirectory,
        NODE_EXTRA_CA_CERTS: tls.ca,
        PLAYWRIGHT_NO_COPY_PROMPT: '1',
    };
    // Seed one disposable browser fixture in the verified container. Identity V3's
    // interoperable test fixture format avoids adding a provisioning endpoint or CLI.
    const loginName = 'SyntheticBrowser-' + runId;
    const loginPassword = randomBytes(24).toString('hex');
    const salt = randomBytes(16);
    const header = Buffer.alloc(13);
    header[0] = 1;
    header.writeUInt32BE(2, 1); // Identity V3 PBKDF2-HMAC-SHA512.
    header.writeUInt32BE(100_000, 5);
    header.writeUInt32BE(salt.length, 9);
    const hash = Buffer.concat([header, salt, pbkdf2Sync(loginPassword, salt, 100_000, 32, 'sha512')])
        .toString('base64');
    const seedSql = `INSERT INTO identity."AspNetUsers"
        ("Id", "UserName", "NormalizedUserName", "PasswordHash", "SecurityStamp", "ConcurrencyStamp",
         "EmailConfirmed", "PhoneNumberConfirmed", "TwoFactorEnabled", "LockoutEnabled", "AccessFailedCount")
        VALUES ('${randomUUID()}', '${loginName}', '${loginName.toUpperCase()}', '${hash}',
                '${randomUUID()}', '${randomUUID()}', false, false, false, true, 0);`;
    await run('docker', ['exec', '-i', containerId, 'psql', '-q', '-v', 'ON_ERROR_STOP=1',
        '-U', username, '-d', database], {capture: true, quiet: true, input: seedSql});
    Object.assign(browserEnvironment, {
        DEALERSYNC_E2E_USERNAME: loginName, DEALERSYNC_E2E_PASSWORD: loginPassword,
    });
    if (smoke) {
        const negativePort = await reservePort();
        const negativeUrl = `https://127.0.0.1:${negativePort.port}`;
        await negativePort.release();
        const negativeProxy = startVite({
            ...viteEnvironment, DEALERSYNC_E2E_BASE_URL: negativeUrl, DEALERSYNC_E2E_CA: tls.unrelatedCa,
        });
        // Wait for the frontend itself so a refused connection cannot satisfy the negative TLS test.
        await waitUntil(async () => await getHttpsResponse(negativeUrl + '/', ca) === 200,
            'negative-control HTTPS frontend', negativeProxy);
        Object.assign(browserEnvironment, {
            DEALERSYNC_E2E_BAD_PROXY_URL: negativeUrl,
            DEALERSYNC_E2E_MISMATCH_CERT: tls.mismatch.cert,
            DEALERSYNC_E2E_MISMATCH_KEY: tls.mismatch.key,
        });
    }

    if (smoke) browserEnvironment.DEALERSYNC_E2E_HTTPS_SMOKE = '1';
    console.log(smoke ? '[e2e] Running HTTPS security smoke tests.' :
        '[e2e] Running Chromium reconciliation tests against the isolated HTTPS stack.');
    await run(process.execPath, [
        'node_modules/@playwright/test/cli.js', 'test',
        ...(args.includes('--headed') ? ['--headed'] : []),
    ], {cwd: frontend, env: browserEnvironment});

    if (smoke) {
        const keyFiles = await readdir(join(apiHome, '.aspnet', 'DataProtection-Keys'));
        assert(keyFiles.some(name => /^key-.*\.xml$/.test(name)), 'API did not create an isolated Data Protection key.');
        console.log('[e2e] Verified that the API created its Data Protection key inside the run directory.');
    }
} catch (error) {
    console.error(`[e2e] ${error.message}`);
    process.exitCode = interrupted || 1;
} finally {
    try { await cleanup(); }
    catch (error) {
        console.error(`[e2e] Cleanup failed: ${error.message}. Owned container: ${containerName}`);
        process.exitCode = 1;
    }
    if (interrupted) process.exitCode = interrupted;
}
