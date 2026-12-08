/**
 * Know Learning (Chaoxing · Zhihuishu · Yiban Assistant) v1.19.0
 * Copyright (c) 2026 Yu Mile. All rights reserved.
 * SPDX-License-Identifier: LicenseRef-Academic-NonCommercial-1.0
 * Powered by DeepSeek（AI 辅助开发）
 */

import fs from 'node:fs';
import path from 'node:path';
import { ensureDir } from './session.mjs';
import { ensureLoggedIn } from './course.mjs';

export function normalizeAnswers(answers) {
  if (!answers || typeof answers !== 'object') throw new Error('answers 必须是对象');
  const map = answers.answers && typeof answers.answers === 'object' ? answers.answers : answers;
  const out = {};
  for (const [qid, val] of Object.entries(map)) {
    if (val == null) continue;
    out[String(qid)] = val;
  }
  if (!Object.keys(out).length) throw new Error('answers 为空，没有可填的答案');
  return out;
}


export function buildFillJs(answers) {
  const map = answers && answers.answers ? answers.answers : answers;
  const parts = [];
  for (const [qid, val] of Object.entries(map || {})) {
    const q = String(qid);
    if (Array.isArray(val)) {
      
      const sets = val.map((v, i) => {
        const name = `answerEditor${q}${i + 1}`;
        const s = JSON.stringify(typeof v === 'string' ? v : String(v));
        return `(function(){try{var ed=(typeof UE!=='undefined'&&UE.getEditor)?UE.getEditor(${JSON.stringify(name)}):null;if(ed&&ed.setContent){ed.setContent(${s});if(ed.sync)ed.sync();}}catch(e){}var ta=document.getElementById(${JSON.stringify(name)});if(ta&&!ta.value){ta.value=${s};}})();`;
      });
      parts.push(`${sets.join('')} r[${JSON.stringify(q)}] = 'blank x${val.length}';`);
    } else if (typeof val === 'object' && val !== null) {
      // 兼容 { value: '...' } 之类包装
      const v = String(val.value != null ? val.value : JSON.stringify(val));
      parts.push(`var e=document.getElementById(${JSON.stringify('answer' + q)}); if(e){e.value=${JSON.stringify(v)};r[${JSON.stringify(q)}]=e.value;} else {r[${JSON.stringify(q)}]='MISSING';}`);
    } else {
      const v = typeof val === 'string' ? val : String(val);
      const q = JSON.stringify(String(qid));
      const name = JSON.stringify('answer' + qid);
      
      // 不使用 UE.getEditor(name)：它会给不存在的编辑器新建实例，252 题时会瞬间创建
      // 252 个编辑器导致页面卡死、/work/validate 超时。填空题仍走 UEditor（见上）。
      // 旧版章节测验页（.TiMu）没有隐藏域，必须勾选真正的 radio/checkbox：
      // 注意 value 才是真实字母（页面上显示的 A/B/C/D 是打乱后的顺序）。
      parts.push(
        `(function(){var v=${JSON.stringify(v)};var box=document.querySelector('.TiMu[data="${qid}"]');` +
          `if(box){` +
          // 判断题的选项是 value="true"/"false"（不是 A/B），先把整串答案映射过去
          `var jv=(function(){var t=String(v).trim().toLowerCase();var rs=box.querySelectorAll('input[type="radio"]');` +
          `var has=function(x){for(var i=0;i<rs.length;i++){if(String(rs[i].value).toLowerCase()===x)return true;}return false;};` +
          `if(!has('true')||!has('false'))return '';` +
          `if(/^(true|t|y|yes|对|正确|√)$/.test(t))return 'true';` +
          `if(/^(false|f|n|no|错|错误|×|x)$/.test(t))return 'false';return '';})();` +
          `if(jv){var jr=box.querySelector('input[type="radio"][value="'+jv+'"]');` +
          `if(jr){jr.checked=true;try{jr.dispatchEvent(new Event('input',{bubbles:true}));jr.dispatchEvent(new Event('change',{bubbles:true}));}catch(e){}` +
          `r[${q}]='filled';return;}}` +
          `var letters=String(v).split('');var hit=0;` +
          `for(var i=0;i<letters.length;i++){var L=letters[i].trim();if(!L)continue;` +
          `var inp=box.querySelector('input[type="radio"][value="'+L+'"],input[type="checkbox"][value="'+L+'"]');` +
          `if(!inp)continue;inp.checked=true;hit++;try{inp.dispatchEvent(new Event('input',{bubbles:true}));inp.dispatchEvent(new Event('change',{bubbles:true}));}catch(e){}}` +
          
          `var hid=box.querySelector('input[name="answer${qid}"]');if(hid){hid.value=letters.filter(function(x){return x.trim();}).sort().join('');}` +
          `r[${q}]=(hit?'filled':'NOCTRL');return;}` +
          `var e=document.getElementById(${name});` +
          `if(e){e.value=v;r[${q}]=e.value;}else{r[${q}]='MISSING';}})();`
      );
    }
  }
  return `(() => { var r = {}; ${parts.join(' ')} return JSON.stringify(r); })()`;
}


