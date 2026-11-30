const { readFileSync, writeFileSync } = require('node:fs');
const { parseEnv } = require('node:util');
const { resolve } = require('node:path');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');

const web = resolve(__dirname, '../../webapp');
const renderer = resolve(__dirname, '../renderer');
const webRequire = createRequire(resolve(web, 'package.json'));

async function compile() {
    const url = process.env.VITE_SUPABASE_URL;
    const server = url ? {} : parseEnv(readFileSync(resolve(__dirname, '../../server/.env'), 'utf8'));
    const project = new URL(url || server.SUPABASE_URL);
    if (!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(project.href)) {
        throw new Error('Set VITE_SUPABASE_URL to the Supabase project HTTPS URL for document access.');
    }
    const imports = ['vite', '@vitejs/plugin-react'].map(name => import(pathToFileURL(webRequire.resolve(name)).href));
    const [{ build }, { default: react }] = await Promise.all(imports);
    await build({ root: web, configFile: false, envDir: false, envPrefix: 'MR99_DESKTOP_EXPLICIT_', plugins: [react()],
        define: {
            'import.meta.env.VITE_DESKTOP_MODE': JSON.stringify('true')
        },
        build: { outDir: renderer, emptyOutDir: true } });
    writeFileSync(resolve(renderer, 'desktop-runtime.json'), JSON.stringify({ supabaseOrigin: project.origin }));
}

compile().catch(error => { console.error(error.message); process.exitCode = 1; });
