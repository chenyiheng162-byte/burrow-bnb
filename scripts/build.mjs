// Bundles the web page into dist/, a folder any static host can serve.
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist');
await build({ entryPoints: { app: 'web/app.mjs' }, bundle: true, splitting: true, format: 'esm', conditions: ['browser'], minify: true, legalComments: 'none', outdir: 'dist', logLevel: 'warning' });
// The exit tunnel is large and only a tab that becomes an agent needs it. It is one self-contained file
// so that loading it twice gives two separate copies.
await build({ entryPoints: { exit: 'web/exit.mjs' }, bundle: true, format: 'esm', conditions: ['browser'], minify: true, legalComments: 'none', outdir: 'dist', logLevel: 'warning' });
for (const f of ['index.html', 'style.css', 'recording.json', 'THIRD_PARTY_LICENSES.txt']) cpSync(`web/${f}`, `dist/${f}`);
cpSync('docs/burrow-demo.mp4', 'dist/burrow-demo.mp4');
cpSync('node_modules/@nymproject/nym-client-wasm/nym_client_wasm_bg.wasm', 'dist/nym_client_wasm_bg.wasm');

// GitHub Pages serves dist/ as-is; without this it would run the files through Jekyll first.
writeFileSync('dist/.nojekyll', '');
