// Shared by the test and screenshot scripts: serves the built app (dist/) with `vite preview`
// and opens Chromium with a fake camera, so the camera modes run without a real one.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';

export async function serve(port = 4173) {
  const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(port), '--strictPort'], { stdio: 'pipe' });
  const url = `http://localhost:${port}/`;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(url)).ok) return { url, close: () => server.kill() };
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  server.kill();
  throw new Error('vite preview did not start — run `npm run build` first');
}

export async function launch() {
  // Use a preinstalled Chromium if there is one (cloud containers), else Playwright's own
  // (`npx playwright install chromium` once).
  const executablePath = process.env.CHROMIUM || (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
  return chromium.launch({
    executablePath,
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
    ],
  });
}
