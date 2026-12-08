
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { endpointUrl, normalizeApi } from '../engine/api.mjs';
import { newDocx } from '../engine/docgen.mjs';

const MAX_QUESTIONS = 150;

function nowTag() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normalizeText(s) {
  return String(s || '')
    .replace(/\s+/g, '')
    .replace(/[，。；：、？！“”‘’（）()【】\[\]<>《》·,.;:?!'"`~\-—_]/g, '')
    .toLowerCase();
}

function fingerprint(q) {
  const stem = normalizeText(q.stem);
  const opts = (q.opts || []).map((o) => normalizeText(o.text || o)).sort().join('|');
  return crypto.createHash('sha1').update(stem + '#' + opts).digest('hex').slice(0, 16);
}

function typeLabel(t) {
  return ({
    single: '单选题',
    multiple: '多选题',
    judge: '判断题',
    blank: '填空题',
    short: '简答题',
    essay: '简答题',
    calc: '计算题',
    unknown: '题目',
  })[t] || '题目';
}

async function chatOnce(api, apiKey, messages, { maxTokens = 12000, timeoutMs = 180000 } = {}) {
  const norm = normalizeApi(api);
  const openai = norm.protocol === 'openai';
  const url = endpointUrl(norm, 'chat');
  const headers = { 'content-type': 'application/json' };
  if (openai) headers.authorization = `Bearer ${apiKey}`;
  else {
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
  }
  const body = openai
    ? { model: norm.model, max_tokens: maxTokens, temperature: 0.2, response_format: { type: 'json_object' }, messages }
    : {
        model: norm.model,
        max_tokens: maxTokens,
        temperature: 0.2,
        system: messages.find((m) => m.role === 'system')?.content,
        messages: messages.filter((m) => m.role !== 'system'),
      };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ac.signal });
    const text = await res.text();
    if (!res.ok) throw new Error(`AI 接口返回 ${res.status}：${text.slice(0, 300)}`);
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`AI 接口返回的不是 JSON：${text.slice(0, 200)}`);
    }
    if (openai) {
      const msg = json.choices?.[0]?.message;
      return String(msg?.content || '').trim();
    }
    const parts = Array.isArray(json.content) ? json.content : [];
    return parts.filter((p) => p && p.type === 'text').map((p) => p.text).join('\n').trim();
  } finally {
    clearTimeout(timer);
  }
}

function extractJson(text) {
  const raw = String(text || '').trim();
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fence ? fence[1] : raw).trim();
  const start = body.indexOf('{');
  if (start < 0) throw new Error('AI 没有返回 JSON');
  const src = body.slice(start);
  
  try {
    return JSON.parse(src);
  } catch {
    
  }
  
  const cleaned = src.replace(/,\s*([}\]])/g, '$1');
  try {
    return JSON.parse(cleaned);
  } catch {
    
  }
  
  for (let i = cleaned.length - 1; i > 0; i--) {
    if (cleaned[i] !== '}') continue;
    try {
      return JSON.parse(cleaned.slice(0, i + 1));
    } catch {
      
    }
  }
  throw new Error('AI 返回的 JSON 解析失败（可能被截断）');
}

const SYSTEM_PROMPT = `你是中国高校课程的资深助教，负责把作业/考试题整理成"逐题答案与总结"。
要求：
1. 只输出一个 JSON 对象，不要任何解释文字、不要 markdown 代码块。
2. 结构：{"items":[{"index":数字,"knowledge":"知识点（不超过 18 个汉字，能体现考点，例如：复数的辐角主值）","answer":"答案，选择题写字母；多选题写全部字母；填空题按空序用 / 分隔；简答题写完整要点","optionAnalysis":[{"label":"A","verdict":"正确|错误","reason":"为什么对/错"}],"solution":"解题步骤或关键推导，可含公式的纯文本形式","summary":"一句话方法总结","pitfall":"最容易错的地方"}]}
3. 选择题必须逐项分析；非选择题 optionAnalysis 给空数组。
4. 数学公式用纯文本写清楚（如 arctan3、e^(-2t)cos t、sum(n=1..∞)），不要用 LaTeX 反斜杠命令。
5. 不确定时给出最可能的答案，并在 pitfall 里说明"存在不确定性"。
6. knowledge 要尽量复用题目里的考点措辞，便于同一知识点的题目合并。`;

