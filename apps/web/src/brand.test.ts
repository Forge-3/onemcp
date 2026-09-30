import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** Link previews and icons (OMCP-1414): what crawlers and browsers read without running the app. */
const file = (p: string) => new URL(`../${p}`, import.meta.url);
const html = readFileSync(file('index.html'), 'utf8');
const meta = (attr: 'name' | 'property', key: string) =>
  new RegExp(`<meta\\s+${attr}="${key}"\\s+content="([^"]+)"`).exec(html.replace(/\s+/g, ' '))?.[1];

/** Width and height from a PNG's IHDR chunk. */
function pngSize(p: string): [number, number] {
  const b = readFileSync(file(p));
  expect(b.subarray(1, 4).toString('latin1')).toBe('PNG');
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

describe('brand assets', () => {
  it('declares the Open Graph and X card tags with an absolute image placeholder', () => {
    expect(meta('property', 'og:title')).toMatch(/onemcp/);
    expect(meta('property', 'og:description')).toBeTruthy();
    expect(meta('property', 'og:image')).toBe('__ONEMCP_WEB_URL__/og.png');
    expect(meta('property', 'og:image:width')).toBe('1200');
    expect(meta('property', 'og:image:height')).toBe('630');
    expect(meta('name', 'twitter:card')).toBe('summary_large_image');
    expect(meta('name', 'theme-color')).toBe('#1738c9');
    expect(meta('name', 'description')!.length).toBeLessThanOrEqual(160);
    expect(meta('property', 'og:title')!.length).toBeLessThanOrEqual(60);
  });

  it('ships every bitmap at the size the tags and manifest promise', () => {
    expect(pngSize('public/og.png')).toEqual([1200, 630]);
    expect(pngSize('public/apple-touch-icon.png')).toEqual([180, 180]);
    const manifest = JSON.parse(readFileSync(file('public/site.webmanifest'), 'utf8')) as {
      theme_color: string;
      icons: { src: string; sizes: string }[];
    };
    expect(manifest.theme_color).toBe('#1738c9');
    for (const i of manifest.icons) {
      const [w, h] = i.sizes.split('x').map(Number);
      expect(pngSize(`public${i.src}`)).toEqual([w, h]);
    }
  });

  it('ships a favicon.ico with 16, 32 and 48 px images', () => {
    const b = readFileSync(file('public/favicon.ico'));
    expect(b.readUInt16LE(2)).toBe(1);
    const n = b.readUInt16LE(4);
    expect(Array.from({ length: n }, (_, i) => b.readUInt8(6 + 16 * i))).toEqual([16, 32, 48]);
  });
});