export function buildPostFormJs(isSubmit) {
  const py = isSubmit ? "''" : "'1'";
  return `(async () => {
    // 旧版章节测验页（form1）：没有 #submitForm，提交地址在 form1 的 action 上
    var legacyForm = document.getElementById('form1');
    if (legacyForm && !document.getElementById('submitForm')) {
      var lqids = [...document.querySelectorAll('.TiMu')].map(function (li) { return li.getAttribute('data'); }).filter(Boolean);
      var aw = document.getElementById('answerwqbid');
      if (!aw) { aw = document.createElement('input'); aw.type = 'hidden'; aw.id = 'answerwqbid'; aw.name = 'answerwqbid'; legacyForm.appendChild(aw); }
      aw.value = lqids.join(',') + ',';
      var lpy = document.getElementById('pyFlag');
      if (lpy) lpy.value = ${py};
      var lurl = legacyForm.getAttribute('action') || '';
      if (!lurl) return JSON.stringify({ ok: false, error: 'form1 没有 action' });
      var lua = '';
      try { lua = (typeof clientType === 'function') ? clientType() : '1'; } catch (e) { lua = '1'; }
      var lft = '';
      try { lft = (typeof getformType === 'function') ? getformType() : '1'; } catch (e) { lft = '1'; }
      lurl += (lurl.indexOf('?') >= 0 ? '&' : '?') + 'ua=' + encodeURIComponent(lua) + '&formType=' + encodeURIComponent(lft) + '&saveStatus=1&version=1' + (${!isSubmit} ? '&tempsave=1' : '');
      var lbody = '';
      try { lbody = $('#form1').serialize(); } catch (e) {
        var lfd = new FormData(legacyForm);
        lbody = new URLSearchParams(lfd).toString();
      }
      try {
        var resp = await fetch(lurl, {
          method: (legacyForm.getAttribute('method') || 'post').toUpperCase(),
          credentials: 'include',
          headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8', 'x-requested-with': 'XMLHttpRequest' },
          body: lbody,
        });
        var txt = await resp.text();
        var data = null;
        try { data = JSON.parse(txt); } catch (e) { data = null; }
        return JSON.stringify({ ok: true, status: resp.status, data: data, text: String(txt || '').slice(0, 400) });
      } catch (e) {
        return JSON.stringify({ ok: false, error: '旧版提交请求失败：' + e.message });
      }
    }
    var f = document.getElementById('submitForm');
    if (!f) return JSON.stringify({ ok: false, error: '页面没有 submitForm' });
    var pf = document.getElementById('pyFlag');
    if (!pf) { pf = document.createElement('input'); pf.type = 'hidden'; pf.id = 'pyFlag'; pf.name = 'pyFlag'; f.appendChild(pf); }
    pf.value = ${py};
    var qids = [...document.querySelectorAll('.questionLi, .TiMu')].map(function (li) { return li.getAttribute('data'); }).filter(Boolean);
    var qidEl = document.getElementById('questionIds');
    if (!qidEl) { qidEl = document.createElement('input'); qidEl.type = 'hidden'; qidEl.id = 'questionIds'; qidEl.name = 'questionIds'; f.appendChild(qidEl); }
    qidEl.value = qids.join(',') + ',';
    var url = f.getAttribute('action') || '';
    if (!url) return JSON.stringify({ ok: false, error: 'submitForm 没有 action' });
    if (${!isSubmit}) url += '&pyFlag=' + pf.value;
    var ua = '';
    try { ua = (typeof clientType === 'function') ? clientType() : '1'; } catch (e) { ua = '1'; }
    var formType = '';
    try { formType = (typeof getformType === 'function') ? getformType() : '1'; } catch (e) { formType = '1'; }
    url += '&ua=' + encodeURIComponent(ua) + '&formType=' + encodeURIComponent(formType) + '&saveStatus=1&version=1';
    var data = '';
    try { data = $('#submitForm').serialize(); } catch (e) {
      var fd = new FormData(f); data = new URLSearchParams(fd).toString();
    }
    return await new Promise(function (res) {
      try {
        $.ajax({ type: 'post', url: url, data: data, dataType: 'json',
          success: function (d) { res(JSON.stringify({ ok: true, data: d })); },
          error: function (x) { res(JSON.stringify({ ok: false, status: x && x.status, text: String((x && x.responseText) || '').slice(0, 400) })); } });
      } catch (e) { res(JSON.stringify({ ok: false, error: 'jQuery 提交异常：' + e.message })); }
    });
  })()`;
}


