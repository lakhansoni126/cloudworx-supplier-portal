// Copies the Draco decoder from three into public/decoders so nothing loads from a CDN (R36).
import { cpSync, mkdirSync, existsSync } from 'node:fs';
const src = 'node_modules/three/examples/jsm/libs/draco/gltf';
if (!existsSync(src)) {
  console.error('three not installed; run npm install first');
  process.exit(1);
}
mkdirSync('public/decoders/draco', { recursive: true });
cpSync(src, 'public/decoders/draco', { recursive: true });
