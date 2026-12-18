import sharp from 'sharp';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'Revo_Logo.jpg');
const res = join(root, 'app', 'res');

const sizes = { 'mipmap-mdpi': 48, 'mipmap-hdpi': 72, 'mipmap-xhdpi': 96, 'mipmap-xxhdpi': 144, 'mipmap-xxxhdpi': 192 };
for (const [dir, size] of Object.entries(sizes)) {
  mkdirSync(join(res, dir), { recursive: true });
  await sharp(src).resize(size, size).png().toFile(join(res, dir, 'ic_launcher.png'));
  console.log('ic_launcher', dir, size);
}
mkdirSync(join(res, 'drawable'), { recursive: true });
await sharp(src).resize(192, 192).png().toFile(join(res, 'drawable', 'logo.png'));
console.log('logo.png 192');
