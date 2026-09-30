// Renders the brand bitmaps in apps/web/public from the sources in this folder (OMCP-1414).
// Not part of the build: run after changing og.html, icon.html or the mark, then commit the PNG/ICO files.
//   pnpm --filter @onemcp/web brand:render
// Needs a Chromium: CHROMIUM_PATH=/path/to/chrome, or one from `npx playwright install chromium`.
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const here = dirname(fileURLToPath(import.meta.url));
const pub = join(here, '..', 'public');
const url = (file, query = '') => pathToFileURL(join(here, file)).href + query;

const browser = await chromium.launch(
  process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
);
const page = await browser.newPage({ deviceScaleFactor: 1 });

async function shot(file, query, w, h) {
  await page.setViewportSize({ width: w, height: h });
  await page.goto(url(file, query));
  await page.evaluate(() => document.fonts.ready);
  return page.screenshot({ clip: { x: 0, y: 0, width: w, height: h }, type: 'png' });
}

await writeFile(join(pub, 'og.png'), await shot('og.html', '', 1200, 630));
const icons = [
  ['icon-512.png', 512, 0.17],
  ['icon-192.png', 192, 0.17],
  ['apple-touch-icon.png', 180, 0.18],
  // Maskable: launchers crop to a circle of 80% diameter, so the mark stays inside it.
  ['icon-maskable-512.png', 512, 0.26],
];
for (const [name, size, pad] of icons)
  await writeFile(join(pub, name), await shot('icon.html', `?size=${size}&pad=${pad}`, size, size));

// favicon.ico with PNG entries (16, 32, 48): supported by every current browser.
const sizes = [16, 32, 48];
const pngs = [];
for (const s of sizes) pngs.push(await shot('icon.html', `?size=${s}&pad=0.08`, s, s));
const header = Buffer.alloc(6 + 16 * sizes.length);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
sizes.forEach((s, i) => {
  const e = 6 + 16 * i;
  header.writeUInt8(s, e);
  header.writeUInt8(s, e + 1);
  header.writeUInt16LE(1, e + 4);
  header.writeUInt16LE(32, e + 6);
  header.writeUInt32LE(pngs[i].length, e + 8);
  header.writeUInt32LE(offset, e + 12);
  offset += pngs[i].length;
});
await writeFile(join(pub, 'favicon.ico'), Buffer.concat([header, ...pngs]));

await browser.close();
console.log('brand assets written to', pub);
