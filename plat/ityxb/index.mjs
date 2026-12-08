
//   - 作答：只处理客观题（单选/多选/判断/填空），调用 engine.solveObjective；
//   - 交卷：默认遵循 config.autoSubmit，但只有“全部题目都是客观题且都答出来”才自动交，


import fs from 'node:fs';
import path from 'node:path';
import { createClient, ItyxbError } from './api.mjs';
import { normalizePaper, encodeAnswer, objectiveQuestions } from './questions.mjs';
import { CookieJar } from '../../cx/session.mjs';

const SESSION_FILE = 'session.json';
const RUNS_KEEP = 30;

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

export function createItyxb({ dataDir, getConfig, getEngine, reviewBank, getSecrets, saveSecrets, log, events }) {
  const dir = path.join(dataDir, 'ityxb');
  fs.mkdirSync(dir, { recursive: true });
  const sessionPath = path.join(dir, SESSION_FILE);
  const jobsPath = path.join(dir, 'jobs.json');
  const runs = new Map(); 
  try {
    const saved = readJson(jobsPath);
    if (Array.isArray(saved)) for (const j of saved.slice(-RUNS_KEEP)) if (j && j.id) runs.set(String(j.id), j);
  } catch {
    
  }

  let client = null;
  let qrState = null; 
  let user = null;
  let savedAt = null;
  let running = false;
  let stopFlag = false;

  function say(level, message) {
    const text = `[传智] ${message}`;
    const fn = log || (() => {});
    fn(text);
    events?.[level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'info']?.(text);
  }

  function newClient({ jar, loginName } = {}) {
    return createClient({ jar, loginName, log: (m) => say('warn', m) });
  }

  function loadSession() {
    const saved = readJson(sessionPath);
    if (!saved || !Array.isArray(saved.cookies) || !saved.cookies.length) return null;
    const jar = new CookieJar();
    for (const c of saved.cookies) {
      try {
        jar.set({
          name: c.name,
          value: c.value,
          domain: String(c.domain || 'stu.ityxb.com').replace(/^\./, '').toLowerCase(),
          path: c.path || '/',
          expires: Number(c.expires || 0),
          secure: Boolean(c.secure),
          httpOnly: Boolean(c.httpOnly),
          hostOnly: String(c.domain || 'stu.ityxb.com') === 'stu.ityxb.com',
        });
      } catch {
        
      }
    }
    return { jar, loginName: saved.loginName, user: saved.user, savedAt: saved.savedAt };
  }

  
  function briefUser(u) {
    if (!u) return null;
    return {
      id: u.id || '',
      name: u.name || '',
      nickname: u.nickname || '',
      login_name: u.login_name || '',
      student_no: u.student_no || '',
      mobile: u.mobile || '',
      college_name: u.college_name || '',
    };
  }

  function persist() {
    if (!client) return;
    const cookies = [];
    for (const c of client.jar.toSessionCookies ? client.jar.toSessionCookies() : []) {
      cookies.push({ name: c.name, value: c.value, domain: c.domain, path: c.path, expires: c.expires });
    }
    savedAt = new Date().toISOString();
    writeJson(sessionPath, { cookies, loginName: client.loginName, user: briefUser(user), savedAt });
  }

  async function ensureClient() {
    if (client) return client;
    const saved = loadSession();
    if (!saved) return null;
    client = newClient(saved);
    user = saved.user;
    savedAt = saved.savedAt;
    return client;
  }

  function status({ light = true } = {}) {
    const has = Boolean(loadSession() || client);
    return {
      ok: true,
      loggedIn: Boolean(client && client.loginName) || has,
      user: briefUser(user),
      
      displayName: user ? String(user.name || user.nickname || user.login_name || '') : '',
      savedAt,
      savedAccount: (user && (user.login_name || user.loginName)) || (loadSession() || {}).loginName || '',
      dataDir: dir,
      running,
      runs: [...runs.values()].slice(-RUNS_KEEP),
      light,
    };
  }

  async function login({ account, password }) {
    const c = newClient();
    const res = await c.login({ username: account, password });
    client = c;
    user = res.user;
    persist();
    say('info', `登录成功：${user.login_name || user.name || account}`);
    return { ok: true, user: briefUser(user) };
  }

  
  async function qrStart() {
    const c = newClient();
    const q = await c.wechatQr();
    qrState = { scene: q.scene, startedAt: Date.now(), client: c };
    say('info', '已生成微信登录二维码，请用微信扫码（60 秒内有效）');
    return { ok: true, url: q.url, scene: q.scene, expiresIn: 60 };
  }

  
  async function qrStatus(scene) {
    const id = String(scene || (qrState && qrState.scene) || '');
    if (!id) throw new ItyxbError('缺少二维码 id', { code: 'BAD_REQUEST' });
    const c = (qrState && qrState.scene === id && qrState.client) || client || newClient();
    const r = await c.wechatCheck(id);
    const code = Number(r.code);
    if (code === 0) {
      let info = null;
      try {
        info = await c.userDetail();
      } catch (e) {
        say('warn', `微信登录成功，但读取账号资料失败：${e.message}`);
      }
      const loginName = String((info && (info.login_name || info.loginName || info.mobile)) || '');
      client = c;
      if (loginName) client.loginName = loginName;
      user = info || user;
      persist();
      qrState = null;
      say('info', `微信扫码登录成功：${loginName || '未知账号'}`);
      return { ok: true, status: 'ok', user: briefUser(info), loginName };
    }
    if (code === 1) {
      say('info', '已扫码，等待手机端确认/绑定');
      return { ok: true, status: 'scanned', message: '已扫码，请在手机上确认（若提示绑定，请先绑定手机号）' };
    }
    if (qrState && Date.now() - qrState.startedAt > 120000) {
      qrState = null;
      return { ok: true, status: 'expired', message: '二维码已过期，请重新获取' };
    }
    return { ok: true, status: 'waiting' };
  }

  async function logout() {
    try {
      if (client) await client.logout();
    } catch {
      
    }
    client = null;
    user = null;
    savedAt = null;
    try {
      fs.rmSync(sessionPath, { force: true });
    } catch {
      
    }
    return { ok: true };
  }

  async function requireClient() {
    const c = await ensureClient();
    if (!c) throw new ItyxbError('还没有登录传智高校学习平台，请先在「传智」页登录', { code: 'NO_LOGIN' });
    return c;
  }

  
  async function me() {
    const c = await requireClient();
    let info = null;
    try {
      info = await c.userDetail();
    } catch (e) {
      say('warn', `读取账号资料失败：${e.message}`);
    }
    if (info) {
      user = info;
      persist();
    }
    return {
      ok: true,
      user: briefUser(user),
      displayName: user ? String(user.name || user.nickname || user.login_name || '') : '',
    };
  }

  async function courses() {
    const c = await requireClient();
    return c.courses();
  }

  async function busyworks({ courseId, type = '' } = {}) {
    const c = await requireClient();
    return c.busyworks({ courseId, type });
  }

  function jobOf(workId, base = {}) {
    let job = runs.get(String(workId));
    if (!job) {
      job = {
        id: String(workId),
        name: base.name || '',
        courseId: base.courseId || '',
        courseName: base.courseName || '',
        status: 'queued',
        progress: 0,
        message: '',
        answered: 0,
        total: 0,
        result: null,
        error: null,
        at: new Date().toISOString(),
      };
      runs.set(String(workId), job);
      if (runs.size > RUNS_KEEP) runs.delete(runs.keys().next().value);
    }
    return job;
  }

  function patch(job, data) {
    Object.assign(job, data, { at: new Date().toISOString() });
    persistJobs();
    events?.broadcast?.('ityxb-job', { job: { ...job } });
    return job;
  }

  
  function persistJobs() {
    try {
      writeJson(jobsPath, [...runs.values()].slice(-RUNS_KEEP));
    } catch {
      
    }
  }

  
  async function run(works) {
    if (running) throw new ItyxbError('已有传智任务在运行，请等它结束', { code: 'BUSY' });
    const list = (works || []).filter((w) => w && w.id);
    if (!list.length) throw new ItyxbError('没有选择要做的作业', { code: 'NO_TARGET' });
    running = true;
    stopFlag = false;
    const summary = { total: list.length, done: 0, ready: 0, manual: 0, failed: 0, results: [] };
    (async () => {
      try {
        for (const w of list) {
          if (stopFlag) break;
          const job = jobOf(w.id, w);
          try {
            const r = await runOne(w, job);
            summary[r.status] += 1;
            summary.results.push({ id: w.id, name: w.name, status: r.status, message: r.message });
          } catch (e) {
            patch(job, { status: 'failed', error: e.message, progress: 100 });
            summary.failed += 1;
            summary.results.push({ id: w.id, name: w.name, status: 'failed', message: e.message });
            say('error', `《${w.name || w.id}》失败：${e.message}`);
          }
        }
      } finally {
        running = false;
        events?.broadcast?.('ityxb-run-done', { summary });
        say('info', `批量结束：完成 ${summary.done}，待确认 ${summary.ready}，手动 ${summary.manual}，失败 ${summary.failed}`);
      }
    })();
    return { ok: true, started: true, total: list.length };
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  function isBusyError(err) {
    return /系统繁忙|稍后再试|请稍后|频繁|too many|busy/i.test(String((err && err.message) || err || ''));
  }

  /** 保存单题答案：命中站点限流（「系统繁忙，请稍后再试……」）时退避重试 3 次。 */
  async function saveWithRetry(c, busyworkId, qid, answer) {
    let last = null;
    for (let i = 0; i < 3; i += 1) {
      try {
        const res = await c.saveAnswer({ busyworkId, questionId: qid, answer });
        if (res && res.success === false) {
          throw new ItyxbError(res.errorMessage || '保存答案失败', { code: 'SAVE_FAILED', raw: res });
        }
        return res;
      } catch (e) {
        last = e;
        if (!isBusyError(e)) throw e;
        await sleep(1200 * (i + 1));
      }
    }
    throw last;
  }

  /** 交卷：同样对限流做退避重试。 */
  async function submitWithRetry(c, busyworkId) {
    let last = null;
    for (let i = 0; i < 3; i += 1) {
      try {
        const res = await c.submitBusywork(busyworkId, { data: '[]' });
        if (res && res.success === false) {
          throw new ItyxbError(res.errorMessage || '交卷失败', { code: 'SUBMIT_FAILED', raw: res });
        }
        return res;
      } catch (e) {
        last = e;
        if (!isBusyError(e)) throw e;
        await sleep(2000 * (i + 1));
      }
    }
    throw last;
  }

  async function runOne(w, job) {
    const config = getConfig() || {};
    const c = await requireClient();
    patch(job, { status: 'running', progress: 10, requiresManual: false, answered: 0, result: null, error: null, message: '进入作业' });
    say('info', `开始《${w.name || w.id}》`);
    try {
      await c.valiBusywork(w.id);
    } catch (e) {
      throw new ItyxbError(`作业不可进入：${e.message}`, { code: e.code || 'NOT_ALLOWED', raw: e.raw });
    }
    const paper = await c.startBusywork(w.id);
    const { questions, title, total } = normalizePaper(paper);
    const objective = objectiveQuestions(questions);
    const requiresManual = objective.length !== questions.length || questions.length < total || !objective.length;
    if (!objective.length) {
      const message = '没有可一键填写的客观题，请在原平台手动完成';
      patch(job, { status: 'manual', requiresManual, title, total: questions.length, progress: 100, message });
      return { status: 'manual', message };
    }
    patch(job, { total: questions.length, title, requiresManual, progress: 25, message: '共 ' + questions.length + ' 题' });

    const engine = await getEngine();
    if (!engine) throw new ItyxbError('AI 引擎未就绪，请先完成环境准备与 AI 配置', { code: 'ENGINE_NOT_READY' });

    patch(job, { progress: 35, message: `AI 求解 ${objective.length} 道客观题` });
    const solved = await engine.solveObjective({
      work: { name: title || w.name, courseName: w.courseName },
      questions: objective.map((q) => ({
        qid: q.qid,
        type: q.type,
        typename: q.typename,
        stem: q.stem,
        opts: q.opts,
        blanks: q.blanks,
        index: q.index,
      })),
      materials: '',
      cwd: path.join(dir, 'engine', String(w.id).replace(/[^\w.-]/g, '_')),
      onEvent: (ev) => {
        if (ev && ev.type === 'batch') {
          patch(job, { progress: Math.min(90, 35 + Math.round((35 * (ev.index || 1)) / Math.max(1, ev.total || 1))), message: ev.message || '' });
        }
      },
    });
    if (!solved || solved.ok !== true) {
      const detail = solved && solved.error ? solved.error.message : 'AI 没有返回可用答案';
      throw new ItyxbError(detail, { code: 'SOLVE_FAILED', raw: solved });
    }

    const answers = solved.answers || {};
    const savedQuestions = [];
    let saved = 0;
    for (const q of objective) {
      const raw = answers[q.qid];
      if (raw === undefined || raw === null || raw === '') continue;
      const text = encodeAnswer(q, raw);
      try {
        await saveWithRetry(c, w.id, q.qid, text);
        saved += 1;
        savedQuestions.push(q);
        patch(job, { answered: saved, progress: Math.min(95, 90 + saved), message: `已保存 ${saved}/${objective.length}` });
      } catch (e) {
        say('warn', `第 ${q.index + 1} 题保存失败：${e.message}`);
      }
      await sleep(150);
    }

    if (savedQuestions.length && reviewBank) {
      try {
        await reviewBank.record({ platform: 'ityxb', courseId: w.courseId, courseName: w.courseName,
          workId: w.id, workName: title || w.name, questions: savedQuestions, knowledgePoint: w.knowledgePoint || w.chapterName });
      } catch (e) {
        say('warn', '答案已保存，但未能记录复习题目：' + e.message);
      }
    }
    const allObjective = !requiresManual;
    const complete = saved === objective.length;
    if (allObjective && complete && config.autoSubmit !== false) {
      await sleep(1000);
      try {
        const res = await submitWithRetry(c, w.id);
        patch(job, { status: 'done', progress: 100, answered: saved, message: '已交卷', result: { submitted: true, raw: res } });
        say('info', `《${w.name || w.id}》已交卷`);
        return { status: 'done', message: '已交卷' };
      } catch (e) {
        if (!isBusyError(e)) throw e;
        const msg = `答案已全部保存，但交卷被站点限流（${e.message}），请稍后在进度里点「交卷」重试`;
        patch(job, { status: 'ready', progress: 100, answered: saved, message: msg, result: { submitted: false } });
        say('warn', `《${w.name || w.id}》${msg}`);
        return { status: 'ready', message: msg };
      }
    }

    const why = !allObjective
      ? '含暂不支持的题型，已保存 ' + saved + ' 道客观题，请在原平台补答并提交'
      : !complete
        ? `还有 ${objective.length - saved} 道题没有答出来，请人工检查`
        : '已按设置停在交卷前，请确认后再提交';
    patch(job, { status: 'ready', progress: 100, answered: saved, message: why, result: { submitted: false } });
    say('warn', `《${w.name || w.id}》停在待确认：${why}`);
    return { status: 'ready', message: why };
  }

  
  async function submit(workId) {
    const id = String(workId || '');
    if (!id) throw new ItyxbError('缺少作业 id', { code: 'BAD_REQUEST' });
    if (running) throw new ItyxbError('有任务正在运行，请等它结束后再交卷', { code: 'BUSY' });
    const job = runs.get(id);
    if (!job || job.requiresManual !== false || job.status !== 'ready' || job.answered !== job.total) throw new ItyxbError('请在原平台检查、补答并提交', { code: 'MANUAL_REQUIRED' });
    const c = await requireClient();
    let res;
    try {
      res = await submitWithRetry(c, id);
    } catch (e) {
      if (!isBusyError(e)) throw e;
      throw new ItyxbError(`交卷被站点限流（${e.message}），请过一会儿再试`, { code: 'SUBMIT_BUSY', raw: e.raw });
    }
    const ok = res && res.success !== false;
    if (!ok) throw new ItyxbError((res && (res.errorMessage || res.message)) || '交卷失败', { code: 'SUBMIT_FAILED', raw: res });
    if (job) patch(job, { status: 'done', progress: 100, message: '已交卷', result: { submitted: true, raw: res } });
    say('info', `交卷成功：${id}`);
    return { ok: true, raw: res };
  }

  function stop() {
    stopFlag = true;
    return { ok: true, stopping: true };
  }

  return { status, me, login, qrStart, qrStatus, logout, courses, busyworks, run, submit, stop, getClient: () => requireClient(), jobs: () => [...runs.values()] };
}
