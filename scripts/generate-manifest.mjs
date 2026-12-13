import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildManifest } from '../src/catalog.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'catalog');
fs.mkdirSync(outDir, { recursive: true });
const manifest = buildManifest();
const outPath = path.join(outDir, 'incentiv-100-manifest.json');
fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2) + '\n');
console.log(`Generated ${outPath}: ${manifest.total_endpoints} endpoints across ${Object.keys(manifest.domains).length} domains.`);
