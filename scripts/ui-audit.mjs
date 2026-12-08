// 布局/溢出审计：1440 / 1024 / 390 三档 × 7 视图，顺带出 1440 截图与 390 移动截图。
// 不要用 msedge --dump-dom：页面有 SSE 长连接会挂住，统一走 CDP。
import fs from 'node:fs';
import path from 'node:path';
import { Browser } from '../cx/browser.mjs';

const url = process.argv.find((a) => /^https?:\/\//.test(a)) || 'http://127.0.0.1:8765/';
const shotDir = path.resolve('docs/screenshots');
const ver = '1.26.0';
fs.mkdirSync(shotDir, { recursive: true });

const VIEWS = ['overview', 'cx', 'zhs', 'ityxb', 'yuketang', 'yiban', 'settings'];
const WIDTHS = [1440, 1024, 390];

const browser = new Browser({
  port: Number(process.env.CX_UI_CHECK_PORT || 9452),
  profileDir: path.resolve('data/.ui-audit-profile'),
  dataDir: path.resolve('data'),
  headless: true,
  log: () => {},
});

const issues = [];

const measure = (view) => `(() => {
  const v = document.querySelector('.view[data-view="${view}"]');
  if (!v) return { view: '${view}', missing: true };
  const heads = Array.from(v.querySelectorAll('.hero-title, .section-title, .panel-title'))
    .filter(h => h.offsetParent !== null)
    .map(h => ({ t: (h.textContent || '').trim().slice(0, 20), sw: h.scrollWidth, cw: h.clientWidth }))
    .filter(h => h.sw > h.cw + 2);
  const wide = Array.from(v.querySelectorAll('*'))
    .filter(e => e.offsetParent !== null && e.getBoundingClientRect().right > window.innerWidth + 2)
    .slice(0, 6)
    .map(e => (e.className && typeof e.className === 'string' ? e.className : e.tagName).split(' ')[0]);
  return { view: '${view}', scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth, heads, wide };
})()`;

const clickView = (view) => `(() => { const b = document.querySelector('.view-tab[data-view="${view}"]'); if (b) b.click(); return !!b; })()`;

try {
  await browser.ensureStarted();
  const page = await browser.attach({ preferUrlPart: '127.0.0.1' });
  const cdp = page.cdp || browser.cdp;
  const sid = page.sid;
  const jsProblems = [];
  cdp.on('Runtime.exceptionThrown', (p) => {
    const d = p.exceptionDetails || {};
    jsProblems.push((d.exception && d.exception.description) || d.text || 'unknown');
  });
  await cdp.send('Network.enable', {}, sid, 10000).catch(() => {});
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true }, sid, 10000).catch(() => {});
  await cdp.send('Runtime.enable', {}, sid, 10000).catch(() => {});

  await page.navigate(url, { settleMs: 1800, timeoutMs: 45000 });
  await page.waitFor("!!document.querySelector('#ov-stats .stat')", { timeoutMs: 25000 }).catch(() => {});

  for (const width of WIDTHS) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 960, deviceScaleFactor: 1, mobile: width < 700 }, sid, 10000);
    await new Promise((r) => setTimeout(r, 450));
    for (const view of VIEWS) {
      await page.eval(clickView(view));
      await new Promise((r) => setTimeout(r, 320));
      const m = await page.evalJson(measure(view));
      if (m.missing) { issues.push(`${width}:${view} missing`); continue; }
      if (m.scrollW > m.innerW + 2) issues.push(`${width}:${view} overflow ${m.scrollW}>${m.innerW} ${JSON.stringify(m.wide)}`);
      for (const h of m.heads) issues.push(`${width}:${view} clipped "${h.t}" ${h.sw}>${h.cw}`);
    }
    if (width === 1440 || width === 390) {
      for (const view of VIEWS) {
        await page.eval(clickView(view));
        await new Promise((r) => setTimeout(r, 400));
        const file = path.join(shotDir, `ui-${ver}-${view}${width === 390 ? '-mobile' : ''}.png`);
        await fs.promises.rm(file, { force: true });
        await page.screenshot(file).catch(() => {});
      }
    }
  }
  await cdp.send('Emulation.clearDeviceMetricsOverride', {}, sid, 10000).catch(() => {});

  console.log(JSON.stringify({ ok: issues.length === 0, issues, jsProblems }, null, 2));
} catch (e) {
  issues.push('fatal: ' + e.message);
  console.log(JSON.stringify({ ok: false, issues }, null, 2));
} finally {
  try { await browser.shutdown(); } catch {}
}

process.exit(issues.length ? 1 : 0);