// Builds the optimized target portrait from design/ilya.png.
import sharp from 'sharp';
import fs from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const DESIGN = path.join(ROOT, 'design');
const OUT = path.join(ROOT, 'src', 'assets');

await fs.mkdir(OUT, { recursive: true });

const out = path.join(OUT, 'target.webp');
await sharp(path.join(DESIGN, 'ilya.png'))
  .ensureAlpha()
  .extract({ left: 300, top: 1760, width: 2200, height: 2200 })
  .flatten({ background: '#ffffff' })
  .resize(1024, 1024, { fit: 'fill', kernel: 'lanczos3' })
  .webp({ quality: 93, effort: 6 })
  .toFile(out);

const size = Math.round((await fs.stat(out)).size / 1024);
console.log(`target.webp — ${size} KB`);
