import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { BASE_URL, hasLogin, uidOf } from './session.mjs';
import { cleanText, decodeEntities, getAttachments, htmlToText, parseQuestionsFromHtml } from './works.mjs';
import { uploadAttachment } from './attach.mjs';
import { submitCurrentHandoff } from './submit.mjs';

const MOOC_HOSTS = new Set(['mooc1.chaoxing.com', 'mooc1-1.chaoxing.com', 'mooc2.chaoxing.com', 'mooc2-ans.chaoxing.com']);
const WORK = '/(?:mooc-ans/)?(?:mooc2/)?work/';
const ENTRY = new RegExp(`^${WORK}(?:task|dowork|viewWork|reviewWork)$`, 'i');
const EDIT = new RegExp(`^${WORK}dowork$`, 'i');
const SUBMIT = new RegExp(`^${WORK}(?:add|addWork|submit|submitWork|saveWork)$`, 'i');
const ID = /^\d+$/;
const ATTACH_REQUIREMENT = /(?:上传|提交|附上|以|作为)[^。；;\n]{0,60}(?:附件|文件|文档|报告|作品|PDF|DOCX?|PPTX?|XLSX?|ZIP)|(?:附件|文件|文档)[^。；;\n]{0,24}(?:上传|提交)|(?:附件|文件)题/i;
const UNSUPPORTED_TEXT = /(?:实训|AI实践|智能评测|考试|交卷|诚信承诺|验证码|考试模式|禁止.*(?:附件|上传)|(?:不要|无需|不必|不得|不能|不允许|不需要)\s*(?:上传|提交)\s*(?:附件|文件)|(?:分别|同时|另外|还需|并且|再)\s*(?:填写|输入|作答|上传|提交)|(?:[2-9]|[两二三四五六七八九十多])\s*(?:个|份|项)\s*(?:附件|文件|文档|报告))/i;
const INSTRUCTION = /^(?:work(?:desc(?:ription)?|require(?:ment[s]?)?|intro(?:duction)?|instructions?|explain|remark)|(?:task|homework)(?:desc(?:ription)?|requirements?|instructions?)|upload(?:requirements?|instructions?))$/i;
const RAW = /<\s*(script|style|textarea|template|noscript)\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/\s*\1\s*>|<!--[\s\S]*?-->/gi;

export function handoffError(code, message) {
  return Object.assign(new Error(message), { code });
}

function safeURL(value, base) {
  try {
    const u = new URL(value, base);
    return u.protocol === 'https:' && !u.port && !u.username && !u.password && !u.hash ? u : null;
  } catch { return null; }
}