export function buildValidateJs() {
  return `(async () => { return await new Promise(function (res) {
    try {
      $.ajax({ type: 'get', url: _HOST_CP2_ + '/work/validate',
        data: { courseId: courseId, classId: classId, cpi: cpi },
        success: function (d) { res(JSON.stringify(d)); },
        error: function (x) { res(JSON.stringify({ status: 'http-' + (x && x.status) })); } });
    } catch (e) { res(JSON.stringify({ status: 'error', error: e.message })); }
  }); })()`;
}


export function buildRedoJs() {
  return `(async () => {
    return await new Promise(function (res) {
      try {
        $.ajax({ type: 'get', url: _HOST_CP2_ + '/work/phone/redo', dataType: 'json',
          data: { courseId: courseId, classId: classId, cpi: cpi, workId: workId, workAnswerId: answerId },
          success: function (d) { res(JSON.stringify(d)); },
          error: function (x) { res(JSON.stringify({ status: false, error: x && x.status })); } });
      } catch (e) { res(JSON.stringify({ status: false, error: e.message })); }
    });
  })()`;
}

function assertTaskUrl(work) {
  if (!work || !work.taskUrl) throw new Error('缺少作答页地址（taskUrl），请先调用 openWork()');
}


async function gotoTaskPage(browser, session, work, { log = () => {} } = {}) {
  assertTaskUrl(work);
  // 章节测验每次加载作答页都会重新抽题：openWork 已把页面停在 taskUrl 时，
  // 必须保留该页（keepPage），不能跳首页后再重新导航，否则题号变化、与已读题目不匹配。
  const probe = await browser.ensureStarted();
  let cur0 = '';
  try { cur0 = String(await probe.url()); } catch { cur0 = ''; }
  const page = await ensureLoggedIn(browser, session, { log, keepPage: cur0 === work.taskUrl });
  let cur = '';
  try {
    cur = String(await page.url());
  } catch {
    cur = '';
  }
  if (cur !== work.taskUrl) await page.navigate(work.taskUrl, { settleMs: 1200 });
  const ok = await page.waitFor(`document.querySelectorAll('.questionLi, .TiMu').length > 0`, { timeoutMs: 15000, intervalMs: 600 });
  if (!ok) throw new Error('没有打开作业作答页（可能作业已截止或页面改版），无法填答');
  return page;
}


export function buildReadAnswersJs(qids) {
  return `(() => {
    const out = {};
    const qids = ${JSON.stringify((qids || []).map(String))};
    for (const qid of qids) {
      const box = document.querySelector('.questionLi[data="' + qid + '"], .TiMu[data="' + qid + '"]');
      if (!box) { out[qid] = null; continue; }
      const checked = [...box.querySelectorAll('input[type="radio"],input[type="checkbox"]')]
        .filter((i) => i.checked)
        .map((i) => String(i.value || '').trim().toUpperCase())
        .filter(Boolean)
        .sort();
      const hid = box.querySelector('input[name="answer' + qid + '"]');
      const ta = box.querySelector('textarea[name="answer' + qid + '"], textarea[id="answer' + qid + '"]');
      out[qid] = { checked, hidden: hid ? String(hid.value || '') : '', text: ta ? String(ta.value || '') : '' };
    }
    return JSON.stringify(out);
  })()`;
}


