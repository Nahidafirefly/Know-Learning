/**
 * Know Learning (Chaoxing · Zhihuishu · Yiban Assistant) v1.19.0
 * Copyright (c) 2026 Yu Mile. All rights reserved.
 * SPDX-License-Identifier: LicenseRef-Academic-NonCommercial-1.0
 * Powered by DeepSeek（AI 辅助开发）
 */

// 静态 UI + REST API + SSE 事件流；编排器见 orchestrator.mjs。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DIRS, MODULE_ROOT, UI_DIR, findDshBin, ensureDirs, safeDirName } from './paths.mjs';
import { loadConfig, saveConfig } from './config.mjs';
import { normalizeTargetAccuracy } from './accuracy.mjs';
import { humanizeError } from './errors.mjs';
import { EventHub } from './events.mjs';
import { JobStore } from './jobs.mjs';
import { Orchestrator } from './orchestrator.mjs';
import { mergeSecrets, getSecrets, secretSummary, clearSecrets } from './secret.mjs';
import { createSessionStore } from './session-store.mjs';
import { normalizeApi, validateApi, apiModelOption, endpointUrl } from '../engine/api.mjs';
import { validateApiKey } from '../engine/credentials.mjs';
import { createYiban } from '../plat/yiban/index.mjs';
import { createStudia } from '../plat/studia.mjs';
import { createItyxb } from '../plat/ityxb/index.mjs';
import { createYuketang } from '../plat/yuketang/index.mjs';
import { createReviewBank } from './review-bank.mjs';

const STARTED_AT = new Date().toISOString();
ensureDirs();
const config = loadConfig();
const events = new EventHub();
const jobs = new JobStore();
const reviewBank = createReviewBank({ dataDir: DIRS.data });
const sessionStore = createSessionStore();
const orchestrator = new Orchestrator({
  config,
  events,
  jobs,
  sessionStore,
  reviewBank,
  loadSecrets: getSecrets,
  saveConfig,
});

const yiban = createYiban({
  dataDir: DIRS.data,
  getConfig: () => config.yiban || {},
  getAi: async () => {
    const sec = await getSecrets().catch(() => ({}));
    return { api: config.api, apiKey: (sec && sec.deepseek && sec.deepseek.apiKey) || '' };
  },
  log: (m) => events.info(m),
  serverPort: Number(config.port || 8765),
  events,
});
const studia = createStudia({ dataDir: DIRS.data, appRoot: MODULE_ROOT, getConfig: () => config, log: (m) => events.info(m) });

// 传智高校学习平台（stu.ityxb.com，学生口语里也叫“雨课堂”）
const ityxb = createItyxb({
  dataDir: DIRS.data,
  getConfig: () => config,
  getEngine: () => orchestrator._loadEngine(),
  reviewBank,
  log: (m) => events.info(m),
  events,
});

// 雨课堂（yuketang.cn）：只做「进班级上课 + 答课堂题」，走受控 Edge
const yuketang = createYuketang({
  dataDir: DIRS.data,
  getConfig: () => config,
  getEngine: () => orchestrator._loadEngine(),
  reviewBank,
  log: (m) => events.info(m),
  events,
});


const reviewJobs = new Map();
const reviewOutputDir = path.join(DIRS.data, 'exports');
const reviewFilename = /^[^/\\:]+-复习题库-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\.docx$/i;

function savedReviewFile(name) {
  if (!reviewFilename.test(name)) return null;
  const abs = path.join(reviewOutputDir, name);
  const stat = fs.lstatSync(abs, { throwIfNoEntry: false });
  return stat?.isFile() ? { abs, name, size: stat.size, updatedAt: stat.mtime.toISOString() } : null;
}

function downloadReviewFile(res, file) {
  if (!file) return sendJson(res, 404, { ok: false, error: 'Word 文件不存在或已清理' });
  res.writeHead(200, {
    'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'content-disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(file.name),
    'cache-control': 'no-store',
  });
  fs.createReadStream(file.abs).on('error', () => res.destroy()).pipe(res);
}

async function handleReviewExport(req, res, url, platform, action) {
  const job = reviewJobs.get(platform) || null;
  if (req.method === 'GET' && action === 'courses') {
    const rows = await reviewBank.courses(platform);
    const courses = rows.map((c) => ({ ...c, name: c.courseName, recordCount: c.workCount, lastRecordedAt: c.updatedAt }));
    return sendJson(res, 200, { ok: true, courses, job });
  }
  if (req.method === 'GET' && action === 'status') {
    return sendJson(res, 200, { ok: true, job });
  }
  if (req.method === 'GET' && action === 'download') {
    const file = String(url.searchParams.get('file') || '');
    if (!file || file !== job?.files?.docx || job.status !== 'done') {
      return sendJson(res, 404, { ok: false, error: '文件不存在或已清理，请重新导出' });
    }
    return downloadReviewFile(res, savedReviewFile(file));
  }
  if (req.method === 'POST' && action === 'start') {
    const body = await readBody(req);
    const courseId = String(body?.courseId ?? '');
    if (!courseId) return sendJson(res, 400, { ok: false, error: '请选择已有复习记录的课程' });
    const courses = await reviewBank.courses(platform);
    const course = courses.find((c) => String(c.courseId) === courseId);
    if (!course) return sendJson(res, 404, { ok: false, error: '课程没有可导出的本地题目' });
    if (reviewJobs.get(platform)?.status === 'running') {
      return sendJson(res, 409, { ok: false, error: '正在导出 Word，请稍后再试' });
    }
    const running = { status: 'running', courseId, courseName: course.courseName, phase: 'render', done: 0, total: course.questionCount, note: '正在生成知识点 Word…', logs: [], files: null };
    reviewJobs.set(platform, running);
    reviewBank.exportCourse({ platform, courseId, outDir: reviewOutputDir, onProgress: (p) => Object.assign(running, p) })
      .then((r) => Object.assign(running, { status: 'done', phase: 'done', done: r.questionCount, total: r.questionCount,
        note: 'Word 已生成，共 ' + r.questionCount + ' 题', files: { docx: path.relative(reviewOutputDir, r.filePath) }, result: { count: r.questionCount } }))
      .catch((e) => Object.assign(running, { status: 'error', phase: 'error', error: e.message, note: e.message }));
    return sendJson(res, 200, { ok: true, started: true, job: running });
  }
  return sendJson(res, 405, { ok: false, error: '不支持此导出请求' });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj, null, 2);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(new Error('JSON 解析失败: ' + e.message)); }
    });
    req.on('error', reject);
  });
}

function readEnvJson() {
  try {
    const f = path.join(DIRS.data, 'env.json');
    if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
  } catch {}
  return null;
}