function attrs(text) {
  const values = Object.create(null);
  for (const m of text.matchAll(/([^\s'"=<>`/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    const key = m[1].toLowerCase();
    if (Object.hasOwn(values, key)) values['!duplicate'] = '';
    else values[key] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return values;
}

// Small structural scan of explicit markup; no execution, network or inferred tag scopes.
function markup(html) {
  const src = html.replace(RAW, (m, tag) => /^textarea$/i.test(tag || '') ? m.replace(/(>)[\s\S]*?(<\/\s*textarea\s*>$)/i, (_, a, z) => a + ' '.repeat(m.length - m.indexOf('>') - 1 - z.length) + z) : ' '.repeat(m.length));
  const tags = /<(\/)?([a-z][\w:-]*)(\s+(?:[^<>"']|"[^"]*"|'[^']*')*)?\s*\/?>/gi;
  const out = [];
  const stack = [];
  let m;
  while ((m = tags.exec(src))) {
    const tag = m[2].toLowerCase();
    if (m[1]) {
      const at = stack.findLastIndex((n) => n.tag === tag);
      if (at >= 0) {
        const [node] = stack.splice(at);
        node.end = m.index;
      }
      continue;
    }
    const node = { tag, a: attrs(m[3] || ''), start: m.index, open: tags.lastIndex, end: null, parent: stack.at(-1) };
    out.push(node);
    if (!/^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(tag)) stack.push(node);
  }
  return out;
}

const within = (node, parent) => Boolean(parent && parent.end !== null && node.start >= parent.open && node.open <= parent.end);
const classIs = (n, x) => (n.a.class || '').split(/\s+/).includes(x);
const hasId = (n, x) => n.a.id === x;
const inner = (html, n) => n.end === null ? '' : html.slice(n.open, n.end);
const range = (html, n) => n.end === null ? '' : html.slice(n.start, html.indexOf('>', n.end) + 1);
const attachmentName = (name) => {
  try { name = decodeURIComponent(name); } catch { /* already decoded */ }
  return cleanText(String(name || '')).replace(/[\u0000-\u001f\u007f]/g, '').split(/[\\/]/).at(-1);
};

function identity(u) {
  const get = (k) => {
    const hits = u.searchParams.getAll(k);
    return hits.length === 1 && ID.test(hits[0]) ? hits[0] : '';
  };
  return ['workId', 'courseId', 'classId', 'answerId', 'cpi'].map(get);
}

function route(url) {
  const u = safeURL(url);
  return u && MOOC_HOSTS.has(u.hostname) && ENTRY.test(u.pathname) && identity(u)[0] ? u : null;
}

function requestRoute(value, expected, pinned) {
  const u = route(value);
  if (!u) return null;
  const ids = identity(u);
  return ids[0] === expected && (!pinned || pinned.every((x, i) => !x || ids[i] === x)) ? u : null;
}

export function analyzeHandoff(html, url, work, uid = '') {
  const view = { workId: String(work?.workId || ''), name: String(work?.name || work?.title || ''), status: String(work?.status || ''),
    requirements: [], attachments: [], canSubmit: false, reason: '不是支持的学习通作答页', fingerprint: '' };
  const finish = (reason) => ({ view: { ...view, reason } });
  const u = requestRoute(url, view.workId);
  if (!u || typeof html !== 'string' || html.length > 3_000_000) return finish(view.reason);
  const nodes = markup(html);
  const questionNodes = nodes.filter((n) => classIs(n, 'questionLi'));
  const instructors = nodes.filter((n) => /^(?:div|section|p|article|span|td)$/.test(n.tag) && [n.a.id, ...(n.a.class || '').split(/\s+/)].some((x) => x && INSTRUCTION.test(x.replace(/[-_]/g, ''))) && !nodes.some((p) => p.tag === 'textarea' && within(n,p)));
  const teacherRegions = instructors.filter((n) => !instructors.some((p) => within(n,p)));
  const teacherFragments = teacherRegions.map((n) => inner(html,n));
  const titles = (q) => nodes.filter((n) => within(n,q) && (n.tag === 'h3' || classIs(n,'qtContent') || classIs(n,'stem')));
  // The previous parser searches raw HTML, so feed only each bounded, real question and its stem.
  const stems = questionNodes.map((q) => {
    const t = titles(q);
    const n = t.find((p) => p.tag === 'h3') || t[0];
    const safeBody = n ? range(html, n).replace(RAW, '') : '';
    const qid = q.a.data || (q.a.id || '').replace(/^question/, '');
    const extracted = ID.test(qid) ? parseQuestionsFromHtml(`<div class="questionLi" data="${qid}">${safeBody}</div>`)[0]?.stem : '';
    return { n, qid, text: extracted || htmlToText(safeBody), fragment: safeBody };
  });
  const sources = [...teacherFragments, ...stems.map((s) => s.fragment)];
  view.requirements = [...new Set([...teacherFragments.map((s) => htmlToText(s.replace(RAW, ''))), ...stems.map((s) => s.text)].filter(Boolean))];
  const files = sources.flatMap((s) => getAttachments(s.replace(RAW, ''), { baseUrl: u.href })).filter((r) => r.source !== 'raw-url');
  view.attachments = [...new Set(files.map((r) => attachmentName(r.name)).filter(Boolean))];
  if (!EDIT.test(u.pathname)) return finish('该页面不可作答或不是标准作业');
  const ids = identity(u);
  if (ids.some((x) => !x) || (work.courseId && String(work.courseId) !== ids[1]) || (work.classId && String(work.classId) !== ids[2]) || (work.answerId && String(work.answerId) !== ids[3])) return finish('无法核对作业身份');
  if (!questionNodes.length || !view.requirements.length || /已(?:完成|提交|截止)|批阅|待批|补交|重做/.test(view.status)) return finish('该作业当前不可提交');
  if (nodes.some((n) => hasId(n,'form1') || classIs(n,'TiMu') || classIs(n,'subQuestion') || classIs(n,'sub_question') || /(?:exam|captcha|faceVerify|aiPractice|aiEvaluate)/i.test(n.a.id || '') && /^(?:form|iframe|input)$/.test(n.tag) || n.tag === 'base') || UNSUPPORTED_TEXT.test([view.name,...view.requirements].join('\n'))) return finish('不支持考试、补交、实践评测或其他特殊作业');
  const q = questionNodes[0];
  const stem = stems[0];
  if (questionNodes.length !== 1 || !stem.text || !ID.test(stem.qid) || !ATTACH_REQUIREMENT.test(view.requirements.join('\n')) || /选择|判断|填空|完形/.test(q.a.typename || q.a.typname || stem.fragment)) return finish('未确认这是单题、单附件作业');
  const forms = nodes.filter((n) => hasId(n,'submitForm'));
  const form = forms[0];
  const action = safeURL(form?.a.action || '', u.href);
  if (forms.length !== 1 || form.tag !== 'form' || !within(q,form) || !action || action.origin !== u.origin || !SUBMIT.test(action.pathname) || (form.a.method || 'post').toLowerCase() !== 'post' || form.a.target || '!duplicate' in form.a) return finish('不能核实标准提交表单');
  const editors = nodes.filter((n) => within(n,form) && (n.tag === 'textarea' || n.tag === 'script' && /^answer/.test(n.a.id || '')));
  const editor = editors[0];
  const name = `answer${stem.qid}`;
  if (editors.length !== 1 || !within(editor,q) || editor.a.id !== name || editor.a.name !== name || editor.end === null || 'readonly' in editor.a || 'disabled' in editor.a || '!duplicate' in editor.a) return finish('无法确认唯一的附件编辑器');
  if (nodes.some((n) => within(n,form) && (n.a.form || n.a.formaction || n.a.formmethod || n.a.formtarget || (n.tag === 'input' && /^(?:file|radio|checkbox|password|text|search|number|email|url|tel|date|datetime-local|time|range|color)$/i.test(n.a.type || 'text')) || n.tag === 'select'))) return finish('作业表单包括其他作答方式');
  const draft = decodeEntities(inner(html, editor));
  const hasAttachment = (s) => /<(?:iframe|object|embed|img|video|audio|source|a(?=[\s>]))\b|insertAttach|insertCloud|attach-iframe|objectid\s*=/i.test(s);
  if (hasAttachment(draft) || nodes.some((n) => within(n,q) && !within(n,stem.n) && (n.a.objectid || n.a.filename || classIs(n,'attach-iframe') || /insertAttach/i.test(n.a.module || '') || /^(?:object|embed|audio|video|img)$/.test(n.tag)))) return finish('作答区已有附件或媒体；为避免重复，请在学习通手动检查');
  const pageUid = nodes.filter((n) => n.tag === 'input' && n.a.id === 'userId');
  if (pageUid.length !== 1 || !ID.test(uid) || pageUid[0].a.value !== uid) return finish('无法核对当前作答账号');
  view.canSubmit = true;
  view.reason = '';
  view.fingerprint = createHash('sha256').update(JSON.stringify([uid, u.origin, ids, stem.qid, action.pathname, view.requirements, files.map(({name,url,objectid}) => [name,url,objectid]), sources])).digest('hex');
  return { view, target: u.href, ids, qid: stem.qid, editorName: name, action: action.href, uid };
}

async function inspect(session, work) {
  const entry = work?.url || work?.entryUrl || work?.taskUrl;
  const wanted = String(work?.workId || '');
  let u = requestRoute(entry, wanted);
  if (!u || work?.kind === 'exam') return analyzeHandoff('', '', work);
  const pinned = identity(u);
  const data = await session.load();
  if (!hasLogin(data)) throw handoffError('NO_LOGIN', '请先登录学习通');
  for (let hop = 0; hop < 6; hop++) {
    const r = await session.fetch(u.href, { session: data, method: 'GET', followRedirects: false, headers: { 'Cache-Control': 'no-cache' } });
    if (r.status === 401 || r.status === 403) throw handoffError('NO_LOGIN', '学习通会话已失效或无权读取作业');
    if ([301,302,303,307,308].includes(r.status)) {
      const next = safeURL(r.headers?.get('location') || '', u.href);
      if (next?.hostname === 'passport2.chaoxing.com') throw handoffError('NO_LOGIN', '请重新登录学习通');
      u = next && requestRoute(next.href, wanted, pinned);
      if (!u) return analyzeHandoff('', '', work);
      continue;
    }
    if (r.status !== 200 || !/^text\/html\b/i.test(r.headers?.get('content-type') || '') || r.url !== u.href) return analyzeHandoff('', '', work);
    return analyzeHandoff(r.text, u.href, work, String(uidOf(data) || ''));
  }
  return analyzeHandoff('', '', work);
}

export async function readHandoff(session, work) {
  return (await inspect(session, work)).view;
}

export async function submitHandoff(browser, session, work, filePath, { fingerprint, log = () => {} } = {}) {
  if (!/^[a-f\d]{64}$/.test(fingerprint || '')) throw handoffError('HANDOFF_CHANGED', '请重新查看作业要求并确认');
  const fresh = await inspect(session, work);
  if (!fresh.view.canSubmit) throw handoffError('HANDOFF_UNSUPPORTED', fresh.view.reason);
  if (fresh.view.fingerprint !== fingerprint) throw handoffError('HANDOFF_CHANGED', '作业要求或作答目标已变更，请重新查看并确认');
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) throw handoffError('HANDOFF_UPLOAD_FAILED', '没有有效的本地待提交文件');
  const fd = await fs.open(filePath, 'r');
  let bytes;
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || !stat.size || stat.size > 50 * 1024 * 1024) throw handoffError('HANDOFF_UPLOAD_FAILED', '文件为空或超出支持大小');
    bytes = await fd.readFile();
    if (bytes.length !== stat.size) throw handoffError('HANDOFF_UPLOAD_FAILED', '暂存文件在读取中发生变化');
  } finally { await fd.close(); }
  const fileName = path.basename(filePath);
  const page = await browser.openHandoffPage(await session.load(), fresh.target);
  try {
    const actual = analyzeHandoff(await page.html(), await page.url(), work, fresh.uid);
    if (!actual.view.canSubmit || actual.view.fingerprint !== fingerprint || actual.action !== fresh.action) throw handoffError('HANDOFF_CHANGED', '浏览器未打开刚确认的作答页，请在学习通手动检查');
    const record = await uploadAttachment({ filePath, page, bytes, handoff: actual, log });
    await submitCurrentHandoff(page, actual, record);
    return { ok: true, submitted: true, fileName };
  } finally { await page.closeHandoff().catch(() => {}); }
}
