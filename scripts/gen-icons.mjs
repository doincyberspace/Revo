import sharp from 'sharp';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'Revo_Logo.jpg');
const out = join(root, 'public', 'icons');
mkdirSync(out, { recursive: true });

async function png(size, name, opts = {}) {
  const img = sharp(src).resize(size, size, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 1 } });
  await img.png().toFile(join(out, name));
  console.log('icon', name, size);
}

await png(512, 'icon-512.png');
await png(192, 'icon-192.png');
await png(96, 'logo-96.png');
await png(32, 'favicon-32.png');
await png(180, 'apple-touch-icon-180.png');

// maskable icons: logo at 80% on white canvas (safe zone)
for (const size of [192, 512]) {
  const inner = Math.round(size * 0.8);
  const logo = await sharp(src).resize(inner, inner, { fit: 'contain' }).png().toBuffer();
  await sharp({ create: { width: size, height: size, channels: 4, background: '#ffffff' } })
    .composite([{ input: logo, gravity: 'centre' }])
    .png()
    .toFile(join(out, 'maskable-' + size + '.png'));
  console.log('icon', 'maskable-' + size + '.png', size);
}
console.log('icons done');