function checkDsh() {
  const env = readEnvJson();
  let envDsh = process.env.CX_DSH
    || (env && env.dsh && (env.dsh.path || env.dsh.bin))
    || '';
  // start.ps1 可能给的是 dsh.cmd，统一换算成 lib/bin.js 便于判断版本/被引擎直接 spawn
  if (envDsh && /\.cmd$/i.test(envDsh)) {
    const sibling = path.join(path.dirname(envDsh), 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
    if (fs.existsSync(sibling)) envDsh = sibling;
  }
  const bin = envDsh && fs.existsSync(envDsh) ? envDsh : findDshBin();
  if (!bin) return { installed: false, version: '', bin: '', source: '' };
  let version = (env && env.dsh && env.dsh.version) || '';
  try {
    if (!version) {
      const pkg = bin.endsWith('.cmd')
        ? path.join(path.dirname(bin), 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
        : path.join(path.dirname(bin), '..', 'package.json');
      if (fs.existsSync(pkg)) version = JSON.parse(fs.readFileSync(pkg, 'utf8')).version || '';
    }
  } catch {}
  return { installed: true, version, bin, source: envDsh ? 'portable' : 'system' };
}

function buildEnv() {
  const raw = readEnvJson() || {};
  const dsh = checkDsh();
  return {
    node: {
      version: (raw.node && raw.node.version) || process.version,
      path: process.env.CX_NODE || process.execPath,
      source: process.env.CX_NODE ? 'portable' : 'system',
    },
    dsh: { version: dsh.version, path: dsh.bin, source: dsh.source },
    python: raw.python || null,
    git: raw.git || null,
    dshHome: DIRS.dshHome,
  };
}

async function buildState() {
  const sec = await secretSummary().catch(() => ({ hasFile: false, aiConfigured: false, chaoxingConfigured: false, username: '' }));
  let session = { loggedIn: false, uid: '' };
  if (sec.chaoxingConfigured) {
    session = await orchestrator.sessionStatus().catch(() => ({ loggedIn: false, uid: '' }));
  }
  const allJobs = jobs.list().map((j) => ({
    workId: j.workId,
    name: j.name,
    courseName: j.courseName,
    kind: j.kind,
    status: j.status === 'running' ? 'running' : j.phase || j.status,
    phase: j.phase,
    progress: jobProgress(j),
    result: j.result,
    error: j.error,
    errorCode: j.errorCode || '',
    errorHint: j.errorHint || '',
    errorRaw: j.errorRaw || '',
    accuracy: j.accuracy || null,
    highAccuracy: j.highAccuracy || null,
    codeCommentChoice: j.codeCommentChoice === true ? true : (j.codeCommentChoice === false ? false : null),
    formulaWarning: j.formulaWarning || null,
    formulaError: j.formulaError || '',
    skippedQuestions: Array.isArray(j.skippedQuestions) ? j.skippedQuestions : [],
    updatedAt: j.updatedAt,
  }));
  const paused = jobs.list()
    .filter((j) => j.status === 'paused')
    .map((j) => ({
      workId: j.workId,
      name: j.name,
      courseName: j.courseName,
      kind: (j.paused && j.paused.kind) || 'materials',
      reason: (j.paused && j.paused.reason) || '需要处理',
      detail: (j.paused && j.paused.detail) || [],
      missingQuestions: (j.paused && j.paused.missingQuestions) || [],
      reviewQuestions: (j.paused && j.paused.reviewQuestions) || [],
      accuracyChanges: (j.paused && j.paused.accuracyChanges) || [],
      skippedQuestions: Array.isArray(j.skippedQuestions) ? j.skippedQuestions : [],
      skippableQuestions: (j.paused && j.paused.skippableQuestions) || [],
      highAccuracyTies: (j.paused && j.paused.highAccuracyTies) || [],
      downloadFailures: Number((j.paused && j.paused.downloadFailures) || 0),
      downloadExpected: Number((j.paused && j.paused.downloadExpected) || 0),
      downloadSuccess: Number((j.paused && j.paused.downloadSuccess) || 0),
      canSkipAttachments: Boolean(j.paused && j.paused.canSkipAttachments),
      failedAttachments: (j.paused && j.paused.failedAttachments) || [],
      detectedProgramming: Boolean(j.paused && j.paused.detectedProgramming),
      codeCommentChoice: (j.paused && j.paused.codeCommentChoice) ?? null,
      codeCommentConflict: Boolean(j.paused && j.paused.codeCommentConflict),
      codeCommentMode: (j.paused && j.paused.codeCommentMode) || '',
      createdAt: (j.paused && j.paused.at) || j.updatedAt,
    }));
  const dsh = checkDsh();
  const ready = dsh.installed && sec.aiConfigured && sec.chaoxingConfigured;
  return {
    ok: true,
    phase: orchestrator.running ? 'running' : ready ? 'idle' : 'setup',
    startedAt: STARTED_AT,
    running: orchestrator.running,
    setup: {
      dsh,
      ai: { configured: Boolean(sec.aiConfigured), api: normalizeApi(config.api) },
      chaoxing: { configured: Boolean(sec.chaoxingConfigured), loggedIn: Boolean(session.loggedIn), uid: session.uid || '', username: sec.username || '' },
    },
    session,
    jobs: allJobs,
    paused,
    courses: orchestrator.courses,
    lastRefresh: orchestrator.lastRefresh,
    paths: { root: DIRS.root, data: DIRS.data, logs: DIRS.logs, materials: DIRS.materials, jobs: DIRS.jobs },
    env: buildEnv(),
    privacy: privacySummary(),
    config: publicConfig(),
    logs: events.recentLogs(100),
    yiban: yibanLight(),
    studia: studiaLight(),
  };
}

function yibanLight() {
  try {
    const dir = path.join(DIRS.data, 'yiban');
    const accounts = fs.existsSync(dir)
      ? fs.readdirSync(dir).filter((f) => /^session-.+\.json$/.test(f)).map((f) => f.slice(8, -5))
      : [];
    return { accounts, running: false };
  } catch {
    return { accounts: [], running: false };
  }
}

function studiaLight() {
  try {
    return { enabled: config.studia ? config.studia.enabled !== false : true, running: Boolean(studia.running), port: Number(config.studia && config.studia.port) || 8720 };
  } catch {
    return { enabled: false, running: false };
  }
}

function jobProgress(job) {
  if (job.status === 'done' || job.status === 'ready') return 100;
  const steps = job.steps || [];
  const done = steps.filter((s) => s.status === 'done').length;
  if (!steps.length) return 0;
  return Math.min(99, Math.round((done / Math.max(steps.length, 5)) * 100));
}

function publicConfig() {
  return {
    port: config.port,
    autoSubmit: config.autoSubmit,
    targetAccuracy: config.targetAccuracy,
    highAccuracy: config.highAccuracy === true,
    codeCommentMode: ['ask','always','never'].includes(config.codeCommentMode) ? config.codeCommentMode : 'ask',
    reviewBeforeSubmit: config.reviewBeforeSubmit !== false,
    model: config.model,
    api: normalizeApi(config.api),
    engineTimeoutSec: config.engineTimeoutSec,
    loginTimeoutSec: config.loginTimeoutSec,
    dshVersion: config.dshVersion,
    httpOnly: Boolean(config.httpOnly),
  };
}


function dirSize(p) {
  try {
    const st = fs.statSync(p);
    if (!st.isDirectory()) return st.size;
    let total = 0;
    for (const name of fs.readdirSync(p)) total += dirSize(path.join(p, name));
    return total;
  } catch { return 0; }
}

function privacySummary() {
  const sessionFile = path.join(DIRS.data, 'session.dat');
  const secretsFile = path.join(DIRS.data, 'secrets.dat');
  return {
    dataDir: DIRS.data,
    encrypted: {
      secrets: fs.existsSync(secretsFile),
      session: fs.existsSync(sessionFile),
    },
    scopes: [
      { scope: 'secrets', label: '账号密码 / API Key（DPAPI 加密）', bytes: dirSize(secretsFile) + dirSize(path.join(DIRS.dshHome, '.credentials.yaml')) },
      { scope: 'session', label: '学习通登录态 + 独立 Edge 配置', bytes: dirSize(sessionFile) + dirSize(DIRS.edgeProfile) },
      { scope: 'logs', label: '运行日志', bytes: dirSize(DIRS.logs) },
      { scope: 'all', label: '全部本地数据（含作业记录、复习记录和导出）', bytes: dirSize(DIRS.data) + dirSize(DIRS.logs) },
    ],
    note: '绿色版所有数据只保存在程序目录的 data\\ 与 logs\\ 下，不写注册表、不建系统服务',
  };
}

async function privacyClear(scope) {
  const removed = [];
  const rm = (p, label) => {
    try {
      if (fs.existsSync(p)) {
        fs.rmSync(p, { recursive: true, force: true });
        removed.push(label || p);
      }
    } catch (e) {
      events.warn('删除失败：' + p + ' ' + e.message);
    }
  };
  if (scope === 'secrets' || scope === 'all') {
    await clearSecrets();
    removed.push('secrets.dat');
    rm(path.join(DIRS.dshHome, '.credentials.yaml'), 'dsh-home/.credentials.yaml');
  }
  if (scope === 'session' || scope === 'all') {
    try { await sessionStore.clear(); removed.push('session.dat'); } catch {}
    try { if (typeof orchestrator.logout === 'function') await orchestrator.logout(); } catch {}
    rm(DIRS.edgeProfile, 'edge-profile');
  }
  if (scope === 'logs' || scope === 'all') {
    try {
      for (const n of fs.readdirSync(DIRS.logs)) rm(path.join(DIRS.logs, n), 'logs/' + n);
    } catch {}
  }
  if (scope === 'all') {
    rm(DIRS.jobs, 'jobs');
    rm(DIRS.materials, 'materials');
    rm(DIRS.downloads, 'downloads');
    rm(DIRS.dshHome, 'dsh-home');
    rm(DIRS.chaoxingData, 'chaoxing-data');
    rm(DIRS.tmp, 'tmp');
    await reviewBank.clear();
    removed.push('review-bank.json');
    reviewJobs.clear();
    rm(reviewOutputDir, 'exports');
  }
  ensureDirs();
  events.info('已清除本地数据，范围：' + (scope || 'all'));
  return { ok: true, scope, removed };
}


function apiFromBody(body) {
  const src = body && body.api && typeof body.api === 'object' ? body.api : (body || {});
  return normalizeApi({
    mode: src.mode,
    protocol: src.protocol,
    baseUrl: src.baseUrl,
    model: src.model,
    models: src.models,
  });
}

async function resolveApiKey(body) {
  const given = body && typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
  if (given) return given;
  try {
    const secrets = await getSecrets();
    const saved = secrets && secrets.deepseek && secrets.deepseek.apiKey;
    return saved ? String(saved) : '';
  } catch {
    return '';
  }
}

function apiHeaders(api, key) {
  return api.protocol === 'openai'
    ? { 'content-type': 'application/json', authorization: `Bearer ${key}` }
    : { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' };
}

function errorSnippet(text) {
  const s = String(text || '').trim();
  if (!s) return '';
  try {
    const j = JSON.parse(s);
    const msg = j.error && (j.error.message || j.error.msg) ? j.error.message || j.error.msg : (j.message || '');
    if (msg) return String(msg).slice(0, 240);
  } catch {}
  return s.replace(/\s+/g, ' ').slice(0, 240);
}

async function fetchModelIds(api, key) {
  const url = endpointUrl(api, 'models');
  let res;
  try {
    res = await fetch(url, { headers: apiHeaders(api, key), signal: AbortSignal.timeout(15000) });
  } catch (e) {
    throw new Error(`无法连接 ${url}：${(e.cause && e.cause.code) || e.message || '网络错误'}`);
  }
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${errorSnippet(text)}`.trim());
  let json;
  try { json = JSON.parse(text); } catch { throw new Error('模型列表返回非 JSON'); }
  const list = Array.isArray(json.data) ? json.data : (Array.isArray(json.models) ? json.models : []);
  return list
    .map((m) => (typeof m === 'string' ? m : (m && (m.id || m.name)) || ''))
    .filter(Boolean)
    .slice(0, 300);
}

async function pingModel(api, key) {
  const started = Date.now();
  const url = endpointUrl(api, 'chat');
  const body = { model: api.model, max_tokens: 16, messages: [{ role: 'user', content: 'ping' }] };
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: apiHeaders(api, key),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25000),
    });
  } catch (e) {
    throw new Error(`无法连接 ${url}：${(e.cause && e.cause.code) || e.message || '网络错误'}`);
  }
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${errorSnippet(text)}`.trim());
  let json = {};
  try { json = JSON.parse(text); } catch {}
  let reply = '';
  if (api.protocol === 'openai') {
    const c = json.choices && json.choices[0] && json.choices[0].message;
    if (c) reply = typeof c.content === 'string' ? c.content : '';
  } else {
    const blocks = Array.isArray(json.content) ? json.content : [];
    reply = blocks.filter((b) => b && b.type === 'text' && b.text).map((b) => b.text).join(' ').trim();
  }
  return { ok: true, latencyMs: Date.now() - started, reply: String(reply || '').slice(0, 120), model: json.model || api.model };
}


const handoffMaxBytes = 10 * 1024 * 1024;
const handoffExtensions = new Set(['.docx', '.doc', '.pdf', '.txt', '.pptx', '.xlsx', '.png', '.jpg', '.jpeg', '.zip']);

async function handleHandoff(req, res, workId) {
  if (req.method === 'GET') return sendJson(res, 200, { ok: true, ...(await orchestrator.readHandoff(workId)) });
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: '不支持此操作' });
  if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') {
    return sendJson(res, 403, { ok: false, error: '请从本地作业详情提交' });
  }
  const fingerprint = String(req.headers['x-know-confirm'] || '');
  if (!/^[a-f0-9]{64}$/.test(fingerprint) || req.headers['content-type'] !== 'application/octet-stream') {
    return sendJson(res, 400, { ok: false, error: '请重新查看作业要求并确认提交' });
  }
  let name;
  try { name = decodeURIComponent(String(req.headers['x-know-filename'] || '')); } catch { name = ''; }
  const ext = path.extname(name).toLowerCase();
  if (!name || name.length > 160 || /[<>:"/\\|?*\u0000-\u001f]/u.test(name) || name.startsWith('.') ||
      /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(name) || !handoffExtensions.has(ext)) {
    return sendJson(res, 400, { ok: false, error: '文件名或扩展名不受支持' });
  }
  const length = Number(req.headers['content-length']);
  if (!Number.isSafeInteger(length) || length < 1 || length > handoffMaxBytes) {
    return sendJson(res, 413, { ok: false, error: '请选择非空文件，且大小不超过 10 MB' });
  }
  const bytes = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > length) throw new Error('文件大小与请求不符');
    bytes.push(chunk);
  }
  if (total !== length) throw new Error('文件未完整收到，请重新选择');
  const dir = fs.mkdtempSync(path.join(DIRS.tmp, 'handoff-'));
  try {
    const file = path.join(dir, name);
    fs.writeFileSync(file, Buffer.concat(bytes), { flag: 'wx', mode: 0o600 });
    const result = await orchestrator.submitHandoff(workId, file, fingerprint);
    return sendJson(res, 200, { ok: true, ...result });
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { events.warn('一份交件临时文件清理失败，可在本地隐私设置中清理'); }
  }
}