function formatQuestionsForAi(rows) {
  return rows
    .map((r, i) => {
      const q = r.q;
      const opts = (q.opts || []).map((o) => `${o.label || o.value || ''}. ${o.text || ''}`).join('\n');
      return [
        `#${i + 1}（来源：${r.workName}｜${typeLabel(q.type)}）`,
        `题干：${q.stem || ''}`,
        opts ? `选项：\n${opts}` : '',
        q.blanks ? `空格数：${q.blanks}` : '',
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n\n');
}

async function analyzeBatch(api, apiKey, batch, courseName, { log = () => {}, label = '' } = {}) {
  const user = `课程：${courseName}\n请逐题解析下面 ${batch.length} 道题，题号从 #1 开始对应本批。\n\n${formatQuestionsForAi(batch)}`;
  const attemptOnce = async () => {
    const text = await chatOnce(api, apiKey, [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: user },
    ]);
    const json = extractJson(text);
    if (!Array.isArray(json.items)) throw new Error('AI 返回里没有 items 数组');
    return json.items;
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await attemptOnce();
    } catch (e) {
      log(`第 ${label || '?'} 批解析失败（第 ${attempt + 1} 次）：${e.message}`);
      if (attempt === 1) break;
    }
  }
  if (batch.length > 2) {
    const mid = Math.floor(batch.length / 2);
    log(`第 ${label || '?'} 批拆成两小批重试（${mid}+${batch.length - mid}）`);
    const a = await analyzeBatch(api, apiKey, batch.slice(0, mid), courseName, { log, label: `${label}-a` });
    const b = await analyzeBatch(api, apiKey, batch.slice(mid), courseName, { log, label: `${label}-b` });
    return [...a, ...b];
  }
  log(`第 ${label || '?'} 批最终失败，先留空占位`);
  return [];
}

async function mapLimit(list, limit, fn) {
  const out = new Array(list.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, list.length || 1)) }, async () => {
    while (true) {
      const i = next++;
      if (i >= list.length) return;
      out[i] = await fn(list[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

async function analyze(api, apiKey, rows, { log = () => {}, onProgress = () => {} } = {}) {
  const batchSize = 3;
  const concurrency = Math.max(1, Math.min(3, Number(process.env.EXPORT_AI_CONCURRENCY) || 3));
  const out = new Array(rows.length);
  const batches = [];
  for (let i = 0; i < rows.length; i += batchSize) batches.push({ start: i, rows: rows.slice(i, i + batchSize) });
  let done = 0;
  await mapLimit(batches, concurrency, async (batch) => {
    const items = await analyzeBatch(api, apiKey, batch.rows, rows[0]?.courseName || '', {
      log,
      label: String(batch.start / batchSize + 1),
    });
    for (let k = 0; k < batch.rows.length; k++) {
      const ai = items.find((x) => Number(x.index) === k + 1) || items[k] || {};
      out[batch.start + k] = {
        knowledge: String(ai.knowledge || '').trim() || '未分类',
        answer: String(ai.answer || '').trim() || '（未生成）',
        optionAnalysis: Array.isArray(ai.optionAnalysis) ? ai.optionAnalysis : [],
        solution: String(ai.solution || '').trim(),
        summary: String(ai.summary || '').trim(),
        pitfall: String(ai.pitfall || '').trim(),
      };
    }
    done += batch.rows.length;
    onProgress(done, rows.length);
  });
  return out;
}

function groupByKnowledge(rows) {
  const groups = new Map();
  for (const r of rows) {
    const key = normalizeText(r.ai.knowledge) || '未分类';
    if (!groups.has(key)) groups.set(key, { knowledge: r.ai.knowledge || '未分类', items: [] });
    groups.get(key).items.push(r);
  }
  const list = [...groups.values()];
  list.forEach((g) => g.items.sort((a, b) => (a.q.type || '').localeCompare(b.q.type || '') || a.order - b.order));
  list.sort((a, b) => b.items.length - a.items.length || a.knowledge.localeCompare(b.knowledge, 'zh'));
  let n = 0;
  for (const g of list) for (const it of g.items) it.no = ++n;
  return list;
}

function optionAnalysisHtml(item) {
  const list = item.ai.optionAnalysis || [];
  if (!list.length) return '';
  return list
    .map(
      (o) =>
        `<p class="opt"><span class="tag">（${escapeHtml(o.label || '')}）</span>${escapeHtml(o.verdict || '')}。${escapeHtml(o.reason || '')}</p>`
    )
    .join('');
}

function renderHtml(groups, meta) {
  const blocks = [];
  for (const g of groups) {
    const head = `<h2 class="kp"><span class="kp-bar"></span>${escapeHtml(g.knowledge)}<span class="kp-count">${g.items.length} 题</span></h2>`;
    const first = g.items[0];
    const rest = g.items.slice(1);
    blocks.push(head);
    blocks.push(questionHtml(first, true));
    if (rest.length) {
      blocks.push(
        `<div class="extra"><div class="extra-title">同一知识点的补充题（${rest.length} 题）</div>${rest
          .map(
            (it) =>
              `<div class="extra-item"><p class="ex-q"><b>${it.no}.</b> ${escapeHtml(it.q.stem || '')}</p><p class="ex-a"><b>答案：</b>${escapeHtml(
                it.ai.answer
              )}</p>${it.ai.summary ? `<p class="ex-s">${escapeHtml(it.ai.summary)}</p>` : ''}</div>`
          )
          .join('')}</div>`
      );
    }
  }
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(meta.courseName)} · 题库与解析</title>
<style>
  @page { size: A4; margin: 16mm 14mm 18mm 14mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: "Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif; color: #1b1a22; font-size: 10.5pt; line-height: 1.62; }
  .doc-head { border-bottom: 2.5px solid #1b1a22; padding-bottom: 10px; margin-bottom: 14px; }
  .doc-brand { display: flex; align-items: baseline; gap: 10px; }
  .doc-brand b { font-size: 13pt; letter-spacing: .5px; }
  .doc-brand span { font-size: 8.5pt; color: #6b6875; }
  h1 { font-size: 19pt; margin: 8px 0 4px; line-height: 1.25; }
  .doc-meta { color: #55525f; font-size: 9pt; }
  h2.kp { font-size: 13.5pt; margin: 20px 0 10px; padding: 6px 10px; background: #fff3d9; border: 1.6px solid #1b1a22; border-radius: 8px; display: flex; align-items: center; gap: 8px; }
  .kp-bar { width: 6px; height: 18px; background: #ff5c8a; border-radius: 3px; display: inline-block; }
  .kp-count { margin-left: auto; font-size: 9pt; font-weight: 400; color: #6b6875; }
  .q { border: 1.2px solid #d9d4c7; border-radius: 10px; padding: 10px 12px; margin-bottom: 12px; page-break-inside: avoid; background: #fffdf8; }
  .q .no { font-weight: 700; margin-right: 4px; }
  .q .type { font-size: 8.5pt; color: #6b6875; border: 1px solid #d9d4c7; border-radius: 999px; padding: 0 7px; margin-left: 6px; }
  .stem { font-weight: 600; margin: 4px 0 6px; }
  .row { margin: 3px 0; }
  .label { font-weight: 700; color: #8a2be2; }
  .ans { font-weight: 700; }
  .opt { padding-left: 14px; color: #33313b; }
  .opt .tag { color: #55525f; }
  .summary { background: #eef9f1; border-left: 3px solid #2fcb87; padding: 4px 8px; margin-top: 6px; border-radius: 4px; }
  .pit { background: #fff0f4; border-left: 3px solid #ff5c8a; padding: 4px 8px; margin-top: 6px; border-radius: 4px; }
  .extra { border: 1.2px dashed #c9c3b4; border-radius: 10px; padding: 8px 12px; margin: -4px 0 14px; background: #fffef9; page-break-inside: avoid; }
  .extra-title { font-weight: 700; font-size: 10pt; color: #6b6875; margin-bottom: 6px; }
  .extra-item { margin: 6px 0; padding-left: 6px; border-left: 2px solid #ffd166; }
  .ex-q { margin: 2px 0; font-weight: 600; }
  .ex-a { margin: 2px 0; }
  .ex-s { margin: 2px 0; color: #6b6875; font-size: 9.5pt; }
  .foot { margin-top: 18px; border-top: 1px solid #d9d4c7; padding-top: 6px; font-size: 8.5pt; color: #8b8794; display: flex; justify-content: space-between; }
</style></head>
<body>
  <div class="doc-head">
    <div class="doc-brand"><b>Know Learning</b><span>题库与逐题解析</span></div>
    <h1>${escapeHtml(meta.courseName)}</h1>
    <div class="doc-meta">共 ${meta.total} 题（去重后 ${meta.unique} 题）· ${meta.groups} 个知识点 · 生成于 ${escapeHtml(meta.time)} · 来源：${escapeHtml(meta.sourceNames)}</div>
  </div>
  ${blocks.join('\n')}
  <div class="foot"><span>Know Learning · 仅供个人复习使用</span><span>答案由 AI 生成，请自行核对</span></div>
</body></html>`;
}

function questionHtml(r, isMain) {
  const q = r.q;
  const opts = (q.opts || [])
    .map((o) => `<p class="opt"><span class="tag">${escapeHtml(o.label || o.value || '')}.</span> ${escapeHtml(o.text || '')}</p>`)
    .join('');
  return `<div class="q">
    <div><span class="no">${r.no}.</span><span class="stem">${escapeHtml(q.stem || '')}</span><span class="type">${typeLabel(q.type)}</span></div>
    ${opts}
    <p class="row"><span class="label">【知识点】</span>${escapeHtml(r.ai.knowledge)}</p>
    <p class="row"><span class="label">【答案】</span><span class="ans">${escapeHtml(r.ai.answer)}</span></p>
    ${optionAnalysisHtml(r)}
    ${r.ai.solution ? `<p class="row"><span class="label">【解析】</span>${escapeHtml(r.ai.solution)}</p>` : ''}
    ${r.ai.summary ? `<p class="summary"><b>【总结】</b>${escapeHtml(r.ai.summary)}</p>` : ''}
    ${r.ai.pitfall ? `<p class="pit"><b>【易错点】</b>${escapeHtml(r.ai.pitfall)}</p>` : ''}
    <p class="row" style="color:#8b8794;font-size:8.5pt">来源：${escapeHtml(r.workName)}${r.dupCount > 1 ? `（同题出现在 ${r.dupCount} 份作业中）` : ''}</p>
  </div>`;
}

function buildDocxBlocks(groups, meta) {
  const blocks = [
    { type: 'p', text: `共 ${meta.total} 题（去重后 ${meta.unique} 题）· ${meta.groups} 个知识点 · 生成于 ${meta.time}` },
  ];
  for (const g of groups) {
    blocks.push({ type: 'h1', text: `【知识点】${g.knowledge}（${g.items.length} 题）` });
    for (const r of g.items) {
      blocks.push({ type: 'h2', text: `${r.no}. ${r.q.stem || ''}` });
      (r.q.opts || []).forEach((o) => blocks.push({ type: 'p', text: `${o.label || o.value || ''}. ${o.text || ''}` }));
      blocks.push({ type: 'p', text: `知识点：${r.ai.knowledge}` });
      blocks.push({ type: 'p', text: `答案：${r.ai.answer}` });
      for (const o of r.ai.optionAnalysis || []) blocks.push({ type: 'p', text: `（${o.label || ''}）${o.verdict || ''}。${o.reason || ''}` });
      if (r.ai.solution) blocks.push({ type: 'p', text: `解析：${r.ai.solution}` });
      if (r.ai.summary) blocks.push({ type: 'p', text: `总结：${r.ai.summary}` });
      if (r.ai.pitfall) blocks.push({ type: 'p', text: `易错点：${r.ai.pitfall}` });
      blocks.push({ type: 'p', text: `来源：${r.workName}` });
      blocks.push({ type: 'spacer' });
    }
  }
  return blocks;
}

async function writePdf(html, filePath) {
  const tmpDir = path.dirname(filePath);
  fs.mkdirSync(tmpDir, { recursive: true });
  const htmlFile = path.join(tmpDir, `.render-${Date.now()}.html`);
  fs.writeFileSync(htmlFile, html, 'utf8');
  const { Browser } = await import('../cx/browser.mjs');
  const printer = new Browser({
    port: 9447,
    profileDir: path.join(tmpDir, '.pdf-profile'),
    dataDir: tmpDir,
    headless: true,
    log: () => {},
  });
  try {
    const page = await printer.ensureStarted({ headless: true });
    await page.navigate('file:///' + htmlFile.replace(/\\/g, '/'), { settleMs: 700 });
    await page.printPdf(filePath);
  } finally {
    try {
      await printer.shutdown();
    } catch {
      
    }
    try {
      if (process.env.KEEP_EXPORT_HTML === '1') {
        fs.copyFileSync(htmlFile, path.join(tmpDir, path.basename(filePath).replace(/\.pdf$/i, '.html')));
      }
      fs.unlinkSync(htmlFile);
    } catch {
      
    }
  }
}


export async function exportCourse({ cx, course, api, apiKey, outDir, limit = MAX_QUESTIONS, log = () => {}, onProgress = () => {} }) {
  if (!course || !course.courseId) throw new Error('缺少课程信息');
  const cap = Math.max(1, Math.min(MAX_QUESTIONS, Number(limit) || MAX_QUESTIONS));

  
  const works = (await cx.listWorks(course)) || [];
  log(`课程「${course.name}」共 ${works.length} 项作业`);
  onProgress({ phase: 'collect', done: 0, total: works.length, note: '正在抓作业题目' });

  const collected = [];
  const errors = [];
  let opened = 0;
  let cachedCount = 0;
  const cacheDir = path.join(process.cwd(), 'data', 'cache', 'questions');
  fs.mkdirSync(cacheDir, { recursive: true });
  const cacheFile = (w) => path.join(cacheDir, `${course.courseId}-${w.workId}.json`);
  const readCache = (w) => {
    try {
      const file = cacheFile(w);
      const st = fs.statSync(file);
      if (Date.now() - st.mtimeMs > 3 * 86400000) return null; 
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!Array.isArray(data.questions)) return null;
      return data.questions; 
    } catch {
      return null;
    }
  };
  const writeCache = (w, questions) => {
    try {
      fs.writeFileSync(cacheFile(w), JSON.stringify({ workId: w.workId, name: w.name, savedAt: new Date().toISOString(), questions }));
    } catch {
      
    }
  };
  for (const w of works) {
    if (collected.length >= cap) break;
    const hit = readCache(w);
    if (hit) {
      cachedCount++;
      for (const q of hit) collected.push({ q, workName: w.name, workId: w.workId, source: 'work' });
      log(`「${w.name}」命中缓存 ${hit.length} 题`);
      opened++;
      onProgress({ phase: 'collect', done: opened, total: works.length, note: '正在抓作业题目（缓存）' });
      continue;
    }
    try {
      const info = await cx.openWork(w, { allowView: true });
      const qs = (info.questions || []).filter((q) => q && q.stem);
      log(`「${w.name}」抓到 ${qs.length} 题${info.viewMode ? '（已完成，详情页只读）' : ''}`);
      if (qs.length) writeCache(w, qs);
      else writeCache(w, []);
      for (const q of qs) collected.push({ q, workName: w.name, workId: w.workId, source: 'work' });
    } catch (e) {
      errors.push(`「${w.name}」：${e.message}`);
      log(`「${w.name}」抓题失败：${e.message}`);
    }
    opened++;
    onProgress({ phase: 'collect', done: opened, total: works.length, note: '正在抓作业题目' });
  }
  if (cachedCount) log(`其中 ${cachedCount} 项作业来自本地题目缓存`);

  // 考试不再参与自动化（入场要本人验证），题库导出也不去开考试页，避免消耗作答机会

  if (!collected.length) {
    throw new Error(`没有抓到题目${errors.length ? `；失败原因：${errors.slice(0, 3).join('；')}` : ''}`);
  }
  return await writeQuestionBank({ collected, courseName: course.name, api, apiKey, outDir, limit: cap, log, onProgress, errors });
}

/**
 * 通用题库导出：去重 → AI 解析 → 按知识点分组 → PDF + Word。
 * 学习通（exportCourse）与传智（plat/ityxb/exporter.mjs）共用这一套排版。
 */
export async function writeQuestionBank({ collected, courseName, api, apiKey, outDir, limit = MAX_QUESTIONS, log = () => {}, onProgress = () => {}, errors = [] }) {
  const cap = Math.max(1, Math.min(MAX_QUESTIONS, Number(limit) || MAX_QUESTIONS));

  
  const byFp = new Map();
  for (const item of collected) {
    const fp = fingerprint(item.q);
    const hit = byFp.get(fp);
    if (hit) {
      hit.dupCount++;
      continue;
    }
    byFp.set(fp, { ...item, dupCount: 1 });
  }
  const unique = [...byFp.values()].slice(0, cap).map((r, i) => ({ ...r, order: i }));
  log(`去重后 ${unique.length} 题（原始 ${collected.length} 题）`);

  
  onProgress({ phase: 'analyze', done: 0, total: unique.length, note: 'AI 正在逐题解析' });
  const aiList = await analyze(api, apiKey, unique, { log, onProgress: (d, t) => onProgress({ phase: 'analyze', done: d, total: t, note: 'AI 正在逐题解析' }) });
  unique.forEach((r, i) => {
    r.ai = aiList[i] || { knowledge: '未分类', answer: '（未生成）' };
  });

  
  const groups = groupByKnowledge(unique);

  
  const safeCourse = String(courseName || '课程').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40);
  const dir = path.join(outDir, `${safeCourse}-${nowTag()}`);
  fs.mkdirSync(dir, { recursive: true });
  const sourceNames = [...new Set(unique.map((r) => r.workName))].join('、');
  const meta = {
    courseName: courseName || '课程',
    total: collected.length,
    unique: unique.length,
    groups: groups.length,
    time: new Date().toLocaleString('zh-CN', { hour12: false }),
    sourceNames: sourceNames.slice(0, 80),
  };
  const html = renderHtml(groups, meta);
  const pdfPath = path.join(dir, `${safeCourse}-题库解析.pdf`);
  const docxPath = path.join(dir, `${safeCourse}-题库解析.docx`);
  onProgress({ phase: 'render', done: 0, total: 1, note: '正在排版 PDF / Word' });
  await writePdf(html, pdfPath);
  const d = newDocx({ title: `${meta.courseName} · 题库与解析`, blocks: buildDocxBlocks(groups, meta), outPath: docxPath });
  onProgress({ phase: 'done', done: 1, total: 1, note: '导出完成' });
  return { ok: true, dir, pdf: pdfPath, docx: docxPath, docxParagraphs: d.paragraphs, count: unique.length, duplicated: collected.length - unique.length, groups: groups.length, errors };
}

export default { exportCourse, writeQuestionBank };