export async function fillAnswers(browser, session, work, answers, { log = () => {} } = {}) {
  const map = normalizeAnswers(answers);
  const page = await gotoTaskPage(browser, session, work, { log });
  const filledRaw = await page.eval(buildFillJs(map), { timeoutMs: 40000 });
  let filled = {};
  try {
    filled = typeof filledRaw === 'string' ? JSON.parse(filledRaw) : filledRaw || {};
  } catch {
    filled = {};
  }
  const missing = Object.entries(filled)
    .filter(([, v]) => v === 'MISSING')
    .map(([k]) => k);
  if (missing.length) {
    throw new Error(`这些题目在页面上找不到（题号与作答页不匹配）：${missing.join(', ')}`);
  }
  const nocontrol = Object.entries(filled)
    .filter(([, v]) => v === 'NOCTRL')
    .map(([k]) => k);
  if (nocontrol.length) {
    throw new Error(`这些题目找到了，但页面上没有可填写的控件（暂不支持该题型）：${nocontrol.join(', ')}`);
  }
  const verify = await verifyFilled(page, map, log);
  log(`已填入 ${Object.keys(filled).length} 题答案；自检 ${verify.mismatches.length ? `有 ${verify.mismatches.length} 题不一致` : '全部一致'}`);
  return { ok: true, filled, count: Object.keys(filled).length, verify };
}

/** 把期望答案与页面读回结果对比；只校验“纯字母”的客观题，简答/填空跳过 */
async function verifyFilled(page, map, log = () => {}) {
  const qids = Object.keys(map);
  let got = {};
  try {
    const raw = await page.eval(buildReadAnswersJs(qids), { timeoutMs: 15000 });
    got = typeof raw === 'string' ? JSON.parse(raw) : raw || {};
  } catch (e) {
    log('自检读回失败（不影响继续）：' + e.message);
    return { ok: false, checked: 0, mismatches: [], error: e.message };
  }
  const mismatches = [];
  let checked = 0;
  for (const qid of qids) {
    const want = map[qid];
    if (Array.isArray(want) || (want && typeof want === 'object')) continue;
    const wantStr = String(want).trim();
    if (!/^[A-Za-z]{1,8}$/.test(wantStr)) continue;
    const wantLetters = wantStr.toUpperCase().split('').sort().join('');
    const rec = got[qid];
    if (!rec) { mismatches.push({ qid, want: wantLetters, got: '未找到题目' }); continue; }
    let actual = String(rec.hidden || '').toUpperCase().replace(/[^A-Z]/g, '');
    if (!actual && rec.checked && rec.checked.length) actual = rec.checked.join('');
    actual = actual.split('').sort().join('');
    checked += 1;
    if (actual !== wantLetters) mismatches.push({ qid, want: wantLetters, got: actual || '空' });
  }
  if (mismatches.length) log(`自检发现 ${mismatches.length} 题与期望不一致：${mismatches.slice(0, 5).map((m) => m.qid).join(', ')}`);
  return { ok: mismatches.length === 0, checked, mismatches };
}

/** 旧版章节测验页（form1）没有 #submitForm：用原生表单提交，页面的 ajax 会被超时卡住 */
export function buildLegacyNavJs(isSubmit) {
  return `(() => {
    try {
      const f = document.getElementById('form1');
      if (!f) return 'no-form';
      const qids = [...document.querySelectorAll('.TiMu')].map((li) => li.getAttribute('data')).filter(Boolean);
      let aw = document.getElementById('answerwqbid');
      if (!aw) { aw = document.createElement('input'); aw.type = 'hidden'; aw.id = 'answerwqbid'; aw.name = 'answerwqbid'; f.appendChild(aw); }
      aw.value = qids.join(',') + ',';
      const py = document.getElementById('pyFlag');
      if (py) py.value = ${isSubmit ? "''" : "'1'"};
      let u = new URL(f.getAttribute('action') || '', location.href).toString();
      u += (u.indexOf('?') >= 0 ? '&' : '?') + 'ua=1&formType=1&saveStatus=1&version=1' + (${!isSubmit} ? '&tempsave=1' : '');
      f.setAttribute('action', u);
      f.setAttribute('method', 'post');
      f.onsubmit = null;
      f.submit();
      return 'submitted';
    } catch (e) { return 'error:' + e.message; }
  })()`;
}

/** 当前页面是不是旧版章节测验/单元测验页 */
export async function isLegacyWorkPage(page) {
  try {
    return Boolean(await page.eval(`!!(document.getElementById('form1') && !document.getElementById('submitForm'))`, { timeoutMs: 5000 }));
  } catch {
    return false;
  }
}

