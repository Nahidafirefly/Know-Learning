/**
 * Know Learning (Chaoxing · Zhihuishu · Yiban Assistant) v1.24.0
 * Copyright (c) 2026 Yu Mile. All rights reserved.
 * SPDX-License-Identifier: LicenseRef-Academic-NonCommercial-1.0
 * Powered by DeepSeek（AI 辅助开发）
 */

(function () {
  'use strict';

  
  var STEP_ORDER = ['fetch', 'solve', 'fill', 'submit'];
  var STEP_LABEL = { fetch: '取题', solve: '求解', fill: '填写', submit: '提交' };
  var STEP_PROGRESS = { fetch: 20, solve: 55, fill: 80, submit: 95 };

  var KIND_LABEL = { quiz: '客观题', attach: '附件题', mixed: '混合题', unknown: '未知类型' };
  var KIND_CLASS = { quiz: 'chip-blue', attach: 'chip-purple', mixed: 'chip-cyan', unknown: 'chip-gray' };

  var STATUS_LABEL = {
    queued: '排队中', running: '进行中', done: '已完成', ready: '待提交', paused: '已暂停', failed: '失败', skipped: '已跳过', unknown: '未知'
  };
  var STATUS_CLASS = {
    queued: 'chip-gray', running: 'chip-blue', done: 'chip-green', ready: 'chip-orange', paused: 'chip-orange',
    failed: 'chip-red', skipped: 'chip-gray', unknown: 'chip-gray'
  };

  
  var STEP_DISPLAY = {
    fetch: '取题', open: '打开作业 / 取题', attachments: '下载附件', solve: 'AI 求解',
    short: '撰写简答', doc: '生成作业文件', fill: '填写答案', upload: '上传附件', save: '暂存答案',
    submit: '提交', paused: '暂停', done: '完成'
  };

  var DEFAULTS = { autoSubmit: true, targetAccuracy: 0.99, highAccuracy: false, codeCommentMode: 'ask', reviewBeforeSubmit: true, model: 'deepseek-chat', port: 8765, concurrency: 1, timeoutMin: 10 };

  var CLEAR_FALLBACK = [
    { scope: 'session', label: '登录 Cookie', desc: '清除后需要重新登录学习通。' },
    { scope: 'secrets', label: '账密与 API Key', desc: '清除后需要重新填写学习通账密和 AI 接口 Key（官方或中转站）。' },
    { scope: 'logs', label: '运行日志', desc: '删除 logs 目录中的日志文件。' },
    { scope: 'all', label: '全部本地数据', desc: '删除配置、密钥、Cookie、日志与作业产物（不可恢复）。' }
  ];

  
  var S = {
    state: null,
    stateAt: 0,
    stateError: '',
    booted: false,
    reviewExports: {},
    loginBusy: false,
    human: null,
    apiDraft: null,
    apiModels: [],
    apiTest: null,
    apiBusy: false,

    
    board: null,
    boardLoading: false,
    boardError: '',
    boardErrorCode: '',
    boardAt: 0,
    boardCourse: '',
    boardFilter: 'all',
    boardExpanded: false,
    boardSel: [],
    boardCollapsed: [],

    
    courses: [],
    works: [],
    worksLoaded: false,
    worksLoading: false,
    worksError: '',
    worksErrorStatus: 0,
    worksAt: 0,
    selected: new Set(),

    
    run: {
      jobs: new Map(),
      paused: new Map(),
      summary: null,
      active: false,
      queuePaused: false,
      stopped: false,
      startedAt: 0,
      adopted: false
    },
    pauseNotes: {},
    logs: [],
    logAutoScroll: true,

    
    settings: null,
    settingsLoaded: false,
    settingsLoading: false,
    privacy: null,
    privacyError: '',
    privacyLoaded: false,

    
    sse: { es: null, connected: false, retry: 0, retryTimer: null, lastMsg: 0, watchTimer: null }
  };

  
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function clearNode(node) { if (!node) return; while (node.firstChild) node.removeChild(node.firstChild); }
  function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function clamp(n, min, max) { return Math.max(min, Math.min(max, num(n))); }

  function el(tag, props) {
    var node = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (key) {
        var val = props[key];
        if (val === null || val === undefined || val === false) return;
        if (key === 'class') node.className = val;
        else if (key === 'text') node.textContent = String(val);
        else if (key === 'value') node.value = val;
        else if (key === 'checked') node.checked = !!val;
        else if (key === 'disabled') node.disabled = !!val;
        else if (key === 'hidden') node.hidden = !!val;
        else if (key === 'dataset') Object.assign(node.dataset, val);
        else if (key === 'aria') {
          Object.keys(val).forEach(function (a) { node.setAttribute('aria-' + a, String(val[a])); });
        } else if (key.indexOf('on') === 0 && typeof val === 'function') {
          node.addEventListener(key.slice(2).toLowerCase(), val);
        } else {
          node.setAttribute(key, String(val));
        }
      });
    }
    appendKids(node, Array.prototype.slice.call(arguments, 2));
    return node;
  }

  function appendKids(node, kids) {
    kids.forEach(function (child) {
      if (child === null || child === undefined || child === false) return;
      if (Array.isArray(child)) { appendKids(node, child); return; }
      if (child instanceof Node) node.appendChild(child);
      else node.appendChild(document.createTextNode(String(child)));
    });
  }

  function fmtTime(ts) {
    var d = ts ? new Date(ts) : new Date();
    if (isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('zh-CN', { hour12: false });
  }
  function errMsg(err) { return err && err.message ? err.message : String(err || '未知错误'); }
  function chip(label, cls) { return el('span', { class: 'chip ' + (cls || 'chip-gray') }, label); }
  function kindChip(kind) { return chip(KIND_LABEL[kind] || kind || '未知类型', KIND_CLASS[kind] || 'chip-gray'); }
  function statusChip(status) { return chip(STATUS_LABEL[status] || status || '未知', STATUS_CLASS[status] || 'chip-gray'); }
  function leftClass(left) { return left && /分钟|小时/.test(left) ? 'left-urgent' : ''; }

  function toast(msg, type, ms) {
    type = type || 'info';
    var root = $('#toast-root');
    if (!root) return;
    var node = el('div', { class: 'toast ' + type, role: 'status' }, msg);
    root.appendChild(node);
    var life = ms || (type === 'error' ? 7000 : 3800);
    setTimeout(function () {
      node.style.opacity = '0';
      node.style.transform = 'translateY(6px)';
      node.style.transition = 'opacity .2s, transform .2s';
      setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 240);
    }, life);
  }

  function setBtnBusy(btn, on) {
    if (!btn) return;
    if (on) {
      if (!btn.dataset.label) btn.dataset.label = btn.textContent;
      btn.classList.add('loading');
      btn.disabled = true;
    } else {
      btn.classList.remove('loading');
      btn.disabled = false;
      if (btn.dataset.label) { btn.textContent = btn.dataset.label; delete btn.dataset.label; }
    }
  }

  function valOf(id) {
    var node = document.getElementById(id);
    return node && typeof node.value === 'string' ? node.value : '';
  }

  
  function ApiError(message, status, data) {
    this.name = 'ApiError';
    this.message = message;
    this.status = status || 0;
    this.data = data;
  }
  ApiError.prototype = Object.create(Error.prototype);

  async function api(path, opts) {
    opts = opts || {};
    var method = opts.method || 'GET';
    var timeout = opts.timeout || 30000;
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, timeout);
    var init = { method: method, signal: controller.signal, headers: {} };
    if (opts.file) {
      init.headers['Content-Type'] = 'application/octet-stream';
      init.headers['X-Know-Confirm'] = opts.fingerprint;
      init.headers['X-Know-Filename'] = encodeURIComponent(opts.file.name);
      init.body = opts.file;
    } else if (opts.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    try {
      var res = await fetch(path, init);
      var ct = res.headers.get('content-type') || '';
      var data = null;
      if (ct.indexOf('application/json') >= 0) data = await res.json().catch(function () { return null; });
      else data = await res.text().catch(function () { return null; });
      if (!res.ok) {
        var msg = (data && (data.error || data.message)) || ('请求失败（HTTP ' + res.status + '）');
        throw new ApiError(String(msg), res.status, data);
      }
      if (data && typeof data === 'object' && data.ok === false) {
        throw new ApiError(String(data.error || '操作失败'), res.status, data);
      }
      return data;
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (err && err.name === 'AbortError') throw new ApiError('请求超时，本地服务可能未响应', 0);
      throw new ApiError('网络错误：无法连接本地服务（' + errMsg(err) + '）', 0);
    } finally {
      clearTimeout(timer);
    }
  }

  
  function copyText(text) {
    var s = String(text || '');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(s).catch(function () { fallbackCopy(s); });
    }
    fallbackCopy(s);
    return Promise.resolve();
  }
  function fallbackCopy(s) {
    var ta = document.createElement('textarea');
    ta.value = s;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) {  }
    document.body.removeChild(ta);
  }

  function openModal(opts) {
    opts = opts || {};
    var root = $('#modal-root');
    if (!root) return null;
    clearNode(root);

    var titleEl = el('div', { class: 'modal-title' }, opts.title || '');
    var bodyEl = el('div', { class: 'modal-body' });
    if (opts.body) appendKids(bodyEl, [opts.body]);
    var footEl = el('div', { class: 'modal-foot' });
    var closed = false;

    function close() {
      if (closed || (opts.canClose && !opts.canClose())) return;
      closed = true;
      root.hidden = true;
      clearNode(root);
      root.onclick = null;
      document.removeEventListener('keydown', onKey);
      if (typeof opts.onClose === 'function') opts.onClose();
    }
    function onKey(e) { if (e.key === 'Escape') close(); }

    var modal = el('div', { class: 'modal' + (opts.className ? ' ' + opts.className : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': opts.title || '详情' },
      el('div', { class: 'modal-head' },
        titleEl,
        el('div', { class: 'spacer' }),
        el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: close }, '关闭')
      ),
      bodyEl,
      opts.footer ? footEl : null
    );
    if (opts.footer) appendKids(footEl, [opts.footer]);
    root.appendChild(modal);
    root.hidden = false;
    root.onclick = function (e) { if (e.target === root) close(); };
    document.addEventListener('keydown', onKey);

    return {
      close: close,
      setTitle: function (t) { titleEl.textContent = t; },
      setBody: function (b) { clearNode(bodyEl); appendKids(bodyEl, [b]); }
    };
  }

  function confirmDialog(opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var settled = false;
      function done(val) {
        if (settled) return;
        settled = true;
        modal.close();
        resolve(val);
      }
      var cancelBtn = el('button', { class: 'btn', type: 'button', onclick: function () { done(false); } }, opts.cancelText || '取消');
      var okBtn = el('button', {
        class: 'btn ' + (opts.danger ? 'btn-danger' : 'btn-primary'),
        type: 'button',
        onclick: function () { done(true); }
      }, opts.okText || '确认');
      var modal = openModal({
        title: opts.title || '请确认',
        body: opts.body,
        footer: [cancelBtn, okBtn],
        onClose: function () { if (!settled) { settled = true; resolve(false); } }
      });
    });
  }

  
  function addLog(level, msg, workId) {
    var entry = { ts: Date.now(), level: level || 'info', msg: String(msg == null ? '' : msg), workId: workId || null };
    S.logs.push(entry);
    if (S.logs.length > 3000) S.logs.splice(0, S.logs.length - 3000);
    appendLogLine(entry);
  }

  function logLineEl(entry) {
    return el('div', { class: 'log-line ' + (entry.level || 'info') },
      el('span', { class: 't' }, fmtTime(entry.ts)),
      entry.workId ? el('span', { class: 'who' }, '[' + entry.workId + ']') : null,
      el('span', { class: 'msg' }, entry.msg)
    );
  }

  function appendLogLine(entry) {
    var box = $('#log-lines');
    if (!box) return;
    var nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    box.appendChild(logLineEl(entry));
    while (box.childElementCount > 1500) box.removeChild(box.firstChild);
    var countEl = $('#log-count');
    if (countEl) countEl.textContent = S.logs.length + ' 条';
    if (S.logAutoScroll && nearBottom) box.scrollTop = box.scrollHeight;
  }

  function clearLogs() {
    S.logs = [];
    var box = $('#log-lines');
    if (box) clearNode(box);
    var countEl = $('#log-count');
    if (countEl) countEl.textContent = '0 条';
    toast('界面日志已清空（磁盘日志不删除）', 'info');
  }

  function ensureLogPanel() {
    var host = $('#run-log');
    if (!host) return;
    if (host.childElementCount > 0) return;
    var auto = el('input', { type: 'checkbox', checked: S.logAutoScroll, id: 'log-autoscroll' });
    auto.addEventListener('change', function () { S.logAutoScroll = auto.checked; });
    var box = el('div', { class: 'log-lines', id: 'log-lines' });
    S.logs.slice(-1000).forEach(function (entry) { box.appendChild(logLineEl(entry)); });
    host.appendChild(el('div', { class: 'panel log-panel' },
      el('div', { class: 'log-head' },
        el('span', { class: 'log-title' }, '实时日志'),
        el('span', { class: 'small faint', id: 'log-count' }, S.logs.length + ' 条'),
        el('div', { class: 'spacer' }),
        el('label', { class: 'row', style: 'gap:5px;cursor:pointer' }, auto, el('span', { class: 'small muted' }, '自动滚动')),
        el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: clearLogs }, '清空')
      ),
      box
    ));
  }

  
  function setConnBadge(connected, text) {
    var badge = $('#badge-conn');
    if (!badge) return;
    badge.className = 'status-badge ' + (connected ? 'ok' : 'off');
    badge.textContent = text || (connected ? '实时连接 ✓' : '连接断开，重连中…');
  }

  function connectSSE() {
    if (S.sse.retryTimer) { clearTimeout(S.sse.retryTimer); S.sse.retryTimer = null; }
    if (S.sse.es) {
      try { S.sse.es.close(); } catch (e) {  }
      S.sse.es = null;
    }
    var es;
    try {
      es = new EventSource('/api/run/events');
    } catch (e) {
      scheduleReconnect();
      return;
    }
    S.sse.es = es;

    function onMessage(ev) {
      S.sse.lastMsg = Date.now();
      var data;
      try { data = JSON.parse(ev.data); } catch (e) { return; }
      if (!data || typeof data !== 'object') return;
      if (!data.type && ev.type && ev.type !== 'message') data.type = ev.type;
      handleEvent(data);
    }

    es.onopen = function () {
      S.sse.connected = true;
      S.sse.retry = 0;
      S.sse.lastMsg = Date.now();
      setConnBadge(true);
      resyncAfterReconnect();
    };
    es.onmessage = onMessage;
    es.onerror = function () {
      if (S.sse.es !== es) return;
      try { es.close(); } catch (e) {  }
      S.sse.es = null;
      S.sse.connected = false;
      setConnBadge(false);
      scheduleReconnect();
    };

    ['job-start', 'step', 'job-done', 'job-paused', 'job-resumed', 'run-start', 'run-done',
      'run-paused', 'run-resumed', 'run-stopped', 'log', 'need-human', 'login-done', 'formula-warning', 'job-skip',
      'privacy-cleared', 'install-progress', 'install-done'].forEach(function (name) {
      es.addEventListener(name, function (ev) {
        S.sse.lastMsg = Date.now();
        var data;
        try { data = JSON.parse(ev.data); } catch (e) { return; }
        if (!data || typeof data !== 'object') data = {};
        if (!data.type) data.type = name;
        handleEvent(data);
      });
    });
  }

  function scheduleReconnect() {
    if (S.sse.retryTimer) return;
    S.sse.retry = Math.min(S.sse.retry + 1, 8);
    var delay = Math.min(30000, 800 * Math.pow(1.7, S.sse.retry));
    setConnBadge(false, '连接断开，' + Math.ceil(delay / 1000) + ' 秒后重连…');
    S.sse.retryTimer = setTimeout(function () {
      S.sse.retryTimer = null;
      connectSSE();
    }, delay);
  }

  async function resyncAfterReconnect() {
    try {
      await refreshState({ silent: true });
      if (S.worksLoaded && !S.worksLoading) loadWorks(true);
    } catch (e) {  }
  }

  function startHeartbeat() {
    if (S.sse.watchTimer) clearInterval(S.sse.watchTimer);
    S.sse.watchTimer = setInterval(function () {
      if (!S.sse.connected) return;
      if (Date.now() - S.sse.lastMsg > 300000) {
        try { if (S.sse.es) S.sse.es.close(); } catch (e) {  }
        S.sse.es = null;
        S.sse.connected = false;
        scheduleReconnect();
      }
    }, 20000);
  }

  
  function handleEvent(ev) {
    switch (String(ev.type || '')) {
      case 'log': onLogEvent(ev); break;
      case 'job-start': onJobStart(ev); break;
      case 'step': onJobStep(ev); break;
      case 'job-done': onJobDone(ev); break;
      case 'job-paused': onJobPaused(ev); break;
      case 'job-resumed': onJobResumed(ev); break;
      case 'run-start': onRunStart(ev); break;
      case 'run-paused': onRunPaused(ev, true); break;
      case 'run-resumed': onRunPaused(ev, false); break;
      case 'run-stopped': onRunStopped(ev); break;
      case 'run-done': onRunDone(ev); break;
      case 'need-human': onNeedHuman(ev); break;
      case 'login-done': onLoginDone(ev); break;
    case 'formula-warning': onFormulaWarning(ev); break;
    case 'job-skip': onJobSkip(ev); break;
      case 'privacy-cleared': onPrivacyCleared(ev); break;
      default: break; 
    }
  }

  function onLogEvent(ev) {
    var msg = ev.message != null ? ev.message : (ev.msg != null ? ev.msg : ev.text);
    if (msg == null) return;
    addLog(ev.level || 'info', msg, ev.workId || null);
  }

  function lookupWork(id) {
    for (var i = 0; i < S.works.length; i++) if (S.works[i].workId === id) return S.works[i];
    return null;
  }

  function ensureJob(id, ev) {
    ev = ev || {};
    var job = S.run.jobs.get(id);
    if (!job) {
      job = { workId: id, name: '', courseName: '', status: 'queued', steps: {}, progress: 0, result: null };
      S.run.jobs.set(id, job);
    }
    var w = lookupWork(id);
    if (!job.name) job.name = ev.name || (w && w.name) || '';
    if (!job.courseName) job.courseName = ev.courseName || (w && w.courseName) || '';
    if (!job.steps) job.steps = {};
    return job;
  }

  function stepKeyOf(raw) {
    var s = String(raw == null ? '' : raw).toLowerCase();
    if (!s) return '';
    if (/fetch|open|取题|打开|进入|attachments|附件/.test(s)) return 'fetch';
    if (/solve|short|engine|求解|检索|推理|简答/.test(s)) return 'solve';
    if (/doc|fill|填写|作答|上传|生成|撰写/.test(s)) return 'fill';
    if (/submit|提交/.test(s)) return 'submit';
    if (STEP_LABEL[s]) return s;
    return '';
  }

  function onJobStart(ev) {
    if (!ev.workId) return;
    var job = ensureJob(ev.workId, ev);
    job.status = 'running';
    job.startedAt = ev.ts || Date.now();
    job.progress = num(ev.progress) || 0;
    job.step = stepKeyOf(ev.step) || 'fetch';
    S.run.active = true;
    S.run.stopped = false;
    addLog('step', '开始处理：' + (job.name || ev.workId), ev.workId);
    renderRun();
  }

  function onJobStep(ev) {
    if (!ev.workId) return;
    var job = ensureJob(ev.workId, ev);
    job.status = 'running';
    var key = stepKeyOf(ev.step != null ? ev.step : ev.name);
    var status = ev.status === 'done' ? 'done' : (ev.status === 'fail' ? 'fail' : 'running');
    if (key) {
      job.steps[key] = status;
      if (status === 'running') job.step = key;
      if (status === 'done' && STEP_PROGRESS[key]) job.progress = Math.max(num(job.progress), STEP_PROGRESS[key]);
    }
    if (ev.progress != null) job.progress = clamp(ev.progress, 0, 100);
    if (ev.message) job.lastMessage = String(ev.message);
    renderRun();
  }

  function onJobDone(ev) {
    if (!ev.workId) return;
    var job = ensureJob(ev.workId, ev);
    
    var ok = ev.ok !== false && !ev.error;
    var result = ev.result || ev.data || job.result || null;
    var isReady = ev.status === 'ready' || Boolean(result && result.saved && !result.submitted);
    job.status = !ok ? 'failed' : (isReady ? 'ready' : 'done');
    job.progress = 100;
    job.result = result;
    if (ev.errorCode) job.errorCode = ev.errorCode;
    if (ev.errorHint) job.errorHint = ev.errorHint;
    if (ev.errorRaw) job.errorRaw = ev.errorRaw;
    job.endedAt = Date.now();
    S.run.paused.delete(ev.workId);
    var note = '';
    if (!ok && ev.error) note = '，' + String(ev.error).slice(0, 300);
    else if (isReady) note = '，已暂存待手动提交';
    else if (job.result && typeof job.result === 'object') {
      if (job.result.score != null) note = '，得分 ' + job.result.score;
      else if (job.result.message) note = '，' + job.result.message;
      else if (job.result.note) note = '，' + job.result.note;
    }
    addLog(!ok ? 'error' : (isReady ? 'warn' : 'ok'), '作业' + (!ok ? '失败' : (isReady ? '待提交' : '完成')) + '：' + (job.name || ev.workId) + note, ev.workId);
    renderRun();
  }

  function onJobPaused(ev) {
    if (!ev.workId) return;
    var job = ensureJob(ev.workId, ev);
    job.status = 'paused';
    var p = normalizePaused({
      workId: ev.workId,
      name: ev.name || job.name,
      courseName: ev.courseName || job.courseName,
      kind: ev.kind,
      reason: ev.reason || ev.message || ev.detail,
      detail: ev.detail,
      missingQuestions: ev.missingQuestions,
      reviewQuestions: ev.reviewQuestions,
      accuracyChanges: ev.accuracyChanges,
      skippedQuestions: ev.skippedQuestions,
      skippableQuestions: ev.skippableQuestions,
      highAccuracyTies: ev.highAccuracyTies,
      detectedProgramming: Boolean(ev.detectedProgramming),
      codeCommentChoice: ev.codeCommentChoice === true ? true : (ev.codeCommentChoice === false ? false : null),
      codeCommentConflict: Boolean(ev.codeCommentConflict),
      codeCommentMode: ev.codeCommentMode || '',
      downloadFailures: Number(ev.downloadFailures || 0),
      downloadExpected: Number(ev.downloadExpected || 0),
      downloadSuccess: Number(ev.downloadSuccess || 0),
      canSkipAttachments: Boolean(ev.canSkipAttachments),
      failedAttachments: Array.isArray(ev.failedAttachments) ? ev.failedAttachments : [],
      createdAt: ev.ts || Date.now()
    });
    S.run.paused.set(ev.workId, p);
    addLog('warn', '已暂停：' + (job.name || ev.workId) + '（' + p.reason + '）', ev.workId);
    renderRun();
  }

  function onFormulaWarning(ev) {
    addLog('warn', '公式识别提醒：' + (ev.name || ev.workId || '') + '（识别结果可能不准确，请比对原题）', ev.workId);
    var body = el('div', {},
      el('p', {}, 'AI 从作答页截图里识别到公式，但可能存在误差。请对照原题目检查；识别结果已自动用于本次作答，不会替代你的最终判断。'),
      ev.reason ? el('p', { class: 'callout callout-warn' }, ev.reason) : null,
      ev.text ? el('pre', { class: 'answer-box mono small', style: 'white-space:pre-wrap;word-break:break-word;max-height:260px;overflow:auto;margin-top:8px' }, String(ev.text)) : null,
      Array.isArray(ev.screenshots) && ev.screenshots.length
        ? el('div', { class: 'small muted', style: 'margin-top:8px' }, '截图：' + ev.screenshots.map(function (p) { return String(p).split(/[\\/]/).pop(); }).join('、'))
        : null
    );
    openModal({ title: '公式识别提醒 · 请比对原题', body: body, footer: rescueControl({ workId: ev.workId, name: ev.name }) });
  }

  function onJobSkip(ev) {
    var job = ensureJob(ev.workId, ev);
    if (Array.isArray(ev.skippedQuestions)) job.skippedQuestions = ev.skippedQuestions;
    if (ev.accuracy) job.accuracy = ev.accuracy;
    var p = S.run.paused.get(ev.workId);
    if (p) {
      p.skippedQuestions = Array.isArray(ev.skippedQuestions) ? ev.skippedQuestions : p.skippedQuestions;
      if (ev.accuracy && Array.isArray(ev.accuracy.changed)) p.accuracyChanges = ev.accuracy.changed;
      p.reason = ev.reason || p.reason;
    }
    addLog('warn', '已跳过一道主观题（留空）：' + (job.name || ev.workId) + '，提交前请手动确认完成情况', ev.workId);
    renderRun();
  }

  function onJobResumed(ev) {
    if (!ev.workId) return;
    S.run.paused.delete(ev.workId);
    var job = S.run.jobs.get(ev.workId);
    if (job) job.status = 'running';
    addLog('step', '继续处理：' + ((job && job.name) || ev.workId), ev.workId);
    renderRun();
  }

  function onRunStart(ev) {
    S.run.active = true;
    S.run.stopped = false;
    S.run.summary = null;
    S.run.queuePaused = false;
    if (Array.isArray(ev.workIds)) ev.workIds.forEach(function (id) { ensureJob(id, {}); });
    addLog('step', '开始运行，共 ' + (num(ev.total) || (ev.workIds ? ev.workIds.length : '?') ) + ' 项作业');
    renderRun();
  }

  function onRunPaused(ev, paused) {
    S.run.queuePaused = !!paused;
    addLog(paused ? 'warn' : 'step', paused ? '队列已暂停' : '队列已继续');
    renderRun();
    toast(paused ? '队列已暂停' : '队列已继续', paused ? 'warn' : 'ok');
  }

  function onRunStopped() {
    S.run.active = false;
    S.run.queuePaused = false;
    S.run.stopped = true;
    addLog('warn', '运行已停止');
    renderRun();
  }

  function onRunDone(ev) {
    S.run.active = false;
    S.run.queuePaused = false;
    if (ev.summary) {
      
      var prevResults = S.run.summary && Array.isArray(S.run.summary.results) ? S.run.summary.results : null;
      S.run.summary = ev.summary;
      if (!Array.isArray(S.run.summary.results) && prevResults) S.run.summary.results = prevResults;
    } else if (ev.result) S.run.summary = ev.result;
    // 用 summary.results 校正逐项状态（真实服务端结果项用 outcome 字段）
    var results = S.run.summary && Array.isArray(S.run.summary.results) ? S.run.summary.results : null;
    if (results) {
      results.forEach(function (r) {
        if (!r || !r.workId) return;
        var job = S.run.jobs.get(String(r.workId));
        if (!job) return;
        var st = mapOutcome(r);
        var paused = S.run.paused.get(String(r.workId));
        if (paused && paused.kind === 'manual') job.status = 'paused';
        else if (st && st !== 'unknown') job.status = st;
        if (r.result && !job.result) job.result = r.result;
        if (r.error) job.error = String(r.error);
      });
    }
    if (ev.stopped) {
      S.run.stopped = true;
      addLog('warn', '运行结束（已停止）');
    } else {
      var sum = computeSummary();
      addLog('ok', '运行结束：共 ' + sum.total + ' 项，提交 ' + sum.done + '，待提交 ' + sum.ready + '，暂停 ' + sum.paused + '，失败 ' + sum.failed);
      toast('运行结束，已生成结果汇总', 'ok');
    }
    renderRun();
    
    S.worksLoaded = false;
    S.worksAt = 0;
    if (isLoggedIn()) loadWorks(true);
  }

  function onNeedHuman(ev) {
    S.human = ev;
    
    S.loginBusy = false;
    var reason = ev.reason || '需要人工完成验证';
    addLog('warn', '需要人工验证：' + reason, ev.workId || null);
    toast('需要人工验证：' + reason, 'warn', 8000);
    if (ev.scene === 'work' && ev.workId) {
      var job = ensureJob(ev.workId, ev);
      job.status = 'paused';
      S.run.paused.set(ev.workId, normalizePaused({
        workId: ev.workId,
        name: job.name,
        courseName: job.courseName,
        kind: 'human',
        reason: reason,
        detail: ev.screenshotPath ? { screenshotPath: ev.screenshotPath } : null,
        createdAt: Date.now()
      }));
      renderRun();
    }
    renderConnect();
    scrollToSection('sec-connect');
  }

  function onLoginDone(ev) {
    S.loginBusy = false;
    S.human = null;
    if (ev.ok === false) {
      addLog('error', '学习通登录未成功' + (ev.uid ? '' : '（未取得登录态）'));
      toast('登录未成功，请在浏览器窗口完成验证后重试', 'warn', 8000);
      refreshState({ silent: true });
      renderConnect();
      return;
    }
    if (S.state && S.state.setup && S.state.setup.chaoxing) {
      S.state.setup.chaoxing.loggedIn = true;
      if (ev.uid) S.state.setup.chaoxing.uid = ev.uid;
    }
    addLog('ok', '学习通登录成功' + (ev.uid ? '（uid: ' + ev.uid + '）' : ''));
    toast('学习通登录成功', 'ok');
    refreshState({ silent: true }).then(function () { loadWorks(true); });
  }

  function onPrivacyCleared(ev) {
    toast('本地数据已清除' + (ev && ev.scope ? '（' + ev.scope + '）' : ''), 'ok');
    loadPrivacy();
    refreshState({ silent: true });
  }

  
  function setupInfo() {
    var st = (S.state && S.state.setup) || {};
    var dsh = st.dsh || {};
    var ai = st.ai || {};
    var cx = st.chaoxing || {};
    var sess = (S.state && S.state.session) || {};
    return {
      installed: !!(dsh.installed || dsh.version),
      dshVersion: dsh.version || '',
      aiConfigured: !!ai.configured,
      cxConfigured: !!cx.configured,
      loggedIn: !!(cx.loggedIn || sess.loggedIn),
      uid: cx.uid || sess.uid || ''
    };
  }
  function isLoggedIn() { return setupInfo().loggedIn; }

  async function refreshState(opts) {
    opts = opts || {};
    try {
      var st = await api('/api/state', { timeout: 12000 });
      S.state = st || null;
      S.stateAt = Date.now();
      S.stateError = '';
      if (S.sse.connected) S.sse.lastMsg = Date.now(); 
      if (st && st.config && !S.settingsLoaded) S.settings = normalizeSettings({ config: st.config });
      if (st && st.settings && !S.settings) S.settings = normalizeSettings(st.settings);
      var hasRun = st && (st.running === true || st.phase === 'running' ||
        (Array.isArray(st.jobs) && st.jobs.length > 0) ||
        (Array.isArray(st.paused) && st.paused.length > 0));
      if (!S.run.adopted && hasRun) { syncRunFromState(true); S.run.adopted = true; }
      else if (S.run.adopted) syncRunFromState(false);
      renderStatusBadges();
      renderBanner();
      renderConnect();
      renderBoard();
      renderRun();
      return st;
    } catch (err) {
      S.stateError = errMsg(err);
      renderStatusBadges();
      renderBanner();
      if (!opts.silent) toast('无法连接本地服务：' + S.stateError, 'error', 8000);
      return null;
    }
  }

  function syncRunFromState(reset) {
    if (!S.state) return;
    if (reset) {
      S.run.jobs = new Map();
      S.run.paused = new Map();
    }
    var jobs = Array.isArray(S.state.jobs) ? S.state.jobs : [];
    jobs.forEach(function (j) {
      if (!j || !j.workId) return;
      var norm = normalizeJob(j);
      var cur = S.run.jobs.get(norm.workId);
      if (cur && !reset) {
        var merged = Object.assign({}, norm, cur);
        merged.steps = Object.assign({}, norm.steps, cur.steps);
        merged.progress = Math.max(num(norm.progress), num(cur.progress));
        merged.status = preferStatus(cur.status, norm.status);
        S.run.jobs.set(norm.workId, merged);
      } else {
        S.run.jobs.set(norm.workId, norm);
      }
    });
    (Array.isArray(S.state.paused) ? S.state.paused : []).forEach(function (p) {
      if (!p || !p.workId) return;
      if (!S.run.paused.has(p.workId)) S.run.paused.set(p.workId, normalizePaused(p));
    });
    if (reset) S.run.active = !!(S.state.running || S.state.phase === 'running');
  }

  function preferStatus(a, b) {
    var rank = { done: 5, failed: 5, paused: 4, running: 3, queued: 2, unknown: 1 };
    return (rank[a] || 0) >= (rank[b] || 0) ? a : b;
  }

  function normalizeJob(j) {
    return {
      workId: String(j.workId),
      name: j.name || '',
      courseName: j.courseName || '',
      status: mapJobStatus(j.status != null ? j.status : j.phase),
      steps: stepsFromArray(j.steps),
      progress: clamp(num(j.progress), 0, 100),
      result: j.result || null,
      step: stepKeyOf(j.step || j.currentStep) || null,
      updatedAt: j.updatedAt || null
    };
  }

  function mapJobStatus(raw) {
    var s = String(raw == null ? '' : raw).toLowerCase();
    if (!s) return 'queued';
    if (s === 'done' || s === 'success' || s === 'completed' || s === 'finished') return 'done';
    if (s === 'ready' || s === 'awaiting_submit' || s === 'saved') return 'ready';
    if (s === 'failed' || s === 'error' || s === 'fail') return 'failed';
    if (s === 'paused' || s === 'pause') return 'paused';
    if (s === 'running' || s === 'active' || s === 'doing') return 'running';
    if (s === 'queued' || s === 'pending' || s === 'waiting') return 'queued';
    if (s === 'skipped') return 'skipped';
    if (/完成|成功/.test(s)) return 'done';
    if (/待提交|已暂存/.test(s)) return 'ready';
    if (/失败|错误/.test(s)) return 'failed';
    if (/暂停/.test(s)) return 'paused';
    if (/跳过/.test(s)) return 'skipped';
    if (/运行|进行/.test(s)) return 'running';
    return 'unknown';
  }

  /** 兼容真实服务端 summary.results[].outcome 与 mock 的 [].status */
  function mapOutcome(item) {
    if (!item) return '';
    var raw = item.outcome != null ? item.outcome : item.status;
    if (raw === 'done') return 'done';
    if (raw === 'ready') return 'ready';
    if (raw === 'paused') return 'paused';
    if (raw === 'failed') return 'failed';
    if (raw === 'skipped') return 'skipped';
    return mapJobStatus(raw);
  }

  function stepsFromArray(list) {
    var out = {};
    if (!Array.isArray(list)) return out;
    list.forEach(function (s) {
      if (!s) return;
      var key = stepKeyOf(s.key || s.step || s.name);
      if (!key) return;
      var st = String(s.status || '').toLowerCase();
      out[key] = st === 'done' || st === 'success' ? 'done' : (st === 'fail' || st === 'error' ? 'fail' : 'running');
    });
    return out;
  }

  function normalizePaused(p) {
    var reason = p.reason || p.message || p.pauseReason || p.detail || '需要人工处理';
    if (typeof reason !== 'string') reason = String(reason);
    var kind = p.kind;
    if (['materials', 'human', 'review', 'exam', 'stopped', 'code-comments', 'download', 'manual'].indexOf(kind) < 0) {
      if (/资料|素材|附件|模板|数据|文件/.test(reason)) kind = 'materials';
      else kind = 'human';
    }
    return {
      workId: String(p.workId || ''),
      name: p.name || '',
      courseName: p.courseName || '',
      kind: kind,
      reason: reason,
      detail: p.detail || null,
      missingQuestions: Array.isArray(p.missingQuestions) ? p.missingQuestions : [],
      reviewQuestions: Array.isArray(p.reviewQuestions) ? p.reviewQuestions : [],
      accuracyChanges: Array.isArray(p.accuracyChanges) ? p.accuracyChanges : [],
      skippedQuestions: Array.isArray(p.skippedQuestions) ? p.skippedQuestions : [],
      skippableQuestions: Array.isArray(p.skippableQuestions) ? p.skippableQuestions : [],
      highAccuracyTies: Array.isArray(p.highAccuracyTies) ? p.highAccuracyTies : [],
      createdAt: p.createdAt || p.ts || Date.now()
    };
  }

  function computeSummary() {
    var jobs = Array.from(S.run.jobs.values());
    var out = { total: jobs.length, done: 0, ready: 0, failed: 0, paused: 0, running: 0, queued: 0 };
    jobs.forEach(function (j) {
      if (j.status === 'done') out.done++;
      else if (j.status === 'ready') out.ready++;
      else if (j.status === 'failed') out.failed++;
      else if (j.status === 'running') out.running++;
      else if (j.status === 'paused') out.paused++;
      else out.queued++;
    });
    var pausedMap = S.run.paused.size;
    out.paused = Math.max(out.paused, pausedMap);
    return out;
  }

  function renderStatusBadges() {
    var info = setupInfo();
    var env = $('#badge-env');
    if (env) {
      if (S.stateError) { env.className = 'status-badge bad'; env.textContent = '服务未连接'; }
      else if (info.installed) { env.className = 'status-badge ok'; env.textContent = '环境 ✓' + (info.dshVersion ? ' v' + info.dshVersion : ''); }
      else { env.className = 'status-badge warn'; env.textContent = '环境未就绪'; }
    }
    var ai = $('#badge-ai');
    if (ai) {
      ai.className = 'status-badge ' + (info.aiConfigured ? 'ok' : 'warn');
      ai.textContent = info.aiConfigured ? 'AI 接口 ✓' : 'AI 接口 ✗';
    }
    var cx = $('#badge-cx');
    if (cx) {
      cx.className = 'status-badge ' + (info.loggedIn ? 'ok' : 'warn');
      cx.textContent = info.loggedIn ? '学习通 ✓ 已登录' : '学习通 ✗ 未登录';
    }
    var conn = $('#badge-conn');
    if (conn && !S.sse.connected) setConnBadge(false);
  }

  function renderBanner() {
    var banner = $('#global-banner');
    if (!banner) return;
    var info = setupInfo();
    var text = '';
    var kind = 'warn';
    if (S.stateError) { text = '无法连接本地服务：' + S.stateError + '。请确认程序已启动，然后点右上角「刷新状态」。'; kind = 'bad'; }
    else if (!S.state) { text = '正在连接本地服务…'; kind = 'warn'; }
    else if (!info.installed) { text = '运行环境未就绪：请先运行「环境准备.cmd」完成 Node.js 与 DeepSeek Harness 准备（本程序为免安装绿色版）。'; }
    else if (!info.aiConfigured) { text = '请配置 AI 接口（下方「连接」区块 ①：官方 Key 或中转站地址），用于 AI 解题与写作。'; }
    else if (!info.loggedIn) { text = '请填写学习通账号密码并点击「登录学习通」（下方「连接」区块 ①）。'; }
    if (!text) { banner.hidden = true; clearNode(banner); return; }
    banner.hidden = false;
    banner.className = 'global-banner' + (kind === 'bad' ? ' bad' : '');
    clearNode(banner);
    banner.appendChild(el('span', {}, (kind === 'bad' ? '⚠ ' : '提示：') + text));
  }

  
  function renderConnect(force) {
    var host = $('#connect-body');
    if (!host) return;
    // 正在输入时不要重建（避免每 10s 心跳刷新抢走焦点）
    var active = document.activeElement;
    if (!force && active && host.contains(active) && (active.tagName === 'INPUT' || active.tagName === 'SELECT' || active.tagName === 'TEXTAREA')) return;

    var draft = connectDraft();
    var info = setupInfo();
    var envReady = info.installed;
    var api = {
      mode: draft.mode,
      protocol: draft.protocol,
      baseUrl: draft.baseUrl,
      model: draft.model
    };
    clearNode(host);

    
    var keyCard = el('div', { class: 'panel api-panel' },
      el('div', { class: 'card-head' },
        el('span', { class: 'card-title' }, 'AI 接口'),
        info.aiConfigured ? chip('已保存', 'chip-green') : chip('未设置', 'chip-orange'),
        chip(api.mode === 'official' ? '官方 DeepSeek' : '中转站', 'chip-purple')
      ),
      el('div', { class: 'card-body' },
        info.aiConfigured ? el('div', { class: 'secret-line' }, '✓ 接口配置已保存（Key 经 DPAPI 加密，界面不回显）') : null,
        el('div', { class: 'seg-row' },
          el('span', { class: 'field-label' }, '服务来源'),
          segBtn('官方 DeepSeek', api.mode !== 'relay', function () { chooseApiMode('official'); }),
          segBtn('中转站 / 自建', api.mode === 'relay', function () { chooseApiMode('relay'); })
        ),
        api.mode === 'relay' ? el('div', { class: 'stack' },
          el('div', { class: 'seg-row' },
            el('span', { class: 'field-label' }, '接口协议'),
            segBtn('Anthropic 兼容', api.protocol !== 'openai', function () { chooseApiProtocol('anthropic'); }),
            segBtn('OpenAI 兼容', api.protocol === 'openai', function () { chooseApiProtocol('openai'); })
          ),
          el('div', { class: 'field' },
            el('label', { for: 'connect-api-base' }, 'Base URL'),
            el('input', {
              class: 'input', id: 'connect-api-base', type: 'text', spellcheck: 'false',
              placeholder: api.protocol === 'openai' ? 'https://your-gateway.com/v1' : 'https://your-gateway.com/anthropic',
              value: draft.baseUrl,
              oninput: function (e) { rememberApiField('baseUrl', e.target.value); }
            }),
            el('div', { class: 'hint' }, api.protocol === 'openai'
              ? 'OpenAI 兼容：填到 /v1 为止，程序会请求「地址/chat/completions」与「地址/models」。'
              : 'Anthropic 兼容：填域名根或 /anthropic，程序会请求「地址/v1/messages」。')
          )
        ) : el('div', { class: 'hint', style: 'margin-bottom:4px' }, '官方接口固定为 api.deepseek.com（Anthropic 协议），无需填写地址。'),
        el('div', { class: 'field', style: 'margin-top:14px' },
          el('label', { for: 'connect-api-model' }, '模型'),
          el('div', { class: 'row' },
            el('input', {
              class: 'input', id: 'connect-api-model', type: 'text', spellcheck: 'false', style: 'flex:1 1 220px',
              value: draft.model,
              oninput: function (e) { rememberApiField('model', e.target.value); }
            }),
            el('button', {
              class: 'btn btn-sm', type: 'button',
              onclick: function (e) { fetchApiModels(e.currentTarget); }
            }, '拉取模型')
          ),
          el('div', { class: 'hint' }, '官方默认 deepseek-flash；中转站请填写其控制台里的模型 ID。')
        ),
        S.apiModels.length ? modelChips(draft.model) : null,
        el('div', { class: 'field', style: 'margin-top:14px' },
          el('label', { for: 'connect-api-key' }, info.aiConfigured ? '更换 API Key（可选）' : 'API Key'),
          el('input', {
            class: 'input', id: 'connect-api-key', type: 'password', autocomplete: 'off', spellcheck: 'false',
            placeholder: info.aiConfigured ? '已保存，留空则不修改' : '粘贴官方或中转站 Key',
            value: draft.apiKey
          }),
          el('div', { class: 'hint' }, 'Key 使用 Windows DPAPI 加密保存在程序目录；官方与中转站都支持，不再强制 sk- 前缀。')
        ),
        S.apiTest ? apiTestCard(S.apiTest) : null
      ),
      el('div', { class: 'card-foot' },
        el('span', { class: 'small faint' }, '接口：' + apiHostLabel(api)),
        el('div', { class: 'spacer' }),
        el('button', {
          class: 'btn', type: 'button',
          onclick: function (e) { testApi(e.currentTarget); }
        }, '测试连接'),
        el('button', {
          class: 'btn btn-primary', type: 'button',
          onclick: function (e) { saveAiKey(e.currentTarget); }
        }, '保存配置')
      )
    );
    host.appendChild(keyCard);

    
    var cxCard = el('div', { class: 'panel cx-panel' },
      el('div', { class: 'card-head' },
        el('span', { class: 'card-title' }, '学习通账号'),
        info.cxConfigured ? chip('已保存', 'chip-green') : chip('未设置', 'chip-orange'),
        info.loggedIn ? chip('已登录', 'chip-green') : chip('未登录', 'chip-gray')
      ),
      el('div', { class: 'card-body' },
        info.cxConfigured ? el('div', { class: 'secret-line' }, '✓ 账号密码已保存（DPAPI 加密，界面不回显）') : null,
        el('div', { class: 'form-grid' },
          el('div', { class: 'field' },
            el('label', { for: 'connect-cx-username' }, info.cxConfigured ? '更换账号（可选）' : '学习通账号 / 手机号'),
            el('input', {
              class: 'input', id: 'connect-cx-username', type: 'text', autocomplete: 'off', spellcheck: 'false',
              placeholder: info.cxConfigured ? '已保存，留空则不修改' : '请输入学习通账号或手机号',
              value: draft.username
            })
          ),
          el('div', { class: 'field' },
            el('label', { for: 'connect-cx-password' }, info.cxConfigured ? '更换密码（可选）' : '学习通密码'),
            el('input', {
              class: 'input', id: 'connect-cx-password', type: 'password', autocomplete: 'off', spellcheck: 'false',
              placeholder: info.cxConfigured ? '已保存，留空则不修改' : '请输入学习通密码',
              value: draft.password
            })
          )
        ),
        el('div', { class: 'divider' }),
        renderLoginRow(info)
      ),
      el('div', { class: 'card-foot' },
        el('span', { class: 'small faint' }, '账密仅用于本机自动登录学习通'),
        el('div', { class: 'spacer' }),
        el('button', {
          class: 'btn', type: 'button',
          onclick: function (e) { saveChaoxing(e.currentTarget); }
        }, '保存账号密码')
      )
    );
    host.appendChild(cxCard);

    
    if (S.human && (!S.human.scene || S.human.scene === 'login')) {
      host.appendChild(el('div', { class: 'span-2' },
        el('div', { class: 'callout callout-warn' },
          el('div', { class: 'callout-icon' }, '!'),
          el('div', { class: 'callout-body' },
            el('div', { style: 'font-weight:700' }, '登录需要人工验证'),
            el('div', {}, S.human.reason || '请在自动打开的浏览器窗口中完成滑块 / 短信验证，然后点击下方按钮继续。'),
            S.human.screenshotPath ? el('div', { class: 'small mono muted' }, '截图：' + S.human.screenshotPath) : null,
            el('div', { class: 'row', style: 'margin-top:8px' },
              el('button', {
                class: 'btn btn-primary btn-sm', type: 'button',
                onclick: function (e) { setBtnBusy(e.currentTarget, true); startLoginNow(true); }
              }, '我已完成验证，继续'),
              el('button', {
                class: 'btn btn-sm', type: 'button',
                onclick: function () { S.human = null; renderConnect(true); }
              }, '稍后再说')
            )
          )
        )
      ));
    }

    
    if (!envReady) {
      host.appendChild(el('div', { class: 'span-2' },
        el('div', { class: 'callout callout-warn' },
          el('div', { class: 'callout-icon' }, '!'),
          el('div', { class: 'callout-body' },
            el('div', {}, '运行环境未就绪：请先运行「环境准备.cmd」。'),
            el('div', { class: 'small muted' }, '该脚本会在程序目录内准备便携 Node.js 与 DeepSeek Harness，无需管理员权限、不写注册表。完成后点右上角「刷新状态」。')
          )
        )
      ));
    }
  }

  
  function savedApi() {
    var st = S.state || {};
    var src = (st.setup && st.setup.ai && st.setup.ai.api) || (st.config && st.config.api) || {};
    return {
      mode: src.mode === 'relay' ? 'relay' : 'official',
      protocol: src.protocol === 'openai' ? 'openai' : 'anthropic',
      baseUrl: src.baseUrl || '',
      model: src.model || 'deepseek-flash'
    };
  }

  function fieldValue(id, fallback) {
    var node = document.getElementById(id);
    return node && typeof node.value === 'string' ? node.value : fallback;
  }

  function connectDraft() {
    var saved = savedApi();
    var d = S.apiDraft || {};
    return {
      mode: d.mode || saved.mode,
      protocol: d.protocol || saved.protocol,
      baseUrl: fieldValue('connect-api-base', d.baseUrl != null ? d.baseUrl : saved.baseUrl),
      model: fieldValue('connect-api-model', d.model || saved.model),
      apiKey: valOf('connect-api-key'),
      username: valOf('connect-cx-username'),
      password: valOf('connect-cx-password')
    };
  }

  function rememberApiField(key, value) {
    var cur = connectDraft();
    var next = { mode: cur.mode, protocol: cur.protocol, baseUrl: cur.baseUrl, model: cur.model };
    next[key] = value;
    S.apiDraft = next;
  }

  function chooseApiMode(mode) {
    var cur = connectDraft();
    S.apiDraft = { mode: mode, protocol: cur.protocol, baseUrl: cur.baseUrl, model: cur.model };
    S.apiTest = null;
    renderConnect(true);
  }

  function chooseApiProtocol(protocol) {
    var cur = connectDraft();
    S.apiDraft = { mode: cur.mode, protocol: protocol, baseUrl: cur.baseUrl, model: cur.model };
    S.apiTest = null;
    renderConnect(true);
  }

  function chooseApiModel(model) {
    var cur = connectDraft();
    S.apiDraft = { mode: cur.mode, protocol: cur.protocol, baseUrl: cur.baseUrl, model: model };
    renderConnect(true);
    
    var provider = 'deepseek-official';
    try {
      if (S.state && S.state.config && S.state.config.model && S.state.config.model.provider) provider = S.state.config.model.provider;
    } catch (e) {  }
    api('/api/settings', { method: 'POST', body: { model: { provider: provider, model: model } }, timeout: 30000 })
      .then(function () { toast('已切换到模型：' + model, 'ok'); return refreshState({ silent: true }); })
      .catch(function (err) { toast('切换模型失败：' + errMsg(err), 'error'); });
  }

  function segBtn(label, active, onClick) {
    return el('button', {
      class: 'seg-btn', type: 'button',
      'aria-pressed': active ? 'true' : 'false',
      onclick: onClick
    }, label);
  }

  function modelChips(current) {
    var wrap = el('div', { class: 'row', style: 'margin-top:10px;gap:6px' });
    S.apiModels.slice(0, 60).forEach(function (m) {
      var btn = el('button', {
        class: 'chip' + (m === current ? ' chip-green' : ''),
        type: 'button', title: m,
        style: 'cursor:pointer',
        onclick: function () { chooseApiModel(m); }
      }, m);
      wrap.appendChild(btn);
    });
    return wrap;
  }

  function apiTestCard(t) {
    return el('div', { class: 'callout ' + (t.ok ? 'callout-ok' : 'callout-danger'), style: 'margin-top:14px' },
      el('div', { class: 'callout-icon' }, t.ok ? '✓' : '!'),
      el('div', { class: 'callout-body' },
        el('div', { style: 'font-weight:800' }, t.ok ? '连接成功 · ' + (t.latencyMs || 0) + ' ms' : '连接失败'),
        el('div', { class: 'small' }, t.ok
          ? ('模型：' + (t.model || '未知') + (t.reply ? ' ｜ 回复：' + t.reply : '') + (t.models && t.models.length ? ' ｜ 已发现 ' + t.models.length + ' 个模型' : ''))
          : String(t.error || '请检查地址、协议、Key 与模型名')),
        t.modelsError ? el('div', { class: 'small faint' }, '模型列表不可用：' + t.modelsError) : null
      )
    );
  }

  function apiHostLabel(api) {
    if (api.mode !== 'relay') return 'api.deepseek.com（官方）';
    var url = String(api.baseUrl || '').trim();
    if (!url) return '未填写中转站地址';
    try { return new URL(url).host; } catch { return url; }
  }

  function currentApiForm() {
    var cur = connectDraft();
    return {
      mode: cur.mode,
      protocol: cur.protocol,
      baseUrl: String(cur.baseUrl || '').trim(),
      model: String(cur.model || '').trim(),
      apiKey: cur.apiKey
    };
  }

  function apiFormError(form) {
    if (!form.model) return '请填写模型名称';
    if (form.mode === 'relay') {
      if (!/^https?:\/\//i.test(form.baseUrl)) return '中转站 Base URL 需以 http:// 或 https:// 开头';
      try { new URL(form.baseUrl); } catch { return '中转站 Base URL 格式不正确'; }
    }
    return '';
  }

  async function fetchApiModels(btn) {
    if (S.apiBusy) return;
    var form = currentApiForm();
    var bad = apiFormError(form);
    if (bad) { toast(bad, 'warn'); return; }
    S.apiBusy = true;
    setBtnBusy(btn, true);
    try {
      var res = await api('/api/setup/ai-models', {
        method: 'POST', timeout: 60000,
        body: { apiKey: form.apiKey, api: { mode: form.mode, protocol: form.protocol, baseUrl: form.baseUrl, model: form.model } }
      });
      if (res && res.ok) {
        S.apiModels = Array.isArray(res.models) ? res.models : [];
        toast(S.apiModels.length ? '已拉取 ' + S.apiModels.length + ' 个模型，点击下方标签可切换' : '接口未返回模型列表，请手动填写模型 ID', S.apiModels.length ? 'ok' : 'warn');
      } else {
        toast('拉取模型失败：' + ((res && res.error) || '未知错误'), 'error', 9000);
      }
    } catch (e) {
      toast('拉取模型失败：' + errMsg(e), 'error', 9000);
    } finally {
      S.apiBusy = false;
      setBtnBusy(btn, false);
      renderConnect(true);
    }
  }

  async function testApi(btn) {
    if (S.apiBusy) return;
    var form = currentApiForm();
    var bad = apiFormError(form);
    if (bad) { toast(bad, 'warn'); return; }
    if (!form.apiKey && !setupInfo().aiConfigured) { toast('请先填写 API Key', 'warn'); var k = $('#connect-api-key'); if (k) k.focus(); return; }
    S.apiBusy = true;
    setBtnBusy(btn, true);
    try {
      var res = await api('/api/setup/ai-test', {
        method: 'POST', timeout: 60000,
        body: { apiKey: form.apiKey, api: { mode: form.mode, protocol: form.protocol, baseUrl: form.baseUrl, model: form.model } }
      });
      S.apiTest = res || { ok: false, error: '空响应' };
      if (res && Array.isArray(res.models) && res.models.length) S.apiModels = res.models;
      if (res && res.ok) toast('连接成功（' + (res.latencyMs || 0) + ' ms）', 'ok');
      else toast('连接失败：' + ((res && res.error) || '未知错误'), 'error', 9000);
    } catch (e) {
      S.apiTest = { ok: false, error: errMsg(e) };
      toast('测试失败：' + errMsg(e), 'error', 9000);
    } finally {
      S.apiBusy = false;
      setBtnBusy(btn, false);
      renderConnect(true);
    }
  }

  function renderLoginRow(info) {
    if (info.loggedIn) {
      return el('div', { class: 'login-state' },
        el('span', { class: 'secret-line' }, '✓ 已登录学习通' + (info.uid ? '（uid: ' + info.uid + '）' : '')),
        el('div', { class: 'spacer' }),
        el('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: logout }, '退出登录')
      );
    }
    var btn = el('button', {
      class: 'btn btn-primary btn-lg', type: 'button',
      disabled: S.loginBusy || !info.cxConfigured || !info.installed,
      onclick: function (e) { startLoginNow(false, e.currentTarget); }
    }, S.loginBusy ? '登录中…' : '登录学习通');
    if (S.loginBusy) { btn.classList.add('loading'); btn.disabled = true; }
    return el('div', { class: 'login-state' },
      btn,
      el('span', { class: 'small muted' }, '点击后自动打开浏览器完成登录；遇到滑块 / 短信验证会在此提示。')
    );
  }

  async function saveAiKey(btn) {
    if (S.apiBusy) return;
    var form = currentApiForm();
    var configured = setupInfo().aiConfigured;
    var bad = apiFormError(form);
    if (bad) { toast(bad, 'warn'); return; }
    if (!form.apiKey && !configured) {
      toast('请填写 API Key', 'warn');
      var input = $('#connect-api-key');
      if (input) input.focus();
      return;
    }
    if (form.apiKey && form.apiKey.length < 8) { toast('API Key 看起来太短，请检查后重试', 'warn'); return; }
    S.apiBusy = true;
    setBtnBusy(btn, true);
    try {
      await api('/api/setup/ai-key', {
        method: 'POST', timeout: 60000,
        body: { apiKey: form.apiKey, api: { mode: form.mode, protocol: form.protocol, baseUrl: form.baseUrl, model: form.model } }
      });
      S.apiDraft = null;
      S.apiTest = null;
      S.apiModels = [];
      S.settingsLoaded = false;
      toast('AI 接口配置已保存', 'ok');
      addLog('ok', 'AI 接口已保存：' + (form.mode === 'relay' ? '中转站' : '官方 DeepSeek') + ' · ' + form.model);
      await refreshState({ silent: true });
      loadSettings();
    } catch (err) {
      toast('保存 AI 接口失败：' + errMsg(err), 'error');
    } finally {
      S.apiBusy = false;
      setBtnBusy(btn, false);
      renderConnect(true);
    }
  }

  async function saveChaoxing(btn) {
    var username = valOf('connect-cx-username').trim();
    var password = valOf('connect-cx-password');
    var configured = setupInfo().cxConfigured;
    if (!configured && (!username || !password)) {
      toast('请填写学习通账号和密码', 'warn');
      return;
    }
    if (password && password.length < 4) { toast('密码看起来太短，请检查后重试', 'warn'); return; }
    setBtnBusy(btn, true);
    try {
      await api('/api/setup/chaoxing', { method: 'POST', body: { username: username, password: password }, timeout: 60000 });
      toast('学习通账号密码已保存', 'ok');
      addLog('ok', '学习通账号密码已保存（界面不回显）');
      await refreshState({ silent: true });
    } catch (err) {
      toast('保存学习通账号失败：' + errMsg(err), 'error');
    } finally {
      setBtnBusy(btn, false);
      renderConnect();
    }
  }

  async function startLoginNow(keepHuman, btn) {
    if (S.loginBusy) return;
    if (!setupInfo().cxConfigured) { toast('请先保存学习通账号密码', 'warn'); return; }
    if (!setupInfo().installed) { toast('运行环境未就绪，请先运行「环境准备.cmd」', 'warn'); return; }
    if (btn) setBtnBusy(btn, true);
    S.loginBusy = true;
    if (!keepHuman) S.human = null;
    renderConnect();
    try {
      // 真实服务端登录可能等待人工滑块，最长可达服务端 loginTimeoutSec（默认 300s）
      await api('/api/login/start', { method: 'POST', timeout: 600000 });
    } catch (err) {
      S.loginBusy = false;
      toast('登录失败：' + errMsg(err), 'error', 9000);
      renderConnect();
      return;
    }
    addLog('step', '已发起学习通登录，等待结果…');
    var started = Date.now();
    async function tick() {
      await sleep(1500);
      if (!S.loginBusy) return;
      await refreshState({ silent: true });
      var info = setupInfo();
      if (info.loggedIn) {
        S.loginBusy = false;
        S.human = null;
        toast('学习通登录成功', 'ok');
        loadWorks(true);
        loadBoard(true);
        renderConnect();
        return;
      }
      if (S.human) { S.loginBusy = false; renderConnect(); return; }
      if (Date.now() - started > 600000) {
        S.loginBusy = false;
        toast('登录未完成：请检查浏览器窗口，完成验证后点「继续」或稍后重试。', 'warn', 9000);
        renderConnect();
        return;
      }
      setTimeout(tick, 0);
    }
    setTimeout(tick, 1500);
  }

  async function logout() {
    var ok = await confirmDialog({
      title: '退出学习通登录',
      body: el('p', {}, '退出后将清除本机保存的学习通登录 Cookie，下次需要重新登录；账号密码仍保留。'),
      okText: '退出登录',
      danger: true
    });
    if (!ok) return;
    try {
      await api('/api/logout', { method: 'POST', timeout: 60000 });
      toast('已退出登录', 'ok');
      addLog('warn', '已退出学习通登录');
      S.selected.clear();
      S.boardSel = [];
      S.boardCollapsed = [];
      S.worksLoaded = false;
      S.works = [];
      S.board = null;
      S.boardAt = 0;
      changeBoardCourse('', false);
      await refreshState({ silent: true });
      renderWorks();
      renderBoard();
      renderConnect();
    } catch (err) {
      toast('退出登录失败：' + errMsg(err), 'error');
    }
  }

  
  function normalizeWorks(res) {
    var list = Array.isArray(res) ? res : (res && Array.isArray(res.works) ? res.works : []);
    return list.map(function (w) {
      return {
        workId: String(w.workId || w.id || ''),
        courseId: String(w.courseId || ''),
        courseName: w.courseName || w.course || '未命名课程',
        name: w.name || w.title || '未命名作业',
        status: w.status || '未提交',
        left: w.left || w.remaining || '',
        kind: w.kind || 'unknown',
        url: w.url || ''
      };
    }).filter(function (w) { return !!w.workId; });
  }

  function normalizeCourses(res) {
    var list = Array.isArray(res) ? res : (res && Array.isArray(res.courses) ? res.courses : []);
    return list.map(function (c) {
      var pending = null;
      if (c.works && typeof c.works === 'object') pending = num(c.works.pending);
      else if (c.pending != null) pending = num(c.pending);
      return { courseId: String(c.courseId || c.id || ''), name: c.name || c.courseName || '未命名课程', pending: pending };
    });
  }

  async function loadWorks(force) {
    if (S.worksLoading) return;
    if (!isLoggedIn()) { S.worksLoaded = false; renderWorks(); return; }
    S.worksLoading = true;
    S.worksError = '';
    renderWorks();
    try {
      var results = await Promise.all([
        api('/api/courses', { timeout: 120000 }),
        api('/api/works', { timeout: 120000 })
      ]);
      S.courses = normalizeCourses(results[0]);
      S.works = normalizeWorks(results[1]);
      S.worksLoaded = true;
      S.worksAt = Date.now();
      var ids = new Set(S.works.map(function (w) { return w.workId; }));
      var next = new Set();
      S.selected.forEach(function (id) { if (ids.has(id)) next.add(id); });
      S.selected = next;
    } catch (err) {
      S.worksError = errMsg(err);
      S.worksErrorStatus = err.status || 0;
      if (S.worksLoaded) toast('刷新作业列表失败：' + errMsg(err), 'error');
    } finally {
      S.worksLoading = false;
      renderWorks();
    }
  }

  async function refreshWorks(btn) {
    if (S.worksLoading) return;
    if (!isLoggedIn()) { toast('请先登录学习通', 'warn'); return; }
    if (btn) setBtnBusy(btn, true);
    S.worksLoading = true;
    S.worksError = '';
    renderWorks();
    try {
      await api('/api/works/refresh', { method: 'POST', body: {}, timeout: 180000 });
      S.worksLoading = false;
      await loadWorks(true);
      toast('作业列表已刷新', 'ok');
      addLog('step', '已刷新课程与作业列表');
    } catch (err) {
      S.worksLoading = false;
      S.worksError = errMsg(err);
      S.worksErrorStatus = err.status || 0;
      toast('刷新失败：' + errMsg(err), 'error');
      renderWorks();
    }
  }

  
  var BOARD_KINDS = [
    { key: 'all', label: '全部' },
    { key: 'work', label: '作业' },
    { key: 'exam', label: '考试' },
    { key: 'task', label: '任务点' },
    { key: 'practice', label: 'AI 实践' }
  ];
  var BOARD_KIND_LABEL = { work: '作业', exam: '考试', task: '任务点', practice: 'AI 实践' };

  async function loadBoard(force) {
    if (S.boardLoading) return;
    if (!isLoggedIn()) {
      if (force) toast('请先登录学习通再看待办看板', 'warn');
      renderBoard();
      return;
    }
    S.boardLoading = true;
    S.boardError = '';
    S.boardErrorCode = '';
    renderBoard();
    try {
      var data = force
        ? await api('/api/board/refresh', { method: 'POST', body: {}, timeout: 180000 })
        : await api('/api/board', { timeout: 180000 });
      if (data && data.ok === false) throw new ApiError(data.error || '读取看板失败', 0, data);
      S.board = data;
      if (S.boardCourse && !boardCourses().some(function (c) { return c.id === S.boardCourse; })) {
        changeBoardCourse('', false);
      }
      S.boardAt = Date.now();
      // 只保留仍然存在的勾选，避免看板刷新后残留「幽灵选择」
      var alive = {};
      (data && Array.isArray(data.items) ? data.items : []).forEach(function (i) { alive[i.id] = true; });
      S.boardSel = boardSelList().filter(function (id) { return alive[id]; });
    } catch (err) {
      S.boardError = errMsg(err);
      S.boardErrorCode = (err.data && err.data.code) || (err.status === 401 ? 'NO_LOGIN' : '');
      if (S.board) toast('刷新看板失败：' + S.boardError, 'error');
    } finally {
      S.boardLoading = false;
      renderBoard();
      renderWorks();
      if (S.view === 'overview') renderOverview();
    }
  }

  function fmtDateTime(ts) {
    var d = ts ? new Date(ts) : new Date();
    if (isNaN(d.getTime())) return '';
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return (d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function boardCountdown(item) {
    var due = item && item.due ? Date.parse(item.due) : NaN;
    if (!isFinite(due)) {
      return { left: item && item.left ? String(item.left) : '无固定截止', dueText: '以学习通页面为准', cls: 'past', due: null };
    }
    var diff = due - Date.now();
    var dueText = '截止 ' + fmtDateTime(item.due);
    if (diff <= 0) return { left: '已截止', dueText: dueText, cls: 'past', due: item.due };
    var mins = Math.floor(diff / 60000);
    var hours = Math.floor(mins / 60);
    var days = Math.floor(hours / 24);
    var leftText = days > 0
      ? '还剩 ' + days + ' 天 ' + (hours % 24) + ' 小时'
      : hours > 0
        ? '还剩 ' + hours + ' 小时 ' + (mins % 60) + ' 分'
        : '还剩 ' + Math.max(1, mins) + ' 分钟';
    return { left: leftText, dueText: dueText, cls: days < 1 ? 'soon' : '', due: item.due };
  }

  function boardCourses() {
    var courses = new Map();
    if (!S.board) return [];
    (S.board.courses || []).concat(S.board.items || []).forEach(function (c) {
      if (!c.courseId || courses.has(String(c.courseId))) return;
      courses.set(String(c.courseId), { id: String(c.courseId), name: c.courseName || '未命名课程', finished: c.finished });
    });
    return Array.from(courses.values());
  }

  function changeBoardCourse(courseId, render) {
    S.boardCourse = courseId;
    S.boardFilter = 'all';
    S.boardSel = [];
    S.boardExpanded = false;
    S.boardCollapsed = [];
    S.selected.clear();
    if ($('#course-works')) $('#course-works').open = false;
    if (render !== false) {
      renderBoard();
      renderWorks();
      if (S.view === 'overview') renderOverview();
    }
  }

  function renderBoardCourse(host) {
    if (!host) return;
    var courses = isLoggedIn() ? boardCourses() : [];
    var options = JSON.stringify(courses);
    var select = $('select', host);
    if (!select || select.dataset.options !== options) {
      clearNode(host);
      select = el('select', { class: 'input', id: host.id + '-select', disabled: !courses.length });
      select.dataset.options = options;
      select.appendChild(el('option', { value: '' }, courses.length ? '请选择课程' : '暂无课程'));
      courses.forEach(function (c) {
        select.appendChild(el('option', { value: c.id }, c.name + (c.finished ? '（已结课）' : '')));
      });
      select.addEventListener('change', function () { changeBoardCourse(select.value); });
      host.appendChild(el('label', { class: 'course-picker', for: select.id }, '当前课程', select));
    }
    select.value = S.boardCourse;
  }

  function boardCourseItems() {
    var all = S.board && Array.isArray(S.board.items) ? S.board.items : [];
    return S.boardCourse ? all.filter(function (i) { return String(i.courseId) === S.boardCourse; }) : [];
  }

  function boardItems() {
    return boardCourseItems().filter(function (i) { return S.boardFilter === 'all' || i.kind === S.boardFilter; })
      .sort(function (a, b) { return Number(boardRunnable(b)) - Number(boardRunnable(a)); });
  }

  function boardSelList() {
    if (!Array.isArray(S.boardSel)) S.boardSel = [];
    return S.boardSel;
  }

  function boardToggleSel(id, on) {
    var list = boardSelList();
    var i = list.indexOf(id);
    if (on && i < 0) list.push(id);
    if (!on && i >= 0) list.splice(i, 1);
  }

  
  function boardExpiredIds() {
    var out = {};
    var jobs = (S.state && Array.isArray(S.state.jobs)) ? S.state.jobs : [];
    jobs.forEach(function (j) {
      if (j && j.result && j.result.skipped === 'expired') out[String(j.workId)] = true;
    });
    return out;
  }

  function boardExpired(item) {
    if (!item) return false;
    var due = item.due ? Date.parse(item.due) : NaN;
    if (isFinite(due) && due <= Date.now()) return true;
    if (/已截止|已结束|已批阅/.test(String(item.status || ''))) return true;
    if (item.workId && boardExpiredIds()[String(item.workId)]) return true;
    return false;
  }

  function boardExpired(item) {
    if (!item || !item.due) return false;
    var t = Date.parse(item.due);
    return isFinite(t) && t < Date.now();
  }

  function boardRunnable(item) {
    if (!item) return false;
    if (boardExpired(item)) return false;
    if (item.kind === 'work') return !(item.detail && item.detail.kind === 'attach');
    if (item.kind === 'task') return !!(item.detail && item.detail.workId);
    // 考试入场要验证码/签到，必须本人操作：不进入自动化，只给「考试说明」
    if (item.kind === 'exam') return false;
    return false;
  }

  function boardReason(item) {
    if (!item) return '不可选择';
    if (boardExpired(item)) return '已截止（学习通只给只读详情页），自动跳过';
    if (item.kind === 'practice') return 'AI 实践需在原平台上传作品或截图';
    if (item.kind === 'exam') return '考试要本人验证入场，不做自动化；点「考试说明」查看注意事项';
    if (item.kind === 'work') return '附件类作业请在原平台完成';
    if (item.kind === 'task') return '这个任务点没有可作答的测验入口，只能去页面里完成';
    return '这个项目暂不支持自动完成';
  }

  function renderBoard() {
    var summaryHost = $('#board-summary');
    var filterHost = $('#board-filters');
    var listHost = $('#board-list');
    if (!summaryHost && !filterHost && !listHost) return;

    var board = S.board;
    var logged = isLoggedIn();
    var courseItems = boardCourseItems();
    renderBoardCourse($('#board-course'));

    if (summaryHost) {
      clearNode(summaryHost);
      if (logged && board && S.boardCourse) {
        var s = {};
        courseItems.forEach(function (i) { s[i.kind] = (s[i.kind] || 0) + 1; });
        var cell = function (n, label) {
          return el('div', { class: 'board-stat' }, el('b', {}, String(n == null ? 0 : n)), el('span', {}, label));
        };
        summaryHost.appendChild(el('div', { class: 'board-summary' },
          cell(s.work, '未交作业'),
          cell(s.exam, '待做考试'),
          cell(s.task, '待完成任务点'),
          cell(s.practice, 'AI 实践')
        ));
      } else if (S.boardLoading) {
        summaryHost.appendChild(el('div', { class: 'board-empty' }, '正在汇总待办…首次大约需要 7 秒。'));
      }
    }

    if (filterHost) {
      clearNode(filterHost);
      if (logged && board && S.boardCourse) {
        var row = el('div', { class: 'board-filters', role: 'toolbar', 'aria-label': '按类型筛选' });
        BOARD_KINDS.forEach(function (k) {
          var count = k.key === 'all'
            ? courseItems.length
            : courseItems.filter(function (i) { return i.kind === k.key; }).length;
          row.appendChild(el('button', {
            class: 'board-filter',
            type: 'button',
            'aria-pressed': S.boardFilter === k.key ? 'true' : 'false',
            onclick: function () { S.boardFilter = k.key; S.boardExpanded = false; S.boardSel = []; renderBoard(); var active = $('.board-filter[aria-pressed="true"]', filterHost); if (active) active.focus(); }
          }, k.label + ' ' + count));
        });
        filterHost.appendChild(row);
      }
    }

    if (!listHost) return;
    clearNode(listHost);

    if (!logged) {
      listHost.appendChild(el('div', { class: 'board-empty' }, '登录学习通后，这里会汇总作业 / 考试 / 任务点 / AI 实践。'));
      return;
    }
    if (S.boardError && !board) {
      listHost.appendChild(el('div', { class: 'callout callout-danger' },
        el('div', { class: 'callout-icon' }, '!'),
        el('div', { class: 'callout-body' },
          el('strong', {}, S.boardErrorCode === 'NO_LOGIN' ? '登录状态已失效' : '看板读取失败'),
          el('p', {}, S.boardError),
          el('button', { class: 'btn btn-sm', type: 'button', onclick: function () { loadBoard(true); } }, '重试')
        )
      ));
      return;
    }
    if (!board) {
      listHost.appendChild(el('div', { class: 'board-empty' }, S.boardLoading ? '正在读取…' : '点击右上角「刷新看板」开始汇总。'));
      return;
    }

    if (!S.boardCourse) {
      listHost.appendChild(el('div', { class: 'board-empty' }, boardCourses().length ? '请先选择要显示的课程。' : '没有获取到课程，请刷新待办。'));
      return;
    }
    var items = boardItems();
    if (!items.length) {
      listHost.appendChild(el('div', { class: 'board-empty' }, '这门课在当前分类没有待办。'));
      return;
    }

    listHost.appendChild(el('div', { class: 'board-head' },
      el('span', {}),
      el('span', {}, '类型'),
      el('span', {}, '事项 / 课程'),
      el('span', { class: 'h-right' }, '剩余 / 截止')
    ));

    var LIMIT = 10;
    var shown = S.boardExpanded ? items : items.slice(0, LIMIT);

    var selList = boardSelList();
    var selSet = {};
    selList.forEach(function (id) { selSet[id] = true; });
    var runnable = items.filter(boardRunnable);
    var visibleRunnable = shown.filter(boardRunnable);
    var kindCount = { work: 0, exam: 0, task: 0 };
    var selInView = 0;
    runnable.forEach(function (i) {
      if (!selSet[i.id]) return;
      if (kindCount[i.kind] != null) kindCount[i.kind] += 1;
      if (shown.indexOf(i) >= 0) selInView += 1;
    });

    var selectAll = function () {
      visibleRunnable.forEach(function (i) { if (!selSet[i.id]) boardToggleSel(i.id, true); });
      renderBoard();
    };
    var invert = function () {
      visibleRunnable.forEach(function (i) { boardToggleSel(i.id, !selSet[i.id]); });
      renderBoard();
    };
    var clearAll = function () { S.boardSel = []; renderBoard(); };

    var bar = el('div', { class: 'board-bar' },
      el('div', { class: 'board-bar-main' },
        el('span', { class: 'board-sel-count' }, '已选 ', el('b', {}, String(selList.length)), ' 项'),
        selList.length
          ? el('span', { class: 'board-sel-break' }, '作业 ' + kindCount.work + ' · 章节测验 ' + kindCount.task)
          : el('span', { class: 'board-bar-hint' }, '先勾选要自动做的项目'),
        selList.length && !selInView ? el('span', { class: 'board-bar-hint' }, '勾选项不在当前筛选里') : null
      ),
      el('div', { class: 'board-bar-actions' },
        el('button', { class: 'btn btn-sm', type: 'button', onclick: selectAll, disabled: !visibleRunnable.length }, '全选本页'),
        el('button', { class: 'btn btn-sm', type: 'button', onclick: invert, disabled: !visibleRunnable.length }, '反选'),
        el('button', { class: 'btn btn-sm', type: 'button', onclick: clearAll, disabled: !selList.length }, '清空'),
        el('button', { class: 'btn btn-sm', type: 'button', disabled: !runnable.length, onclick: function () { boardAutoStart(runnable.map(function (i) { return i.id; })); } }, '一键处理当前分类'),
        el('button', {
          class: 'btn btn-primary btn-sm',
          type: 'button',
          disabled: !selList.length,
          onclick: function () {
            if (!boardSelList().length) { toast('先在下面勾选要做的项目', 'warn'); return; }
            boardAutoStart(boardSelList().slice());
          }
        }, '自动完成所选')
      )
    );
    bar.querySelectorAll('button[disabled]').forEach(function (b) { b.disabled = true; });
    listHost.appendChild(bar);

    
    var order = [];
    var gmap = {};
    shown.forEach(function (item) {
      var key = item.courseName || '未命名课程';
      if (!gmap[key]) { gmap[key] = { name: key, items: [] }; order.push(key); }
      gmap[key].items.push(item);
    });

    order.forEach(function (key) {
      var group = gmap[key];
      var gRunnable = group.items.filter(boardRunnable);
      var gSel = gRunnable.filter(function (i) { return selSet[i.id]; }).length;
      var collapsed = S.boardCollapsed.indexOf(key) >= 0;

      var headCheck = el('input', { type: 'checkbox', class: 'board-check', 'aria-label': '全选课程 ' + key });
      headCheck.checked = gRunnable.length > 0 && gSel === gRunnable.length;
      headCheck.indeterminate = gSel > 0 && gSel < gRunnable.length;
      headCheck.disabled = !gRunnable.length;
      headCheck.addEventListener('change', function () {
        gRunnable.forEach(function (i) { boardToggleSel(i.id, headCheck.checked); });
        renderBoard();
      });

      var toggle = el('button', {
        class: 'board-group-toggle',
        type: 'button',
        'aria-expanded': collapsed ? 'false' : 'true',
        title: collapsed ? '展开这门课' : '收起这门课',
        onclick: function () {
          var k = S.boardCollapsed.indexOf(key);
          if (k >= 0) S.boardCollapsed.splice(k, 1); else S.boardCollapsed.push(key);
          renderBoard();
        }
      }, collapsed ? '▸' : '▾');

      listHost.appendChild(el('div', { class: 'board-group' },
        headCheck,
        toggle,
        el('span', { class: 'board-group-name', title: key }, key),
        el('span', { class: 'board-group-meta' }, gRunnable.length + ' 项可尝试一键' + (group.items.length > gRunnable.length ? ' · ' + (group.items.length - gRunnable.length) + ' 项单独处理' : ''))
      ));
      if (collapsed) return;

      group.items.forEach(function (item) {
        var when = boardCountdown(item);
        var can = boardRunnable(item);
        var check = el('input', { type: 'checkbox', class: 'board-check', 'aria-label': '选择 ' + (item.title || '') });
        check.checked = !!selSet[item.id];
        check.disabled = !can;
        if (!can) check.title = boardReason(item);
        check.addEventListener('change', function () {
          boardToggleSel(item.id, check.checked);
          renderBoard();
        });
        var btn = el('button', {
          class: 'board-row',
          type: 'button',
          'data-kind': item.kind,
          onclick: function () { openBoardDetail(item); }
        },
          el('span', { class: 'board-kind kind-' + item.kind }, BOARD_KIND_LABEL[item.kind] || item.kind),
          el('span', { class: 'board-main' },
            el('span', { class: 'board-title', title: item.title }, item.title || '(未命名)'),
            el('span', { class: 'board-meta' },
              el('span', {}, item.courseName || ''),
              item.status ? chip(item.status, 'chip-gray') : null,
              item.detail && item.detail.total ? el('span', {}, '任务点 ' + (item.detail.done || 0) + '/' + item.detail.total) : null,
              boardExpired(item) ? el('span', { class: 'board-na', title: boardReason(item) }, '已截止') : null,
              !can && !boardExpired(item) ? el('span', { class: 'board-na', title: boardReason(item) }, '回原平台') : null
            )
          ),
          el('span', { class: 'board-right' },
            el('span', { class: 'board-left ' + when.cls }, when.left),
            el('span', { class: 'board-due' }, when.dueText)
          )
        );
        listHost.appendChild(el('div', { class: 'board-item' + (selSet[item.id] ? ' is-sel' : '') + (can ? '' : ' is-off') }, check, btn));
      });
    });

    if (items.length > LIMIT) {
      var more = items.length - LIMIT;
      listHost.appendChild(el('button', {
        class: 'board-more',
        type: 'button',
        onclick: function () { S.boardExpanded = !S.boardExpanded; renderBoard(); }
      }, S.boardExpanded ? '收起，只看前 10 项' : '展开剩余 ' + more + ' 项'));
    }
  }

  // 考试不做自动化：入场要验证码/签到，必须本人操作。这里只把注意事项和自助诊断方式讲清楚。
  function openExamHelp(item, openBtn) {
    if (!item) return;
    var body = el('div', { class: 'confirm-body' },
      el('p', {}, '考试不进入自动完成：进入考场需要验证码/签到，必须你本人完成，工具不代做。'),
      el('p', {}, '请直接在受控浏览器里进入考试、正常作答。'),
      el('p', { class: 'callout callout-warn' },
        '如果页面怎么也进不去（一直停在须知页、点「进入考试」没反应、弹验证码卡住），按 ',
        el('b', {}, 'F12'), ' 打开控制台（Console），输入 ',
        el('code', {}, 'document.body.innerText'), ' 回车，把输出发我，就能判断卡在哪一步。'));
    var acts = [];
    if (item.url && openBtn) acts.push(el('button', { class: 'btn btn-ghost', type: 'button', onclick: function () { openBtn.click(); } }, '在学习通打开'));
    acts.push(el('button', { class: 'btn btn-primary', type: 'button', onclick: function () { m.close(); } }, '知道了'));
    var m = openModal({ title: '考试：' + item.title, body: body, className: 'confirm-modal', footer: acts });
    return m;
  }

  async function boardAutoStart(ids, exam) {
    var chosen = boardItems().filter(function (i) { return ids.indexOf(i.id) >= 0 && (exam ? i.kind === 'exam' : boardRunnable(i)); });
    ids = chosen.map(function (i) { return i.id; });
    if (!chosen.length) { toast('还没有勾选可自动完成的项目', 'warn'); return; }
    var counts = { work: 0, exam: 0, task: 0 };
    chosen.forEach(function (i) { if (counts[i.kind] != null) counts[i.kind] += 1; });
    var list = el('div', { class: 'confirm-list' });
    chosen.slice(0, 12).forEach(function (i) {
      list.appendChild(el('div', { class: 'confirm-line' },
        el('span', { class: 'board-kind kind-' + i.kind }, BOARD_KIND_LABEL[i.kind] || i.kind),
        el('span', {}, (i.courseName ? i.courseName + ' · ' : '') + (i.title || '(未命名)'))
      ));
    });
    if (chosen.length > 12) list.appendChild(el('p', { class: 'hint' }, '… 另外 ' + (chosen.length - 12) + ' 项'));

    var body = el('div', {},
      el('p', {}, '按顺序自动完成 ' + chosen.length + ' 项（作业 ' + counts.work + ' · 考试 ' + counts.exam + ' · 任务点 ' + counts.task + '）。' +
        (counts.exam ? '考试填完会直接交卷；作业与章节测验做完先暂存，等你在运行区确认。' : '每项做完先暂存，等你在运行区确认。')),
      list,
      counts.exam ? el('p', { class: 'callout callout-warn' }, '包含 ' + counts.exam + ' 场考试：进入即开始计时。全部客观题填完后会自动交卷（按设置里的「自动提交」）；若有主观题或填不上的题，会停下来等你手动交卷。要是页面怎么也进不去，按 F12 打开控制台（Console），输入 document.body.innerText 回车，把输出发我就能定位。') : null,
      counts.task ? el('p', { class: 'hint' }, '章节测验会做「暂存」，不会自动交卷。') : null
    );
    var ok = await confirmDialog({ title: '自动完成所选', body: body, okText: '开始（' + chosen.length + '）' });
    if (!ok) return;
    try {
      var r = await api('/api/board/auto', { method: 'POST', body: { ids: ids }, timeout: 180000 });
      var started = (r && r.started) || [];
      var skipped = (r && r.unsupported) || [];
      if (started.length) {
        toast('已排队 ' + started.length + ' 项' + (skipped.length ? '，跳过 ' + skipped.length + ' 项' : '') + '，第一项马上开始', 'ok');
      } else {
        toast('没有可以自动完成的项目' + (skipped.length ? '：' + skipped[0].reason : ''), 'warn');
      }
      if (skipped.length) {
        toast('跳过：' + skipped.slice(0, 3).map(function (x) { return x.title + '（' + x.reason + '）'; }).join('；'), 'warn');
      }
      S.boardSel = [];
      scrollToSection('sec-run');
      await refreshState();
      renderRun();
      renderBoard();
    } catch (err) {
      toast('批量自动完成没有开始：' + errMsg(err), 'error');
    }
  }

  async function openWorkHandoff(workId, title, openOriginal) {
    var endpoint = '/api/works/' + encodeURIComponent(workId) + '/handoff';
    var closed = false;
    var active = false;
    var finished = false;
    var preview;
    var brief = el('section', { class: 'handoff-brief', 'aria-label': '作业要求' }, el('h3', {}, '作业要求'), el('p', {}, '正在读取学习通原文…'));
    var input = el('input', { type: 'file', accept: '.doc,.docx,.pdf,.txt,.pptx,.xlsx,.png,.jpg,.jpeg,.zip', disabled: true });
    var agree = el('input', { type: 'checkbox', disabled: true });
    var meta = el('p', { class: 'handoff-meta' }, '本工具一次提交一个文件，最多 10 MB。请以教师要求为准。');
    var status = el('p', { class: 'handoff-status', role: 'status' });
    var submit = el('button', { type: 'button', class: 'btn btn-primary', disabled: true }, '确认上传并提交');
    var filePanel = el('section', { class: 'handoff-file' }, el('h3', {}, '提交自己的文件'),
      el('label', { class: 'field' }, '选择要交的文件', input), meta,
      el('label', { class: 'handoff-confirm' }, agree, '我已核对作业要求和文件，确认正式提交到学习通。'), status);
    openModal({ title: title || '作业交件', className: 'modal-handoff', canClose: function () { return !active; },
      body: el('div', { class: 'handoff-grid' }, brief, filePanel), footer: el('div', { class: 'row' }, openOriginal, submit),
      onClose: function () { closed = true; } });

    function ready() {
      var file = input.files[0];
      return !!(preview && preview.canSubmit && !active && !finished && file && file.size > 0 && file.size <= 10 * 1024 * 1024 && agree.checked);
    }
    input.addEventListener('change', function () {
      var file = input.files[0];
      agree.checked = false;
      if (file) {
        meta.textContent = file.name + ' · ' + Math.max(1, Math.round(file.size / 1024)) + ' KB';
        status.textContent = !file.size || file.size > 10 * 1024 * 1024 ? '文件为空或超过 10 MB，请重新选择。' : '';
      } else {
        meta.textContent = '尚未选择文件。';
        status.textContent = '';
      }
      submit.disabled = !ready();
    });
    agree.addEventListener('change', function () { submit.disabled = !ready(); });
    submit.addEventListener('click', async function () {
      if (!ready()) return;
      var file = input.files[0];
      active = input.disabled = agree.disabled = submit.disabled = true;
      if (openOriginal) openOriginal.disabled = true;
      status.textContent = '正在提交，请等待学习通回执，不要关闭窗口。';
      try {
        var result = await api(endpoint, { method: 'POST', file: file, fingerprint: preview.fingerprint, timeout: 240000 });
        if (!result || !result.submitted) throw new ApiError('没有收到明确的提交回执', 0);
        finished = true;
        status.textContent = '学习通已确认收到：' + (result.fileName || file.name);
        submit.textContent = '已提交';
        loadBoard(true);
        loadWorks(true);
      } catch (err) {
        finished = true;
        status.textContent = !err.status ? '未收到明确回执，请先到学习通原页核对，不要重复提交。' : errMsg(err);
      } finally {
        active = false;
        if (openOriginal) openOriginal.disabled = false;
      }
    });
    try {
      preview = await api(endpoint, { timeout: 120000 });
      if (closed) return;
      clearNode(brief);
      brief.appendChild(el('h3', {}, '作业要求'));
      (preview.requirements || []).forEach(function (text) { brief.appendChild(el('p', {}, text)); });
      if (!preview.requirements || !preview.requirements.length) brief.appendChild(el('p', {}, '未能提取作业要求，请在学习通原页核对。'));
      if (preview.attachments && preview.attachments.length) brief.appendChild(el('h4', {}, '原页附带资料'));
      if (preview.attachments && preview.attachments.length) brief.appendChild(el('ul', {}, preview.attachments.map(function (name) { return el('li', {}, name); })));
      input.disabled = agree.disabled = !preview.canSubmit;
      if (!preview.canSubmit) status.textContent = preview.reason || '这项作业需在学习通原页提交。';
    } catch (err) {
      if (!closed) {
        clearNode(brief);
        brief.appendChild(el('h3', {}, '作业要求'));
        brief.appendChild(el('p', {}, '读取失败：' + errMsg(err)));
        status.textContent = '请回原页查看要求和提交。';
      }
    }
  }

  function openBoardDetail(item) {
    if (!item) return;
    var when = boardCountdown(item);
    var rows = [
      ['类型', BOARD_KIND_LABEL[item.kind] || item.kind],
      ['课程', item.courseName || ''],
      ['状态', item.status || ''],
      ['倒计时', when.left],
      ['截止时间', when.due ? fmtDateTime(when.due) : '以学习通页面为准']
    ];
    if (item.detail) {
      if (item.detail.total) rows.push(['任务点进度', (item.detail.done || 0) + ' / ' + item.detail.total]);
      if (item.detail.chapters) rows.push(['待完成章节', String(item.detail.chapters) + ' 个']);
      if (item.detail.startAt) rows.push(['开始时间', fmtTime(item.detail.startAt)]);
      if (item.detail.workId) rows.push(['作业 ID', String(item.detail.workId)]);
      if (item.detail.examId) rows.push(['考试 ID', String(item.detail.examId)]);
      var meta = item.detail.meta;
      if (meta) {
        if (meta.durationMin) rows.push(['考试时长', meta.durationMin + ' 分钟']);
        if (meta.startText && meta.endText) rows.push(['考试时间', meta.startText + ' 至 ' + meta.endText]);
        if (meta.place) rows.push(['考试地点', meta.place]);
        if (meta.needSign) rows.push(['进入方式', '阅读须知 + 签名后进入（会自动计时）']);
      }
    }
    var kv = el('div', { class: 'kv-list' });
    rows.forEach(function (r) {
      kv.appendChild(el('div', { class: 'kv' }, el('span', {}, r[0]), el('strong', {}, r[1] || '—')));
    });

    var url = String(item.url || '');
    var link = url
      ? el('p', { class: 'hint' },
          '原页面：',
          el('a', { href: url, target: '_blank', rel: 'noreferrer' }, url.replace(/^https:\/\//, '').slice(0, 90) + (url.length > 100 ? '…' : ''))
        )
      : null;

    var copyBtn = url ? el('button', {
      class: 'btn btn-sm',
      type: 'button',
      onclick: async function () {
        try {
          await navigator.clipboard.writeText(url);
          toast('链接已复制，可粘贴到浏览器打开', 'ok');
        } catch {
          toast('复制失败，请手动选中链接复制', 'warn');
        }
      }
    }, '复制链接') : null;

    var openBtn = el('button', {
      class: 'btn btn-primary btn-sm',
      type: 'button',
      onclick: async function () {
        setBtnBusy(openBtn, true);
        try {
          var r = await api('/api/open-url', { method: 'POST', body: { url: url }, timeout: 90000 });
          if (r && r.ok === false) {
            openOpenFailed(item, r);
          } else {
            toast('已在受控浏览器中打开，可查看详情', 'ok');
          }
        } catch (err) {
          toast('打开失败：' + errMsg(err), 'error');
        } finally {
          setBtnBusy(openBtn, false);
        }
      }
    }, '在浏览器中打开');

    var dlg = null;
    var handoffBtn = item.kind === 'work' && item.workId ? el('button', {
      class: 'btn btn-primary btn-sm', type: 'button', onclick: function () { dlg.close(); openWorkHandoff(item.workId, item.title, openBtn); }
    }, '查看要求 / 提交文件') : null;
    var autoBtn = item.kind === 'exam' ? el('button', {
      class: 'btn btn-primary btn-sm', type: 'button', onclick: function () { dlg.close(); openExamHelp(item, openBtn); }
    }, '考试说明') : boardRunnable(item)
      ? el('button', {
        class: 'btn btn-primary btn-sm',
        type: 'button',
        onclick: async function () {
          setBtnBusy(autoBtn, true);
          try {
            await api('/api/board/complete', { method: 'POST', body: { id: item.id }, timeout: 120000 });
            if (dlg) dlg.close();
            toast('开始自动完成：做完会停在「待提交」，等你看完再点提交', 'ok');
            scrollToSection('sec-run');
            await refreshState();
            renderRun();
          } catch (err) {
            toast('自动完成没有开始：' + errMsg(err), 'error');
          } finally {
            setBtnBusy(autoBtn, false);
          }
        }
      }, '自动完成（做完等确认）')
      : null;

    dlg = openModal({
      title: item.title || '待办详情',
      body: el('div', { class: 'detail-section' },
        el('p', { class: 'hint' }, detailHint(item)),
        link,
        kv
      ),
      footer: el('div', { class: 'row' }, handoffBtn, autoBtn, copyBtn, openBtn)
    });
  }

  function detailHint(item) {
    if (item.kind === 'task' && item.detail && item.detail.workId) {
      return '章节测验可以点「自动完成」：AI 做完会暂存并停在「待提交」，你核对后再点提交。';
    }
    if (item.kind === 'practice') {
      return 'AI 实践要在页面里上传作品截图或文件、由系统按教师标准评估，所以这里只做提醒和跳转；打开后按页面提示自己提交。';
    }
    if (item.kind === 'exam') {
      return '考试要本人验证入场，不做自动化；点「考试说明」查看注意事项。';
    }
    if (item.kind === 'work') {
      return boardRunnable(item) ? '会尝试现有的一键作答。打开后识别到不支持的题型时，请回原平台完成。' : boardReason(item);
    }
    return '只读汇总；点「在浏览器中打开」会用已登录的 Edge 打开真实页面。';
  }

  function openOpenFailed(item, res) {
    var url = (res && res.url) || (item && item.url) || '';
    var body = el('div', { class: 'detail-section' },
      el('p', {}, res && res.error ? res.error : '浏览器没有打开。'),
      el('p', { class: 'hint' }, '可以复制链接，粘贴到已登录学习通的 Edge 里打开；或检查是否安装了 Edge。'),
      el('p', { class: 'hint' }, el('a', { href: url, target: '_blank', rel: 'noreferrer' }, '点这里用默认浏览器打开（可能需要重新登录）'))
    );
    var copyBtn = el('button', {
      class: 'btn btn-primary btn-sm',
      type: 'button',
      onclick: async function () {
        try {
          await navigator.clipboard.writeText(url);
          toast('链接已复制', 'ok');
        } catch {
          toast('复制失败，请手动复制链接', 'warn');
        }
      }
    }, '复制链接');
    openModal({ title: '打开页面失败', body: body, footer: copyBtn });
  }

  function renderWorks() {
    var toolbarHost = $('#works-toolbar');
    var groupsHost = $('#works-groups');
    if (!toolbarHost || !groupsHost) return;
    clearNode(toolbarHost);
    clearNode(groupsHost);

    var visible = Boolean(isLoggedIn() && S.boardCourse);
    $('#course-works').hidden = !visible;
    if (!visible) return;
    var works = currentCourseWorks();

    if (S.worksLoading && !S.worksLoaded) {
      groupsHost.appendChild(el('div', { class: 'panel empty' },
        el('div', { class: 'empty-title' }, '正在获取课程与作业…'),
        el('div', {}, '首次加载需要几秒钟，请稍候。')
      ));
    }

    if (S.worksError && !S.worksLoading) {
      groupsHost.appendChild(el('div', { class: 'callout callout-danger', style: 'margin-bottom:14px' },
        el('div', { class: 'callout-icon' }, '!'),
        el('div', { class: 'callout-body' },
          el('div', { style: 'font-weight:700' }, '获取作业列表失败'),
          el('div', {}, S.worksError),
          el('div', { class: 'small muted' }, S.worksErrorStatus === 401 ? '登录可能已过期，请重新登录。' : '请检查网络与学习通登录状态后重试。'),
          el('div', { class: 'row', style: 'margin-top:8px' },
            el('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: function () { loadWorks(true); } }, '重试'),
            el('button', { class: 'btn btn-sm', type: 'button', onclick: function () { scrollToSection('sec-connect'); } }, '检查登录状态')
          )
        )
      ));
    }

    if (!works.length) {
      if (!S.worksLoading && S.worksLoaded) {
        groupsHost.appendChild(el('div', { class: 'panel empty' },
          el('div', { class: 'empty-title' }, '暂无未完成作业'),
          el('div', {}, '当前没有需要处理的作业。可以点「刷新列表」重新获取。'),
          el('div', { class: 'row', style: 'justify-content:center;margin-top:14px' },
            el('button', { class: 'btn', type: 'button', onclick: function (e) { refreshWorks(e.currentTarget); } }, '刷新列表')
          )
        ));
      }
      if (S.worksLoaded) {
        
        toolbarHost.appendChild(buildWorksToolbar(works));
      }
      return;
    }

    toolbarHost.appendChild(buildWorksToolbar(works));

    var groups = new Map();
    works.forEach(function (w) {
      var key = w.courseId || w.courseName;
      if (!groups.has(key)) groups.set(key, { name: w.courseName, courseId: w.courseId, works: [] });
      groups.get(key).works.push(w);
    });

    groups.forEach(function (g) {
      var course = S.courses.find(function (c) { return c.courseId === g.courseId; });
      var pending = course && course.pending != null ? course.pending : g.works.length;
      var groupIds = g.works.filter(function (w) { return w.kind !== 'attach'; }).map(function (w) { return w.workId; });
      var groupSelected = groupIds.filter(function (id) { return S.selected.has(id); }).length;
      var headCheck = el('input', { type: 'checkbox', disabled: !groupIds.length, checked: groupSelected === groupIds.length && groupIds.length > 0, 'aria-label': '选中本课程全部作业' });
      if (groupSelected > 0 && groupSelected < groupIds.length) headCheck.indeterminate = true;
      headCheck.addEventListener('change', function () {
        if (headCheck.checked) groupIds.forEach(function (id) { S.selected.add(id); });
        else groupIds.forEach(function (id) { S.selected.delete(id); });
        renderWorks();
      });

      var list = el('div', { class: 'work-list' });
      g.works.forEach(function (w) {
        var checked = S.selected.has(w.workId);
        var cb = el('input', { type: 'checkbox', checked: checked, disabled: w.kind === 'attach', 'aria-label': '选择作业 ' + w.name });
        cb.addEventListener('change', function (e) {
          if (e.target.checked) S.selected.add(w.workId);
          else S.selected.delete(w.workId);
          renderWorks();
        });
        list.appendChild(el('label', { class: 'work-row' + (checked ? ' selected' : '') },
          cb,
          el('div', { class: 'work-main' },
            el('div', { class: 'work-name' }, w.name),
            el('div', { class: 'work-meta' },
              kindChip(w.kind),
              chip(w.status, 'chip-gray'),
              w.left ? el('span', { class: leftClass(w.left) }, '⏰ ' + w.left) : null
            )
          )
        ));
      });

      groupsHost.appendChild(el('div', { class: 'panel course-group' },
        el('div', { class: 'course-head' },
          headCheck,
          el('div', { class: 'course-name' }, g.name),
          el('span', { class: 'course-meta' }, g.works.length + ' 项未完成' + (pending != null && pending !== g.works.length ? '（课程统计 ' + pending + '）' : '')),
          el('div', { class: 'spacer' }),
          groupSelected ? chip('已选 ' + groupSelected + ' 项', 'chip-blue') : null
        ),
        list
      ));
    });
  }

  function buildWorksToolbar(works) {
    var selectable = works.filter(function (w) { return w.kind !== 'attach'; });
    var selectedCount = S.selected.size;
    var allChecked = selectable.length > 0 && selectedCount === selectable.length;
    var someChecked = selectedCount > 0 && !allChecked;
    var selectAll = el('input', { type: 'checkbox', checked: allChecked, disabled: !selectable.length, 'aria-label': '全选作业' });
    if (someChecked) selectAll.indeterminate = true;
    selectAll.addEventListener('change', function () {
      if (selectAll.checked) selectable.forEach(function (w) { S.selected.add(w.workId); });
      else S.selected.clear();
      renderWorks();
    });

    var startBtn = el('button', {
      class: 'btn btn-primary', type: 'button',
      disabled: selectedCount === 0 || !isLoggedIn(),
      onclick: function () { startRunFromWorks(startBtn); }
    }, '开始运行' + (selectedCount ? '（' + selectedCount + ' 项）' : ''));

    return el('div', { class: 'panel works-toolbar' },
      el('label', { class: 'row', style: 'gap:8px;cursor:pointer' }, selectAll, el('span', { class: 'small' }, '全选')),
      el('button', {
        class: 'btn btn-sm', type: 'button',
        onclick: function () {
          var next = new Set();
          selectable.forEach(function (w) { if (!S.selected.has(w.workId)) next.add(w.workId); });
          S.selected = next;
          renderWorks();
        }
      }, '反选'),
      el('span', { class: 'toolbar-count' }, '未完成作业共 ', el('b', {}, String(works.length)), ' 项，已选 ', el('b', {}, String(selectedCount)), ' 项'),
      el('div', { class: 'spacer' }),
      S.worksAt ? el('span', { class: 'small faint' }, '更新于 ' + fmtTime(S.worksAt)) : null,
      el('button', {
        class: 'btn btn-sm', type: 'button', disabled: S.worksLoading,
        onclick: function (e) { refreshWorks(e.currentTarget); }
      }, S.worksLoading ? '刷新中…' : '刷新列表'),
      el('button', {
        class: 'btn btn-sm', type: 'button', disabled: selectedCount === 0,
        onclick: function () { S.selected.clear(); renderWorks(); }
      }, '清空选择'),
      startBtn
    );
  }

  function currentCourseWorks() {
    return S.boardCourse ? S.works.filter(function (w) { return w.courseId === S.boardCourse; }) : [];
  }

  async function startRunFromWorks(btn) {
    var ids = currentCourseWorks().filter(function (w) { return w.kind !== 'attach' && S.selected.has(w.workId); }).map(function (w) { return w.workId; });
    if (!ids.length) { toast('请先勾选要运行的作业', 'warn'); return; }
    if (!isLoggedIn()) { toast('请先登录学习通', 'warn'); return; }
    if (!setupInfo().installed) { toast('运行环境未就绪，请先运行「环境准备.cmd」', 'warn'); return; }
    var chosen = S.works.filter(function (w) { return S.selected.has(w.workId); });
    var auto = S.settings ? S.settings.autoSubmit : DEFAULTS.autoSubmit;
    var ok = await confirmDialog({
      title: '确认开始运行',
      body: el('div', {},
        el('p', {}, '将自动处理以下 ' + chosen.length + ' 项作业：'),
        el('ul', { class: 'summary-list' }, chosen.map(function (w) {
          return el('li', {},
            chip(w.courseName || '课程', 'chip-blue'),
            el('span', {}, w.name),
            w.left ? el('span', { class: 'small muted' }, w.left) : null
          );
        })),
        el('p', { class: 'small muted' }, auto
          ? '提交策略：自动提交（可在「设置与隐私」中改为先保存、人工确认后提交）。'
          : '提交策略：先保存、人工确认后提交（当前设置）。'),
        el('p', { class: 'small muted' }, '缺资料的作业会自动暂停并提示补充资料，其余作业继续执行。')
      ),
      okText: '开始运行（' + chosen.length + ' 项）'
    });
    if (!ok) return;

    setBtnBusy(btn, true);
    try {
      var res = await api('/api/run', { method: 'POST', body: { workIds: ids }, timeout: 60000 });
      if (res && res.started === false) {
        toast('无法启动：' + (res.error || '已有任务在运行'), 'error');
        return;
      }
      resetRunState();
      S.run.active = true;
      chosen.forEach(function (w) {
        S.run.jobs.set(w.workId, {
          workId: w.workId, name: w.name, courseName: w.courseName,
          status: 'queued', steps: {}, progress: 0, result: null
        });
      });
      S.run.adopted = true;
      addLog('step', '已提交运行请求，等待服务端开始处理…');
      renderRun();
      scrollToSection('sec-run');
      toast('已开始运行，正在处理作业…', 'ok');
    } catch (err) {
      toast('开始运行失败：' + errMsg(err), 'error');
    } finally {
      setBtnBusy(btn, false);
      renderWorks();
    }
  }

  function resetRunState() {
    S.run.jobs = new Map();
    S.run.paused = new Map();
    S.run.summary = null;
    S.run.active = false;
    S.run.queuePaused = false;
    S.run.stopped = false;
    S.run.startedAt = Date.now();
    S.run.adopted = true;
    S.pauseNotes = {};
    S.logs = [];
    S.human = null;
    var box = $('#log-lines');
    if (box) clearNode(box);
    var countEl = $('#log-count');
    if (countEl) countEl.textContent = '0 条';
  }

  
  function capturePauseNotes() {
    $$('[data-note-for]').forEach(function (input) {
      var id = input.getAttribute('data-note-for');
      if (id) S.pauseNotes[id] = input.value;
    });
  }

  function renderRun() {
    var statusHost = $('#run-status');
    var pausedHost = $('#run-paused');
    var jobsHost = $('#run-jobs');
    if (!statusHost || !pausedHost || !jobsHost) return;
    capturePauseNotes();
    clearNode(statusHost);
    clearNode(pausedHost);
    clearNode(jobsHost);

    var sum = computeSummary();
    var hasJobs = S.run.jobs.size > 0 || S.run.paused.size > 0;
    var anyActive = !!(S.run.active || sum.running > 0 || sum.queued > 0);

    if (!hasJobs) {
      statusHost.appendChild(el('div', { class: 'panel empty' },
        el('div', { class: 'empty-title' }, '还没有正在运行的作业'),
        el('div', {}, '在上方「作业列表」勾选作业后点「开始运行」，这里会实时显示进度与日志。'),
        el('div', { class: 'row', style: 'justify-content:center;margin-top:14px' },
          el('button', { class: 'btn btn-primary', type: 'button', onclick: function () { scrollToSection('sec-board'); } }, '去勾选作业')
        )
      ));
      return;
    }

    var status = runStatusInfo(anyActive);
    var pauseBtn = el('button', {
      class: 'btn', type: 'button',
      disabled: !S.run.active || S.run.queuePaused,
      onclick: async function (e) {
        var btn = e.currentTarget; setBtnBusy(btn, true);
        try {
          await api('/api/run/pause', { method: 'POST', body: {}, timeout: 30000 });
          S.run.queuePaused = true;
          toast('已请求暂停队列（当前作业完成后暂停）', 'warn');
        } catch (err) { toast('暂停失败：' + errMsg(err), 'error'); }
        finally { setBtnBusy(btn, false); renderRun(); }
      }
    }, '暂停队列');
    var resumeBtn = el('button', {
      class: 'btn btn-primary', type: 'button',
      disabled: !S.run.queuePaused,
      onclick: async function (e) {
        var btn = e.currentTarget; setBtnBusy(btn, true);
        try {
          await api('/api/run/resume', { method: 'POST', body: {}, timeout: 30000 });
          S.run.queuePaused = false;
          toast('已请求继续队列', 'ok');
        } catch (err) { toast('继续失败：' + errMsg(err), 'error'); }
        finally { setBtnBusy(btn, false); renderRun(); }
      }
    }, '继续队列');
    var stopBtn = el('button', {
      class: 'btn btn-danger', type: 'button',
      disabled: !S.run.active,
      onclick: async function (e) {
        var ok = await confirmDialog({
          title: '停止当前运行',
          body: el('p', {}, '停止后当前正在处理的作业会中断，已完成的结果会保留。确定要停止吗？'),
          okText: '停止运行', danger: true
        });
        if (!ok) return;
        var btn = e.currentTarget; setBtnBusy(btn, true);
        try { await api('/api/run/stop', { method: 'POST', body: {}, timeout: 30000 }); toast('已请求停止运行', 'warn'); }
        catch (err) { toast('停止失败：' + errMsg(err), 'error'); }
        finally { setBtnBusy(btn, false); renderRun(); }
      }
    }, '停止');

    statusHost.appendChild(el('div', { class: 'panel run-status-bar' },
      el('span', { class: 'status-pill ' + status.cls }, status.label),
      el('div', { class: 'run-stats' },
        stat('总数', sum.total, 'blue'),
        stat('完成', sum.done, 'green'),
        sum.ready ? stat('待提交', sum.ready, 'orange') : null,
        stat('暂停', sum.paused, 'orange'),
        stat('失败', sum.failed, 'red'),
        sum.queued + sum.running ? stat('进行/排队', sum.queued + sum.running, 'blue') : null
      ),
      el('div', { class: 'spacer' }),
      pauseBtn, resumeBtn, stopBtn
    ));

    if (S.run.summary || (!anyActive && (sum.done || sum.failed))) {
      statusHost.appendChild(summaryCard(sum));
    }

    if (S.run.paused.size) {
      var block = el('div', { class: 'paused-block' });
      S.run.paused.forEach(function (p) {
        var c = pausedCard(p);
        block.appendChild(c);
      });
      pausedHost.appendChild(block);
    }

    var jobsPanel = el('div', { class: 'panel' },
      el('div', { class: 'panel-head' },
        el('div', { class: 'panel-title' }, '作业进度'),
        el('div', { class: 'panel-sub' }, '点击「详情」查看题目、答案与产物'),
        el('div', { class: 'spacer' }),
        el('div', { class: 'small faint' }, '共 ' + S.run.jobs.size + ' 项')
      ),
      el('div', { class: 'job-list' })
    );
    var jobList = $('.job-list', jobsPanel);
    Array.from(S.run.jobs.values()).forEach(function (job) {
      jobList.appendChild(jobRow(job));
    });
    if (!S.run.jobs.size) jobList.appendChild(el('div', { class: 'empty', style: 'padding:24px' }, '暂无作业进度'));
    jobsHost.appendChild(jobsPanel);
    if (S.view === 'overview') renderOverview();
  }

  function stat(label, value, cls) {
    return el('div', { class: 'stat ' + (cls || '') }, el('b', {}, String(value)), el('span', {}, label));
  }

  function runStatusInfo(anyActive) {
    var sum = computeSummary();
    if (S.run.queuePaused && (S.run.active || anyActive)) return { label: '已暂停', cls: 'paused' };
    if (S.run.active || anyActive) return { label: '运行中', cls: 'running' };
    if (S.run.stopped) return { label: '已停止', cls: 'stopped' };
    if (S.run.jobs.size > 0) {
      if (sum.paused > 0) return { label: '已结束 · 有待处理项', cls: 'paused' };
      if (sum.ready > 0) return { label: '已结束 · 有待提交项', cls: 'paused' };
      if (sum.failed > 0) return { label: '已结束 · 有失败项', cls: 'stopped' };
      return { label: '已结束', cls: 'done' };
    }
    return { label: '空闲', cls: 'idle' };
  }

  function jobRow(job) {
    var progress = clamp(job.progress || 0, 0, 100);
    var isExam = String(job.kind || '') === 'exam';
    var stepsBox = el('div', { class: 'job-steps' });
    STEP_ORDER.forEach(function (key, idx) {
      var st = (job.steps && job.steps[key]) || '';
      var cls = st === 'done' ? 'done' : (st === 'running' ? 'active' : (st === 'fail' ? 'fail' : ''));
      stepsBox.appendChild(el('span', { class: 'job-step ' + cls }, STEP_LABEL[key]));
      if (idx < STEP_ORDER.length - 1) stepsBox.appendChild(el('span', { class: 'job-step-sep' }, '›'));
    });

    return el('div', { class: 'job-row' },
      el('div', { class: 'job-main' },
        el('div', { class: 'job-top' },
          el('span', { class: 'job-name' }, job.name || job.workId),
          statusChip(job.status)
        ),
        el('div', { class: 'job-sub' },
          job.courseName ? el('span', {}, job.courseName) : null,
          el('span', { class: 'mono faint' }, job.workId),
          job.progress ? el('span', { class: 'faint' }, progress + '%') : null
        ),
        stepsBox,
        job.status === 'running' ? el('div', { class: 'progress job-progress' }, el('div', { class: 'bar', style: 'width:' + progress + '%' })) : null
      ),
      el('div', { class: 'row' },
        job.status === 'ready' ? el('button', {
          class: 'btn btn-primary btn-sm', type: 'button',
          onclick: async function (e) {
            var ok = await confirmDialog({
              title: isExam ? '确认交卷' : '确认提交作业',
              body: el('div', {},
                el('p', {}, isExam
                  ? '答案已填入考试页但还没有交卷。请先在浏览器窗口里核对，确认无误再交卷。'
                  : '请先在「详情」或学习通页面核对答案，确认 AI 生成内容无误。'),
                el('p', { class: 'callout callout-danger' }, isExam
                  ? '交卷后不能修改，且考试计时不会因暂停而停止。'
                  : '提交后通常不可撤回，可能会消耗作答机会。')
              ),
              okText: isExam ? '确认交卷' : '确认提交', danger: true
            });
            if (!ok) return;
            var btn = e.currentTarget; setBtnBusy(btn, true);
            try {
              await api('/api/jobs/' + encodeURIComponent(job.workId) + (isExam ? '/submit-exam' : '/submit'), { method: 'POST', body: {}, timeout: 180000 });
              toast('已提交：' + (job.name || job.workId), 'ok');
              await refreshState();
            } catch (err) { toast('提交失败：' + errMsg(err), 'error'); }
            finally { setBtnBusy(btn, false); renderRun(); }
          }
        }, isExam ? '交卷' : '确认提交') : null,
        job.status === 'ready' ? el('button', {
          class: 'btn btn-sm', type: 'button',
          onclick: async function (e) {
            var btn = e.currentTarget; setBtnBusy(btn, true);
            try { await api('/api/jobs/' + encodeURIComponent(job.workId) + '/open', { method: 'POST', body: {}, timeout: 60000 }); toast('已在受控浏览器打开作业页', 'ok'); }
            catch (err) { toast('打开失败：' + errMsg(err), 'error'); }
            finally { setBtnBusy(btn, false); }
          }
        }, '打开作业页') : null,
        el('button', {
          class: 'btn btn-sm btn-ghost', type: 'button',
          onclick: function () { openJobDetail(job.workId); }
        }, '详情')
      )
    );
  }

  function questionRefsBlock(refs) {
    if (!Array.isArray(refs) || !refs.length) return null;
    var box = el('div', { class: 'detail-section', style: 'margin-top:8px' },
      el('h4', {}, '涉及题目（AI 定位，仅供参考）')
    );
    var list = el('div', { class: 'stack' });
    refs.forEach(function (r) {
      list.appendChild(el('div', { class: 'small', style: 'padding:4px 0;border-bottom:1px solid var(--line)' },
        el('span', { class: 'chip chip-gray', style: 'margin-right:6px' }, '第' + (r.index || '?') + '题'),
        el('span', { class: 'muted' }, (r.typeLabel || r.type || '未知') + ' · '),
        el('span', {}, (r.stem || '（题干未获取）').slice(0, 120))
      ));
    });
    box.appendChild(list);
    return box;
  }

  function accuracyChangesBlock(changes) {
    if (!Array.isArray(changes) || !changes.length) return null;
    var box = el('div', { class: 'detail-section', style: 'margin-top:8px' },
      el('h4', {}, '目标正确率改错明细（原 AI 答案 → 提交答案）')
    );
    var list = el('div', { class: 'stack' });
    changes.slice(0, 30).forEach(function (c) {
      var before = Array.isArray(c.before) ? c.before.join(' / ') : String(c.before == null ? '' : c.before);
      var after = Array.isArray(c.after) ? c.after.join(' / ') : String(c.after == null ? '' : c.after);
      list.appendChild(el('div', { class: 'small', style: 'padding:4px 0;border-bottom:1px solid var(--line)' },
        el('span', { class: 'chip chip-gray', style: 'margin-right:6px' }, '第' + (c.index || '?') + '题'),
        el('span', { class: 'muted' }, (c.type || '') + ' · '),
        el('span', {}, '原 AI：' + (before || '（空）') + ' → 提交：' + (after || '（空）'))
      ));
    });
    if (changes.length > 30) list.appendChild(el('div', { class: 'small faint' }, '仅展示前 30 条，共 ' + changes.length + ' 条。'));
    box.appendChild(list);
    box.appendChild(el('div', { class: 'small muted', style: 'margin-top:4px' }, '“原 AI 答案”不保证正确，仅表示被故意改动的题；请以原题核对为准。'));
    return box;
  }

  function rescueControl(p) {
    var btn = el('button', { class: 'btn btn-sm', type: 'button' }, '再次识别（AI 截图视觉识别）');
    btn.addEventListener('click', async function () {
      if (S.run.active) { toast('当前队列仍在运行，请等作业暂停或运行结束后再点「再次识别」', 'warn'); return; }
      setBtnBusy(btn, true);
      try {
        var r = await api('/api/jobs/' + encodeURIComponent(p.workId) + '/rescue', { method: 'POST', body: {}, timeout: 180000 });
        var body = el('div', {},
          el('p', {}, '这是 AI 对受控作答页截图的视觉识别结果，仅供参考，请比对原题目。'),
          el('pre', { class: 'answer-box mono small', style: 'white-space:pre-wrap;word-break:break-word;max-height:300px;overflow:auto;margin-top:8px' }, String(r.text || '（未识别到文字）')),
          r.uncertain ? el('div', { class: 'callout callout-warn', style: 'margin-top:8px' }, '识别结果包含复杂/不确定公式，请务必人工核对。') : null
        );
        openModal({
          title: '再次识别结果 · AI 截图视觉识别',
          body: body,
          footer: el('div', {},
            el('button', { class: 'btn', type: 'button', onclick: function () { var m = document.querySelector('.modal'); if (m) m.remove(); var root = $('#modal-root'); if (root) { root.hidden = true; clearNode(root); } } }, '关闭')
          )
        });
        toast('已完成截图识别，请查看识别结果', r.uncertain ? 'warn' : 'ok');
      } catch (err) { toast('再次识别失败：' + errMsg(err), 'error'); }
      finally { setBtnBusy(btn, false); }
    });
    return btn;
  }

  function skipControl(p) {
    var refs = Array.isArray(p.skippableQuestions) && p.skippableQuestions.length
      ? p.skippableQuestions
      : (Array.isArray(p.reviewQuestions) && p.reviewQuestions.length ? p.reviewQuestions : (Array.isArray(p.missingQuestions) ? p.missingQuestions : []));
    var skipped = Array.isArray(p.skippedQuestions) ? p.skippedQuestions.map(String) : [];
    var subjTypes = ['short', 'essay', 'subjective', 'answer'];
    var available = refs.filter(function (r) {
      return r && r.qid && subjTypes.indexOf(String(r.type || '').toLowerCase()) >= 0 && skipped.indexOf(String(r.qid)) < 0;
    });
    var box = el('div', { class: 'detail-section', style: 'margin-top:8px' },
      el('h4', {}, '识别不了？可跳过主观题（留空）')
    );
    if (!available.length) {
      box.appendChild(el('div', { class: 'small muted' }, '当前没有可跳过的题目。'));
      return box;
    }
    if (skipped.length) {
      box.appendChild(el('div', { class: 'small', style: 'color:var(--orange);margin-bottom:4px' }, '已跳过 ' + skipped.length + ' 题（留空，提交前需手动确认完成情况）。'));
    }
    var sel = el('select', { class: 'input btn-sm', style: 'max-width:520px' });
    available.forEach(function (r) {
      sel.appendChild(el('option', { value: r.qid },
        r.stem
          ? '第' + (r.index || '?') + '题 · ' + (r.typeLabel || r.type || '未知') + ' · ' + String(r.stem).slice(0, 60)
          : '第' + (r.index || '?') + '题'));
    });
    var btn = el('button', { class: 'btn btn-sm', type: 'button' }, '跳过本题');
    btn.addEventListener('click', async function () {
      var qid = sel.value;
      if (!qid) return;
      var ok = await confirmDialog({
        title: '确认跳过这道题',
        body: el('div', {},
          el('p', {}, '跳过会把该主观题留空、不填答案；主观题不受目标正确率改错逻辑影响。'),
          el('p', { class: 'callout callout-warn' }, '提交前会要求你手动确认完成情况；请自行确认空题是否会影响成绩。')
        ),
        okText: '跳过本题', danger: true
      });
      if (!ok) return;
      setBtnBusy(btn, true);
      try {
        var r = await api('/api/jobs/' + encodeURIComponent(p.workId) + '/skip', { method: 'POST', body: { qid: qid }, timeout: 180000 });
        p.skippedQuestions = r.skippedQuestions || p.skippedQuestions;
        if (r.accuracy) p.accuracyChanges = r.accuracy.changed || [];
        toast('已跳过该题（留空），提交前请手动确认完成情况', 'warn');
        renderRun();
      } catch (err) { toast('跳过失败：' + errMsg(err), 'error'); }
      finally { setBtnBusy(btn, false); }
    });
    box.appendChild(el('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' }, sel, btn));
    box.appendChild(el('div', { class: 'small muted', style: 'margin-top:4px' }, '主观题跳过只留空；提交前会提示你手动确认完成情况。'));
    return box;
  }

  function highAccuracyTiesBlock(ties) {
    if (!Array.isArray(ties) || !ties.length) return null;
    var box = el('div', { class: 'detail-section', style: 'margin-top:8px' },
      el('h4', {}, '高正确率：三次答案不同的题（已随机选用，请人工复核）')
    );
    var list = el('div', { class: 'stack' });
    ties.slice(0, 30).forEach(function (t) {
      var answers = Array.isArray(t.answers) ? t.answers.map(function (a) {
        return Array.isArray(a) ? a.join(' / ') : String(a == null ? '' : a);
      }).join('  ｜  ') : '';
      list.appendChild(el('div', { class: 'small', style: 'padding:4px 0;border-bottom:1px solid var(--line)' },
        el('span', { class: 'chip chip-gray', style: 'margin-right:6px' }, '第' + (t.index || '?') + '题'),
        el('span', { class: 'muted' }, (t.type || '') + ' · 三次：'),
        el('span', {}, answers),
        el('div', { class: 'small', style: 'color:var(--orange)' }, '随机采用：' + (Array.isArray(t.chosen) ? t.chosen.join(' / ') : String(t.chosen == null ? '' : t.chosen)))
      ));
    });
    box.appendChild(list);
    box.appendChild(el('div', { class: 'small muted', style: 'margin-top:4px' }, '三次全不同说明模型不稳定；请对照原题复核后再提交。'));
    return box;
  }


  function ovStat(label, value, tone) {
    return el('div', { class: 'stat ' + (tone || '') },
      el('div', { class: 'stat-value' }, String(value)),
      el('div', { class: 'stat-label' }, label)
    );
  }

  function ovJobLine(job) {
    return el('div', { class: 'ov-line' },
      el('span', { class: 'ov-name' }, job.name || job.workId),
      statusChip(job.status),
      el('span', { class: 'small faint' }, (job.progress || 0) + '%')
    );
  }

  function renderOverview() {
    var statsHost = document.getElementById('ov-stats');
    if (!statsHost) return;
    var jobs = Array.from(S.run.jobs.values());
    var running = jobs.filter(function (j) { return j.status === 'running' || j.status === 'queued'; }).length;
    var ready = jobs.filter(function (j) { return j.status === 'ready'; }).length;
    var failed = jobs.filter(function (j) { return j.status === 'failed'; }).length;
    var paused = S.run.paused.size;
    clearNode(statsHost);
    statsHost.appendChild(ovStat('待办作业', (S.works || []).length, ''));
    statsHost.appendChild(ovStat('运行中', running, running ? 'ok' : ''));
    statsHost.appendChild(ovStat('待提交 / 暂停', ready + paused, (ready + paused) ? 'warn' : ''));
    statsHost.appendChild(ovStat('失败', failed, failed ? 'bad' : ''));

    renderBoardCourse($('#ov-course'));
    var boardHost = document.getElementById('ov-board');
    if (boardHost) {
      clearNode(boardHost);
      var items = isLoggedIn() ? boardCourseItems().sort(function (a, b) { return Number(boardRunnable(b)) - Number(boardRunnable(a)); }) : [];
      if (!items.length) {
        boardHost.appendChild(el('div', { class: 'empty' }, !isLoggedIn() ? '登录学习通后可查看课程。' : S.boardLoading && !S.board ? '正在获取课程…' : S.boardError ? ('看板读取失败：' + S.boardError) : !S.board ? '点击「刷新看板」获取课程。' : !S.boardCourse ? '请先选择要显示的课程。' : '这门课暂无待办。'));
      } else {
        items.slice(0, 6).forEach(function (item) {
          boardHost.appendChild(el('div', { class: 'ov-line' },
            kindChip(item.kind),
            el('span', { class: 'ov-name' }, item.title || ''),
            el('span', { class: 'small faint' }, item.courseName || ''),
            el('span', { class: 'small faint' }, item.left || '')
          ));
        });
        if (items.length > 6) boardHost.appendChild(el('div', { class: 'small faint', style: 'margin-top:6px' }, '还有 ' + (items.length - 6) + ' 项，去学习通看板查看'));
      }
    }

    var jobHost = document.getElementById('ov-jobs');
    if (jobHost) {
      clearNode(jobHost);
      var list = jobs.slice(0, 6);
      if (!list.length) jobHost.appendChild(el('div', { class: 'empty' }, '当前没有运行中的任务'));
      list.forEach(function (j) { jobHost.appendChild(ovJobLine(j)); });
    }

    var recentHost = document.getElementById('ov-recent');
    if (recentHost) {
      clearNode(recentHost);
      var sum = S.run.summary;
      if (!sum || !sum.results || !sum.results.length) {
        recentHost.appendChild(el('div', { class: 'empty' }, '还没有运行记录'));
      } else {
        sum.results.slice(0, 8).forEach(function (r) {
          recentHost.appendChild(el('div', { class: 'ov-line' },
            statusChip(r.status || mapOutcome(r.outcome)),
            el('span', { class: 'ov-name' }, r.name || r.workId || ''),
            el('span', { class: 'small faint' }, r.message || r.error || '')
          ));
        });
      }
    }

    
    var mini = document.querySelector('#view-overview .mini-value');
    if (mini) {
      var todo = ready + paused + failed;
      mini.textContent = todo ? ('还有 ' + todo + ' 件事等你') : '今天清爽，没有待确认';
    }
    renderFlow();
  }

  
  function renderFlow() {
    var steps = $$('.flow-step');
    if (!steps.length) return;
    var logged = isLoggedIn();
    var aiReady = !!(S.state && S.state.setup && S.state.setup.ai && S.state.setup.ai.configured);
    var jobs = Array.from(S.run.jobs.values());
    var running = jobs.filter(function (j) { return j.status === 'running' || j.status === 'queued'; }).length;
    var waiting = S.run.paused.size + jobs.filter(function (j) { return j.status === 'ready'; }).length;
    var boardCount = (S.board && S.board.items && S.board.items.length) || 0;
    var doneCount = jobs.filter(function (j) { return j.status === 'done'; }).length;

    var state = {};
    state.connect = aiReady && logged ? 'done' : 'now';
    state.board = boardCount ? 'done' : (state.connect === 'done' ? 'now' : '');
    state.run = running ? 'now' : (doneCount ? 'done' : (boardCount ? 'now' : ''));
    state.confirm = waiting ? 'now' : (doneCount ? 'done' : '');

    steps.forEach(function (step) {
      var key = step.dataset.flow;
      step.classList.remove('done', 'now');
      if (state[key] === 'done') step.classList.add('done');
      if (state[key] === 'now') step.classList.add('now');
      step.setAttribute('aria-current', state[key] === 'now' ? 'step' : 'false');
    });
  }

  
  function pausedCard(p) {
    var isHuman = p.kind === 'human';
    var isReview = p.kind === 'review';
    var isManual = p.kind === 'manual';
    var card = el('div', { class: 'panel pause-card ' + (isHuman ? 'human' : (isReview ? 'review' : '')) });
    card.appendChild(el('div', { class: 'pause-title' },
      chip(isManual ? '请在原平台完成' : isHuman ? '需要人工验证' : isReview ? '待确认提交' : '已暂停', isHuman ? 'chip-purple' : isReview ? 'chip-blue' : 'chip-orange'),
      el('span', {}, p.name || p.workId),
      p.courseName ? el('span', { class: 'small muted' }, p.courseName) : null,
      el('span', { class: 'spacer' }),
      el('span', { class: 'small mono faint' }, p.workId)
    ));
    card.appendChild(el('div', { class: 'pause-reason' }, p.reason || '需要人工处理'));

    if (isManual) {
      card.appendChild(el('div', { class: 'pause-hint' }, '这项作业不会自动作答。支持的单附件作业可查看原文后交自己的文件；其余作业仍在原页完成。'));
      var manualDetail = pausedDetailText(p.detail);
      if (manualDetail) card.appendChild(el('p', { class: 'hint' }, manualDetail));
      var original = openOriginalWork(p.workId);
      var handoff = /^\d{1,30}$/.test(p.workId) ? el('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: function () {
        openWorkHandoff(p.workId, p.name, openOriginalWork(p.workId));
      } }, '查看要求 / 提交文件') : null;
      card.appendChild(el('div', { class: 'pause-actions' }, handoff, original));
      return card;
    }

    if (isHuman) {
      card.appendChild(el('div', { class: 'pause-hint' },
        '请在弹出的浏览器窗口中完成验证（滑块 / 短信 / 扫码等），完成后点「我已完成」。若浏览器窗口已关闭，可点「重新登录」重新发起。'
      ));
      var doneBtn = el('button', {
        class: 'btn btn-primary btn-sm', type: 'button',
        onclick: async function (e) {
          var btn = e.currentTarget; setBtnBusy(btn, true);
          try {
            await api('/api/run/resume', { method: 'POST', body: { workId: p.workId }, timeout: 60000 });
            S.run.paused.delete(p.workId);
            var job = S.run.jobs.get(p.workId);
            if (job) job.status = 'running';
            S.human = null;
            toast('已继续该项作业', 'ok');
          } catch (err) {
            toast('继续失败：' + errMsg(err), 'error');
          } finally {
            setBtnBusy(btn, false);
            renderRun();
          }
        }
      }, '我已完成，继续');
      card.appendChild(el('div', { class: 'pause-actions' }, doneBtn,
        el('button', { class: 'btn btn-sm', type: 'button', onclick: function () { startLoginNow(false); } }, '重新登录'),
        el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: function () { S.run.paused.delete(p.workId); renderRun(); } }, '忽略此项')
      ));
      return card;
    }

    if (p.kind === 'stopped') {
      card.appendChild(el('div', { class: 'pause-hint' }, '当前任务已被停止，未继续填写或提交。'));
      var resumeBtn = el('button', { class: 'btn btn-primary btn-sm', type: 'button' }, '继续此作业');
      resumeBtn.addEventListener('click', async function (e) {
        var btn = e.currentTarget; setBtnBusy(btn, true);
        try {
          await api('/api/jobs/' + encodeURIComponent(p.workId) + '/materials', { method: 'POST', body: { note: '用户停止后继续' }, timeout: 60000 });
          S.run.paused.delete(p.workId);
          var job = S.run.jobs.get(p.workId);
          if (job) job.status = 'running';
          toast('已继续该作业', 'ok');
        } catch (err) { toast('继续失败：' + errMsg(err), 'error'); }
        finally { setBtnBusy(btn, false); renderRun(); }
      });
      var ignoreBtn = el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: function () { S.run.paused.delete(p.workId); renderRun(); } }, '忽略此项');
      card.appendChild(el('div', { class: 'pause-actions', style: 'margin-top:8px' }, resumeBtn, ignoreBtn));
      return card;
    }

    if (p.kind === 'code-comments') {
      card.appendChild(el('div', { class: 'pause-hint' },
        p.codeCommentConflict
          ? '本作业的编程题注释选择与当前设置冲突，已暂停。请检查设置后重试。'
          : '检测到编程类作业：整份作业只询问一次，是否给代码添加注释？注释只作用于代码，不影响普通主观题。'));
      var addBtn = el('button', { class: 'btn btn-primary btn-sm', type: 'button' }, '添加注释');
      var noBtn = el('button', { class: 'btn btn-sm', type: 'button' }, '不添加注释');
      async function chooseCodeComments(val) {
        try {
          var payload = val === null ? { addComments: null, reset: true } : { addComments: val };
          await api('/api/jobs/' + encodeURIComponent(p.workId) + '/code-comments', { method: 'POST', body: payload, timeout: 60000 });
          S.run.paused.delete(p.workId);
          var job = S.run.jobs.get(p.workId);
          if (job) job.status = 'running';
          toast(val === null ? '已清除选择，将重新询问' : (val ? '已选择添加注释' : '已选择不添加注释'), 'ok');
        } catch (err) { toast('设置失败：' + errMsg(err), 'error'); }
        finally { renderRun(); }
      }
      addBtn.addEventListener('click', function () { chooseCodeComments(true); });
      noBtn.addEventListener('click', function () { chooseCodeComments(false); });
      var resetBtn = el('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, '清除本次选择并重新询问');
      resetBtn.addEventListener('click', function () { chooseCodeComments(null); });
      card.appendChild(el('div', { class: 'pause-actions', style: 'margin-top:8px' }, addBtn, noBtn, p.codeCommentConflict ? resetBtn : null));
      if (p.codeCommentConflict) card.appendChild(el('div', { class: 'small muted', style: 'margin-top:6px' }, '若按钮提示冲突，请到「设置与隐私」检查“编程题注释”选项。'));
      return card;
    }

    if (p.kind === 'download') {
      card.appendChild(el('div', { class: 'pause-hint' },
        '附件没有下载成功，程序已停止，不会继续解题或填写答案。请检查网络/代理后重试。'));
      card.appendChild(el('div', { class: 'callout callout-warn', style: 'margin-top:8px' },
        el('div', { class: 'callout-body' },
          el('div', { style: 'font-weight:700' }, '累计失败 ' + (p.downloadFailures || 0) + ' 次；成功 ' + (p.downloadSuccess || 0) + ' / 应有 ' + (p.downloadExpected || 0) + ' 个附件'),
          p.downloadFailures >= 3
            ? el('div', { class: 'small', style: 'margin-top:6px;color:var(--orange)' }, '已多次失败：建议检查网络/代理、重启服务或电脑；仍不行请手动完成该作业。')
            : el('div', { class: 'small', style: 'margin-top:6px' }, '多次失败后可重启服务或手动完成。')
        )
      ));
      if (Array.isArray(p.failedAttachments) && p.failedAttachments.length) {
        card.appendChild(el('div', { class: 'detail-section', style: 'margin-top:8px' },
          el('h4', {}, '下载失败的附件'),
          ...p.failedAttachments.slice(0, 10).map(function (x) {
            return el('div', { class: 'small' }, '· ' + (x.name || '附件') + '：' + (x.error || '下载失败'));
          })
        ));
      }
      var retryBtn = el('button', { class: 'btn btn-primary btn-sm', type: 'button' }, '重试下载');
      retryBtn.addEventListener('click', async function (e) {
        var btn = e.currentTarget; setBtnBusy(btn, true);
        try {
          await api('/api/jobs/' + encodeURIComponent(p.workId) + '/retry-download', { method: 'POST', body: {}, timeout: 60000 });
          S.run.paused.delete(p.workId);
          var job = S.run.jobs.get(p.workId);
          if (job) job.status = 'running';
          toast('已重新开始下载附件', 'ok');
        } catch (err) { toast('重试失败：' + errMsg(err), 'error'); }
        finally { setBtnBusy(btn, false); renderRun(); }
      });
      var skipAttachBtn = el('button', { class: 'btn btn-sm', type: 'button', disabled: !(p.canSkipAttachments && p.downloadSuccess > 0) }, '跳过缺失附件并继续（不推荐）');
      skipAttachBtn.addEventListener('click', async function (e) {
        if (!p.canSkipAttachments || p.downloadSuccess <= 0) { toast('没有任何附件下载成功，不能跳过；请重试或手动完成', 'warn'); return; }
        var ok = await confirmDialog({
          title: '跳过缺失附件？',
          body: el('div', {},
            el('p', {}, '程序只会使用已成功下载的附件继续，缺失附件可能让最终答案不准确、文档不完整，且不保证能继续执行。'),
            el('p', { class: 'callout callout-danger' }, '该操作不会强制人工复核；如自动提交，可能提交不完整/不准确的结果。请自行确认。')
          ),
          okText: '仍然跳过并继续', danger: true
        });
        if (!ok) return;
        var btn = e.currentTarget; setBtnBusy(btn, true);
        try {
          await api('/api/jobs/' + encodeURIComponent(p.workId) + '/skip-attachments', { method: 'POST', body: {}, timeout: 60000 });
          S.run.paused.delete(p.workId);
          var job = S.run.jobs.get(p.workId);
          if (job) job.status = 'running';
          toast('已跳过缺失附件，正在继续（结果可能不准确）', 'warn');
        } catch (err) { toast('继续失败：' + errMsg(err), 'error'); }
        finally { setBtnBusy(btn, false); renderRun(); }
      });
      card.appendChild(el('div', { class: 'pause-actions', style: 'margin-top:8px' }, retryBtn, skipAttachBtn));
      card.appendChild(el('div', { class: 'small muted', style: 'margin-top:6px' }, '没有任何附件成功时，“跳过”按钮不可用；只能重试或手动完成。'));
      return card;
    }

    if (isReview) {
      card.appendChild(el('div', { class: 'pause-hint' },
        '检测到主观题/附件题，程序已把答案和附件暂存到学习通。AI 内容可能有误，建议先打开作业页检查，再决定是否提交。'
      ));
      var refs = questionRefsBlock(p.reviewQuestions);
      if (refs) card.appendChild(refs);
      var accBox = accuracyChangesBlock(p.accuracyChanges);
      if (accBox) card.appendChild(accBox);
      var tieBox = highAccuracyTiesBlock(p.highAccuracyTies);
      if (tieBox) card.appendChild(tieBox);
      card.appendChild(el('div', { class: 'pause-actions', style: 'margin-top:8px' }, rescueControl(p)));
      card.appendChild(skipControl(p));
      var openBtn = el('button', {
        class: 'btn btn-sm', type: 'button',
        onclick: async function (e) {
          var btn = e.currentTarget; setBtnBusy(btn, true);
          try { await api('/api/jobs/' + encodeURIComponent(p.workId) + '/open', { method: 'POST', body: {}, timeout: 60000 }); toast('已在受控浏览器打开作业页', 'ok'); }
          catch (err) { toast('打开失败：' + errMsg(err), 'error'); }
          finally { setBtnBusy(btn, false); }
        }
      }, '打开作业页');
      var readyBtn = el('button', {
        class: 'btn btn-sm', type: 'button',
        onclick: async function (e) {
          var btn = e.currentTarget; setBtnBusy(btn, true);
          try {
            await api('/api/jobs/' + encodeURIComponent(p.workId) + '/ready', { method: 'POST', body: {}, timeout: 60000 });
            S.run.paused.delete(p.workId);
            var job = S.run.jobs.get(p.workId);
            if (job) job.status = 'ready';
            toast('已保留暂存，稍后可在学习通手动提交', 'warn');
          } catch (err) { toast('操作失败：' + errMsg(err), 'error'); }
          finally { setBtnBusy(btn, false); renderRun(); }
        }
      }, '仅保存，稍后手动提交');
      var submitBtn = el('button', {
        class: 'btn btn-primary btn-sm', type: 'button',
        onclick: async function (e) {
          var ok = await confirmDialog({
            title: '确认提交作业',
            body: el('div', {},
              el('p', {}, '请确认已在作业页检查过答案与附件，且确认 AI 生成内容无误。'),
              Array.isArray(p.skippedQuestions) && p.skippedQuestions.length
                ? el('p', { class: 'callout callout-danger' }, '已跳过 ' + p.skippedQuestions.length + ' 道题并留空，请手动确认这些题的完成情况/是否会影响成绩；确认无误后再提交。')
                : null,
              Array.isArray(p.highAccuracyTies) && p.highAccuracyTies.length
                ? el('p', { class: 'callout callout-danger' }, '高正确率有 ' + p.highAccuracyTies.length + ' 道题三次答案全不同，已随机选用；请复核这三个答案后再提交。')
                : null,
              el('p', { class: 'callout callout-danger' }, '提交后会消耗作答机会，通常不可撤回。')
            ),
            okText: '确认提交', danger: true
          });
          if (!ok) return;
          var btn = e.currentTarget; setBtnBusy(btn, true);
          try {
            await api('/api/jobs/' + encodeURIComponent(p.workId) + '/submit', { method: 'POST', body: {}, timeout: 180000 });
            S.run.paused.delete(p.workId);
            var job = S.run.jobs.get(p.workId);
            if (job) job.status = 'done';
            toast('提交成功', 'ok');
          } catch (err) { toast('提交失败：' + errMsg(err), 'error'); }
          finally { setBtnBusy(btn, false); renderRun(); }
        }
      }, '检查完毕，仍然提交');
      card.appendChild(el('div', { class: 'pause-actions' }, openBtn, readyBtn, submitBtn));
      return card;
    }

    var folder = 'data\\materials\\' + p.workId;
    card.appendChild(el('div', { class: 'pause-hint' }, '请把所需资料放入以下文件夹，然后点击「继续」：'));
    card.appendChild(el('div', { class: 'answer-box mono', style: 'margin-top:6px' }, folder));
    var detailText = pausedDetailText(p.detail);
    if (detailText) card.appendChild(el('div', { class: 'small muted', style: 'margin-top:6px' }, '缺少：' + detailText));
    var refsBox = questionRefsBlock(p.missingQuestions);
    if (refsBox) card.appendChild(refsBox);
    card.appendChild(el('div', { class: 'pause-actions', style: 'margin-top:8px' }, rescueControl(p)));
    card.appendChild(skipControl(p));
    card.appendChild(el('div', { class: 'callout callout-warn', style: 'margin-top:8px' },
      el('div', { class: 'callout-body' }, 'AI 定位的题号/缺资料判断不一定准确，请以作业页面为准，自行读题后补充；提供错误资料可能导致答案错误。')
    ));
    var noteInput = el('textarea', {
      class: 'input pause-note', rows: '3',
      placeholder: '补充解题所需的文字资料（可选）',
      'data-note-for': p.workId, value: S.pauseNotes[p.workId] || ''
    });
    noteInput.addEventListener('input', function () { S.pauseNotes[p.workId] = noteInput.value; });
    var contBtn = el('button', {
      class: 'btn btn-primary btn-sm', type: 'button',
      onclick: async function (e) {
        var btn = e.currentTarget; setBtnBusy(btn, true);
        try {
          await api('/api/jobs/' + encodeURIComponent(p.workId) + '/materials', {
            method: 'POST', body: { note: S.pauseNotes[p.workId] || '' }, timeout: 60000
          });
          S.run.paused.delete(p.workId);
          delete S.pauseNotes[p.workId];
          var job = S.run.jobs.get(p.workId);
          if (job) job.status = 'queued';
          toast('已提交资料补充，继续处理该项作业', 'ok');
        } catch (err) {
          toast('继续失败：' + errMsg(err), 'error');
        } finally {
          setBtnBusy(btn, false);
          renderRun();
        }
      }
    }, '已放入资料，继续');
    card.appendChild(el('div', { class: 'pause-actions' },
      noteInput, contBtn,
      el('button', { class: 'btn btn-sm', type: 'button', onclick: function () { openFolder('materials/' + p.workId); } }, '打开资料文件夹')
    ));
    return card;
  }

  function openOriginalWork(workId) {
    return el('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: async function (event) {
      var button = event.currentTarget;
      setBtnBusy(button, true);
      try {
        await api('/api/jobs/' + encodeURIComponent(workId) + '/open', { method: 'POST', body: {}, timeout: 60000 });
        toast('已打开原作业页', 'ok');
      } catch (err) {
        toast('打开失败：' + errMsg(err), 'error');
      } finally {
        setBtnBusy(button, false);
      }
    } }, '打开原作业页');
  }

  function pausedDetailText(detail) {
    if (!detail) return '';
    if (Array.isArray(detail)) {
      return detail.map(function (x) {
        if (typeof x === 'string') return x;
        return x.name || x.path || x.file || JSON.stringify(x);
      }).slice(0, 6).join('；');
    }
    if (typeof detail === 'object') return detail.file || detail.name || detail.folder || JSON.stringify(detail);
    return String(detail);
  }

  function summaryCard(sum) {
    var s = S.run.summary || {};
    var results = Array.isArray(s.results) ? s.results : (Array.isArray(s.items) ? s.items : null);
    var card = el('div', { class: 'panel summary-card', style: 'margin-top:14px' },
      el('div', { class: 'summary-title' }, '运行结果汇总'),
      el('div', { class: 'summary-grid' },
        stat('总数', sum.total, 'blue'),
        stat('完成', sum.done, 'green'),
        sum.ready ? stat('待提交', sum.ready, 'orange') : null,
        stat('暂停', sum.paused, 'orange'),
        stat('失败', sum.failed, 'red')
      )
    );
    if (results && results.length) {
      var list = el('ul', { class: 'summary-list' });
      results.forEach(function (r) {
        var status = mapOutcome(r) || 'unknown';
        var text = r.name || r.workId || '';
        var extra = '';
        if (r.score != null) extra = ' · 得分 ' + r.score;
        else if (r.error) extra = ' · ' + String(r.error).slice(0, 200);
        else if (r.reason) extra = ' · ' + r.reason;
        else if (r.message) extra = ' · ' + r.message;
        list.appendChild(el('li', {}, statusChip(status), el('span', {}, text + extra)));
      });
      card.appendChild(list);
    }
    return card;
  }

  async function openJobDetail(workId) {
    var job = S.run.jobs.get(workId);
    var modal = openModal({
      title: (job && job.name) || workId,
      body: el('div', { class: 'muted' }, '正在读取作业详情…')
    });
    if (!modal) return;
    try {
      var res = await api('/api/jobs/' + encodeURIComponent(workId), { timeout: 60000 });
      var j = res && res.job ? res.job : res;
      modal.setBody(renderJobDetail(j || {}, workId));
    } catch (err) {
      modal.setBody(el('div', { class: 'callout callout-danger' },
        el('div', { class: 'callout-icon' }, '!'),
        el('div', { class: 'callout-body' },
          el('div', { style: 'font-weight:700' }, '读取作业详情失败'),
          el('div', {}, errMsg(err))
        )
      ));
    }
  }

  function renderJobDetail(j, workId) {
    var box = el('div', {});
    var status = mapJobStatus(j.status || j.phase || (j.paused ? 'paused' : ''));
    box.appendChild(el('div', { class: 'row' },
      statusChip(status),
      j.courseName ? chip(j.courseName, 'chip-gray') : null,
      el('span', { class: 'small mono faint' }, workId || j.workId || '')
    ));

    if (j.paused) {
      var paused = normalizePaused(j.paused === true ? { workId: workId } : j.paused);
      box.appendChild(el('div', { class: 'callout callout-warn', style: 'margin-top:12px' },
        el('div', { class: 'callout-icon' }, '!'),
        el('div', { class: 'callout-body' },
          el('div', { style: 'font-weight:700' }, paused.kind === 'manual' ? '请在原平台完成' : paused.kind === 'materials' ? '缺少资料，已暂停' : paused.kind === 'review' ? '待确认提交' : '已暂停'),
          el('div', {}, paused.reason),
          paused.kind === 'manual' ? openOriginalWork(workId) : null
        )
      ));
    }

    if (j.formulaWarning) {
      box.appendChild(el('div', { class: 'callout callout-warn', style: 'margin-top:12px' },
        el('div', { class: 'callout-body' },
          el('div', { style: 'font-weight:700' }, '公式截图识别提醒'),
          el('div', { class: 'small' }, '复杂/不确定公式可能识别不准确，请比对原题目。'),
          j.formulaWarning.text ? el('pre', { class: 'answer-box mono small', style: 'white-space:pre-wrap;word-break:break-word;max-height:200px;overflow:auto;margin-top:6px' }, String(j.formulaWarning.text).slice(0, 4000)) : null
        )
      ));
    }

    if (Array.isArray(j.skippedQuestions) && j.skippedQuestions.length) {
      box.appendChild(el('div', { class: 'callout callout-warn', style: 'margin-top:12px' },
        el('div', { class: 'callout-body' }, '已跳过 ' + j.skippedQuestions.length + ' 道题（留空）；提交前请手动确认完成情况，空题可能影响成绩。')
      ));
    }

    if (j.accuracy && Array.isArray(j.accuracy.changed) && j.accuracy.changed.length) {
      box.appendChild(accuracyChangesBlock(j.accuracy.changed));
    }
    if (j.highAccuracy && Array.isArray(j.highAccuracy.ties) && j.highAccuracy.ties.length) {
      box.appendChild(highAccuracyTiesBlock(j.highAccuracy.ties));
    }

    if (Array.isArray(j.steps) && j.steps.length) {
      var tl = el('div', { class: 'steps-timeline' });
      j.steps.forEach(function (s) {
        var st = String(s.status || '').toLowerCase();
        var cls = st === 'done' || st === 'success' ? 'done' : (st === 'fail' || st === 'error' ? 'fail' : 'running');
        tl.appendChild(el('div', { class: 'tl ' + cls },
          el('span', { class: 'st' }, STEP_DISPLAY[s.name] || STEP_DISPLAY[s.step] || (s.name || s.step || '步骤')),
          el('span', {}, (s.message || s.status || '')),
          s.ts ? el('span', { class: 'faint' }, fmtTime(s.ts)) : null
        ));
      });
      box.appendChild(el('div', { class: 'detail-section' }, el('h4', {}, '执行步骤'), tl));
    }

    if (Array.isArray(j.questions) && j.questions.length) {
      var qBox = el('div', { class: 'detail-section' }, el('h4', {}, '题目（' + j.questions.length + '）'));
      j.questions.forEach(function (q, idx) {
        var item = el('div', { class: 'q-item' },
          el('div', { class: 'q-stem' }, (idx + 1) + '. ' + (q.stem || q.title || '')),
          el('div', { class: 'small muted' }, '类型：' + (KIND_LABEL[q.type] || q.type || '未知'))
        );
        if (Array.isArray(q.opts) && q.opts.length) {
          var ul = el('ul', { class: 'q-opts' });
          q.opts.forEach(function (o) { ul.appendChild(el('li', {}, (o.key ? o.key + '. ' : '') + (o.text || ''))); });
          item.appendChild(ul);
        }
        qBox.appendChild(item);
      });
      box.appendChild(qBox);
    }

    if (j.answers && (typeof j.answers === 'object' || typeof j.answers === 'string')) {
      var answersText = typeof j.answers === 'string' ? j.answers : JSON.stringify(j.answers, null, 2);
      box.appendChild(el('div', { class: 'detail-section' },
        el('h4', {}, '答案'),
        el('div', { class: 'answer-box' }, answersText)
      ));
    }

    if (Array.isArray(j.files) && j.files.length) {
      box.appendChild(el('div', { class: 'detail-section' },
        el('h4', {}, '产物文件'),
        el('div', { class: 'kv-list' }, j.files.map(function (f) {
          var p = typeof f === 'string' ? f : (f.path || f.file || '');
          var name = typeof f === 'string' ? f : (f.name || p);
          return el('div', { class: 'kv' }, el('span', { class: 'k' }, name), el('span', { class: 'v mono small' }, p));
        }))
      ));
    }

    if (j.result && typeof j.result === 'object') {
      box.appendChild(el('div', { class: 'detail-section' },
        el('h4', {}, '结果'),
        el('div', { class: 'answer-box' }, JSON.stringify(j.result, null, 2))
      ));
    }

    if (j.error) {
      box.appendChild(el('div', { class: 'detail-section' },
        el('h4', {}, '错误信息'),
        el('div', { class: 'callout callout-danger' },
          el('div', { class: 'callout-body' },
            el('div', { style: 'font-weight:700' }, String(j.error)),
            j.errorHint ? el('div', { class: 'small', style: 'margin-top:4px' }, '建议：' + j.errorHint) : null,
            j.errorCode ? el('div', { class: 'small faint', style: 'margin-top:4px' }, '错误代码：' + j.errorCode) : null
          )
        ),
        j.errorRaw ? el('details', { class: 'detail-section' },
          el('summary', { class: 'small muted' }, '原始报错（排障用）'),
          el('pre', { class: 'small mono', style: 'white-space:pre-wrap;word-break:break-word;max-height:200px;overflow:auto' }, String(j.errorRaw))
        ) : null
      ));
    }

    box.appendChild(el('details', { class: 'detail-section' },
      el('summary', { class: 'small muted' }, '原始数据（调试）'),
      el('pre', { class: 'small mono', style: 'white-space:pre-wrap;word-break:break-word;max-height:220px;overflow:auto' }, JSON.stringify(j, null, 2))
    ));
    return box;
  }

  
  function modelText(m) {
    if (m == null) return '默认模型';
    if (typeof m === 'string') return m;
    if (typeof m === 'object') {
      if (m.provider && m.model) return m.provider + ' / ' + m.model;
      return m.model || m.name || JSON.stringify(m);
    }
    return String(m);
  }

  function apiSummary(api) {
    if (!api || typeof api !== 'object') return '官方 DeepSeek（默认）';
    if (api.mode !== 'relay') return '官方 DeepSeek · ' + (api.model || 'deepseek-flash');
    var host = String(api.baseUrl || '');
    try { host = new URL(host).host; } catch {}
    return (api.protocol === 'openai' ? 'OpenAI 兼容' : 'Anthropic 兼容') + ' · ' + (host || '未填写地址');
  }

  function normalizeSettings(raw) {
    // 兼容：{settings:{...}} / {config:{...}} / 平铺对象；model 可能是 {provider,model} 对象
    var s = raw && raw.settings ? raw.settings : (raw && raw.config ? raw.config : (raw || {}));
    var timeoutMin = num(s.timeoutMin);
    if (!timeoutMin && num(s.engineTimeoutSec)) timeoutMin = Math.max(1, Math.round(num(s.engineTimeoutSec) / 60));
    var acc = num(s.targetAccuracy);
    if (!acc || acc <= 0) acc = DEFAULTS.targetAccuracy;
    return {
      autoSubmit: s.autoSubmit !== undefined ? !!s.autoSubmit : DEFAULTS.autoSubmit,
      targetAccuracy: acc,
      highAccuracy: s.highAccuracy === true && Math.abs(acc - 0.99) < 0.0001,
      codeCommentMode: ['ask','always','never'].includes(s.codeCommentMode) ? s.codeCommentMode : 'ask',
      reviewBeforeSubmit: s.reviewBeforeSubmit !== undefined ? s.reviewBeforeSubmit !== false : DEFAULTS.reviewBeforeSubmit,
      modelRaw: s.model !== undefined ? s.model : DEFAULTS.model,
      modelText: modelText(s.model),
      api: s.api || null,
      apiText: apiSummary(s.api),
      port: num(s.port) || DEFAULTS.port,
      concurrency: num(s.concurrency) || DEFAULTS.concurrency,
      timeoutMin: timeoutMin || DEFAULTS.timeoutMin
    };
  }

  async function loadSettings() {
    if (S.settingsLoading) return;
    S.settingsLoading = true;
    if (S.settingsLoaded) renderSettings();
    try {
      var res = await api('/api/settings', { timeout: 30000 });
      S.settings = normalizeSettings(res && res.settings ? res.settings : res);
      S.settingsLoaded = true;
    } catch (err) {
      toast('读取设置失败：' + errMsg(err), 'error');
    } finally {
      S.settingsLoading = false;
      renderSettings();
    }
  }

  async function loadPrivacy() {
    try {
      var res = await api('/api/privacy', { timeout: 30000 });
      S.privacy = normalizePrivacy(res && res.privacy ? res.privacy : res);
      S.privacyError = '';
      S.privacyLoaded = true;
    } catch (err) {
      S.privacyError = errMsg(err);
    }
    renderSettings();
  }

  function normalizePrivacy(raw) {
    var r = raw || {};
    var enc = r.encrypted;
    return {
      dataDir: r.dataDir || r.path || '',
      logDir: r.logDir || '',
      encrypted: (enc && typeof enc === 'object') ? !!(enc.secrets || enc.session) : enc !== false,
      clearable: Array.isArray(r.clearable) ? r.clearable : (Array.isArray(r.scopes) ? r.scopes : null)
    };
  }

  function formatBytes(bytes) {
    var n = num(bytes);
    if (!n) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  }

  function dataDirOf() {
    if (S.privacy && S.privacy.dataDir) return S.privacy.dataDir;
    if (S.state && S.state.paths && S.state.paths.data) return S.state.paths.data;
    if (S.state && (S.state.dataDir || S.state.appRoot)) return S.state.dataDir || S.state.appRoot;
    return '由服务端管理';
  }

  function logDirOf() {
    if (S.privacy && S.privacy.logDir) return S.privacy.logDir;
    if (S.state && S.state.paths && S.state.paths.logs) return S.state.paths.logs;
    return '（数据目录下 logs）';
  }

  function secretEncryptionText() {
    var info = setupInfo();
    if (!info.aiConfigured && !info.cxConfigured) return '未保存任何密钥';
    if (!S.privacy) return '查询中…';
    return S.privacy.encrypted ? 'DPAPI 加密' : '未加密（请检查）';
  }

  function clearItems() {
    if (!S.privacy || !Array.isArray(S.privacy.clearable) || !S.privacy.clearable.length) return CLEAR_FALLBACK;
    var out = [];
    S.privacy.clearable.forEach(function (item) {
      if (typeof item === 'string') out.push({ scope: item, label: item, desc: '' });
      else if (item && (item.scope || item.key)) {
        var desc = item.description || item.desc || '';
        if (!desc && item.bytes != null) desc = '约 ' + formatBytes(item.bytes);
        out.push({ scope: item.scope || item.key, label: item.label || item.scope || item.key, desc: desc });
      }
    });
    return out.length ? out : CLEAR_FALLBACK;
  }

  function renderSettings() {
    var host = $('#settings-body');
    if (!host) return;
    clearNode(host);
    if (S.settingsLoading && !S.settingsLoaded) {
      host.appendChild(el('div', { class: 'panel empty' }, el('div', { class: 'empty-title' }, '正在读取设置…')));
      return;
    }

    var settings = S.settings || normalizeSettings(null);
    var info = setupInfo();
    var grid = el('div', { class: 'settings-grid' });
    host.appendChild(grid);

    
    var autoCb = el('input', { type: 'checkbox', checked: settings.autoSubmit, id: 'set-auto-submit' });
    var reviewCb = el('input', { type: 'checkbox', checked: settings.reviewBeforeSubmit, id: 'set-review-submit' });
    var timeoutInput = el('input', { class: 'input', id: 'set-timeout', type: 'number', min: '1', max: '120', value: String(settings.timeoutMin) });
    var ACC_LEVELS = [0.99, 0.9, 0.8, 0.6, 0.3];
    var ACC_LABELS = ['99%', '90%', '80%', '60%', '30%'];
    var accIndex = 0;
    for (var ai = 0; ai < ACC_LEVELS.length; ai += 1) {
      if (Math.abs(ACC_LEVELS[ai] - settings.targetAccuracy) < Math.abs(ACC_LEVELS[accIndex] - settings.targetAccuracy)) accIndex = ai;
    }
    var accRange = el('input', {
      type: 'range', min: '0', max: String(ACC_LEVELS.length - 1), step: '1', value: String(accIndex),
      id: 'set-accuracy', class: 'accuracy-range'
    });
    var accVal = el('span', { class: 'accuracy-value' }, ACC_LABELS[accIndex]);
    var accWarn = el('div', { class: 'accuracy-warning' });
    var highAccuracyOn = settings.highAccuracy === true && accIndex === 0;
    var codeCommentSelect = el('select', { class: 'input', id: 'set-code-comments' });
    [['ask','检测到编程题时询问'],['always','总是添加注释'],['never','总是不添加注释']].forEach(function (it) {
      codeCommentSelect.appendChild(el('option', { value: it[0], selected: settings.codeCommentMode === it[0] }, it[1]));
    });
    var highAccBtn = el('button', { class: 'btn btn-sm', type: 'button' }, highAccuracyOn ? '高正确率：已开启' : '开启高正确率');
    var highAccHint = el('div', { class: 'hint' });
    function renderHighAcc() {
      highAccuracyOn = highAccuracyOn && (clamp(num(accRange.value), 0, ACC_LEVELS.length - 1) === 0);
      highAccBtn.disabled = clamp(num(accRange.value), 0, ACC_LEVELS.length - 1) !== 0;
      highAccBtn.textContent = highAccuracyOn ? '高正确率：已开启（点击关闭）' : '开启高正确率';
      highAccHint.textContent = clamp(num(accRange.value), 0, ACC_LEVELS.length - 1) !== 0
        ? '仅在目标正确率 99% 时可用；切换到 90/80/60/30% 会自动关闭。'
        : '客观题每道会做 3 次求解并取多数；主观题不做 3 次。token 消耗约 3 倍；三次答案全不同时会暂停人工复核。';
    }
    highAccBtn.addEventListener('click', async function () {
      if (clamp(num(accRange.value), 0, ACC_LEVELS.length - 1) !== 0) {
        toast('高正确率仅在 99% 正确率档位可用', 'warn');
        return;
      }
      if (!highAccuracyOn) {
        var ok = await confirmDialog({
          title: '开启高正确率？',
          body: el('div', {},
            el('p', {}, '开启后：客观题每道会调用 AI 3 次，取出现次数最多的答案；主观题不做 3 次（仍按原逻辑）。'),
            el('p', { class: 'callout callout-warn' }, 'token 消耗和时间约增至 3 倍；若某题三次答案全不同，会随机选一个并暂停等你人工复核。')
          ),
          okText: '开启高正确率', danger: false
        });
        if (!ok) return;
        highAccuracyOn = true;
      } else {
        highAccuracyOn = false;
      }
      renderHighAcc();
    });
    function updateAcc() {
      var idx = clamp(num(accRange.value), 0, ACC_LEVELS.length - 1);
      accVal.textContent = ACC_LABELS[idx];
      var isLow = ACC_LEVELS[idx] <= 0.3;
      accWarn.className = 'accuracy-warning' + (isLow ? ' danger' : '');
      accWarn.textContent = isLow
        ? '⚠ 30% 档位会故意产生大量错误答案，容易影响成绩或引起注意，请谨慎使用。'
        : '仅作用于选择题/填空题，按题数比例故意改错；实际正确率受 AI 能力影响，无法保证。';
      renderHighAcc();
    }
    accRange.addEventListener('input', updateAcc);
    updateAcc();

    var settingsPanel = el('div', { class: 'panel' },
      el('div', { class: 'panel-head' },
        el('div', { class: 'panel-title' }, '运行设置'),
        el('div', { class: 'panel-sub' }, '模型与端口由服务端配置文件管理，修改后需重启程序')
      ),
      el('div', { class: 'panel-body settings-form' },
        el('div', { class: 'switch-row' },
          el('div', { class: 'field' },
            el('label', { for: 'set-auto-submit' }, '自动提交'),
            el('div', { class: 'hint' }, '开启后自动填写并提交（考试同样适用：题目填完即交卷）；关闭则先暂存，由你手动提交/交卷。')
          ),
          el('label', { class: 'switch' }, autoCb, el('span', { class: 'track' }))
        ),
        el('div', { class: 'switch-row' },
          el('div', { class: 'field' },
            el('label', { for: 'set-review-submit' }, '主观题/附件题提交前确认'),
            el('div', { class: 'hint' }, '默认开启：检测到主观题/附件题时，先暂存并暂停，等你检查后再决定是否提交。')
          ),
          el('label', { class: 'switch' }, reviewCb, el('span', { class: 'track' }))
        ),
        el('div', { class: 'form-grid' },
          el('div', { class: 'field span-2' },
            el('label', { for: 'set-accuracy' }, '目标正确率（近似）'),
            el('div', { class: 'accuracy-line' }, accRange, accVal),
            accWarn
          ),
          el('div', { class: 'field span-2' },
            el('label', { for: 'set-code-comments' }, '编程题注释'),
            codeCommentSelect,
            el('div', { class: 'hint' }, '检测到编程类作业时：询问会暂停一次；总是/总是不再询问。注释只作用于代码。')
          ),
          el('div', { class: 'field span-2' },
            el('label', {}, '高正确率（客观题 3 次投票）'),
            highAccBtn,
            highAccHint
          ),
          el('div', { class: 'field' },
            el('label', {}, '模型'),
            el('input', { class: 'input', type: 'text', value: settings.modelText, disabled: true, readonly: true }),
            el('div', { class: 'hint' }, '在「连接」区块的 AI 接口卡片中切换。')
          ),
          el('div', { class: 'field' },
            el('label', {}, '服务端口'),
            el('input', { class: 'input', type: 'text', value: String(settings.port), disabled: true, readonly: true }),
            el('div', { class: 'hint' }, '以实际监听端口为准；修改需重启程序。')
          ),
          el('div', { class: 'field span-2' },
            el('label', {}, 'AI 接口'),
            el('input', { class: 'input', type: 'text', value: settings.apiText, disabled: true, readonly: true }),
            el('div', { class: 'hint' }, '支持 DeepSeek 官方与中转站（Anthropic / OpenAI 兼容），在「连接」区块配置。')
          ),
          el('div', { class: 'field span-2' },
            el('label', { for: 'set-timeout' }, '单项超时（分钟）'),
            timeoutInput,
            el('div', { class: 'hint' }, 'AI 求解 / 生成文档单项最长等待时间，超时该项失败并继续下一项。')
          )
        )
      ),
      el('div', { class: 'panel-foot' },
        el('span', { class: 'small faint' }, '并发与账号策略由服务端控制；绿色版所有数据只存程序目录。'),
        el('button', {
          class: 'btn btn-primary', type: 'button',
          onclick: async function (e) {
            var btn = e.currentTarget;
            var timeoutMin = num(timeoutInput.value);
            if (timeoutMin < 1 || timeoutMin > 120) { toast('超时需在 1–120 分钟之间', 'warn'); timeoutInput.focus(); return; }
            var payload = {
              autoSubmit: autoCb.checked,
              reviewBeforeSubmit: reviewCb.checked,
              highAccuracy: highAccuracyOn,
              codeCommentMode: codeCommentSelect.value || 'ask',
              targetAccuracy: ACC_LEVELS[clamp(num(accRange.value), 0, ACC_LEVELS.length - 1)],
              timeoutMin: timeoutMin,
              // 真实服务端使用 engineTimeoutSec（秒），两个字段都发以兼容 mock / 真实服务
              engineTimeoutSec: timeoutMin * 60
            };
            setBtnBusy(btn, true);
            try {
              var res = await api('/api/settings', { method: 'POST', body: payload, timeout: 30000 });
              S.settings = normalizeSettings(res || payload);
              S.settingsLoaded = true;
              toast('设置已保存', 'ok');
              addLog('ok', '设置已更新');
              renderSettings();
            } catch (err) {
              toast('保存设置失败：' + errMsg(err), 'error');
            } finally {
              setBtnBusy(btn, false);
            }
          }
        }, '保存设置')
      )
    );
    grid.appendChild(settingsPanel);

    var right = el('div', { class: 'stack' });

    
    right.appendChild(el('div', { class: 'panel' },
      el('div', { class: 'panel-head' }, el('div', { class: 'panel-title' }, '数据与日志')),
      el('div', { class: 'panel-body stack' },
        el('div', { class: 'kv-list' },
          kv('数据目录', dataDirOf()),
          kv('日志目录', logDirOf()),
          kv('账密 / Cookie', secretEncryptionText()),
          kv('实时连接', S.sse.connected ? '正常' : '断开 / 重连中')
        ),
        el('div', { class: 'folder-grid' },
          el('button', { class: 'btn', type: 'button', onclick: function () { openFolder('data'); } }, '打开数据目录'),
          el('button', { class: 'btn', type: 'button', onclick: function () { openFolder('logs'); } }, '打开日志目录'),
          el('button', { class: 'btn', type: 'button', onclick: function () { openFolder('materials'); } }, '打开资料目录')
        )
      )
    ));

    /* --- 隐私说明 --- */
    right.appendChild(el('div', { class: 'panel' },
      el('div', { class: 'panel-head' }, el('div', { class: 'panel-title' }, '隐私说明')),
      el('div', { class: 'panel-body' },
        el('ul', { class: 'privacy-list' },
          el('li', {}, el('span', { class: 'ok' }, '✓'), el('span', {}, '学习通账密、Cookie 与 AI 接口 Key 使用 Windows DPAPI（CurrentUser）加密，仅本机可解密。')),
          el('li', {}, el('span', { class: 'ok' }, '✓'), el('span', {}, '所有数据只保存在程序目录（data\\），不写注册表、不写系统目录。')),
          el('li', {}, el('span', { class: 'ok' }, '✓'), el('span', {}, '界面不回显密码与 API Key，只显示「已保存 / 未设置」。')),
          el('li', {}, el('span', { class: 'ok' }, '✓'), el('span', {}, '除你配置的 AI 接口与学习通外，不连接其他外部服务；日志脱敏。')),
          el('li', {}, el('span', { class: 'ok' }, '✓'), el('span', {}, '只操作本人账号；作业内容与学术诚信责任由使用者承担。'))
        )
      )
    ));

    
    var clearActions = el('div', { class: 'clear-actions' });
    clearItems().forEach(function (item) {
      var btn = el('button', {
        class: 'btn btn-sm ' + (item.scope === 'all' ? 'btn-danger' : ''), type: 'button',
        onclick: function () { clearLocalData(item, btn); }
      }, item.scope === 'all' ? '清除全部数据' : '清除' + item.label);
      clearActions.appendChild(el('div', { class: 'clear-row' },
        el('span', { class: 'label' }, item.label + (item.desc ? ' — ' + item.desc : '')),
        btn
      ));
    });
    right.appendChild(el('div', { class: 'panel danger-zone' },
      el('div', { class: 'panel-head' }, el('div', { class: 'panel-title' }, '清除本地数据'),
        el('span', { class: 'small faint' }, '需二次确认')),
      el('div', { class: 'panel-body stack' },
        el('div', { class: 'small muted' }, '清除操作不可恢复。建议确认已保存好需要的作业产物后再操作。'),
        clearActions
      )
    ));

    grid.appendChild(right);
  }

  function kv(k, v) {
    return el('div', { class: 'kv' }, el('span', { class: 'k' }, k), el('span', { class: 'v small' }, v));
  }

  async function clearLocalData(item, btn) {
    var ok = await confirmDialog({
      title: '清除本地数据 · ' + item.label,
      body: el('div', {},
        el('p', {}, '即将清除：' + item.label + '。'),
        item.desc ? el('p', { class: 'muted' }, item.desc) : null,
        el('p', { class: 'callout callout-danger' }, '此操作不可恢复，请再次确认。')
      ),
      okText: '确认清除',
      danger: true
    });
    if (!ok) return;
    setBtnBusy(btn, true);
    try {
      var res = await api('/api/privacy/clear', { method: 'POST', body: { scope: item.scope }, timeout: 60000 });
      if (res && res.ok === false) throw new ApiError(res.error || '清除失败');
      toast('已清除：' + item.label, 'ok');
      addLog('warn', '已清除本地数据：' + item.label);
      if (item.scope === 'all' || item.scope === 'session') {
        S.works = [];
        S.selected.clear();
        S.boardSel = [];
        S.board = null;
        changeBoardCourse('', false);
        S.worksLoaded = false;
        if (item.scope === 'all') { resetRunState(); loadReviewFiles(); }
      }
      await refreshState({ silent: true });
      await loadPrivacy();
      renderWorks();
      renderConnect();
    } catch (err) {
      toast('清除失败：' + errMsg(err), 'error');
    } finally {
      setBtnBusy(btn, false);
    }
  }

  async function openFolder(which) {
    try {
      var res = await api('/api/open-folder', { method: 'POST', body: { path: which, which: which }, timeout: 30000 });
      if (res && res.ok === false) throw new ApiError(res.error || '打开文件夹失败');
      toast(res && res.note ? '已请求打开：' + res.note : '已打开文件夹：' + folderName(which), 'ok');
    } catch (err) {
      toast('打开文件夹失败：' + errMsg(err), 'error');
    }
  }

  async function loadReviewFiles() {
    var refresh = $('#files-refresh');
    var status = $('#files-status');
    var list = $('#files-list');
    if (!refresh || refresh.disabled) return;
    refresh.disabled = true;
    status.textContent = '正在读取本地文件…';
    try {
      var data = await api('/api/review-files');
      var files = data.files || [];
      clearNode(list);
      files.forEach(function (file) {
        var label = file.name.replace(/-[a-f0-9-]{36}\.docx$/i, '.docx');
        list.appendChild(el('li', { class: 'files-row' },
          el('div', { class: 'files-info' }, el('strong', {}, label),
            el('span', { class: 'hint' }, new Date(file.updatedAt).toLocaleString() + ' · ' + Math.max(1, Math.round(file.size / 102.4) / 10) + ' KB')),
          el('a', { class: 'btn', href: '/api/review-files/download?file=' + encodeURIComponent(file.name), 'aria-label': '下载 ' + label }, '下载 Word')));
      });
      list.hidden = !files.length;
      status.textContent = files.length ? '共 ' + files.length + ' 份 Word' : '还没有复习 Word。请先在平台的复习题库中导出。';
    } catch (err) {
      clearNode(list);
      list.hidden = true;
      status.textContent = '读取文件失败：' + errMsg(err);
    } finally {
      refresh.disabled = false;
    }
  }

  function folderName(which) {
    return ({ data: '数据目录', logs: '日志目录', materials: '资料目录', exports: 'Word 导出目录' })[which] || which;
  }

  
  S.cxSub = 'sec-board';

  var VIEW_OF_SECTION = {
    'sec-connect': 'cx',
    'sec-board': 'cx',
    'sec-run': 'cx',
    'sec-export': 'cx',
    'sec-zhs': 'zhs',
    'sec-yiban': 'yiban',
    'sec-skills': 'settings',
    'sec-settings': 'settings',
    top: 'cx',
  };

  function setView(name, opts) {
    opts = opts || {};
    var views = $$('.view');
    var found = false;
    views.forEach(function (v) {
      var on = v.dataset.view === name;
      if (on) found = true;
      v.hidden = !on;
    });
    if (!found) {
      // 旧版本可能把视图记成了已被合并的页面（如 skills），回退到总览
      views.forEach(function (v) { v.hidden = v.dataset.view !== 'overview'; });
      $$('.view-tab').forEach(function (btn) {
        if (btn.dataset.view === 'overview') btn.setAttribute('aria-current', 'true');
        else btn.removeAttribute('aria-current');
      });
      S.view = 'overview';
      try { localStorage.setItem('chaoxing.view', 'overview'); } catch (e) {  }
      return;
    }
    $$('.view-tab').forEach(function (btn) {
      var on = btn.dataset.view === name;
      if (on) btn.setAttribute('aria-current', 'true');
      else btn.removeAttribute('aria-current');
    });
    S.view = name;
    try { localStorage.setItem('chaoxing.view', name); } catch (e) {  }
    if (name === 'overview') { renderOverview(); loadReviewFiles(); }
    if (name === 'cx') setCxSub(S.cxSub || 'sec-board');
    if (name === 'zhs' && !S.studia) loadStudia(false);
    if (name === 'yiban' && !S.yiban) loadYiban(false);
    if (name === 'ityxb') {
      loadReviewExport('ityxb', false);
      if (!S.ityxb) loadItyxb(false);
    }
    if (name === 'yuketang') {
      loadReviewExport('yuketang', false);
      if (!S.yuketang) loadYuketang(false);
    }
    if (!opts.keepScroll) window.scrollTo({ top: 0, behavior: opts.smooth === false ? 'auto' : 'smooth' });
  }

  function setCxSub(id) {
    S.cxSub = id || 'sec-board';
    
    $$('#view-cx > .section').forEach(function (sec) { sec.hidden = false; });
    $$('.sub-tab').forEach(function (btn) {
      if (btn.dataset.sub === S.cxSub) btn.setAttribute('aria-current', 'true');
      else btn.removeAttribute('aria-current');
    });
    try { localStorage.setItem('chaoxing.cxsub', S.cxSub); } catch (e) {  }
    loadReviewExport('cx', false);
    if (S.cxSub === 'sec-connect') renderConnect(true);
  }

  function scrollToSection(id) {
    var view = VIEW_OF_SECTION[id];
    if (view === 'cx' && document.getElementById(id)) {
      if (S.view !== 'cx') setView('cx', { keepScroll: true });
      setCxSub(id);
      var target = document.getElementById(id);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    var node = document.getElementById(id);
    if (view && S.view !== view) {
      setView(view, { keepScroll: true });
      window.scrollTo({ top: 0, behavior: 'auto' });
      return;
    }
    if (node) node.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function bindChrome() {
    if ($('#files-refresh')) $('#files-refresh').onclick = loadReviewFiles;
    if ($('#files-open')) $('#files-open').onclick = function () { openFolder('exports'); };
    if ($('#ov-refresh-board')) $('#ov-refresh-board').onclick = function () { loadBoard(true); };
    if ($('#ov-goto-run')) $('#ov-goto-run').onclick = function () { setView('cx'); setCxSub('sec-run'); };
    if ($('#ov-goto-run-hero')) $('#ov-goto-run-hero').onclick = function () { setView('cx'); setCxSub('sec-run'); };
    if ($('#ov-goto-cx')) $('#ov-goto-cx').onclick = function () { setView('cx'); setCxSub('sec-board'); };
    $$('.flow-step').forEach(function (step) {
      step.style.cursor = 'pointer';
      step.addEventListener('click', function () {
        var key = step.dataset.flow;
        var target = key === 'confirm' ? 'sec-run' : ('sec-' + key);
        scrollToSection(target === 'sec-connect' ? 'sec-connect' : target);
      });
    });
    $$('.view-tab').forEach(function (btn) {
      btn.addEventListener('click', function () { setView(btn.dataset.view); });
    });

    document.addEventListener('click', function (e) {
      var g = e.target && e.target.closest ? e.target.closest('[data-goto]') : null;
      if (!g) return;
      e.preventDefault();
      setView(g.dataset.goto);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    $$('.sub-tab').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (S.view !== 'cx') setView('cx', { keepScroll: true });
        setCxSub(btn.dataset.sub);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });
    $$('.quick-link[data-anchor]').forEach(function (btn) {
      btn.addEventListener('click', function () { scrollToSection(btn.dataset.anchor); });
    });
    var refreshBtn = $('#refresh-state');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', async function () {
        setBtnBusy(refreshBtn, true);
        try {
          var st = await refreshState({ silent: false });
          if (st) {
            await Promise.all([loadPrivacy(), loadSettings()]);
            if (isLoggedIn()) await Promise.all([loadWorks(true), loadBoard(true)]);
            toast('状态已刷新', 'ok');
          }
        } finally {
          setBtnBusy(refreshBtn, false);
        }
      });
    }
    var refreshWorksBtn = $('#btn-refresh-works');
    if (refreshWorksBtn) {
      refreshWorksBtn.addEventListener('click', function () { refreshWorks(refreshWorksBtn); });
    }
    var refreshBoardBtn = $('#btn-refresh-board');
    if (refreshBoardBtn) {
      refreshBoardBtn.addEventListener('click', async function () {
        setBtnBusy(refreshBoardBtn, true);
        try {
          await loadBoard(true);
        } finally {
          setBtnBusy(refreshBoardBtn, false);
        }
      });
    }
    window.addEventListener('unhandledrejection', function (e) {
      var msg = e && e.reason ? (e.reason.message || String(e.reason)) : '未知错误';
      toast('发生未处理的错误：' + msg, 'error');
    });
  }


  S.studia = null;
  S.studiaError = '';
  S.studiaPlatform = 'zhs';
  S.studiaCourses = {};
  S.studiaTasks = null;
  S.studiaTaskCourse = '';
  S.studiaQr = null;
  S.studiaPollTimer = 0;

  function studiaPlatformName(id) {
    return id === 'mooc' ? '职教云' : '智慧树';
  }

  async function loadStudia(force) {
    try {
      var st = await api('/api/studia/status', { timeout: 15000 });
      S.studia = st;
      S.studiaError = '';
      renderStudiaStatus();
      if (st && st.running) {
        await Promise.all([loadStudiaState(), loadStudiaCourses(S.studiaPlatform)]);
      } else {
        renderStudiaPlatforms(null);
      }
    } catch (e) {
      S.studiaError = errMsg(e);
      renderStudiaStatus();
    }
  }

  async function loadStudiaState() {
    try {
      var st = await api('/api/studia/state', { timeout: 20000 });
      S.studiaState = st;
      renderStudiaPlatforms(st);
    } catch (e) {
      S.studiaState = null;
      renderStudiaPlatforms(null, errMsg(e));
    }
  }

  function renderStudiaStatus() {
    var host = $('#studia-status');
    if (!host) return;
    clearNode(host);
    var st = S.studia;
    var panel = el('div', { class: 'panel' });
    var head = el('div', { class: 'panel-head' },
      el('div', { class: 'panel-title', text: '后端状态' }),
      el('div', { class: 'panel-sub', text: 'studia（Python）由本程序托管，固定端口 8720，仅本机可访问' })
    );
    var body = el('div', { class: 'panel-body' });
    if (S.studiaError) {
      body.appendChild(el('div', { class: 'callout callout-danger' }, el('div', { class: 'callout-icon', text: '!' }), el('div', { class: 'callout-body', text: S.studiaError })));
    } else if (!st) {
      body.appendChild(el('p', { class: 'muted', text: '读取中…' }));
    } else {
      var running = Boolean(st.running);
      body.appendChild(el('div', { class: 'kv-list' },
        el('div', { class: 'kv' }, el('span', { class: 'k', text: '状态' }), el('span', { class: 'v', text: running ? '运行中' : '未启动' })),
        el('div', { class: 'kv' }, el('span', { class: 'k', text: '端口' }), el('span', { class: 'v mono', text: String(st.port || 8720) })),
        el('div', { class: 'kv' }, el('span', { class: 'k', text: '目录' }), el('span', { class: 'v mono', text: st.root || '-' }))
      ));
      if (st.error) body.appendChild(el('p', { class: 'hint', text: '上次错误：' + st.error }));
      body.appendChild(el('div', { class: 'row', style: 'margin-top:10px' },
        el('button', { class: 'btn btn-sm', text: running ? '重启后端' : '启动后端', onclick: function (ev) { studiaStart(ev.currentTarget); } }),
        el('button', { class: 'btn btn-sm', text: '停止后端', disabled: !running, onclick: function (ev) { studiaStop(ev.currentTarget); } }),
        running && st.url ? el('a', { class: 'btn btn-sm btn-ink', href: st.url, target: '_blank', rel: 'noreferrer', text: '打开 studia 控制台' }) : null
      ));
    }
    panel.appendChild(head);
    panel.appendChild(body);
    host.appendChild(panel);
  }

  async function studiaStart(btn) {
    setBtnBusy(btn, true, '启动中…');
    try {
      var r = await api('/api/studia/start', { method: 'POST', timeout: 90000 });
      toast('studia 后端已启动', 'success');
      S.studia = r;
      await loadStudia(true);
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      renderStudiaStatus();
    }
  }

  async function studiaStop(btn) {
    setBtnBusy(btn, true, '停止中…');
    try {
      await api('/api/studia/stop', { method: 'POST', timeout: 20000 });
      toast('已停止 studia 后端');
      await loadStudia(true);
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      renderStudiaStatus();
    }
  }

  function renderStudiaPlatforms(state, error) {
    var host = $('#studia-platforms');
    if (!host) return;
    clearNode(host);
    if (!state || !state.platforms) {
      if (error) host.appendChild(el('div', { class: 'callout callout-danger' }, el('div', { class: 'callout-icon', text: '!' }), el('div', { class: 'callout-body', text: error })));
      return;
    }
    state.platforms.forEach(function (p) {
      var logged = Boolean(p.logged_in);
      var panel = el('div', { class: 'panel' });
      panel.appendChild(el('div', { class: 'panel-head' },
        el('div', { class: 'panel-title', text: p.name + '（' + (p.login === 'qr' ? '扫码登录' : '浏览器登录') + '）' }),
        el('div', { class: 'panel-sub', text: logged ? '已登录' : '未登录' })
      ));
      var body = el('div', { class: 'panel-body' });
      body.appendChild(el('div', { class: 'row' },
        el('span', { class: 'chip ' + (logged ? 'chip-green' : 'chip-orange'), text: logged ? '已登录' : '未登录' }),
        el('span', { class: 'spacer' }),
        el('button', { class: 'btn btn-sm', text: logged ? '刷新课程' : '登录', onclick: function (ev) { studiaLoginOrCourses(p, ev.currentTarget); } })
      ));
      if (!logged && p.login === 'mooc') {
        body.appendChild(el('p', { class: 'hint', text: '职教云需要在本机默认浏览器完成 SSO；点「登录」后按提示操作，再回来刷新。' }));
      }
      if (S.studiaQr && S.studiaQr.platform === (p.id === 'mooc' ? 'mooc' : 'zhs')) {
        var wrap = el('div', { class: 'row', style: 'gap:14px;align-items:flex-start;margin-top:10px' });
        wrap.appendChild(el('img', { src: S.studiaQr.qr, alt: '登录二维码', width: 168, height: 168, style: 'border:2.5px solid var(--ink);border-radius:12px;background:#fff' }));
        wrap.appendChild(el('div', null,
          el('p', { class: 'small', text: '用「' + p.name + '」App 扫码，完成后这里会自动刷新。' }),
          el('p', { class: 'small faint', text: '状态：' + (S.studiaQr.status || 'waiting') })
        ));
        body.appendChild(wrap);
      }
      panel.appendChild(body);
      host.appendChild(panel);
    });
  }

  async function studiaLoginOrCourses(p, btn) {
    if (p.logged_in) return loadStudiaCourses(p.id);
    setBtnBusy(btn, true, '登录中…');
    try {
      var r = await api('/api/studia/login', { method: 'POST', body: { platform: p.id }, timeout: 60000 });
      if (r && r.qr) {
        S.studiaQr = { platform: p.id, qr: r.qr, id: r.id, status: 'waiting' };
        renderStudiaPlatforms(S.studiaState);
        studiaPoll(p.id, r.id);
      } else {
        toast('已发起登录，请查看浏览器提示');
        setTimeout(function () { loadStudiaState(); }, 3000);
      }
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBtnBusy(btn, false);
    }
  }

  function studiaPoll(platform, id) {
    clearTimeout(S.studiaPollTimer);
    var started = Date.now();
    var tick = async function () {
      if (Date.now() - started > 180000) { S.studiaQr = null; return; }
      try {
        var r = await api('/api/studia/login?platform=' + encodeURIComponent(platform) + '&id=' + encodeURIComponent(id), { timeout: 15000 });
        var status = (r && (r.status || r.state)) || 'waiting';
        if (S.studiaQr) S.studiaQr.status = status;
        renderStudiaPlatforms(S.studiaState);
        if (status === 'done') {
          S.studiaQr = null;
          toast('登录成功', 'success');
          await loadStudiaState();
          return;
        }
        if (status === 'failed') {
          S.studiaQr = null;
          toast('登录失败，请重试', 'error');
          return;
        }
      } catch (e) {
        
      }
      S.studiaPollTimer = setTimeout(tick, 2200);
    };
    S.studiaPollTimer = setTimeout(tick, 1500);
  }

  async function loadStudiaCourses(platform) {
    S.studiaPlatform = platform || S.studiaPlatform;
    try {
      var r = await api('/api/studia/courses?platform=' + encodeURIComponent(S.studiaPlatform), { timeout: 40000 });
      S.studiaCourses[S.studiaPlatform] = (r && r.courses) || [];
      S.studiaTasks = null;
      renderStudiaCourses();
      renderStudiaTasks();
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  }

  function renderStudiaCourses() {
    var host = $('#studia-courses');
    if (!host) return;
    clearNode(host);
    var list = S.studiaCourses[S.studiaPlatform] || [];
    var panel = el('div', { class: 'panel' });
    panel.appendChild(el('div', { class: 'panel-head' },
      el('div', { class: 'panel-title', text: '课程（' + studiaPlatformName(S.studiaPlatform) + '）' }),
      el('div', { class: 'panel-sub', text: '点课程查看任务；生成答案只写到本地预览目录，不会交卷' })
    ));
    var body = el('div', { class: 'panel-body' });
    if (!list.length) {
      body.appendChild(el('p', { class: 'muted', text: '还没有课程。先在上一张卡片登录，或点「刷新」重试。' }));
    } else {
      var grid = el('div', { class: 'board-summary' });
      list.slice(0, 30).forEach(function (c) {
        var card = el('button', { class: 'board-stat', type: 'button', onclick: function () { loadStudiaTasks(c.id); } },
          el('span', { class: 'board-kind work', text: c.platform || studiaPlatformName(S.studiaPlatform) }),
          el('b', { text: String(c.progress == null ? '—' : c.progress) + (c.progress == null ? '' : '%') }),
          el('span', { class: 'board-meta', text: c.name || c.title || c.id })
        );
        grid.appendChild(card);
      });
      body.appendChild(grid);
    }
    panel.appendChild(body);
    host.appendChild(panel);
  }

  async function loadStudiaTasks(courseId) {
    S.studiaTaskCourse = courseId;
    try {
      toast('正在读取任务…');
      var r = await api('/api/studia/tasks?platform=' + encodeURIComponent(S.studiaPlatform) + '&course=' + encodeURIComponent(courseId), { timeout: 60000 });
      S.studiaTasks = (r && (r.tasks || r.items)) || [];
      renderStudiaTasks();
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  }

  function renderStudiaTasks() {
    var host = $('#studia-tasks');
    if (!host) return;
    clearNode(host);
    if (!S.studiaTasks) return;
    var panel = el('div', { class: 'panel' });
    panel.appendChild(el('div', { class: 'panel-head' },
      el('div', { class: 'panel-title', text: '任务（' + S.studiaTasks.length + '）' }),
      el('div', { class: 'panel-sub', text: '勾选后点「生成答案」，只做本地预览' })
    ));
    var body = el('div', { class: 'panel-body' });
    if (!S.studiaTasks.length) body.appendChild(el('p', { class: 'muted', text: '这门课没有可作答的任务。' }));
    var picked = {};
    S.studiaTasks.forEach(function (t) {
      var row = el('label', { class: 'work-row' },
        el('input', { type: 'checkbox', onchange: function (ev) { picked[t.id] = ev.target.checked; } }),
        el('span', { class: 'work-main' },
          el('span', { class: 'work-name', text: t.name || t.title || t.id }),
          el('span', { class: 'work-meta' },
            el('span', { class: 'chip chip-blue', text: t.category || '任务' }),
            el('span', { class: 'chip ' + (t.status === '已完成' ? 'chip-green' : 'chip-orange'), text: t.status || '待做' })
          )
        )
      );
      body.appendChild(row);
    });
    body.appendChild(el('div', { class: 'row', style: 'margin-top:10px' },
      el('button', {
        class: 'btn btn-sm btn-primary', text: '生成答案（不交卷）',
        onclick: function (ev) { studiaAnswer(picked, ev.currentTarget); },
      })
    ));
    panel.appendChild(body);
    host.appendChild(panel);
  }

  async function studiaAnswer(picked, btn) {
    var ids = Object.keys(picked).filter(function (k) { return picked[k]; });
    if (!ids.length) return toast('先勾选要生成答案的任务', 'error');
    setBtnBusy(btn, true, '提交中…');
    try {
      var r = await api('/api/studia/jobs', {
        method: 'POST',
        timeout: 30000,
        body: { platform: S.studiaPlatform, type: 'answer', course: S.studiaTaskCourse, tasks: ids, autoSubmit: false },
      });
      toast('已创建任务，去 studia 控制台看进度');
      if (r && r.url) window.open(r.url, '_blank');
      await loadStudia(true);
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBtnBusy(btn, false);
    }
  }

  
  S.yiban = null;
  S.yibanError = '';
  S.yibanDraft = { account: '', password: '', code: '' };

  async function loadYiban(force) {
    try {
      var st = await api('/api/yiban/status', { timeout: 20000 });
      S.yiban = st;
      S.yibanError = '';
      renderYiban();
    } catch (e) {
      S.yibanError = errMsg(e);
      renderYiban();
    }
  }

  function yibanTaskLabel(k) {
    return { checkin: '签到', like: '点赞', mmComment: '喵喵评论', post: 'AI 发帖' }[k] || k;
  }

  function renderYiban() {
    var st = S.yiban;
    var logHost = $('#yiban-login');
    var stHost = $('#yiban-status');
    var cfgHost = $('#yiban-config');
    if (!logHost || !stHost || !cfgHost) return;

    clearNode(stHost);
    var panel = el('div', { class: 'panel' });
    panel.appendChild(el('div', { class: 'panel-head' },
      el('div', { class: 'panel-title', text: '易班账号' }),
      el('div', { class: 'panel-sub', text: '登录态保存在 data\\yiban，密码不落盘' })
    ));
    var body = el('div', { class: 'panel-body' });
    if (S.yibanError) {
      body.appendChild(el('div', { class: 'callout callout-danger' }, el('div', { class: 'callout-icon', text: '!' }), el('div', { class: 'callout-body', text: S.yibanError })));
    }
    var accs = (st && st.accounts) || [];
    // 兜底去重：历史缓存/重复渲染可能留下多张网薪卡
    var dupes = document.querySelectorAll('[data-role="yiban-money"]');
    for (var di = 0; di < dupes.length; di++) { if (dupes[di].parentNode) dupes[di].parentNode.removeChild(dupes[di]); }
    
    var mny = (st && st.money) || {};
    body.appendChild(el('div', { class: 'run-status', dataset: { role: 'yiban-money' }, style: 'margin-bottom:12px' },
      el('div', { class: 'row', style: 'gap:14px;align-items:center;flex-wrap:wrap' },
        el('div', {},
          el('div', { class: 'small faint', text: '当前网薪' }),
          el('div', { style: 'font-size:32px;font-weight:800;line-height:1.1', text: mny.value == null ? '—' : String(mny.value) })
        ),
        el('span', { class: 'spacer' }),
        el('button', { class: 'btn btn-sm', text: '刷新网薪', onclick: function (ev) { yibanMoney(ev.currentTarget); } }),
        el('button', { class: 'btn btn-sm btn-primary', text: '刷满网薪', onclick: function (ev) { yibanMaximize(ev.currentTarget); } })
      ),
      mny.account ? el('div', { class: 'small faint', text: '账号 ' + mny.account + (mny.value == null ? '（暂时读不到，可能登录态失效）' : '') }) : null
    ));
    if (!accs.length) body.appendChild(el('p', { class: 'muted', text: '还没有登录过易班。在下面填账号密码登录一次即可。' }));
    accs.forEach(function (a) {
      body.appendChild(el('div', { class: 'row', style: 'margin:6px 0' },
        el('span', { class: 'chip ' + (a.loggedIn ? 'chip-green' : 'chip-orange'), text: a.loggedIn ? '已登录' : '未登录' }),
        el('strong', { text: a.account }),
        a.ageHours != null ? el('span', { class: 'small faint', text: a.ageHours + ' 小时前保存' }) : null,
        el('span', { class: 'spacer' }),
        el('button', { class: 'btn btn-sm', text: '退出', onclick: function () { yibanLogout(a.account); } })
      ));
    });
    if (st && st.lastRun) {
      var lr = st.lastRun;
      var lrItems = lr.mode === 'maximize' && lr.rounds && lr.rounds.length
        ? '刷满 ' + lr.rounds.length + ' 轮：' + lr.rounds.map(function (x) { return x.before + '→' + x.after; }).join('、')
        : (lr.items || []).map(function (x) { return x.name + (x.ok ? '✓' : '✗'); }).join('、') || '-';
      body.appendChild(el('div', { class: 'kv-list', style: 'margin-top:10px' },
        el('div', { class: 'kv' }, el('span', { class: 'k', text: '最近运行' }), el('span', { class: 'v', text: fmtTime(lr.endedAt || lr.startedAt) })),
        el('div', { class: 'kv' }, el('span', { class: 'k', text: '结果' }), el('span', { class: 'v', text: lrItems })),
        el('div', { class: 'kv' }, el('span', { class: 'k', text: '网薪' }), el('span', { class: 'v', text: (lr.startMoney != null ? lr.startMoney + ' → ' : '') + (lr.money == null ? '未知' : String(lr.money)) + (lr.startMoney != null && lr.money != null ? '（+' + (lr.money - lr.startMoney) + '）' : '') }))
      ));
    }
    panel.appendChild(body);
    stHost.appendChild(panel);

    clearNode(logHost);
    var lp = el('div', { class: 'panel' });
    lp.appendChild(el('div', { class: 'panel-head' },
      el('div', { class: 'panel-title', text: '登录' }),
      el('div', { class: 'panel-sub', text: '第一次登录要过数美点选验证码：程序会打开 Edge，你点完即可' })
    ));
    var lb = el('div', { class: 'panel-body' });
    var accInput = el('input', { class: 'input', id: 'yiban-account', placeholder: '易班账号（手机号）', value: S.yibanDraft.account });
    var pwdInput = el('input', { class: 'input', id: 'yiban-password', type: 'password', placeholder: '易班密码' });
    lb.appendChild(el('div', { class: 'form-grid' },
      el('div', { class: 'field' }, el('label', { text: '账号' }), accInput),
      el('div', { class: 'field' }, el('label', { text: '密码' }), pwdInput)
    ));
    lb.appendChild(el('div', { class: 'row', style: 'margin-top:10px' },
      el('button', { class: 'btn btn-primary', text: '登录易班', onclick: function (ev) { yibanLogin(ev.currentTarget); } }),
      el('span', { class: 'small faint', text: '会打开一个受控 Edge 窗口完成验证码，登录成功后可以关掉' })
    ));

    var lg = st && st.login;
    if (lg && lg.phase === 'sms') {
      lb.appendChild(el('div', { class: 'callout callout-warn', style: 'margin-top:10px' },
        el('div', { class: 'callout-icon', text: '!' }),
        el('div', { class: 'callout-body' },
          el('strong', { text: '新设备登录，需要短信验证码' }),
          el('p', { class: 'small', text: '已发送到 ' + (lg.phone || '绑定手机') + '（没收到可点「重新发送」）' }),
          el('div', { class: 'row' },
            el('input', { class: 'input', id: 'yiban-sms', placeholder: '短信验证码', style: 'max-width:180px' }),
            el('button', { class: 'btn btn-sm', text: '重新发送', onclick: function (ev) { yibanSendSms(ev.currentTarget); } }),
            el('button', { class: 'btn btn-sm btn-primary', text: '确认', onclick: function (ev) { yibanSubmitSms(ev.currentTarget); } })
          )
        )
      ));
    }
    if (lg && lg.error) lb.appendChild(el('p', { class: 'hint', text: '登录失败：' + lg.error }));
    lp.appendChild(lb);
    logHost.appendChild(lp);

    clearNode(cfgHost);
    var cp = el('div', { class: 'panel' });
    cp.appendChild(el('div', { class: 'panel-head' },
      el('div', { class: 'panel-title', text: '任务设置' }),
      el('div', { class: 'panel-sub', text: '已内置默认值（学院-机电工程学院 / 校园大杂烩）；组织或版块留空会自动用第一个。不确定就点「读取组织 / 版块」' })
    ));
    var cb = el('div', { class: 'panel-body' });
    var conf = (st && st.config) || {};
    var tasks = conf.tasks || {};
    var limits = conf.limits || {};
    var f1 = el('input', { class: 'input', id: 'yiban-post-type', placeholder: '学院-机电工程学院', value: conf.postType || '' });
    var f2 = el('input', { class: 'input', id: 'yiban-post-board', placeholder: '校园大杂烩（留空取第一个）', value: conf.postBoard || '' });
    var f3 = el('input', { class: 'input', id: 'yiban-title-pre', placeholder: '标题前缀，可空', value: conf.titlePre || '' });
    cb.appendChild(el('div', { class: 'form-grid' },
      el('div', { class: 'field' }, el('label', { text: '发帖组织（类型-组织名）' }), f1),
      el('div', { class: 'field' }, el('label', { text: '发帖版块' }), f2),
      el('div', { class: 'field' }, el('label', { text: '标题前缀' }), f3)
    ));
    var toggles = el('div', { class: 'row', style: 'flex-wrap:wrap;gap:12px;margin-top:12px' });
    ['checkin', 'like', 'mmComment', 'post'].forEach(function (k) {
      toggles.appendChild(el('label', { class: 'row', style: 'gap:6px' },
        el('input', { type: 'checkbox', id: 'yiban-task-' + k, checked: tasks[k] !== false, 'data-task': k }),
        el('span', { class: 'small', text: yibanTaskLabel(k) })
      ));
    });
    cb.appendChild(toggles);
    cb.appendChild(el('div', { class: 'row', style: 'margin-top:12px' },
      el('label', { class: 'row', style: 'gap:6px' }, el('span', { class: 'small', text: '点赞上限' }), el('input', { class: 'input', id: 'yiban-limit-up', type: 'number', min: 0, max: 60, value: String(limits.up == null ? 30 : limits.up), style: 'width:90px' })),
      el('label', { class: 'row', style: 'gap:6px' }, el('span', { class: 'small', text: '评论上限' }), el('input', { class: 'input', id: 'yiban-limit-mm', type: 'number', min: 0, max: 10, value: String(limits.mm == null ? 5 : limits.mm), style: 'width:90px' })),
      el('label', { class: 'row', style: 'gap:6px' }, el('span', { class: 'small', text: '发帖篇数' }), el('input', { class: 'input', id: 'yiban-limit-post', type: 'number', min: 0, max: 5, value: String(limits.post == null ? 2 : limits.post), style: 'width:90px' })),
      el('label', { class: 'row', style: 'gap:6px' }, el('span', { class: 'small', text: '刷满轮数' }), el('input', { class: 'input', id: 'yiban-max-rounds', type: 'number', min: 2, max: 12, value: String(conf.maximizeRounds == null ? 6 : conf.maximizeRounds), style: 'width:90px' }))
    ));
    cb.appendChild(el('div', { class: 'row', style: 'margin-top:12px' },
      el('button', { class: 'btn btn-sm btn-primary', text: '保存设置', onclick: function (ev) { saveYibanConfig(ev.currentTarget); } }),
      el('button', { class: 'btn btn-sm', text: '读取组织 / 版块', onclick: function (ev) { yibanPeek(ev.currentTarget); } })
    ));
    cb.appendChild(el('div', { id: 'yiban-peek', class: 'small faint', style: 'margin-top:10px' }));
    cp.appendChild(cb);
    cfgHost.appendChild(cp);
  }

  async function yibanLogin(btn) {
    var account = (valOf('yiban-account') || '').trim();
    var password = valOf('yiban-password') || '';
    if (!account || !password) return toast('请填写易班账号和密码', 'error');
    S.yibanDraft.account = account;
    setBtnBusy(btn, true, '等待验证…');
    try {
      var r = await api('/api/yiban/login', { method: 'POST', body: { account: account, password: password }, timeout: 300000 });
      if (r && r.needSms) {
        toast('需要短信验证码', 'warn');
      } else {
        toast('登录成功', 'success');
      }
      if (r && r.status) S.yiban = r.status;
      renderYiban();
    } catch (e) {
      toast(errMsg(e), 'error');
      await loadYiban(true);
    } finally {
      setBtnBusy(btn, false);
    }
  }

  async function yibanSendSms(btn) {
    setBtnBusy(btn, true, '发送中…');
    try {
      await api('/api/yiban/sms', { method: 'POST', body: { action: 'send' }, timeout: 60000 });
      toast('已发送短信验证码');
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBtnBusy(btn, false);
    }
  }

  async function yibanSubmitSms(btn) {
    var code = (valOf('yiban-sms') || '').trim();
    if (!code) return toast('请输入短信验证码', 'error');
    setBtnBusy(btn, true, '验证中…');
    try {
      var r = await api('/api/yiban/sms', { method: 'POST', body: { action: 'verify', code: code }, timeout: 120000 });
      toast('登录成功', 'success');
      if (r && r.status) S.yiban = r.status;
      renderYiban();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBtnBusy(btn, false);
    }
  }

  async function yibanLogout(account) {
    try {
      await api('/api/yiban/logout', { method: 'POST', body: { account: account }, timeout: 20000 });
      toast('已退出');
      await loadYiban(true);
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  }

  async function saveYibanConfig(btn) {
    var tasks = {};
    ['checkin', 'like', 'mmComment', 'post'].forEach(function (k) {
      var box = document.getElementById('yiban-task-' + k);
      tasks[k] = box ? box.checked : true;
    });
    setBtnBusy(btn, true, '保存中…');
    try {
      await api('/api/yiban/config', {
        method: 'POST',
        timeout: 20000,
        body: {
          postType: valOf('yiban-post-type') || '',
          postBoard: valOf('yiban-post-board') || '',
          titlePre: valOf('yiban-title-pre') || '',
          tasks: tasks,
          limits: {
            up: num(valOf('yiban-limit-up'), 30),
            mm: num(valOf('yiban-limit-mm'), 5),
            post: num(valOf('yiban-limit-post'), 2),
          },
          maximizeRounds: num(valOf('yiban-max-rounds'), 6),
        },
      });
      toast('已保存易班设置', 'success');
      await loadYiban(true);
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBtnBusy(btn, false);
    }
  }

  async function yibanPeek(btn) {
    var host = document.getElementById('yiban-peek');
    setBtnBusy(btn, true, '读取中…');
    try {
      var r = await api('/api/yiban/peek', { timeout: 40000 });
      if (!host) return;
      clearNode(host);
      host.appendChild(el('p', { text: '网薪：' + (r.money == null ? '未知' : r.money) + '（账号 ' + r.account + '）' }));
      host.appendChild(el('p', { text: '组织（前 80 个，填「类型-组织名」）：' }));
      (r.orgs || []).slice(0, 12).forEach(function (o) {
        host.appendChild(el('p', { class: 'mono', text: o.type + '-' + o.name }));
      });
      if ((r.sampleBoards || []).length) {
        host.appendChild(el('p', { text: '第一个组织的版块：' + r.sampleBoards.map(function (b) { return b.name; }).join('、') }));
      }
      toast('已读取组织与版块');
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBtnBusy(btn, false);
    }
  }

  async function yibanRun(btn) {
    setBtnBusy(btn, true, '运行中…');
    try {
      var r = await api('/api/yiban/run', { method: 'POST', body: {}, timeout: 600000 });
      var items = (r && r.items) || [];
      toast('易班任务结束：' + items.map(function (x) { return x.name + (x.ok ? '✓' : '✗'); }).join(' '), 'success');
      await loadYiban(true);
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBtnBusy(btn, false);
    }
  }

  async function yibanMoney(btn) {
    setBtnBusy(btn, true, '查询中…');
    try {
      var acc = (S.yiban && S.yiban.money && S.yiban.money.account) || '';
      var r = await api('/api/yiban/money' + (acc ? '?account=' + encodeURIComponent(acc) : ''), { timeout: 20000 });
      if (S.yiban) S.yiban.money = { account: r.account || acc, value: r.money == null ? null : Number(r.money) };
      renderYiban();
      toast(r.money == null ? '读不到网薪：登录态可能已失效，请重新登录' : '当前网薪：' + r.money, r.money == null ? 'error' : 'success');
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBtnBusy(btn, false);
    }
  }

  async function yibanMaximize(btn) {
    var conf = (S.yiban && S.yiban.config) || {};
    var limits = conf.limits || {};
    var post = Number(limits.post == null ? 2 : limits.post);
    var rounds = Number(conf.maximizeRounds == null ? 6 : conf.maximizeRounds);
    var ok = await confirmDialog({
      title: '刷满网薪',
      body: '会重复执行已勾选的易班任务，最多 ' + rounds + ' 轮。\n每轮最多发 ' + post + ' 篇 AI 帖（间隔 ≥60 秒），点赞每 3 秒一次。\n连续 2 轮网薪不增长会自动停（说明到当日上限）。\n整个过程可能十几分钟到半小时，期间别关窗口。',
      okText: '开始刷满',
    });
    if (!ok) return;
    setBtnBusy(btn, true, '刷满中…');
    try {
      var acc = (S.yiban && S.yiban.money && S.yiban.money.account) || '';
      var r = await api('/api/yiban/maximize', { method: 'POST', body: { account: acc }, timeout: 3600000 });
      if (S.yiban) {
        S.yiban.lastRun = r;
        S.yiban.money = { account: r.account || acc, value: r.money == null ? null : Number(r.money) };
      }
      renderYiban();
      await loadYiban(true);
      toast('刷满完成：网薪 ' + r.startMoney + ' → ' + r.money + '（+' + ((r.money || 0) - (r.startMoney || 0)) + '）', 'success', 9000);
    } catch (e) {
      toast(errMsg(e), 'error', 9000);
      await loadYiban(true).catch(function () {});
    } finally {
      setBtnBusy(btn, false);
    }
  }

  function bindPlatformChrome() {
    var b1 = $('#btn-studia-start');
    if (b1) b1.addEventListener('click', function () { studiaStart(b1); });
    var b2 = $('#btn-studia-refresh');
    if (b2) b2.addEventListener('click', function () { loadStudia(true); });
    var b3 = $('#btn-yiban-refresh');
    if (b3) b3.addEventListener('click', function () { loadYiban(true); });
    var b4 = $('#btn-yiban-run');
    if (b4) b4.addEventListener('click', function () { yibanRun(b4); });
  }

  var REVIEW_EXPORTS = {
    cx: { root: '#export-course-body', endpoint: '/api/export' },
    ityxb: { root: '#ityxb-export-body', endpoint: '/api/ityxb/export' },
    yuketang: { root: '#yuketang-export-body', endpoint: '/api/yuketang/export' },
  };

  function reviewWordIcon() {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    ['M5 3.5h9.5L19 8v12.5H5z', 'M14.5 3.5V8H19M8.5 12h7M8.5 16h5'].forEach(function (d) {
      var path = document.createElementNS(ns, 'path');
      path.setAttribute('d', d);
      svg.appendChild(path);
    });
    return svg;
  }

  function getReviewExport(platform) {
    if (S.reviewExports[platform]) return S.reviewExports[platform];
    var config = REVIEW_EXPORTS[platform];
    var root = $(config.root);
    if (!root) return null;
    var id = 'review-course-' + platform;
    var sel = el('select', { id: id, class: 'input', aria: { describedby: id + '-meta' } });
    var meta = el('p', { class: 'hint review-meta', id: id + '-meta' });
    var refresh = el('button', { class: 'btn', type: 'button', text: '刷新本地记录' });
    var start = el('button', { class: 'btn btn-primary', type: 'button', text: '导出 Word' });
    var progress = el('progress', { class: 'review-progress', max: 1, hidden: true, aria: { label: 'Word 导出进度' } });
    var message = el('p', { class: 'review-status', role: 'status' });
    var download = el('a', { class: 'btn btn-ink', download: '', hidden: true, text: '下载 Word' });
    var state = { endpoint: config.endpoint, courses: [], loaded: false, loading: false, starting: false,
      listError: '', jobError: '', job: null, timer: 0, sel: sel, meta: meta, refresh: refresh, start: start,
      progress: progress, message: message, download: download };
    S.reviewExports[platform] = state;
    sel.addEventListener('change', function () { renderReviewExport(state); });
    refresh.addEventListener('click', function () { loadReviewExport(platform, true); });
    start.addEventListener('click', function () { startReviewExport(state); });
    root.appendChild(el('div', { class: 'review-card-grid' },
      el('div', { class: 'review-controls' },
        el('label', { class: 'field', for: id }, el('span', {}, '已归档课程'), sel),
        meta,
        el('div', { class: 'review-actions' }, refresh, start),
        progress, message, download),
      el('aside', { class: 'review-format' },
        el('span', { class: 'review-icon' }, reviewWordIcon()),
        el('h4', {}, '按知识点整理的 Word'),
        el('p', {}, '仅整理本机留存的题目，不登录平台、不开始作答，也不需要 API 密钥。答案留白：你可以自行填写，或将 Word 交给 DeepSeek Harness 等自选模型。'))
    ));
    updateReviewCourses(state);
    return state;
  }

  function selectedReviewCourse(state) {
    return state.courses.find(function (c) { return String(c.courseId) === state.sel.value; });
  }

  function updateReviewCourses(state) {
    var previous = state.sel.value;
    clearNode(state.sel);
    if (!state.courses.length) {
      state.sel.appendChild(el('option', { value: '', text: state.listError ? '无法读取课程' : state.loaded ? '暂无已归档课程' : '正在读取本地记录…' }));
      return;
    }
    state.courses.forEach(function (c) {
      state.sel.appendChild(el('option', { value: String(c.courseId), text: c.name || c.courseName || c.courseId }));
    });
    if (state.courses.some(function (c) { return String(c.courseId) === previous; })) state.sel.value = previous;
  }

  function renderReviewExport(state) {
    var course = selectedReviewCourse(state);
    var job = state.job;
    var running = state.starting || Boolean(job && job.status === 'running');
    state.sel.disabled = !state.courses.length;
    state.refresh.disabled = state.loading;
    state.start.disabled = !course || state.loading || running;
    var when = course && course.lastRecordedAt ? fmtDateTime(course.lastRecordedAt) : '';
    state.meta.textContent = course ? (course.recordCount || 0) + ' 条记录 · ' + (course.questionCount || 0) + ' 道题' + (when ? ' · 最近归档 ' + when : '') :
      state.loaded && !state.listError ? '还没有可导出的题目。通过本工具处理过的题目留下本地记录后，再来刷新。' : '';
    state.progress.hidden = !running;
    if (running) {
      if (job && job.total && !state.starting) {
        state.progress.max = job.total;
        state.progress.value = job.done || 0;
      } else state.progress.removeAttribute('value');
    }
    var prefix = job && job.courseName ? '「' + job.courseName + '」' : '';
    var text = state.listError || state.jobError || (state.loading ? '正在读取本地记录…' : state.starting ? '正在生成 Word…' :
      !job ? '' : job.status === 'done' ? prefix + 'Word 已生成。' : job.status === 'error' ? prefix + '导出失败：' + (job.error || job.note || '请重试') : prefix + (job.note || '正在整理题目…'));
    if (state.message.textContent !== text) state.message.textContent = text;
    state.message.classList.toggle('field-error', Boolean(state.listError || state.jobError || (job && job.status === 'error')));
    var docx = !state.starting && job && job.status === 'done' && job.files && job.files.docx;
    state.download.hidden = !docx;
    if (docx) state.download.href = state.endpoint + '/download?file=' + encodeURIComponent(docx);
    else state.download.removeAttribute('href');
  }

  async function loadReviewExport(platform, force) {
    var state = getReviewExport(platform);
    if (!state || state.loading || (state.loaded && !force)) return;
    state.loading = true;
    state.listError = '';
    renderReviewExport(state);
    try {
      var data = await api(state.endpoint + '/courses');
      state.courses = Array.isArray(data.courses) ? data.courses : [];
      state.loaded = true;
      if (!state.starting && !state.timer) state.job = data.job || null;
      if (state.job && state.job.status === 'running') pollReviewExport(state);
    } catch (err) {
      state.listError = '读取本地课程失败：' + errMsg(err);
    } finally {
      state.loading = false;
      updateReviewCourses(state);
      renderReviewExport(state);
    }
  }

  async function startReviewExport(state) {
    var course = selectedReviewCourse(state);
    if (!course || state.start.disabled) return;
    state.starting = true;
    state.jobError = '';
    renderReviewExport(state);
    try {
      var data = await api(state.endpoint + '/start', { method: 'POST', body: { courseId: String(course.courseId) } });
      state.job = data.job || { status: 'running', courseName: course.name || course.courseName };
      if (state.job.status === 'running') pollReviewExport(state);
    } catch (err) {
      state.jobError = '无法开始导出：' + errMsg(err);
      if (err.status === 409) {
        state.job = { status: 'running' };
        pollReviewExport(state);
      }
    } finally {
      state.starting = false;
      renderReviewExport(state);
    }
  }

  function pollReviewExport(state) {
    if (state.timer) return;
    state.timer = setTimeout(async function () {
      try {
        var data = await api(state.endpoint + '/status');
        state.job = data.job || null;
        state.jobError = '';
      } catch (err) {
        state.jobError = '暂时无法读取进度，将自动重试：' + errMsg(err);
      } finally {
        state.timer = 0;
        renderReviewExport(state);
        if (state.job && state.job.status === 'running') pollReviewExport(state);
        else if (state.job && state.job.status === 'done' && S.view === 'overview') loadReviewFiles();
      }
    }, 800);
  }

  S.ityxb = null;
  S.ityxbCourses = [];
  S.ityxbCourseId = '';
  S.ityxbWorks = [];
  S.ityxbSelected = new Set();
  S.ityxbJobs = [];
  S.ityxbTimer = 0;

  function ityxbChip(text, tone) {
    var map = { ok: 'green', warn: 'orange', bad: 'red', running: 'cyan' };
    return el('span', { class: 'chip' + (map[tone] ? ' chip-' + map[tone] : ''), text: text });
  }

  
  function ityxbWorkTone(status) {
    var n = Number(status);
    if (n === 1) return 'running';
    if (n === 4) return 'ok';
    if (n === 0) return 'warn';
    return '';
  }

  async function loadItyxb(force) {
    try {
      var st = await api('/api/ityxb/status');
      S.ityxb = st || {};
      
      if (S.ityxb.loggedIn && !(S.ityxb.user && (S.ityxb.user.name || S.ityxb.user.nickname))) {
        try {
          var me = await api('/api/ityxb/me');
          if (me && me.user) {
            S.ityxb.user = me.user;
            S.ityxb.displayName = me.displayName || '';
          }
        } catch (e) {  }
      }
      renderItyxb();
      if (S.ityxb.loggedIn) await loadItyxbCourses(force);
    } catch (e) {
      S.ityxb = { loggedIn: false, error: e.message };
      renderItyxb();
    }
    pollItyxb();
  }

  async function loadItyxbCourses(force) {
    try {
      var r = await api('/api/ityxb/courses');
      S.ityxbCourses = (r && r.courses) || [];
      if (!S.ityxbCourses.some(function (c) { return String(c.id) === S.ityxbCourseId; })) {
        S.ityxbCourseId = '';
        S.ityxbWorks = [];
        S.ityxbSelected.clear();
      }
      renderItyxb();
      if (S.ityxbCourseId) await loadItyxbWorks(S.ityxbCourseId, force);
    } catch (e) {
      S.ityxbCourses = [];
      S.ityxbError = e.message;
      if (/登录态已失效|请先登录|请登录/.test(e.message || '')) {
        S.ityxb = S.ityxb || {};
        S.ityxb.loggedIn = false;
        toast('传智登录已失效，请重新扫码或输密码登录', 'warn');
      }
      renderItyxb();
    }
  }

  async function loadItyxbWorks(courseId) {
    S.ityxbWorks = [];
    S.ityxbSelected.clear();
    var request = S.ityxbWorksRequest = {};
    renderItyxbWorks();
    if (!courseId) return;
    try {
      var r = await api('/api/ityxb/works?courseId=' + encodeURIComponent(courseId));
      if (S.ityxbCourseId !== courseId || S.ityxbWorksRequest !== request) return;
      S.ityxbWorks = (r && r.works) || [];
    } catch (e) {
      if (S.ityxbCourseId !== courseId || S.ityxbWorksRequest !== request) return;
      S.ityxbError = e.message;
    }
    renderItyxbWorks();
  }

  function renderItyxb() {
    renderItyxbStatus();
    renderItyxbLogin();
    renderItyxbWorks();
    renderItyxbJobs();
  }

  function renderItyxbStatus() {
    var root = $('#ityxb-status');
    if (!root) return;
    clearNode(root);
    var st = S.ityxb || {};
    var panel = el('div', { class: 'panel' }, el('div', { class: 'panel-head' }, el('h3', { text: '连接状态' })));
    var body = el('div', { class: 'panel-body' });
    var rows = el('div', { class: 'kv-list' });
    rows.appendChild(el('div', { class: 'kv' }, el('span', { text: '登录状态' }),
      el('span', { class: 'kv-v' },
        ityxbChip(st.loggedIn ? '已登录' : '未登录', st.loggedIn ? 'ok' : 'warn'))));
    if (st.user) {
      var u = st.user;
      if (u.name) rows.appendChild(el('div', { class: 'kv' }, el('span', { text: '姓名' }), el('span', { class: 'kv-v', text: u.name })));
      if (u.nickname && u.nickname !== u.name) rows.appendChild(el('div', { class: 'kv' }, el('span', { text: '昵称' }), el('span', { class: 'kv-v', text: u.nickname })));
      if (u.student_no) rows.appendChild(el('div', { class: 'kv' }, el('span', { text: '学号' }), el('span', { class: 'kv-v', text: u.student_no })));
      if (u.login_name) rows.appendChild(el('div', { class: 'kv' }, el('span', { text: '账号' }), el('span', { class: 'kv-v', text: u.login_name })));
      if (u.college_name) rows.appendChild(el('div', { class: 'kv' }, el('span', { text: '学校' }), el('span', { class: 'kv-v', text: u.college_name })));
    }
    if (st.savedAt) {
      rows.appendChild(el('div', { class: 'kv' }, el('span', { text: '保存时间' }),
        el('span', { class: 'kv-v', text: fmtTime(st.savedAt) })));
    }
    if (st.running) {
      rows.appendChild(el('div', { class: 'kv' }, el('span', { text: '任务' }),
        el('span', { class: 'kv-v' }, ityxbChip('运行中', 'running'))));
    }
    body.appendChild(rows);
    if (S.ityxbError) {
      body.appendChild(el('div', { class: 'callout callout-warn', text: S.ityxbError }));
    }
    body.appendChild(el('p', { class: 'hint', text: '站点：stu.ityxb.com（传智高校学习平台）。登录密码和 Cookie 只存在本机。支持微信扫码。' }));
    panel.appendChild(body);
    root.appendChild(panel);
  }

  function renderItyxbLogin() {
    var root = $('#ityxb-login');
    if (!root) return;
    clearNode(root);
    var st = S.ityxb || {};
    var panel = el('div', { class: 'panel' }, el('div', { class: 'panel-head' }, el('h3', { text: st.loggedIn ? '账号' : '登录' })));
    var body = el('div', { class: 'panel-body' });

    if (st.loggedIn) {
      var who = st.displayName || (st.user && (st.user.name || st.user.nickname)) || st.savedAccount || '';
      body.appendChild(el('p', { class: 'hint', text: who ? ('已登录：' + who + '，可以直接读取课程与作业。') : '已登录，可以直接读取课程与作业。' }));
      var acts = el('div', { class: 'row-actions' });
      var out = el('button', { class: 'btn btn-danger', type: 'button', text: '退出登录' });
      out.addEventListener('click', async function () {
        if (!(await confirmDialog({ title: '退出登录', message: '确定退出传智账号？', okText: '退出' }))) return;
        await api('/api/ityxb/logout', { method: 'POST', body: {} }).catch(function () {});
        S.ityxbCourses = []; S.ityxbWorks = []; S.ityxbCourseId = '';
        await loadItyxb(true);
        toast('已退出', 'ok');
      });
      acts.appendChild(out);
      body.appendChild(acts);
      panel.appendChild(body);
      root.appendChild(panel);
      return;
    }

    var account = el('input', { class: 'input', type: 'text', placeholder: '手机号 / 账号', value: (st.savedAccount || ''), autocomplete: 'username' });
    var password = el('input', { class: 'input', type: 'password', placeholder: '密码（不会回显）', autocomplete: 'current-password' });
    var btn = el('button', { class: 'btn btn-primary', type: 'button', text: '登录' });
    var err = el('div', { class: 'field-error', hidden: true });

    async function doLogin() {
      err.hidden = true;
      if (!account.value.trim() || !password.value) {
        err.textContent = '请填写账号和密码';
        err.hidden = false;
        return;
      }
      setBtnBusy(btn, true, '登录中…');
      try {
        await api('/api/ityxb/login', {
          method: 'POST',
          body: { account: account.value.trim(), password: password.value },
          timeout: 40000,
        });
        password.value = '';
        await loadItyxb(true);
        toast('传智登录成功', 'ok');
      } catch (e) {
        err.textContent = e.message;
        err.hidden = false;
      } finally {
        setBtnBusy(btn, false);
      }
    }
    btn.addEventListener('click', doLogin);
    password.addEventListener('keydown', function (e) { if (e.key === 'Enter') doLogin(); });

    body.appendChild(el('div', { class: 'form-grid' },
      el('label', { class: 'field' }, el('span', { text: '账号' }), account),
      el('label', { class: 'field' }, el('span', { text: '密码' }), password)));
    body.appendChild(err);
    body.appendChild(btn);

    
    var qrBox = el('div', { class: 'ityxb-qr', hidden: true });
    var qrBtn = el('button', { class: 'btn btn-ghost', type: 'button', text: '微信扫码登录' });
    var qrTip = el('p', { class: 'hint', text: '' });
    var qrTimer = null;
    async function startQr() {
      clearInterval(qrTimer);
      qrBtn.disabled = true;
      try {
        var r = await api('/api/ityxb/qr', { method: 'POST', body: {}, timeout: 30000 });
        clearNode(qrBox);
        qrBox.hidden = false;
        qrBox.appendChild(el('img', { src: r.url, alt: '微信登录二维码', class: 'ityxb-qr-img' }));
        qrTip.textContent = '请用微信扫一扫（60 秒内有效）';
        var deadline = Date.now() + 90000;
        qrTimer = setInterval(async function () {
          try {
            var s = await api('/api/ityxb/qr/status?id=' + encodeURIComponent(r.scene));
            if (s.status === 'ok') {
              clearInterval(qrTimer);
              qrBox.hidden = true;
              toast('传智微信登录成功', 'ok');
              await loadItyxb(true);
              return;
            }
            if (s.status === 'expired' || Date.now() > deadline) {
              clearInterval(qrTimer);
              qrTip.textContent = '二维码已过期，请重新获取';
              qrBtn.disabled = false;
              return;
            }
            if (s.message) qrTip.textContent = s.message;
          } catch (e) {
            
          }
        }, 2000);
      } catch (e) {
        qrTip.textContent = e.message;
      } finally {
        qrBtn.disabled = false;
      }
    }
    qrBtn.addEventListener('click', startQr);
    body.appendChild(el('div', { class: 'row-actions' }, qrBtn));
    body.appendChild(qrTip);
    body.appendChild(qrBox);

    panel.appendChild(body);
    root.appendChild(panel);
  }

  function renderItyxbWorks() {
    var root = $('#ityxb-works');
    if (!root) return;
    clearNode(root);
    if (!S.ityxb || !S.ityxb.loggedIn) return;

    var panel = el('div', { class: 'panel' }, el('div', { class: 'panel-head' },
      el('h3', { text: '课程与作业' })));
    var body = el('div', { class: 'panel-body' });

    var sel = el('select', { class: 'input', 'aria-label': '当前课程', disabled: !S.ityxbCourses.length },
      el('option', { value: '' }, S.ityxbCourses.length ? '请选择课程' : '暂无课程（先刷新）'));
    S.ityxbCourses.forEach(function (c) {
      var o = el('option', { value: String(c.id), text: c.name || String(c.id) });
      if (String(c.id) === String(S.ityxbCourseId)) o.selected = true;
      sel.appendChild(o);
    });
    sel.addEventListener('change', function () {
      S.ityxbCourseId = sel.value;
      loadItyxbWorks(S.ityxbCourseId);
    });

    var refresh = el('button', { class: 'btn', type: 'button', text: '刷新课程' });
    refresh.addEventListener('click', function () { loadItyxbCourses(true); });

    body.appendChild(el('div', { class: 'row-actions' }, sel, refresh));

    if (!S.ityxbWorks.length) {
      body.appendChild(el('p', { class: 'hint', text: S.ityxbCourseId ? '这门课下没有读到作业。' : '请先选择要显示的课程。' }));
    } else {
      var list = el('div', { class: 'work-list' });
      S.ityxbWorks.forEach(function (w) {
        var cb = el('input', { type: 'checkbox' });
        // 只有“未交卷/进行中”（status 0/1）能作答；已结束、待公布、已公布的不能选
        var canDo = (Number(w.status) === 0 || Number(w.status) === 1) && !w.isEnd;
        cb.disabled = !canDo;
        cb.checked = canDo && S.ityxbSelected.has(String(w.id));
        cb.addEventListener('change', function () {
          if (cb.checked) S.ityxbSelected.add(String(w.id));
          else S.ityxbSelected.delete(String(w.id));
          renderItyxbWorks();
        });
        var meta = el('div', { class: 'work-meta' });
        if (w.statusText) meta.appendChild(ityxbChip(w.statusText, ityxbWorkTone(w.status)));
        if (w.periodText && w.periodText !== w.statusText) meta.appendChild(el('span', { text: w.periodText }));
        meta.appendChild(el('span', { text: w.score === null || w.score === undefined ? '得分 --' : '得分 ' + w.score }));
        if (w.endTime) meta.appendChild(el('span', { text: '截止 ' + fmtDateTime(w.endTime) }));
        list.appendChild(el('label', { class: 'work-row' }, cb,
          el('div', { class: 'work-main' },
            el('span', { class: 'work-name', text: w.name || String(w.id) }),
            meta)));
      });
      body.appendChild(list);

      var start = el('button', { class: 'btn btn-primary', type: 'button', text: '开始作答选中（' + S.ityxbSelected.size + '）' });
      start.disabled = S.ityxbSelected.size === 0;
      start.addEventListener('click', startItyxbRun);
      body.appendChild(el('div', { class: 'row-actions' }, start));
      body.appendChild(el('p', { class: 'hint', text: '只自动处理支持的客观题。其余题目可用自选模型协助，请在传智自行补答和交卷。' }));
    }
    panel.appendChild(body);
    root.appendChild(panel);
  }

  async function startItyxbRun() {
    var works = S.ityxbWorks.filter(function (w) { return S.ityxbSelected.has(String(w.id)); });
    if (!works.length) return;
    var ok = await confirmDialog({
      title: '开始作答',
      message: '将用 AI 作答 ' + works.length + ' 个作业的客观题。只处理支持的题型；遇到其余题目时请在传智补答并交卷。确定开始吗？',
      okText: '开始',
    });
    if (!ok) return;
    try {
      await api('/api/ityxb/run', { method: 'POST', body: { works: works } });
      toast('已开始作答', 'ok');
      pollItyxb(true);
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  function renderItyxbJobs() {
    var root = $('#ityxb-jobs');
    if (!root) return;
    clearNode(root);
    if (!S.ityxbJobs.length) return;
    var panel = el('div', { class: 'panel' }, el('div', { class: 'panel-head' }, el('h3', { text: '作答进度' })));
    var body = el('div', { class: 'panel-body' });
    S.ityxbJobs.forEach(function (j) {
      var row = el('div', { class: 'job-row' });
      row.appendChild(el('div', { class: 'job-name', text: j.name || j.id }));
      var readyToSubmit = j.status === 'ready' && j.requiresManual === false && j.answered === j.total;
      var manual = j.status === 'manual' || j.requiresManual === true || (j.status === 'ready' && !readyToSubmit);
      var tone = j.status === 'done' ? 'ok' : j.status === 'failed' ? 'bad' : manual || j.status === 'ready' ? 'warn' : 'running';
      row.appendChild(ityxbChip(j.status === 'done' ? '已交卷' : j.status === 'failed' ? '失败' : manual ? '请在传智完成' : j.status === 'ready' ? '待确认' : '进行中', tone));
      row.appendChild(el('div', { class: 'hint', text: j.message || '' }));
      if (j.status === 'failed' && j.error) row.appendChild(el('div', { class: 'field-error', text: j.error }));
      if (j.total) row.appendChild(el('div', { class: 'hint', text: '已保存 ' + (j.answered || 0) + '/' + j.total }));
      if (manual && j.status !== 'done') {
        row.appendChild(el('a', { class: 'btn btn-sm', href: 'https://stu.ityxb.com/', target: '_blank', rel: 'noopener noreferrer' }, '打开传智'));
      }
      if (readyToSubmit && S.ityxb && !S.ityxb.running) {
        var submitBtn = el('button', { class: 'btn btn-primary btn-sm', type: 'button', text: '交卷' });
        submitBtn.addEventListener('click', async function () {
          var ok = await confirmDialog({
            title: '确认交卷',
            body: el('p', { text: '交卷后不能再修改答案（《' + (j.name || j.id) + '》）。确定现在交卷吗？' }),
            okText: '交卷',
            danger: true,
          });
          if (!ok) return;
          try {
            await api('/api/ityxb/submit', { method: 'POST', body: { id: j.id }, timeout: 60000 });
            toast('已交卷', 'ok');
            pollItyxb(true);
          } catch (e) {
            toast(e.message, 'error');
          }
        });
        row.appendChild(el('div', { class: 'row-actions' }, submitBtn));
      }
      body.appendChild(row);
    });
    if (S.ityxb.running) {
      var stop = el('button', { class: 'btn btn-danger', type: 'button', text: '停止' });
      stop.addEventListener('click', async function () {
        await api('/api/ityxb/stop', { method: 'POST', body: {} }).catch(function () {});
        toast('已请求停止，当前这一题做完后停下', 'warn');
      });
      body.appendChild(el('div', { class: 'row-actions' }, stop));
    }
    panel.appendChild(body);
    root.appendChild(panel);
  }

  
  function pollItyxb(force) {
    if (S.ityxbTimer) clearTimeout(S.ityxbTimer);
    S.ityxbTimer = setTimeout(async function () {
      try {
        var r = await api('/api/ityxb/jobs');
        S.ityxbJobs = (r && r.jobs) || [];
        var st = await api('/api/ityxb/status');
        S.ityxb = st || S.ityxb;
        renderItyxbJobs();
        renderItyxbStatus();
        var alive = S.ityxbJobs.some(function (j) { return j.status === 'running' || j.status === 'queued'; });
        if (alive || force) pollItyxb(false);
      } catch (e) {
        
      }
    }, 2000);
  }

  function bindItyxb() {
    var b = $('#btn-ityxb-refresh');
    if (b) b.addEventListener('click', function () { loadItyxb(true); });
  }

  
  async function loadYuketang(renderOnly) {
    if (S.yuketangBusy) return;
    S.yuketangBusy = true;
    try {
      S.yuketang = await api('/api/yuketang/status');
      S.yuketangError = '';
    } catch (e) {
      S.yuketangError = e.message;
    } finally {
      S.yuketangBusy = false;
      renderYuketang();
    }
  }

  function yktChip(text, tone) {
    return el('span', { class: 'chip chip-' + tone, text: text });
  }

  function renderYuketang() {
    var st = S.yuketang || {};
    var box = $('#yuketang-status');
    if (box) {
      clearNode(box);
      var rows = el('div', { class: 'kv-list' });
      rows.appendChild(el('div', { class: 'kv' }, el('span', { text: '登录状态' }),
        el('span', { class: 'kv-v' }, st.loggedIn ? yktChip('已登录', 'green') : yktChip('未登录', 'orange'))));
      if (st.user && (st.user.name || st.user.id)) {
        rows.appendChild(el('div', { class: 'kv' }, el('span', { text: '账号' }),
          el('span', { class: 'kv-v', text: String(st.user.name || st.user.id) })));
      }
      rows.appendChild(el('div', { class: 'kv' }, el('span', { text: '受控浏览器' }),
        el('span', { class: 'kv-v', text: '端口 ' + (st.port || 9352) })));
      box.appendChild(rows);
      if (S.yuketangError) box.appendChild(el('div', { class: 'callout callout-warn', text: S.yuketangError }));
      box.appendChild(el('p', { class: 'hint', text: '第一次使用：点右上角「打开登录页」，在浏览器里用微信扫码，然后点「检查登录」。' }));
    }

    var listRoot = $('#yuketang-classes');
    if (listRoot) {
      clearNode(listRoot);
      var cls = S.yuketangClasses || [];
      if (cls.length) {
        var list = el('div', { class: 'work-list' });
        cls.forEach(function (c) {
          var enter = el('button', { class: 'btn btn-ghost', type: 'button', text: c.onLesson ? '进入课堂' : '打开班级' });
          enter.addEventListener('click', async function () {
            setBtnBusy(enter, true, '打开中…');
            try {
              var r = await api('/api/yuketang/enter', { method: 'POST', body: { classroomId: c.id, lessonId: c.lessonId || '' }, timeout: 60000 });
              toast(r.message || '已打开班级页面', 'ok');
            } catch (e) {
              toast(e.message, 'error');
            } finally {
              setBtnBusy(enter, false);
            }
          });
          list.appendChild(el('div', { class: 'work-row' },
            el('span', { class: 'work-name', text: c.name || String(c.id) }),
            el('span', { class: 'hint', text: c.teacher || '' }),
            c.onLesson ? yktChip('正在上课', 'green') : yktChip('未开课', 'gray'),
            enter));
        });
        listRoot.appendChild(list);
      } else if (S.yuketangClassesLoaded) {
        listRoot.appendChild(el('p', { class: 'hint', text: '没有读到班级：确认已登录，再点「刷新班级」。' }));
      }
    }

    var qRoot = $('#yuketang-question');
    if (qRoot) {
      clearNode(qRoot);
      var q = S.yuketangQuestion;
      if (q && q.ok) {
        qRoot.appendChild(el('div', { class: 'answer-box' },
          el('div', { class: 'hint', text: '当前题目（' + (q.question.source || '') + '）' }),
          el('p', { text: q.question.text.slice(0, 800) }),
          (q.question.options || []).length ? el('ul', { class: 'opts' },
            q.question.options.map(function (o) { return el('li', { text: o.key + '. ' + o.text }); })) : null));
      } else if (q && !q.ok) {
        qRoot.appendChild(el('div', { class: 'callout callout-warn', text: q.message || '还没有读到题目' }));
      }
      if (S.yuketangAnswer && S.yuketangAnswer.message) {
        qRoot.appendChild(el('div', { class: 'callout callout-ok', text: S.yuketangAnswer.message }));
      }
    }
  }

  function bindYuketang() {
    var open = $('#btn-ykt-open');
    if (open) open.addEventListener('click', async function () {
      setBtnBusy(open, true, '打开中…');
      try {
        var r = await api('/api/yuketang/open', { method: 'POST', body: {}, timeout: 90000 });
        toast(r.message || '已打开登录页', 'ok');
      } catch (e) {
        toast(e.message, 'error');
      } finally {
        setBtnBusy(open, false);
      }
    });

    var check = $('#btn-ykt-check');
    if (check) check.addEventListener('click', async function () {
      setBtnBusy(check, true, '检查中…');
      try {
        var r = await api('/api/yuketang/check', { method: 'POST', body: {}, timeout: 60000 });
        toast(r.loggedIn ? '已检测到登录态' : (r.message || '还没有登录'), r.loggedIn ? 'ok' : 'warn');
        await loadYuketang(false);
      } catch (e) {
        toast(e.message, 'error');
      } finally {
        setBtnBusy(check, false);
      }
    });

    var clsBtn = $('#btn-ykt-classes');
    if (clsBtn) clsBtn.addEventListener('click', async function () {
      setBtnBusy(clsBtn, true, '读取中…');
      try {
        var r = await api('/api/yuketang/classes', { timeout: 60000 });
        S.yuketangClasses = r.classes || [];
        S.yuketangClassesLoaded = true;
        renderYuketang();
      } catch (e) {
        toast(e.message, 'error');
      } finally {
        setBtnBusy(clsBtn, false);
      }
    });

    var qBtn = $('#btn-ykt-question');
    if (qBtn) qBtn.addEventListener('click', async function () {
      setBtnBusy(qBtn, true, '读取中…');
      try {
        S.yuketangQuestion = await api('/api/yuketang/question', { timeout: 60000 });
        renderYuketang();
      } catch (e) {
        toast(e.message, 'error');
      } finally {
        setBtnBusy(qBtn, false);
      }
    });

    var aBtn = $('#btn-ykt-answer');
    if (aBtn) aBtn.addEventListener('click', async function () {
      if (!(await confirmDialog({ title: 'AI 作答', message: '将由 AI 读取当前题并自动点选答案，可能误点；确定继续？', okText: '继续' }))) return;
      setBtnBusy(aBtn, true, '作答中…');
      try {
        S.yuketangAnswer = await api('/api/yuketang/answer', { method: 'POST', body: {}, timeout: 180000 });
        toast(S.yuketangAnswer.message || '已作答', S.yuketangAnswer.ok ? 'ok' : 'error');
        renderYuketang();
        if (S.yuketangAnswer.ok) loadReviewExport('yuketang', true);
      } catch (e) {
        toast(e.message, 'error');
      } finally {
        setBtnBusy(aBtn, false);
      }
    });
  }

  async function boot() {
    if (S.booted) return;
    S.booted = true;
    // 学习通合并为一页：连接设置移到最后，技巧库并入「设置与隐私」。
    try {
      var cxView = document.getElementById('view-cx');
      var connSec = document.getElementById('sec-connect');
      if (cxView && connSec) cxView.appendChild(connSec);
      var skillsView = document.getElementById('view-skills');
      var settingsView = document.getElementById('view-settings');
      if (skillsView && settingsView) {
        while (skillsView.firstChild) settingsView.appendChild(skillsView.firstChild);
        skillsView.remove();
      }
    } catch (e) {  }
    bindChrome();
    bindPlatformChrome();
    bindItyxb();
    bindYuketang();
    ensureLogPanel();
    startHeartbeat();
    connectSSE();

    var st = await refreshState({ silent: false });
    renderConnect();
    renderBoard();
    renderWorks();
    renderRun();
    renderSettings();

    var wanted = '';
    try {
      wanted = localStorage.getItem('chaoxing.view') || '';
      S.cxSub = localStorage.getItem('chaoxing.cxsub') || 'sec-board';
    } catch (e) {  }
    if (wanted && document.querySelector('.view[data-view="' + wanted + '"]')) {
      setView(wanted, { smooth: false });
    } else {
      setView('overview', { smooth: false });
    }
    if (S.view === 'zhs') loadStudia(false);
    if (S.view === 'yiban') loadYiban(false);
    if (S.view === 'ityxb') loadItyxb(false);
    if (S.view === 'yuketang') loadYuketang(false);

    if (st) {
      await Promise.all([loadPrivacy(), loadSettings()]);
      if (isLoggedIn()) {
        loadBoard(false);
        loadWorks(true);
      }
    } else {
      renderBanner();
    }
  }

  var CMDK_VIEWS = [
    ['overview', '总览', '今日待办与运行状态'],
    ['cx', '学习通', '作业、看板、运行与导出'],
    ['zhs', '智慧树', '职教云 / 智慧树课程'],
    ['ityxb', '传智', '传智作业与本地复习'],
    ['yuketang', '雨课堂', '课堂题目与作答'],
    ['yiban', '易班', '签到、点赞、发帖'],
    ['settings', '设置与隐私', '运行参数、模型与数据清除']
  ];

  var cmdkState = { open: false, items: [], index: 0 };

  function cmdkActions() {
    var cmds = [];
    CMDK_VIEWS.forEach(function (v) {
      cmds.push({ group: '页面', label: v[1], hint: v[2], run: function () { setView(v[0]); } });
    });
    cmds.push({ group: '操作', label: '刷新状态', hint: '重新读取运行状态', run: function () { var b = $('#refresh-state'); if (b) b.click(); } });
    cmds.push({ group: '操作', label: '刷新作业列表', hint: '重新拉取课程与作业', run: function () { loadWorks(true); } });
    cmds.push({ group: '操作', label: '刷新待办看板', hint: '汇总作业 / 考试 / 任务点', run: function () { loadBoard(true); } });
    cmds.push({ group: '操作', label: '打开运行与日志', hint: '查看队列与实时日志', run: function () { setView('cx'); setCxSub('sec-run'); } });
    cmds.push({ group: '操作', label: '打开连接设置', hint: '账号、AI 接口、登录', run: function () { setView('cx'); setCxSub('sec-connect'); } });
    cmds.push({ group: '操作', label: '导出复习 Word', hint: '仅使用本地归档题目', run: function () { scrollToSection('sec-export'); } });
    if (S.run && S.run.jobs && S.run.jobs.size) {
      cmds.push({ group: '操作', label: '查看暂停的任务', hint: '需要人工确认的作业', run: function () { setView('cx'); setCxSub('sec-run'); scrollToSection('sec-run'); } });
    }
    return cmds;
  }

  function cmdkRender() {
    var host = $('#cmdk-list');
    if (!host) return;
    var q = ($('#cmdk-input') ? $('#cmdk-input').value : '').trim().toLowerCase();
    var all = cmdkActions();
    var list = q ? all.filter(function (c) { return (c.label + ' ' + c.hint + ' ' + c.group).toLowerCase().indexOf(q) >= 0; }) : all;
    cmdkState.items = list;
    if (cmdkState.index >= list.length) cmdkState.index = Math.max(0, list.length - 1);
    clearNode(host);
    if (!list.length) { host.appendChild(el('div', { class: 'cmdk-empty' }, '没有匹配的命令')); return; }
    var lastGroup = '';
    list.forEach(function (c, i) {
      if (c.group !== lastGroup) {
        lastGroup = c.group;
        host.appendChild(el('div', { class: 'cmdk-group' }, c.group));
      }
      var row = el('div', { class: 'cmdk-item', role: 'option', 'aria-selected': i === cmdkState.index ? 'true' : 'false' },
        el('span', {}, c.label),
        el('span', { class: 'cmdk-hint' }, c.hint || ''));
      row.addEventListener('click', function () { cmdkRun(i); });
      row.addEventListener('mousemove', function () { if (cmdkState.index !== i) { cmdkState.index = i; cmdkRender(); } });
      host.appendChild(row);
    });
  }

  function cmdkOpen() {
    var root = $('#cmdk');
    if (!root) return;
    root.hidden = false;
    void root.offsetHeight;
    root.classList.add('open');
    cmdkState.open = true;
    cmdkState.index = 0;
    if ($('#cmdk-input')) $('#cmdk-input').value = '';
    cmdkRender();
    if ($('#cmdk-input')) $('#cmdk-input').focus();
  }

  function cmdkClose() {
    var root = $('#cmdk');
    if (!root) return;
    root.classList.remove('open');
    cmdkState.open = false;
    setTimeout(function () { if (!cmdkState.open) root.hidden = true; }, 160);
  }

  function cmdkRun(i) {
    var c = cmdkState.items[i];
    if (!c) return;
    cmdkClose();
    try { c.run(); } catch (e) { toast('命令执行失败：' + (e && e.message || e), 'error'); }
  }

  function bindCmdk() {
    var trigger = $('#cmdk-open');
    if (trigger) trigger.addEventListener('click', cmdkOpen);
    var input = $('#cmdk-input');
    if (input) input.addEventListener('input', function () { cmdkState.index = 0; cmdkRender(); });
    var root = $('#cmdk');
    if (root) root.addEventListener('mousedown', function (e) { if (e.target === root) cmdkClose(); });
    document.addEventListener('keydown', function (e) {
      var tag = (e.target && e.target.tagName || '').toLowerCase();
      var typing = tag === 'input' || tag === 'textarea' || (e.target && e.target.isContentEditable);
      if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        if (cmdkState.open) cmdkClose(); else cmdkOpen();
        return;
      }
      if (cmdkState.open) {
        if (e.key === 'Escape') { e.preventDefault(); cmdkClose(); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); cmdkState.index = Math.min(cmdkState.items.length - 1, cmdkState.index + 1); cmdkRender(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); cmdkState.index = Math.max(0, cmdkState.index - 1); cmdkRender(); }
        else if (e.key === 'Enter') { e.preventDefault(); cmdkRun(cmdkState.index); }
        return;
      }
      if (e.key === '/' && !typing) { e.preventDefault(); cmdkOpen(); }
    });
  }

  bindCmdk();

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