async function handleApi(req, res, url) {
  const p = url.pathname;
  const method = req.method || 'GET';
  const handoff = p.match(/^\/api\/works\/(\d{1,30})\/handoff$/);
  if (handoff) {
    try { return await handleHandoff(req, res, handoff[1]); }
    catch (err) {
      const uncertain = err.code === 'HANDOFF_UNCERTAIN';
      return sendJson(res, 400, { ok: false, code: err.code || '', error: uncertain ? '没有收到明确的提交回执，请到学习通原页核对，不要重复提交。' : err.message });
    }
  }

  if (method === 'GET' && p === '/api/health') {
    return sendJson(res, 200, { ok: true, startedAt: STARTED_AT, pid: process.pid });
  }

  if (method === 'GET' && p === '/api/state') {
    return sendJson(res, 200, await buildState());
  }

  if (method === 'GET' && p === '/api/run/events') {
    events.addClient(req, res);
    return;
  }

  if (method === 'GET' && p === '/api/logs') {
    const n = Number(url.searchParams.get('n') || 200);
    return sendJson(res, 200, { ok: true, logs: events.recentLogs(Number.isFinite(n) ? n : 200) });
  }

  if (method === 'GET' && p === '/api/env') {
    return sendJson(res, 200, { ok: true, ...buildEnv() });
  }

  if (method === 'GET' && p === '/api/privacy') {
    return sendJson(res, 200, { ok: true, ...privacySummary() });
  }

  if (method === 'POST' && p === '/api/privacy/clear') {
    const body = await readBody(req).catch(() => ({}));
    const scope = String(body.scope || 'all');
    if (!['secrets', 'session', 'logs', 'all'].includes(scope)) {
      return sendJson(res, 400, { ok: false, error: '不支持的清除范围：' + scope });
    }
    return sendJson(res, 200, await privacyClear(scope));
  }

  if (method === 'POST' && p === '/api/setup/install') {
    return sendJson(res, 200, { started: false, error: '绿色版请在程序目录双击运行「环境准备.cmd」' });
  }

  if (method === 'POST' && p === '/api/setup/ai-key') {
    const body = await readBody(req);
    const apiKey = String(body.apiKey || '').trim();
    const nextApi = apiFromBody(body);
    const check = validateApi(nextApi);
    if (!check.ok) return sendJson(res, 400, { ok: false, error: check.reason });

    if (apiKey) {
      const keyCheck = validateApiKey(apiKey);
      if (!keyCheck.ok) return sendJson(res, 400, { ok: false, error: keyCheck.reason });
    } else {
      const secrets = await getSecrets().catch(() => null);
      const saved = secrets && secrets.deepseek && secrets.deepseek.apiKey;
      if (!saved) return sendJson(res, 400, { ok: false, error: '请填写 API Key' });
    }

    config.api = check.api;
    config.model = apiModelOption(check.api);
    saveConfig(config);
    orchestrator.applyConfig({ api: config.api, model: config.model });

    if (apiKey) await mergeSecrets({ deepseek: { apiKey } });
    // 后台把 Key 与 provider 补丁写进私有 DSH_HOME（环境未就绪也不阻塞保存）
    (async () => {
      try {
        const engine = await orchestrator._loadEngine();
        if (engine && typeof engine.ensureHome === 'function') {
          await engine.ensureHome(apiKey ? { apiKey } : {});
        }
      } catch (e) {
        events.warn('AI 引擎尚未就绪，配置已保存，稍后自动写入：' + e.message);
      }
    })();
    events.info('AI 接口已保存：' + check.api.mode + '/' + check.api.protocol + ' · ' + check.api.model);
    return sendJson(res, 200, { ok: true, api: check.api, model: config.model });
  }

  if (method === 'POST' && p === '/api/setup/ai-test') {
    const body = await readBody(req).catch(() => ({}));
    const api = validateApi(apiFromBody(body));
    if (!api.ok) return sendJson(res, 400, { ok: false, error: api.reason });
    const key = await resolveApiKey(body);
    if (!key) return sendJson(res, 400, { ok: false, error: '尚无 API Key，请先填写并保存' });
    try {
      const ping = await pingModel(api.api, key);
      let models = [];
      let modelsError = '';
      try {
        models = await fetchModelIds(api.api, key);
      } catch (e) {
        modelsError = e.message;
      }
      return sendJson(res, 200, { ok: true, ...ping, models, modelsError, api: api.api });
    } catch (e) {
      return sendJson(res, 200, { ok: false, error: e.message, api: api.api });
    }
  }

  if (method === 'POST' && p === '/api/setup/ai-models') {
    const body = await readBody(req).catch(() => ({}));
    const api = validateApi(apiFromBody(body));
    if (!api.ok) return sendJson(res, 400, { ok: false, error: api.reason });
    const key = await resolveApiKey(body);
    if (!key) return sendJson(res, 400, { ok: false, error: '尚无 API Key，请先填写并保存' });
    try {
      const models = await fetchModelIds(api.api, key);
      return sendJson(res, 200, { ok: true, models, api: api.api });
    } catch (e) {
      return sendJson(res, 200, { ok: false, error: e.message, models: [], api: api.api });
    }
  }

  if (method === 'POST' && p === '/api/setup/chaoxing') {
    const body = await readBody(req);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    if (!username || !password) return sendJson(res, 400, { ok: false, error: '账号和密码都不能为空' });
    await mergeSecrets({ chaoxing: { username, password } });
    events.info('学习通账号密码已加密保存');
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'POST' && p === '/api/login/start') {
    try {
      const r = await orchestrator.login();
      return sendJson(res, 200, r);
    } catch (e) {
      events.error('登录失败：' + e.message);
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  if (method === 'POST' && p === '/api/logout') {
    return sendJson(res, 200, await orchestrator.logout());
  }

  if (method === 'GET' && p === '/api/courses') {
    return sendJson(res, 200, { ok: true, courses: orchestrator.courses });
  }

  if (method === 'GET' && p === '/api/works') {
    return sendJson(res, 200, { ok: true, works: orchestrator.works, lastRefresh: orchestrator.lastRefresh });
  }

  if (method === 'POST' && p === '/api/works/refresh') {
    const body = await readBody(req).catch(() => ({}));
    const r = await orchestrator.refresh({ courseId: body.courseId });
    return sendJson(res, 200, { ok: true, ...r });
  }

  if (method === 'GET' && p === '/api/board') {
    try {
      const board = await orchestrator.board({ refresh: url.searchParams.get('refresh') === '1' });
      return sendJson(res, 200, { ok: true, ...board });
    } catch (e) {
      const code = e.code === 'NO_LOGIN' ? 401 : 500;
      return sendJson(res, code, { ok: false, error: e.message, code: e.code || null });
    }
  }

  if (method === 'POST' && p === '/api/board/refresh') {
    try {
      const board = await orchestrator.board({ refresh: true });
      return sendJson(res, 200, { ok: true, ...board });
    } catch (e) {
      const code = e.code === 'NO_LOGIN' ? 401 : 500;
      return sendJson(res, code, { ok: false, error: e.message, code: e.code || null });
    }
  }

  if (method === 'POST' && p === '/api/board/auto') {
    const body = await readBody(req).catch(() => ({}));
    try {
      const r = await orchestrator.autoCompleteBoardItems(Array.isArray(body.ids) ? body.ids : [], { includeExams: body.includeExams === true });
      return sendJson(res, 200, { ok: true, ...r });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message, code: e.code || null });
    }
  }

  if (method === 'POST' && p === '/api/board/complete') {
    const body = await readBody(req).catch(() => ({}));
    try {
      const r = await orchestrator.autoCompleteBoardItem(body.id);
      return sendJson(res, 200, { ok: true, ...r });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message, code: e.code || null });
    }
  }

  if (method === 'POST' && p === '/api/open-url') {
    const body = await readBody(req).catch(() => ({}));
    try {
      const r = await orchestrator.openUrl(body.url);
      return sendJson(res, 200, { ok: true, ...r });
    } catch (e) {
      
      const soft = e.code === 'OPEN_FAILED';
      return sendJson(res, soft ? 200 : 400, {
        ok: false,
        error: e.message,
        code: e.code || null,
        url: e.url || body.url || '',
      });
    }
  }

  if (method === 'POST' && p === '/api/run') {
    const body = await readBody(req);
    const ids = Array.isArray(body.workIds) ? body.workIds : [];
    try {
      if (!orchestrator.works.length) await orchestrator.refresh({});
      orchestrator.run(ids).catch((e) => {
        events.error('批量运行失败：' + e.message);
        events.broadcast('run-done', { summary: { total: ids.length, done: 0, paused: 0, failed: ids.length }, error: e.message });
      });
      return sendJson(res, 200, { started: true, workIds: ids });
    } catch (e) {
      return sendJson(res, 400, { started: false, error: e.message });
    }
  }

  if (method === 'POST' && p === '/api/run/pause') {
    orchestrator.pauseQueue();
    return sendJson(res, 200, { ok: true });
  }
  if (method === 'POST' && p === '/api/run/resume') {
    orchestrator.resumeQueue();
    return sendJson(res, 200, { ok: true });
  }
  if (method === 'POST' && p === '/api/run/stop') {
    orchestrator.stopQueue();
    return sendJson(res, 200, { ok: true });
  }

  const jobMatch = p.match(/^\/api\/jobs\/([^/]+)$/);
  if (method === 'GET' && jobMatch) {
    const job = jobs.get(decodeURIComponent(jobMatch[1]));
    if (!job) return sendJson(res, 404, { ok: false, error: '没有该作业的记录' });
    return sendJson(res, 200, { ok: true, job });
  }

  const reviewSubmitMatch = p.match(/^\/api\/jobs\/([^/]+)\/submit$/);
  if (method === 'POST' && reviewSubmitMatch) {
    const workId = decodeURIComponent(reviewSubmitMatch[1]);
    try {
      const result = await orchestrator.submitReview(workId);
      return sendJson(res, 200, { ok: true, ...result });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: humanizeError(e).message, detail: humanizeError(e) });
    }
  }

  const reviewReadyMatch = p.match(/^\/api\/jobs\/([^/]+)\/ready$/);
  if (method === 'POST' && reviewReadyMatch) {
    const workId = decodeURIComponent(reviewReadyMatch[1]);
    try {
      const result = await orchestrator.markReady(workId);
      return sendJson(res, 200, { ok: true, ...result });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: humanizeError(e).message });
    }
  }

  const reviewOpenMatch = p.match(/^\/api\/jobs\/([^/]+)\/open$/);
  if (method === 'POST' && reviewOpenMatch) {
    const workId = decodeURIComponent(reviewOpenMatch[1]);
    try {
      const result = await orchestrator.openReview(workId);
      return sendJson(res, 200, { ok: true, ...result });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: humanizeError(e).message });
    }
  }

  const reviewRescueMatch = p.match(/^\/api\/jobs\/([^/]+)\/rescue$/);
  if (method === 'POST' && reviewRescueMatch) {
    const workId = decodeURIComponent(reviewRescueMatch[1]);
    try {
      const result = await orchestrator.rescueJob(workId);
      return sendJson(res, 200, { ok: true, ...result });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: humanizeError(e).message, detail: humanizeError(e) });
    }
  }

  const reviewSkipMatch = p.match(/^\/api\/jobs\/([^/]+)\/skip$/);
  if (method === 'POST' && reviewSkipMatch) {
    const workId = decodeURIComponent(reviewSkipMatch[1]);
    const body = await readBody(req).catch(() => ({}));
    if (!body || !body.qid) return sendJson(res, 400, { ok: false, error: '缺少 qid' });
    try {
      const result = await orchestrator.skipQuestion(workId, body.qid);
      return sendJson(res, 200, result);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: humanizeError(e).message });
    }
  }

  const codeCommentsMatch = p.match(/^\/api\/jobs\/([^/]+)\/code-comments$/);
  if (method === 'POST' && codeCommentsMatch) {
    const workId = decodeURIComponent(codeCommentsMatch[1]);
    const body = await readBody(req).catch(() => ({}));
    try {
      await orchestrator.setCodeComments(workId, body.addComments === true ? true : (body.addComments === false ? false : null));
      const job = jobs.get(workId);
      orchestrator.resumeWork(workId).catch((e) => {
        events.error(`「${job.name}」编程题注释选择后继续失败：${e.message}`);
        events.broadcast('job-done', { workId, name: job.name, error: e.message });
      });
      return sendJson(res, 200, { ok: true, started: true });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: humanizeError(e).message });
    }
  }

  const retryDownloadMatch = p.match(/^\/api\/jobs\/([^/]+)\/retry-download$/);
  if (method === 'POST' && retryDownloadMatch) {
    const workId = decodeURIComponent(retryDownloadMatch[1]);
    const job = jobs.get(workId);
    if (!job) return sendJson(res, 404, { ok: false, error: '没有该作业的记录' });
    orchestrator.resumeWork(workId).catch((e) => {
      events.error(`「${job.name}」重试下载失败：${e.message}`);
      events.broadcast('job-done', { workId, name: job.name, error: e.message });
    });
    return sendJson(res, 200, { ok: true, started: true });
  }

  const skipAttachmentsMatch = p.match(/^\/api\/jobs\/([^/]+)\/skip-attachments$/);
  if (method === 'POST' && skipAttachmentsMatch) {
    const workId = decodeURIComponent(skipAttachmentsMatch[1]);
    try {
      await orchestrator.allowPartialAttachments(workId);
      const job = jobs.get(workId);
      orchestrator.resumeWork(workId).catch((e) => {
        events.error(`「${job.name}」跳过缺失附件后继续失败：${e.message}`);
        events.broadcast('job-done', { workId, name: job.name, error: e.message });
      });
      return sendJson(res, 200, { ok: true, started: true });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: humanizeError(e).message });
    }
  }

  const matMatch = p.match(/^\/api\/jobs\/([^/]+)\/materials$/);
  if (method === 'POST' && matMatch) {
    const workId = decodeURIComponent(matMatch[1]);
    const job = jobs.get(workId);
    if (!job) return sendJson(res, 404, { ok: false, error: '没有该作业的记录' });
    const body = await readBody(req).catch(() => ({}));
    const dir = path.join(DIRS.materials, safeDirName(workId));
    fs.mkdirSync(dir, { recursive: true });
    if (body.note && String(body.note).trim()) {
      job.userInstructions = String(body.note).trim().slice(0, 4000);
      jobs.save(job);
    }
    events.info(`「${job.name}」用户已补充资料：${body.note || '（未填写说明）'}`);
    orchestrator.resumeWork(workId).catch((e) => {
      events.error(`「${job.name}」恢复失败：${e.message}`);
      events.broadcast('job-done', { workId, name: job.name, error: e.message });
    });
    return sendJson(res, 200, { ok: true, started: true, materialsDir: dir });
  }

  if (method === 'GET' && p === '/api/settings') {
    return sendJson(res, 200, {
      ok: true,
      config: publicConfig(),
      paths: { root: DIRS.root, data: DIRS.data, logs: DIRS.logs, materials: DIRS.materials, jobs: DIRS.jobs },
    });
  }

  if (method === 'POST' && p === '/api/settings') {
    const body = await readBody(req);
    const allowed = ['autoSubmit', 'engineTimeoutSec', 'loginTimeoutSec', 'model', 'targetAccuracy', 'reviewBeforeSubmit', 'highAccuracy', 'codeCommentMode'];
    for (const k of allowed) {
      if (body[k] !== undefined) config[k] = body[k];
    }
    if (config.targetAccuracy !== undefined) config.targetAccuracy = normalizeTargetAccuracy(config.targetAccuracy);
    if (config.reviewBeforeSubmit !== undefined) config.reviewBeforeSubmit = config.reviewBeforeSubmit !== false;
    if (config.highAccuracy !== undefined) config.highAccuracy = config.highAccuracy === true;
    
    if (Number(config.targetAccuracy) !== 0.99) config.highAccuracy = false;
    if (config.codeCommentMode !== undefined) config.codeCommentMode = ['ask','always','never'].includes(config.codeCommentMode) ? config.codeCommentMode : 'ask';
    saveConfig(config);
    events.info('设置已保存');
    return sendJson(res, 200, { ok: true, config: publicConfig() });
  }

  if (method === 'POST' && p === '/api/open-folder') {
    const body = await readBody(req).catch(() => ({}));
    const which = String(body.path || body.which || 'data');
    const map = {
      root: DIRS.root, data: DIRS.data, logs: DIRS.logs, materials: DIRS.materials,
      jobs: DIRS.jobs, downloads: DIRS.downloads, dshHome: DIRS.dshHome, exports: reviewOutputDir,
    };
    let target = map[which];
    if (!target && which.startsWith('materials/')) target = path.join(DIRS.materials, safeDirName(which.slice(10)));
    if (!target) return sendJson(res, 400, { ok: false, error: '不支持的目录' });
    fs.mkdirSync(target, { recursive: true });
    try {
      spawn('explorer.exe', [target], { stdio: 'ignore', detached: true }).unref();
      return sendJson(res, 200, { ok: true, path: target });
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: e.message });
    }
  }


  if (method === 'GET' && p === '/api/review-files') {
    let entries;
    try { entries = fs.readdirSync(reviewOutputDir, { withFileTypes: true }); }
    catch (e) { if (e.code !== 'ENOENT') throw e; entries = []; }
    const files = [];
    for (const entry of entries) {
      const file = entry.isFile() && savedReviewFile(entry.name);
      if (file) files.push({ name: file.name, size: file.size, updatedAt: file.updatedAt });
    }
    return sendJson(res, 200, { ok: true, files: files.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) });
  }
  if (method === 'GET' && p === '/api/review-files/download') {
    return downloadReviewFile(res, savedReviewFile(url.searchParams.get('file') || ''));
  }

  const reviewExportRoute = p.match(/^\/api\/(?:(ityxb|yuketang)\/)?export\/(courses|start|status|download)$/);
  if (reviewExportRoute) return await handleReviewExport(req, res, url, reviewExportRoute[1] || 'cx', reviewExportRoute[2]);

  if (method === 'GET' && p === '/api/yiban/status') {
    return sendJson(res, 200, await yiban.status());
  }
  if (method === 'GET' && p === '/api/yiban/peek') {
    try {
      return sendJson(res, 200, await yiban.peek(url.searchParams.get('account') || ''));
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }
  if (method === 'POST' && p === '/api/yiban/login') {
    const body = await readBody(req);
    const account = String(body.account || '').trim();
    const password = String(body.password || '');
    config.yiban = config.yiban || {};
    const accounts = Array.isArray(config.yiban.accounts) ? config.yiban.accounts : [];
    if (account && !accounts.some((a) => String(a.username || a.account) === account)) {
      accounts.push({ username: account });
      config.yiban.accounts = accounts;
      saveConfig(config);
    }
    try {
      const r = await yiban.login({ account, password });
      return sendJson(res, 200, { ok: true, ...r, status: await yiban.status() });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message, code: e.code || null, status: await yiban.status() });
    }
  }
  if (method === 'POST' && p === '/api/yiban/sms') {
    const body = await readBody(req);
    try {
      if (body.action === 'send') return sendJson(res, 200, { ok: true, ...(await yiban.sendSms()) });
      const r = await yiban.submitSms(body.code);
      return sendJson(res, 200, { ok: true, ...r, status: await yiban.status() });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }
  if (method === 'POST' && p === '/api/yiban/logout') {
    const body = await readBody(req).catch(() => ({}));
    return sendJson(res, 200, await yiban.logout(body.account));
  }
  if (method === 'POST' && p === '/api/yiban/import') {
    const body = await readBody(req).catch(() => ({}));
    try {
      const r = await yiban.importSession(String(body.file || ''));
      return sendJson(res, 200, { ok: true, ...r, status: await yiban.status() });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }
  if (method === 'POST' && p === '/api/yiban/run') {
    const body = await readBody(req).catch(() => ({}));
    try {
      const r = await yiban.run({ account: body.account });
      return sendJson(res, 200, { ok: true, ...r });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }
  if (method === 'POST' && p === '/api/yiban/maximize') {
    const body = await readBody(req).catch(() => ({}));
    try {
      const r = await yiban.maximize({ account: body.account, maxRounds: body.maxRounds });
      return sendJson(res, 200, { ok: true, ...r });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }
  if (method === 'GET' && p === '/api/yiban/money') {
    try {
      return sendJson(res, 200, await yiban.money(url.searchParams.get('account') || ''));
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }
  if (method === 'POST' && p === '/api/yiban/config') {
    const body = await readBody(req);
    config.yiban = { ...(config.yiban || {}) };
    for (const k of ['postType', 'postBoard', 'titlePre']) {
      if (body[k] !== undefined) config.yiban[k] = String(body[k]);
    }
    if (body.strictMatch !== undefined) config.yiban.strictMatch = body.strictMatch === true;
    if (body.tasks && typeof body.tasks === 'object') config.yiban.tasks = { ...(config.yiban.tasks || {}), ...body.tasks };
    if (body.limits && typeof body.limits === 'object') config.yiban.limits = { ...(config.yiban.limits || {}), ...body.limits };
    if (body.maximizeRounds !== undefined) config.yiban.maximizeRounds = Math.max(2, Math.min(12, Number(body.maximizeRounds) || 6));
    saveConfig(config);
    return sendJson(res, 200, { ok: true, config: config.yiban });
  }

  
  if (method === 'GET' && p === '/api/studia/status') {
    try {
      return sendJson(res, 200, await studia.status());
    } catch (e) {
      return sendJson(res, 200, { ok: false, error: e.message });
    }
  }
  if (method === 'POST' && p === '/api/studia/start') {
    try {
      return sendJson(res, 200, await studia.start());
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }
  if (method === 'POST' && p === '/api/studia/stop') {
    return sendJson(res, 200, await studia.stop());
  }
  if (method === 'GET' && p === '/api/studia/state') {
    try {
      return sendJson(res, 200, await studia.request('/api/state'));
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message, status: e.status });
    }
  }
  if (method === 'GET' && p === '/api/studia/courses') {
    const platform = String(url.searchParams.get('platform') || 'zhs');
    try {
      return sendJson(res, 200, await studia.request('/api/platforms/' + platform + '/courses'));
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message, status: e.status });
    }
  }
  if (method === 'GET' && p === '/api/studia/tasks') {
    const platform = String(url.searchParams.get('platform') || 'zhs');
    const course = encodeURIComponent(String(url.searchParams.get('course') || ''));
    const fresh = url.searchParams.get('fresh') ? '&fresh=1' : '';
    try {
      return sendJson(res, 200, await studia.request('/api/platforms/' + platform + '/tasks?course=' + course + fresh));
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message, status: e.status });
    }
  }
  if (method === 'GET' && p === '/api/studia/login') {
    const platform = String(url.searchParams.get('platform') || 'zhs');
    const id = encodeURIComponent(String(url.searchParams.get('id') || ''));
    try {
      return sendJson(res, 200, await studia.request('/api/platforms/' + platform + '/login?id=' + id));
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }
  if (method === 'POST' && p === '/api/studia/login') {
    const body = await readBody(req).catch(() => ({}));
    const platform = String(body.platform || 'zhs');
    try {
      return sendJson(res, 200, await studia.request('/api/platforms/' + platform + '/login', { method: 'POST', body: {} }));
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }
  if (method === 'GET' && p === '/api/studia/jobs') {
    try {
      return sendJson(res, 200, await studia.request('/api/jobs'));
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }
  if (method === 'POST' && p === '/api/studia/jobs') {
    const body = await readBody(req);
    const payload = {
      platform: body.platform,
      type: body.type || 'answer',
      course: body.course,
      tasks: Array.isArray(body.tasks) ? body.tasks : undefined,
      auto_submit: body.autoSubmit === true,
    };
    try {
      return sendJson(res, 200, { ok: true, ...(await studia.request('/api/jobs', { method: 'POST', body: payload })) });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }
  if (method === 'POST' && p === '/api/studia/jobs/stop') {
    const body = await readBody(req).catch(() => ({}));
    try {
      return sendJson(res, 200, await studia.request('/api/jobs/stop', { method: 'POST', body: body.id ? { id: body.id } : {} }));
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  
  if (method === 'GET' && p === '/api/ityxb/status') {
    return sendJson(res, 200, ityxb.status());
  }
  if (method === 'GET' && p === '/api/ityxb/me') {
    try {
      return sendJson(res, 200, await ityxb.me());
    } catch (e) {
      const code = e.code === 'NEED_LOGIN' || e.code === 'NO_LOGIN' ? 401 : 400;
      return sendJson(res, code, { ok: false, error: e.message, code: e.code });
    }
  }
  if (method === 'POST' && p === '/api/ityxb/login') {
    const body = await readBody(req).catch(() => ({}));
    const account = String(body.account || '').trim();
    const password = String(body.password || '');
    if (!account || !password) return sendJson(res, 400, { ok: false, error: '请填写账号和密码' });
    try {
      const r = await ityxb.login({ account, password });
      await mergeSecrets({ ityxb: { username: account, password } }).catch(() => {});
      return sendJson(res, 200, { ok: true, ...r });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message, code: e.code });
    }
  }
  if (method === 'POST' && p === '/api/ityxb/qr') {
    try {
      return sendJson(res, 200, await ityxb.qrStart());
    } catch (e) {
      const code = e.code === 'NEED_LOGIN' ? 401 : 400;
      return sendJson(res, code, { ok: false, error: e.message, code: e.code });
    }
  }

  if (method === 'GET' && p === '/api/ityxb/qr/status') {
    const id = url.searchParams.get('id') || '';
    try {
      return sendJson(res, 200, await ityxb.qrStatus(id));
    } catch (e) {
      const code = e.code === 'NEED_LOGIN' ? 401 : 400;
      return sendJson(res, code, { ok: false, error: e.message, code: e.code });
    }
  }

  if (method === 'POST' && p === '/api/ityxb/logout') {
    return sendJson(res, 200, await ityxb.logout());
  }
  if (method === 'GET' && p === '/api/ityxb/courses') {
    try {
      return sendJson(res, 200, { ok: true, courses: await ityxb.courses() });
    } catch (e) {
      return sendJson(res, e.code === 'NO_LOGIN' || e.code === 'NEED_LOGIN' ? 401 : 400, { ok: false, error: e.message, code: e.code });
    }
  }
  if (method === 'GET' && p === '/api/ityxb/works') {
    const courseId = url.searchParams.get('courseId') || '';
    if (!courseId) return sendJson(res, 400, { ok: false, error: '缺少 courseId' });
    try {
      return sendJson(res, 200, { ok: true, works: await ityxb.busyworks({ courseId }) });
    } catch (e) {
      return sendJson(res, e.code === 'NO_LOGIN' || e.code === 'NEED_LOGIN' ? 401 : 400, { ok: false, error: e.message, code: e.code });
    }
  }
  if (method === 'POST' && p === '/api/ityxb/run') {
    const body = await readBody(req).catch(() => ({}));
    try {
      return sendJson(res, 200, await ityxb.run(body.works || []));
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message, code: e.code });
    }
  }
  if (method === 'POST' && p === '/api/ityxb/stop') {
    return sendJson(res, 200, ityxb.stop());
  }

  if (method === 'POST' && p === '/api/ityxb/submit') {
    const body = await readBody(req).catch(() => ({}));
    try {
      return sendJson(res, 200, await ityxb.submit(body.id || body.workId));
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message, code: e.code });
    }
  }
  
  if (method === 'GET' && p === '/api/yuketang/status') {
    return sendJson(res, 200, yuketang.status());
  }

  if (method === 'POST' && p === '/api/yuketang/open') {
    try {
      return sendJson(res, 200, await yuketang.openLogin());
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message, code: 'YKT_OPEN_FAILED' });
    }
  }

  if (method === 'POST' && p === '/api/yuketang/check') {
    try {
      return sendJson(res, 200, await yuketang.checkLogin());
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message, code: 'YKT_CHECK_FAILED' });
    }
  }

  if (method === 'GET' && p === '/api/yuketang/classes') {
    try {
      return sendJson(res, 200, await yuketang.classes());
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message, code: 'YKT_CLASSES_FAILED' });
    }
  }

  if (method === 'POST' && p === '/api/yuketang/enter') {
    try {
      const body = await readBody(req);
      return sendJson(res, 200, await yuketang.enterClass({ classroomId: body.classroomId, lessonId: body.lessonId }));
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message, code: 'YKT_ENTER_FAILED' });
    }
  }

  if (method === 'GET' && p === '/api/yuketang/question') {
    try {
      return sendJson(res, 200, await yuketang.currentQuestion());
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message, code: 'YKT_QUESTION_FAILED' });
    }
  }

  if (method === 'POST' && p === '/api/yuketang/answer') {
    try {
      return sendJson(res, 200, await yuketang.answerCurrent());
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message, code: 'YKT_ANSWER_FAILED' });
    }
  }

  if (method === 'GET' && p === '/api/ityxb/jobs') {
    return sendJson(res, 200, { ok: true, jobs: ityxb.jobs() });
  }

  return sendJson(res, 404, { ok: false, error: '接口不存在: ' + method + ' ' + p });
}

