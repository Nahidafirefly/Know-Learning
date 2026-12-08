
// 说明：不要用 `msedge --dump-dom` 验证本应用——页面里的 SSE(/api/run/events) 是长连接，

import fs from 'node:fs';
import path from 'node:path';
import { Browser } from '../cx/browser.mjs';

const url = process.argv.find((a) => /^https?:\/\//.test(a)) || 'http://127.0.0.1:8765/';
const headless = !process.argv.includes('--headful');
const outDir = path.resolve('data/tmp');
fs.mkdirSync(outDir, { recursive: true });

const browser = new Browser({
  port: Number(process.env.CX_UI_CHECK_PORT || 9451),
  profileDir: path.resolve('data/.ui-check-profile'),
  dataDir: path.resolve('data'),
  headless,
  log: (m) => console.log('[edge]', m),
});

const problems = [];
let shot = '';

try {
  await browser.ensureStarted();
  const page = await browser.attach({ preferUrlPart: '127.0.0.1' });

  
  const cdp = page.cdp || browser.cdp;
  const sid = page.sid;
  cdp.on('Runtime.exceptionThrown', (p) => {
    const d = p.exceptionDetails || {};
    problems.push('exception: ' + (d.exception?.description || d.text || 'unknown'));
  });
  cdp.on('Runtime.consoleAPICalled', (p) => {
    if (p.type === 'error') {
      problems.push('console.error: ' + (p.args || []).map((a) => a.value || a.description || '').join(' '));
    }
  });
  await cdp.send('Runtime.enable', {}, sid, 10000).catch(() => {});

  await page.navigate(url, { settleMs: 1500, timeoutMs: 45000 });
  await page.waitFor("!!document.querySelector('#ov-stats .stat')", { timeoutMs: 20000 }).catch(() => {
    problems.push('总览统计未渲染（#ov-stats .stat 不存在）');
  });

  await new Promise((r) => setTimeout(r, 1200));
  const snapshot = await page.evalJson(`(() => ({
    title: document.title,
    views: Array.from(document.querySelectorAll('.view')).map(v => v.dataset.view),
    activeView: (document.querySelector('.view:not([hidden])') || {}).dataset?.view || '',
    stats: document.querySelectorAll('#ov-stats .stat').length,
    boardRows: document.querySelectorAll('#board-list .board-row, #board-list .ov-line').length,
    connectCards: document.querySelectorAll('#connect-body .panel').length,
    worksToolbar: !!document.querySelector('#works-toolbar'),
    mergedHead: !!document.querySelector('.merge-head'),
    skillsInSettings: !!document.querySelector('#view-settings #sec-skills'),
    version: (document.querySelector('.footer-copyright') || {}).textContent || ''
  }))()`);

  shot = path.join(outDir, 'ui-check.png');
  await page.screenshot(shot).catch(() => { shot = ''; });

  console.log(JSON.stringify({ ok: problems.length === 0, snapshot, problems, screenshot: shot }, null, 2));
} catch (e) {
  problems.push('fatal: ' + e.message);
  console.log(JSON.stringify({ ok: false, problems, screenshot: shot }, null, 2));
} finally {
  try { await browser.shutdown(); } catch {}
}

process.exit(problems.length ? 1 : 0);