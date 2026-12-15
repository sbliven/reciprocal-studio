// Headless Chromium for the checks (Playwright, SwiftShader WebGL2).
// RECIPROCAL_THROTTLE=N (N > 1) slows the CPU of every page the checks open N× (CDP
// Emulation.setCPUThrottlingRate), including tabs the app opens itself, to stand in for a slow,
// loaded CI runner: the checks must wait on conditions, never on time. Off by default.

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

export const LAUNCH = { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] };
export const THROTTLE = Math.max(1, Number(process.env.RECIPROCAL_THROTTLE) || 1);

export async function launch() {
  const browser = await chromium.launch(LAUNCH);
  if (THROTTLE > 1) throttlePages(browser, THROTTLE);
  return browser;
}

/** Throttle every page of every context of `browser` (browser.newPage goes through newContext). */
function throttlePages(browser, rate) {
  const done = new WeakSet();
  const slow = async (page) => {
    if (done.has(page)) return;
    done.add(page);
    try {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate });
    } catch (e) { /* the page closed already */ }
  };
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (options) => {
    const context = await newContext(options);
    const newPage = context.newPage.bind(context);
    context.newPage = async () => { const page = await newPage(); await slow(page); return page; };
    context.on('page', slow); // pages the app opens (window.open, links)
    return context;
  };
}