/** 原生表单提交（页面会整页跳转，CDP evaluate 可能超时，属正常） */
async function legacyNav(page, isSubmit, { log = () => {} } = {}) {
  let marker = '';
  try {
    const filledCount = await page.eval(
      `(() => { let n = 0; let hid = 0; for (const li of document.querySelectorAll('.TiMu')) { const q = li.getAttribute('data'); if ([...li.querySelectorAll('input')].some((i) => i.checked)) n++; const h = li.querySelector('input[name="answer' + q + '"]'); if (h && h.value) hid++; } return n + '/' + hid; })()`,
      { timeoutMs: 8000 }
    );
    log(`旧版页提交前检查：已勾选/隐藏域有值 = ${filledCount} 题`);
  } catch (e) {
    log(`旧版页提交前检查失败：${e.message}`);
  }
  try {
    const raw = await page.eval(buildLegacyNavJs(isSubmit), { timeoutMs: 6000 });
    marker = typeof raw === 'string' ? raw : '';
  } catch (e) {
    
    log(`旧版页面提交后发生跳转（${e.message}），继续等待结果`);
  }
  if (marker === 'no-form') throw new Error('页面结构异常：找不到旧版试题表单');
  if (marker.startsWith('error:')) throw new Error(`旧版表单提交失败：${marker.slice(6)}`);
  await new Promise((r) => setTimeout(r, isSubmit ? 4000 : 2500));
  return { ok: true, legacy: true, marker };
}
export async function save(browser, session, work, answers, { log = () => {} } = {}) {
  const map = normalizeAnswers(answers);
  const page = await gotoTaskPage(browser, session, work, { log });
  const filledRaw = await page.eval(buildFillJs(map), { timeoutMs: 40000 });
  let filled = {};
  try {
    filled = typeof filledRaw === 'string' ? JSON.parse(filledRaw) : filledRaw || {};
  } catch {
    filled = {};
  }
  const missing = Object.entries(filled)
    .filter(([, v]) => v === 'MISSING')
    .map(([k]) => k);
  if (missing.length) throw new Error(`这些题目在页面上找不到：${missing.join(', ')}`);
  await new Promise((r) => setTimeout(r, 300));
  if (await isLegacyWorkPage(page)) {
    log('旧版章节测验页：用原生表单暂存');
    const legacy = await legacyNav(page, false, { log });
    return { ok: true, raw: legacy, filled };
  }
  let res = null;
  try {
    const raw = await page.eval(buildPostFormJs(false), { timeoutMs: 25000 });
    res = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch (e) {
    log(`页面内暂存请求失败（${e.message}），改用原生表单提交`);
    const fallback = await nativeSave(page, { log });
    if (fallback) return { ok: true, raw: fallback, filled, native: true };
    throw e;
  }
  if (!res || !res.ok || !res.data || !res.data.status) {
    throw new Error(`暂存失败：${JSON.stringify((res && (res.data || res)) || {}).slice(0, 300)}`);
  }
  return { ok: true, raw: res, filled };
}

/** 直接暂存“当前已填/已插入附件”的页面（不重新导航、不重新填答，避免冲掉刚上传的附件） */
export async function saveCurrent(browser, session, work, { log = () => {} } = {}) {
  // keepPage：绝不能在这里导航到学习通首页，否则会丢失刚才上传的附件/未保存的编辑内容
  const page = await ensureLoggedIn(browser, session, { log, keepPage: true });
  const target = work && (work.taskUrl || work.url);
  let cur = '';
  try {
    cur = String(await page.url());
  } catch {
    cur = '';
  }
  if (target && cur !== target) {
    log('当前不在作答页，暂存前先打开作答页（可能丢失未保存内容）');
    await page.navigate(target, { settleMs: 1200 });
    const ok = await page.waitFor(`document.querySelectorAll('.questionLi, .TiMu').length > 0`, { timeoutMs: 15000, intervalMs: 600 });
    if (!ok) throw new Error('没有打开作业作答页（可能作业已截止或页面改版），无法暂存');
  }
  await new Promise((r) => setTimeout(r, 300));
  if (await isLegacyWorkPage(page)) {
    log('旧版章节测验页：用原生表单暂存');
    const legacy = await legacyNav(page, false, { log });
    return { ok: true, raw: legacy, saved: true };
  }
  let res = null;
  try {
    const raw = await page.eval(buildPostFormJs(false), { timeoutMs: 25000 });
    res = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch (e) {
    log(`页面内暂存请求失败（${e.message}），改用原生表单提交`);
    const fallback = await nativeSave(page, { log });
    if (fallback) return { ok: true, raw: fallback, saved: true, native: true };
    throw e;
  }
  if (!res || !res.ok || !res.data || !res.data.status) {
    throw new Error(`暂存失败：${JSON.stringify((res && (res.data || res)) || {}).slice(0, 300)}`);
  }
  return { ok: true, raw: res, saved: true };
}


export function buildNativeSaveJs() {
  return `(() => {
    try {
      const f = document.getElementById('submitForm');
      if (!f) return 'no-form';
      const py = document.getElementById('pyFlag');
      if (py) py.value = '1';
      let u = f.getAttribute('action') || '';
      try { u = new URL(u, location.href).toString(); } catch (e) { return 'bad-action'; }
      u += (u.includes('?') ? '&' : '?') + 'ua=1&formType=1&saveStatus=1&version=1&tempsave=1';
      f.setAttribute('action', u);
      f.submit();
      return 'submitted';
    } catch (e) { return 'error:' + (e && e.message); }
  })()`;
}

/** 用原生表单暂存；页面跳转导致的 evaluate 超时按成功处理 */
async function nativeSave(page, { log = () => {} } = {}) {
  let marker = '';
  try {
    const raw = await page.eval(buildNativeSaveJs(), { timeoutMs: 8000 });
    marker = typeof raw === 'string' ? raw : '';
  } catch (e) {
    log(`原生表单暂存后页面跳转（${e.message}），按已提交处理`);
  }
  if (marker === 'no-form') return null;
  if (marker === 'bad-action') throw new Error('暂存失败：页面表单地址异常');
  if (marker.startsWith('error:')) throw new Error(`暂存失败：${marker.slice(6)}`);
  await new Promise((r) => setTimeout(r, 2500));
  return { ok: true, native: true, marker: marker || 'navigated' };
}

/** 先走页面内 fetch；超时（页面 ajax 阻塞）则退到原生表单提交 */
export async function submit(browser, session, work, answers, { dataDir, log = () => {} } = {}) {
  
  let map = {};
  try {
    map = normalizeAnswers(answers);
  } catch (e) {
    if (!/answers 为空/.test(String(e && e.message))) throw e;
    map = {};
  }
  const page = await gotoTaskPage(browser, session, work, { log });
  const filledRaw = Object.keys(map).length
    ? await page.eval(buildFillJs(map), { timeoutMs: 40000 })
    : '{}';
  let filled = {};
  try {
    filled = typeof filledRaw === 'string' ? JSON.parse(filledRaw) : filledRaw || {};
  } catch {
    filled = {};
  }
  const missing = Object.entries(filled)
    .filter(([, v]) => v === 'MISSING')
    .map(([k]) => k);
  if (missing.length) throw new Error(`这些题目在页面上找不到：${missing.join(', ')}`);

  // 与页面一致：先 /work/validate，再 POST；否则服务端只当"保存"，不生成提交记录
  // 旧版章节测验页（form1）走原生表单提交，页面自己的 ajax 会把 CDP 调用卡住
  if (await isLegacyWorkPage(page)) {
    log('旧版章节测验页：用原生表单提交');
    const legacy = await legacyNav(page, true, { log });
    let recordFile = '';
    if (dataDir) {
      try {
        ensureDir(dataDir);
        recordFile = path.join(dataDir, `submit-${work.workId || 'unknown'}-${Date.now()}.json`);
        fs.writeFileSync(
          recordFile,
          JSON.stringify({ workId: work.workId, name: work.name, taskUrl: work.taskUrl, filled, legacy, at: new Date().toISOString() }, null, 2),
          'utf8'
        );
      } catch (e) {
        log('提交记录落盘失败（不影响提交结果）:', e.message);
      }
    }
    log('✓ 已提交（旧版页面）');
    return { ok: true, raw: legacy, validate: null, filled, recordFile };
  }
  let validate = null;
  try {
    const vRaw = await page.eval(buildValidateJs(), { timeoutMs: 30000 });
    validate = typeof vRaw === 'string' ? JSON.parse(vRaw) : vRaw;
  } catch (e) {
    log('警告：/work/validate 调用异常（继续尝试提交）:', e.message);
  }
  await new Promise((r) => setTimeout(r, 300));
  const raw = await page.eval(buildPostFormJs(true), { timeoutMs: 60000 });
  const res = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!res || !res.ok || !res.data || !res.data.status) {
    throw new Error(`提交失败：${JSON.stringify((res && (res.data || res)) || {}).slice(0, 300)}`);
  }
  let recordFile = '';
  if (dataDir) {
    try {
      ensureDir(dataDir);
      recordFile = path.join(dataDir, `submit-${work.workId || 'unknown'}-${Date.now()}.json`);
      fs.writeFileSync(
        recordFile,
        JSON.stringify(
          { workId: work.workId, name: work.name, taskUrl: work.taskUrl, filled, validate, response: res, at: new Date().toISOString() },
          null,
          2
        ),
        'utf8'
      );
    } catch (e) {
      log('提交记录落盘失败（不影响提交结果）:', e.message);
      recordFile = '';
    }
  }
  log('✓ 提交成功');
  return { ok: true, raw: res, validate, filled, recordFile };
}


export async function redo(browser, session, work, { log = () => {} } = {}) {
  const page = await ensureLoggedIn(browser, session, { log });
  const entry = work.entryUrl || work.url || work.taskUrl;
  if (!entry) throw new Error('redo 需要作业 URL（url 或 taskUrl）');
  await page.navigate(entry, { settleMs: 1200 });
  const raw = await page.eval(buildRedoJs(), { timeoutMs: 30000 });
  const res = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!res || Number(res.status) !== 1) {
    throw new Error(`重做未获准：${(res && (res.msg || res.error)) || JSON.stringify(res)}`);
  }
  await new Promise((r) => setTimeout(r, 800));
  if (work.taskUrl) await page.navigate(work.taskUrl, { settleMs: 1000 });
  log('✓ 已进入新的一次作答（旧记录被覆盖，最终成绩取最高分）');
  return { ok: true, raw: res };
}

