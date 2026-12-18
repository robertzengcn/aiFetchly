import { defineConfig, loadEnv } from 'vite';
import alias from "@rollup/plugin-alias";
import * as path from 'path';
import { builtinModules } from 'node:module';

import ClosePlugin from './vite-plugin-close.js'
import checker from 'vite-plugin-checker'
import { optionalChecker } from './vite-checker-toggle.mjs';
import { ZOD_SSR_NO_EXTERNAL, UUID_SSR_NO_EXTERNAL } from './vite.workerSsrNoExternal.mjs';
import { nodeResolve } from '@rollup/plugin-node-resolve';
import sourcemaps from 'rollup-plugin-sourcemaps';

function emptyModulesPlugin() {
    const emptyModules = [
        '@sap/hana-client/extension/Stream',
        '@sap/hana-client',
        'typeorm-aurora-data-api-driver',
        '@google-cloud/spanner',
        'mysql', 'mysql2',
        'pg', 'pg-query-stream', 'pg-native',
        'mongodb', 'mssql', 'oracledb',
        'hdb-pool', 'redis', 'ioredis', 'sql.js',
        // Worker processes use a dedicated AI client and must not load
        // main-process provider storage.
    ];

    return {
        name: 'empty-modules',
        resolveId(id) {
            if (emptyModules.includes(id) || emptyModules.some(m => id.startsWith(`${m}/`))) {
                return { id: 'virtual:empty-module', external: false };
            }
            return null;
        },
        load(id) {
            if (id === 'virtual:empty-module') {
                return 'export default {}; export const Stream = {}; export const Readable = {}; export const Writable = {}; export const PassThrough = {};';
            }
            return null;
        }
    };
}

const nodeBuiltins = [
    ...builtinModules,
    ...builtinModules.map((moduleName) => `node:${moduleName}`),
];

export default ({ mode }) => {
    process.env = { ...process.env, ...loadEnv(mode, process.cwd()) };
    return defineConfig({
        define: {
            // Mirror vite.main.config.mjs. The contact-extraction worker
            // bundles config/backendApiUrl.ts and config/viteLoginUrl.ts,
            // which read these vars. The packaged app never has them in the
            // environment (the main bundle only carries the build-time
            // literal). Without these defines the packaged worker fell back
            // to http://localhost:3000 and every AI contact extraction
            // failed with ECONNREFUSED ("AI extraction error: {}").
            'process.env.VITE_API_BASE_URL': JSON.stringify(
                process.env.VITE_API_BASE_URL || ''
            ),
            'process.env.VITE_LOGIN_URL': JSON.stringify(
                process.env.VITE_LOGIN_URL || process.env.VITE_LOGIN_URL_TEST || ''
            ),
        },
        plugins: [
            alias(),
            nodeResolve(),
            emptyModulesPlugin(),
            sourcemaps(),
            ClosePlugin(),
            ...optionalChecker(() => checker({ typescript: true })),
        ],
        resolve: {
            alias: {
                "@": path.resolve(__dirname, "./src"),
                electron: path.resolve(
                    __dirname,
                    "src/childprocess/electron-shim/electron.js"
                ),
                "electron-store": path.resolve(
                    __dirname,
                    "src/childprocess/electron-shim/electron-store.js"
                ),
            },
            conditions: ['node'],
        },
        optimizeDeps: {
            include: ['winston-transport', 'bufferutil', 'utf-8-validate']
        },
        ssr: {
            noExternal: [...ZOD_SSR_NO_EXTERNAL, ...UUID_SSR_NO_EXTERNAL],
        },
        build: {
            rollupOptions: {
                input: {
                    ContactExtractionWorker: path.resolve(
                        __dirname,
                        'src/childprocess/contact-extraction/ContactExtractionWorker.ts'
                    ),
                },
                output: {
                    entryFileNames: 'ContactExtractionWorker.js',
                    chunkFileNames: 'assets/[name]-[hash].js',
                    format: 'cjs',
                },
                external: [
                    ...nodeBuiltins,
                    'sqlite3',
                    'better-sqlite3',
                    'bindings',
                    'typeorm'
                ],
            },
            sourcemap: true,
            ssr: true,
            external: [
                'sqlite3'
            ]
        },
    })
}
