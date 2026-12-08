
// 所以这里复用 cx/browser.mjs 的 CDP 封装：打开一个独立 Edge（端口 9352，profile


import fs from 'node:fs';
import path from 'node:path';
import { Browser } from '../../cx/browser.mjs';

const HOME = 'https://www.yuketang.cn/v2/web/index';
const CLASS_HOME = 'https://www.yuketang.cn/v2/web/index';
const SESSION_FILE = 'session.json';
const PORT = Number(process.env.CX_YUKETANG_PORT || 9352);

function readJson(file, dflt = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return dflt;
  }
}

function writeJson(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function createYuketang({ dataDir, getConfig, getEngine, reviewBank, log, events }) {
  const dir = path.join(dataDir, 'yuketang');
  fs.mkdirSync(dir, { recursive: true });
  const sessionPath = path.join(dir, SESSION_FILE);

  let browser = null;
  let page = null;
  let user = null;
  let savedAt = null;
  let lastError = '';

  function say(level, message) {
    const text = `[雨课堂] ${message}`;
    (log || (() => {}))(text);
    events?.[level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'info']?.(text);
  }

  function status() {
    return {
      ok: true,
      loggedIn: Boolean(user),
      user,
      savedAt,
      dataDir: dir,
      port: PORT,
      lastError,
      browserOpen: Boolean(browser && browser._launched !== undefined ? true : Boolean(page)),
    };
  }

  async function ensureBrowser() {
    if (!browser) {
      browser = new Browser({
        port: PORT,
        profileDir: path.join(dataDir, 'yuketang-edge'),
        dataDir,
        headless: false,
        log: (m) => say('info', m),
      });
    }
    await browser.ensureStarted({ headless: false });
    return browser;
  }

  async function attachPage(urlPart = 'yuketang') {
    await ensureBrowser();
    page = await browser.attach({ preferUrlPart: urlPart });
    return page;
  }

  
  async function pageApi(pathname, { method = 'GET', body = null } = {}) {
    const p = page || (await attachPage());
    const expr = `(async () => {
      const opt = { credentials: 'include', headers: { 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json, text/plain, */*' }, method: ${JSON.stringify(method)} };
      ${body ? `opt.body = ${JSON.stringify(JSON.stringify(body))}; opt.headers['Content-Type'] = 'application/json';` : ''}
      const r = await fetch(${JSON.stringify(pathname)}, opt);
      const text = await r.text();
      return { status: r.status, text: text.slice(0, 200000) };
    })()`;
    const r = await p.eval(expr, { timeoutMs: 30000 });
    let json = null;
    try {
      json = JSON.parse(r.text);
    } catch {
      
    }
    return { status: r.status, json, text: r.text };
  }

  
  async function openLogin() {
    lastError = '';
    const p = await attachPage('yuketang');
    await p.navigate(HOME, { settleMs: 2500, timeoutMs: 60000 });
    const logged = await readUser();
    return {
      ok: true,
      loggedIn: Boolean(logged),
      url: await p.url(),
      message: logged ? '已登录' : '浏览器已打开雨课堂首页，请用微信扫码登录，登录完成后点「检查登录」',
    };
  }

  
  async function readUser() {
    try {
      const r = await pageApi('/v/course_meta/user_info');
      const j = r.json || {};
      const u = j.data || j.resultObject || j;
      if (u && (u.user_id || u.UserID || u.name || u.login_name)) {
        user = { id: u.user_id || u.UserID || '', name: u.name || u.user_name || u.login_name || '', raw: u };
        savedAt = new Date().toISOString();
        saveSession();
        return user;
      }
    } catch (e) {
      lastError = e.message;
    }
    user = null;
    return null;
  }

  function saveSession() {
    try {
      if (!browser) return;
      const cookies = [];
      writeJson(sessionPath, { cookies, user, savedAt });
    } catch {
      
    }
  }

  async function checkLogin() {
    const p = (await attachPage('yuketang')) || page;
    if (!p) throw new Error('浏览器还没有打开，请先点「打开登录页」');
    const u = await readUser();
    if (!u) {
      return { ok: true, loggedIn: false, message: '还没有检测到登录态：请在浏览器里扫码登录后重试' };
    }
    return { ok: true, loggedIn: true, user: u };
  }

  
  const classNames = new Map();

  async function classes() {
    const p = await attachPage('yuketang');
    const out = [];
    const seen = new Set();
    const sources = [
      { path: '/v/course_meta/on_lesson_courses', onLesson: true },
      { path: '/v/course_meta/my_courses_top', onLesson: false },
    ];
    for (const src of sources) {
      try {
        const r = await pageApi(src.path);
        const data = (r.json && (r.json.data || r.json.resultObject || r.json.list)) || [];
        const list = Array.isArray(data) ? data : Array.isArray(data.list) ? data.list : Array.isArray(data.courses) ? data.courses : [];
        for (const it of list) {
          const id = it.classroom_id || it.classroomId || it.id;
          if (!id || seen.has(String(id))) continue;
          seen.add(String(id));
          out.push({
            id: String(id),
            name: it.name || it.course_name || it.classroom_name || it.title || '',
            teacher: it.teacher_name || it.teacher || '',
            lessonId: it.lesson_id || it.lessonId || '',
            onLesson: Boolean(src.onLesson && (it.lesson_id || it.lessonId || it.on_lesson || it.status === 'on')),
            raw: it,
          });
        }
      } catch (e) {
        say('warn', `读取班级（${src.path}）失败：${e.message}`);
      }
    }
    classNames.clear();
    for (const item of out) if (item.name) classNames.set(item.id, item.name);
    return { ok: true, classes: out, url: await p.url() };
  }

  
  async function enterClass({ classroomId, lessonId }) {
    const p = await attachPage('yuketang');
    const candidates = [
      `https://www.yuketang.cn/v2/web/classroom/${encodeURIComponent(classroomId)}${lessonId ? `/lesson/${encodeURIComponent(lessonId)}` : ''}`,
      `https://www.yuketang.cn/v2/web/index?classroom_id=${encodeURIComponent(classroomId)}`,
      CLASS_HOME,
    ];
    let lastUrl = '';
    for (const u of candidates) {
      try {
        await p.navigate(u, { settleMs: 3000, timeoutMs: 45000 });
        lastUrl = await p.url();
        const t = await p.bodyText(4000);
        if (!/404|页面不存在|页面走丢了/.test(t)) break;
      } catch (e) {
        say('warn', `打开教室页失败（${u}）：${e.message}`);
      }
    }
    return { ok: true, url: lastUrl, message: '已在受控浏览器中打开班级页面，若显示「进入课堂」请手动点一下，然后回到这里点「读取当前题目」' };
  }

  const QUESTION_JS = `(() => {
    const pick = (sel, root) => (root || document).querySelector(sel);
    const textOf = (n) => (n ? (n.innerText || n.textContent || '').trim() : '');
    const candidates = [
      '.problem-card', '.problem', '.question-card', '.question', '.q-card',
      '[class*="problem"]', '[class*="question-item"]', '.exercise-problem'
    ];
    for (const sel of candidates) {
      const nodes = Array.from(document.querySelectorAll(sel)).filter((n) => textOf(n).length > 10);
      if (!nodes.length) continue;
      const node = nodes[0];
      const opts = [];
      const optNodes = node.querySelectorAll('li, .option, .option-item, [class*="option"]');
      optNodes.forEach((o, i) => {
        const t = textOf(o);
        if (!t || t.length > 300) return;
        opts.push({ key: String.fromCharCode(65 + opts.length), text: t });
      });
      return { ok: true, source: sel, text: textOf(node).slice(0, 4000), options: opts.slice(0, 8) };
    }
    return { ok: false, text: '', options: [] };
  })()`;

  async function currentQuestion() {
    const p = await attachPage('yuketang');
    const q = await p.evalJson(QUESTION_JS, { timeoutMs: 20000 });
    if (!q || !q.ok) {
      return { ok: false, message: '页面上没有找到题目卡片：请确认已经进入课堂并出现答题卡后再试', url: await p.url() };
    }
    return { ok: true, question: q, url: await p.url() };
  }

  
  async function answerCurrent() {
    const p = await attachPage('yuketang');
    const got = await currentQuestion();
    if (!got.ok) return got;
    const q = got.question;

    const stem = q.text.replace(/\n{2,}/g, '\n').slice(0, 2000);
    const opts = (q.options || []).map((o) => ({ key: o.key, text: String(o.text).replace(/\s+/g, ' ').slice(0, 200) }));
    if (opts.length < 2) return { ok: false, requiresManual: true, message: '未识别到可一键填写的选项，请在课堂页面手动作答' };
    const type = opts.length >= 3 ? 'single' : /[A-D].*[A-D]/.test(stem) ? 'multi' : 'judge';
    const question = { qid: 'q1', type, typename: '', stem, opts, blanks: [], index: 0 };
    const engine = await getEngine();
    if (!engine) return { ok: false, message: 'AI 引擎未就绪，请先完成环境准备与 AI 配置' };

    say('info', `开始作答：${stem.slice(0, 40)}…`);
    const solved = await engine.solveObjective({
      work: { name: '雨课堂课堂练习', courseName: '' },
      questions: [question],
      materials: '',
      cwd: path.join(dir, 'engine', String(Date.now())),
    });
    if (!solved || solved.ok !== true) {
      return { ok: false, message: (solved && solved.error && solved.error.message) || 'AI 没有给出答案' };
    }
    const ans = solved.answers && solved.answers.q1;
    const letters = Array.isArray(ans) ? ans : String(ans || '').match(/[A-H]/g) || [];
    if (!letters.length || letters.some((l) => !opts.some((o) => o.key === l))) return { ok: false, message: 'AI 答案无法匹配到选项', raw: ans };

    
    const clicked = await p.eval(
      `(() => {
        const letters = ${JSON.stringify(letters)};
        const texts = ${JSON.stringify(opts.map((o) => o.text))};
        const norm = (s) => String(s || '').replace(/\\s+/g, '').toLowerCase();
        const nodes = Array.from(document.querySelectorAll('li, .option, .option-item, [class*="option"]'));
        const hit = [];
        for (let i = 0; i < nodes.length; i++) {
          const n = nodes[i];
          const t = norm(n.innerText || n.textContent);
          const idx = texts.findIndex((x) => t && norm(x) && (t.includes(norm(x).slice(0, 12)) || norm(x).includes(t.slice(0, 12))));
          if (idx >= 0 && letters.includes(String.fromCharCode(65 + idx))) { n.click(); hit.push(idx); }
        }
        return { hit };
      })()`,
      { timeoutMs: 20000 },
    );

    
    const matched = new Set(clicked?.hit || []);
    if (!letters.every((letter) => matched.has(opts.findIndex((o) => o.key === letter)))) {
      return { ok: false, message: '未能选中全部目标选项，请在课堂页面检查。没有点击提交。' };
    }

    const sub = await p.eval(
      `(() => {
        const nodes = Array.from(document.querySelectorAll('button, .btn, [class*="submit"], [class*="confirm"]'));
        for (const n of nodes) {
          const t = (n.innerText || n.textContent || '').trim();
          if (/提交|确认|作答/.test(t) && t.length <= 8) { n.click(); return { clicked: t }; }
        }
        return { clicked: '' };
      })()`,
      { timeoutMs: 15000 },
    );

    if (reviewBank) {
      try {
        const location = new URL(got.url);
        const match = location.pathname.match(/\/classroom\/([^/]+)(?:\/lesson\/([^/]+))?/);
        const courseId = match?.[1] || location.searchParams.get('classroom_id') || '';
        const lessonId = match?.[2] || location.searchParams.get('lesson_id') || '';
        const courseName = classNames.get(courseId) || (courseId ? '雨课堂班级 ' + courseId : '雨课堂课堂练习');
        await reviewBank.record({ platform: 'yuketang', courseId, courseName,
          workId: lessonId || 'classwork', workName: '课堂练习', questions: [question] });
      } catch (e) {
        say('warn', '课堂选项已填写，但未能记录复习题目：' + e.message);
      }
    }
    const msg = clicked && clicked.hit && clicked.hit.length
      ? `已选 ${clicked.hit.length} 个选项${sub && sub.clicked ? `并点了「${sub.clicked}」` : '，请手动点提交'}`
      : '没有点到选项：页面结构可能变了，请截图反馈';
    say('info', msg);
    return { ok: true, answer: letters.join(''), clicked, submit: sub, message: msg };
  }

  function stop() {
    return { ok: true, stopping: false, message: '雨课堂只做单次操作，没有长任务可停' };
  }

  return { status, openLogin, checkLogin, classes, enterClass, currentQuestion, answerCurrent, stop };
}