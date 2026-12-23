// Renders the raster brand assets from the SVG logo and the hero photo with a
// local Chromium browser (Edge or Chrome via playwright-core):
//   public/images/og-image.jpg (1200x630), public/images/brand/logo-{192,512}.png,
//   public/images/brand/apple-touch-icon.png (180), public/favicon.ico (16/32/48).
// Run: node scripts/make-brand-assets.mjs   (re-run after changing the logo)
import { chromium } from 'playwright-core';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const pub = p => join(ROOT, 'public', p);
const logo = readFileSync(pub('favicon.svg'), 'utf8');
const logoUri = 'data:image/svg+xml;base64,' + Buffer.from(logo).toString('base64');
const hero = 'data:image/webp;base64,' + readFileSync(pub('images/referrals/robotaxi-night-1600.webp')).toString('base64');
const font = 'data:font/woff2;base64,' + readFileSync(pub('fonts/inter-latin-wght.woff2')).toString('base64');

const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' });
const page = await browser.newPage();

async function shot(html, w, h, opts = {}) {
  await page.setViewportSize({ width: w, height: h });
  await page.setContent(`<!DOCTYPE html><html><head><style>@font-face{font-family:Inter;src:url(${font}) format('woff2');font-weight:100 900}html,body{margin:0;width:${w}px;height:${h}px;overflow:hidden;background:${opts.bg || 'transparent'}}</style></head><body>${html}</body></html>`);
  await page.evaluate(() => document.fonts.ready);
  return page.screenshot({ type: opts.type || 'png', quality: opts.type === 'jpeg' ? 88 : undefined, omitBackground: !opts.bg });
}

// Icons: the logo on the site background with a little padding (maskable-safe).
const icon = (size, pad) => shot(`<div style="width:${size}px;height:${size}px;display:grid;place-items:center;background:#08090A"><img src="${logoUri}" style="width:${size - pad * 2}px;height:${size - pad * 2}px"></div>`, size, size, { bg: '#08090A' });
writeFileSync(pub('images/brand/logo-512.png'), await icon(512, 72));
writeFileSync(pub('images/brand/logo-192.png'), await icon(192, 26));
writeFileSync(pub('images/brand/apple-touch-icon.png'), await icon(180, 22));

// favicon.ico: PNG-compressed entries (16, 32, 48) of the bare logo.
const icoSizes = [16, 32, 48];
const pngs = [];
for (const s of icoSizes) pngs.push(await shot(`<img src="${logoUri}" style="display:block;width:${s}px;height:${s}px">`, s, s));
const header = Buffer.alloc(6 + 16 * pngs.length);
header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(pngs.length, 4);
let offset = header.length;
pngs.forEach((png, i) => {
  const o = 6 + 16 * i, s = icoSizes[i];
  header.writeUInt8(s, o); header.writeUInt8(s, o + 1); header.writeUInt8(0, o + 2); header.writeUInt8(0, o + 3);
  header.writeUInt16LE(1, o + 4); header.writeUInt16LE(32, o + 6);
  header.writeUInt32LE(png.length, o + 8); header.writeUInt32LE(offset, o + 12);
  offset += png.length;
});
writeFileSync(pub('favicon.ico'), Buffer.concat([header, ...pngs]));

// Open Graph image: the hero composition.
writeFileSync(pub('images/og-image.jpg'), await shot(`
<div style="position:relative;width:1200px;height:630px;background:#07080a;font-family:Inter,system-ui,sans-serif;color:#F7F8F8;overflow:hidden">
  <img src="${hero}" style="position:absolute;right:-40px;top:0;height:630px;-webkit-mask-image:linear-gradient(to right,transparent 0,#000 38%);">
  <div style="position:absolute;inset:0;background:linear-gradient(90deg,#07080a 0%,rgba(7,8,10,.92) 34%,rgba(7,8,10,.35) 70%,rgba(7,8,10,.15) 100%)"></div>
  <div style="position:absolute;inset:0;background:linear-gradient(0deg,rgba(7,8,10,.85) 0%,transparent 45%)"></div>
  <div style="position:absolute;left:72px;top:64px;display:flex;align-items:center;gap:16px;font-weight:700;font-size:30px;letter-spacing:-.01em">
    <img src="${logoUri}" style="width:52px;height:52px"> Robotaxi Codes
  </div>
  <div style="position:absolute;left:72px;top:196px;font-weight:900;font-size:96px;line-height:.9;letter-spacing:-.035em">ROBOTAXI<br><span style="color:#FAE030">REFERRALS</span></div>
  <div style="position:absolute;left:72px;top:418px;max-width:700px;font-size:25px;line-height:1.35;color:#C9CDD2">Find and share Tesla Robotaxi referral links.<br>Get $10 in ride credits for every friend who takes a ride.</div>
  <div style="position:absolute;left:72px;bottom:56px;font-size:17px;color:#8A8F98">Community site. Not affiliated with Tesla, Inc.</div>
</div>`, 1200, 630, { bg: '#07080a', type: 'jpeg' }));

await browser.close();
console.log('Wrote og-image.jpg, logo-192/512.png, apple-touch-icon.png, favicon.ico');