function eventSafe(fn) { try { fn(); } catch {} }


function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const safe = path.normalize(rel).replace(/^([/\\])+/, '');
  const file = path.join(UI_DIR, safe);
  if (!file.startsWith(UI_DIR)) {
    res.writeHead(403); res.end('403'); return;
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      
      const index = path.join(UI_DIR, 'index.html');
      if (fs.existsSync(index) && !rel.startsWith('/api/')) {
        res.writeHead(200, { 'Content-Type': MIME['.html'] });
        fs.createReadStream(index).pipe(res);
      } else {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><meta charset="utf-8"><h1>界面文件未就位</h1><p>缺少 ${file}</p><p>请确认 ui/ 目录已随应用一起安装。</p>`);
      }
      return;
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': (ext === '.html' || ext === '.js' || ext === '.css') ? 'no-store' : 'public, max-age=300',
    });
    fs.createReadStream(file).pipe(res);
  });
}


const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${config.port}`);
  if (url.pathname.startsWith('/api/')) {
    handleApi(req, res, url).catch((e) => {
      console.error('[api]', e);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: e.message });
      else try { res.end(); } catch {}
    });
    return;
  }
  if ((req.method || 'GET') === 'GET') {
    serveStatic(req, res, url);
  } else {
    res.writeHead(405); res.end('405');
  }
});

