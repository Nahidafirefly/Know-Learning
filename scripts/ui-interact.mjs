import fs from 'node:fs';
import path from 'node:path';
import { Browser } from '../cx/browser.mjs';

const url = 'http://127.0.0.1:8765/';
const browser = new Browser({
  port: 9452,
  profileDir: path.resolve('data/.ui-interact-profile'),
  dataDir: path.resolve('data'),
  headless: true,
  log: (m) => console.log('[edge]', m),
});
const errors = [];
try {
  await browser.ensureStarted();
  const page = await browser.attach({ preferUrlPart: '127.0.0.1' });
  const cdp = page.cdp || browser.cdp;
  const sid = page.sid;
  await cdp.send('Runtime.enable', {}, sid);
  await page.navigate(url, { settleMs: 1500 });
  await page.waitFor("document.querySelector('#ov-stats .stat')", { timeoutMs: 20000 });
  const views = ['overview', 'cx', 'zhs', 'ityxb', 'yuketang', 'yiban', 'settings'];
  const report = {};
  for (const v of views) {
    await page.eval(`document.querySelector('.view-tab[data-view="${v}"]').click()`);
    await new Promise((r) => setTimeout(r, 350));
    report[v] = await page.eval(`(() => {
      const el = document.querySelector('#view-${v}');
      const rect = el ? el.getBoundingClientRect() : null;
      return { visible: !!(el && !el.hidden), w: rect ? Math.round(rect.width) : 0, overflow: document.documentElement.scrollWidth - window.innerWidth };
    })()`);
  }
  await page.eval(`document.querySelector('.view-tab[data-view="cx"]').click()`);
  await new Promise((r) => setTimeout(r, 300));
  const cxState = await page.eval(`(() => ({
    board: !!document.querySelector('#board-list'),
    works: !!document.querySelector('#works-groups'),
    run: !!document.querySelector('#run-jobs'),
    exportPanel: !!document.querySelector('#export-course-body'),
    flow: document.querySelectorAll('.flow-step').length,
    navActive: document.querySelectorAll('.view-tab[aria-current="true"]').length
  }))()`);
  console.log(JSON.stringify({ report, cxState, errors }, null, 2));
} finally {
  await browser.shutdown();
}
