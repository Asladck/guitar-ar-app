// Screenshots of the app in the demo on a phone and a computer, into web/shots/.
// `npm run build && npm run shots`. Pass a URL to shoot a deployed site instead of dist/:
// `npm run shots -- https://….vercel.app/`
import { mkdir } from 'node:fs/promises';
import { launch, serve } from './browser.mjs';

const target = process.argv[2];
const server = target ? { url: target.endsWith('/') ? target : target + '/', close() {} } : await serve();
const browser = await launch();
await mkdir('shots', { recursive: true });
const views = [
  { name: 'iphone-portrait', viewport: { width: 402, height: 874 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  { name: 'iphone-landscape', viewport: { width: 874, height: 402 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  { name: 'desktop', viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
];
try {
  for (const v of views) {
    const page = await browser.newPage(v);
    await page.goto(server.url);
    await page.waitForTimeout(800);
    await page.screenshot({ path: `shots/${v.name}-start.png` });
    await page.goto(server.url + '?mode=demo');
    await page.evaluate(() => window.guitarAR.unlockAudio());
    await page.waitForTimeout(4500);
    await page.screenshot({ path: `shots/${v.name}-demo.png` });
    await page.goto(server.url + '?mode=selfie');
    await page.waitForTimeout(2500);
    await page.screenshot({ path: `shots/${v.name}-selfie.png` });
    console.log(`shots/${v.name}-*.png`, JSON.stringify(await page.evaluate(() => window.guitarAR.state())));
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
