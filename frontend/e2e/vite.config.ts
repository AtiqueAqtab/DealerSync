import {readFileSync} from 'node:fs';
import {Agent} from 'node:https';
import {defineConfig, mergeConfig} from 'vite';
import applicationConfig from '../vite.config.ts';

const api = process.env.DEALERSYNC_E2E_API_URL;
const frontend = process.env.DEALERSYNC_E2E_BASE_URL;
const ca = process.env.DEALERSYNC_E2E_CA;
const cert = process.env.DEALERSYNC_E2E_VITE_CERT;
const key = process.env.DEALERSYNC_E2E_VITE_KEY;
if (!process.env.DEALERSYNC_E2E_RUN_ID || !api || !frontend || !ca || !cert || !key ||
    ![api, frontend].every(url => /^https:\/\/127\.0\.0\.1:\d+$/.test(url))) {
    throw new Error('The E2E Vite configuration requires the isolated HTTPS test runner.');
}

export default mergeConfig(applicationConfig, defineConfig({
    envDir: false,
    server: {
        host: '127.0.0.1',
        port: Number(new URL(frontend).port),
        strictPort: true,
        https: {cert: readFileSync(cert), key: readFileSync(key)},
        proxy: {
            '/api': {
                target: api,
                changeOrigin: true,
                secure: true,
                agent: new Agent({ca: readFileSync(ca), rejectUnauthorized: true}),
                configure(proxy) {
                    proxy.on('proxyRes', (response, request) => {
                        // Chromium route header overrides follow redirects. The test API
                        // contract does not redirect writes, so refuse to forward those redirects.
                        if (request.headers['x-csrf-token'] && response.statusCode &&
                            response.statusCode >= 300 && response.statusCode < 400) {
                            delete response.headers.location;
                            response.statusCode = 502;
                        }
                    });
                },
            },
        },
    },
}));