function previousInstancePid() {
  try {
    const p = path.join(DIRS.data, 'server.json');
    if (!fs.existsSync(p)) return 0;
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    const pid = Number(j.pid) || 0;
    if (!pid || pid === process.pid) return 0;
    process.kill(pid, 0); 
    return pid;
  } catch {
    return 0;
  }
}

function listen(port, attempt = 0) {
  server.once('error', (e) => {
    if (e.code === 'EADDRINUSE' && attempt < 6) {
      // 端口被占用：只清理「上一次的本程序实例」，然后仍用同一个端口重试。
      const oldPid = previousInstancePid();
      if (oldPid) {
        try { process.kill(oldPid); } catch {}
        console.log(`端口 ${port} 被上一次的实例占用（pid ${oldPid}），正在替换…`);
        setTimeout(() => listen(port, attempt + 1), 600);
      } else {
        setTimeout(() => listen(port, attempt + 1), 600);
      }
    } else {
      console.error(`服务启动失败：端口 ${port} 被其他程序占用（${e.message}）。`);
      console.error('请关闭占用该端口的程序，或在 data/config.json 里改 port 后重试。');
      process.exit(1);
    }
  });
  server.listen(port, '127.0.0.1', () => {
    if (config.port !== port) { config.port = port; saveConfig(config); }
    const urlStr = `http://127.0.0.1:${port}/`;
    console.log(`\nKnow Learning 已启动：${urlStr}`);
    console.log(`程序目录：${DIRS.root}`);
    events.info(`服务已启动：${urlStr}`);
    try {
      fs.mkdirSync(DIRS.data, { recursive: true });
      fs.writeFileSync(
        path.join(DIRS.data, 'server.json'),
        JSON.stringify({ port, url: urlStr, pid: process.pid, startedAt: STARTED_AT }, null, 2),
        'utf8',
      );
    } catch (e) {
      events.warn('写入 server.json 失败：' + e.message);
    }
    if (process.env.CX_OPEN_BROWSER === '1') {
      try { spawn('cmd.exe', ['/c', 'start', '', urlStr], { stdio: 'ignore', detached: true }).unref(); } catch {}
    }
  });
}

listen(Number(config.port) || 8765);

process.on('SIGINT', () => {
  console.log('\n正在关闭…');
  events.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
});
process.on('unhandledRejection', (e) => console.error('[unhandled]', e));
