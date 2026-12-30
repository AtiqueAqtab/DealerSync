import {join} from 'node:path';
import {defineConfig, devices} from '@playwright/test';

const baseURL = process.env.DEALERSYNC_E2E_BASE_URL;
const clientOnly = process.env.DEALERSYNC_E2E_RUN_ID === 'client-foundation' && baseURL === 'http://127.0.0.1:1';
if (!process.env.DEALERSYNC_E2E_RUN_ID || !baseURL ||
    (!clientOnly && !/^https:\/\/127\.0\.0\.1:\d+$/.test(baseURL))) {
    throw new Error('Run npm run test:e2e so the isolated environment is created first.');
}

const clientSpecs = ['api-client.spec.ts', 'api-metadata.spec.ts', 'auth-client.spec.ts', 'auth-state.spec.ts', 'result-state.spec.ts'];
const smokeSpecs = ['https-infrastructure.spec.ts', 'authentication-smoke.spec.ts'];
const smoke = process.env.DEALERSYNC_E2E_HTTPS_SMOKE === '1';
const temporaryDirectory = process.env.DEALERSYNC_E2E_TEMP;
if (!clientOnly && !temporaryDirectory) throw new Error('The isolated browser output directory is required.');

export default defineConfig({
    testDir: './e2e',
    testMatch: clientOnly ? clientSpecs : smoke ? smokeSpecs : '*.spec.ts',
    testIgnore: clientOnly || smoke ? [] : [...clientSpecs, ...smokeSpecs],
    fullyParallel: false,
    workers: 1,
    retries: 0,
    forbidOnly: true,
    timeout: 30_000,
    reporter: clientOnly ? 'list' : './e2e/safe-reporter.ts',
    outputDir: temporaryDirectory ? join(temporaryDirectory, 'playwright-results') : undefined,
    preserveOutput: clientOnly ? 'failures-only' : 'never',
    use: {
        baseURL,
        trace: 'off',
        screenshot: 'off',
        video: 'off',
        serviceWorkers: 'block',
    },
    projects: [{name: 'chromium', use: {...devices['Desktop Chrome']}}],
});