/**
 * handoff 专用提交：页面已打开、附件已插入并核对，这里只验证插入结果 → validate → POST。
 * 与 submit() 不同：不导航、不填答，复用已验证的作答页。
 */
export async function submitCurrentHandoff(page, handoff, record) {
  const objectid = String((record && record.objectid) || '');
  const editorName = String((handoff && handoff.editorName) || '');
  if (!objectid || !editorName) {
    const e = new Error('缺少附件或作答区标识，已停止提交');
    e.code = 'HANDOFF_UPLOAD_FAILED';
    throw e;
  }
  const checkRaw = await page.eval(`(() => {
    const ta = document.getElementById(${JSON.stringify(editorName)});
    let html = ta ? String(ta.value || '') : '';
    if (!html && typeof UE !== 'undefined' && UE.instants) {
      for (const k of Object.keys(UE.instants)) { try { const c = UE.instants[k].getContent(); if (c) { html = c; break; } } catch (e) {} }
    }
    return JSON.stringify({ ok: html.indexOf(${JSON.stringify(objectid)}) >= 0, chars: html.length });
  })()`, { timeoutMs: 15000 });
  const check = typeof checkRaw === 'string' ? JSON.parse(checkRaw) : checkRaw;
  if (!check || !check.ok) {
    const e = new Error('附件未正确插入作答区，已停止提交（请在学习通手动检查）');
    e.code = 'HANDOFF_UPLOAD_FAILED';
    throw e;
  }
  let validate = null;
  try {
    const vRaw = await page.eval(buildValidateJs(), { timeoutMs: 30000 });
    validate = typeof vRaw === 'string' ? JSON.parse(vRaw) : vRaw;
  } catch { /* validate 异常不阻断，与 submit() 一致 */ }
  await new Promise((r) => setTimeout(r, 300));
  const raw = await page.eval(buildPostFormJs(true), { timeoutMs: 60000 });
  const res = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!res || !res.ok || !res.data || !res.data.status) {
    const e = new Error('提交未获确认：' + JSON.stringify((res && (res.data || res)) || {}).slice(0, 300));
    e.code = 'HANDOFF_UNCERTAIN';
    throw e;
  }
  return { ok: true, submitted: true, validate, response: res };
}


export default { fillAnswers, save, submit, redo };
