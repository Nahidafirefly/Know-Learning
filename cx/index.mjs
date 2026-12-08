/**
 * Know Learning (Chaoxing · Zhihuishu · Yiban Assistant) v1.19.0
 * Copyright (c) 2026 Yu Mile. All rights reserved.
 * SPDX-License-Identifier: LicenseRef-Academic-NonCommercial-1.0
 * Powered by DeepSeek（AI 辅助开发）
 */
/**
 * index.mjs — 学习通核心模块统一入口（设计说明 5.1 契约）
 *
 *   const cx = await createCx({ dataDir, edgeProfileDir, log });   // 不启动浏览器，懒加载
 *   await cx.status() / cx.login() / cx.logout()
 *   await cx.listCourses() / cx.listWorks(course) / cx.openWork(work)
 *   await cx.downloadAttachments(work, outDir) / cx.fillAnswers(work, answers)
 *   await cx.submitAnswers(work, answers) / cx.uploadAttachment(work, filePath) / cx.close()
 *
 * 另外导出 save(work, answers)/redo(work)（暂存与重做，编排器可选使用）。
 * dataDir 由 app 传入（最终 <root>\data\chaoxing）；session 固定存 dataDir\session.json。
 */
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Browser, findEdge } from './browser.mjs';
import { SessionManager } from './session.mjs';
import { login as doLogin, LoginError } from './login.mjs';
import { listCourses } from './course.mjs';
import { listWorks, openWork, captureQuestionScreenshots } from './works.mjs';
import { collectBoard } from './board.mjs';
import { hasLogin, fetchWithSession } from './session.mjs';
import { fillAnswers, save as saveAnswers, saveCurrent as saveCurrentAnswers, submit as submitAnswers, redo as redoWork } from './submit.mjs';
import { downloadAttachments, uploadAttachment } from './attach.mjs';
import { readHandoff, submitHandoff } from './handoff.mjs';

function defaultLog(...args) {
  const t = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  console.log(`[${t}]`, ...args);
}

/**
 * @param {object} opts
 * @param {string} opts.dataDir 运行数据目录（不传 sessionStore 时 session.json 存这里）
 * @param {string} [opts.edgeProfileDir] 受控 Edge 的独立 profile 目录，默认 dataDir\edge-profile
 * @param {Function} [opts.log]
 * @param {number} [opts.port] CDP 端口，默认 9333（占用自动 +1）
 * @param {boolean} [opts.headless] 是否无头，默认 false（登录遇到验证需要可见窗口）
 * @param {{load:Function,save:Function,clear:Function}} [opts.sessionStore]
 *        可选的登录态存储后端（如 app 的 DPAPI 加密实现）；传入时不再写明文 session.json
 */
export async function createCx({ dataDir, edgeProfileDir, log, port, headless = false, sessionStore = null, httpOnly = false } = {}) {
  if (!dataDir) throw new Error('createCx 需要 dataDir（Cookie 与运行数据目录）');
  const logger = typeof log === 'function' ? log : defaultLog;
  const resolvedDataDir = path.resolve(dataDir);
  const session = new SessionManager({ dataDir: resolvedDataDir, store: sessionStore || null, log: logger });
  await session.init();
  const browser = new Browser({
    port: port || Number(process.env.CX_PORT || 9333),
    profileDir: edgeProfileDir ? path.resolve(edgeProfileDir) : path.join(resolvedDataDir, 'edge-profile'),
    dataDir: resolvedDataDir,
    headless: Boolean(headless),
    log: logger,
  });

  
  const worksCache = new Map();
  
  const openedCache = new Map();

  function resolveWork(work) {
    if (!work) throw new Error('缺少作业对象（请先调用 listWorks/openWork）');
    if (typeof work === 'string') {
      const w = openedCache.get(work) || worksCache.get(work);
      if (!w) throw new Error(`未知作业 workId=${work}，请先调用 listWorks() 获取作业列表`);
      return w;
    }
    const id = String(work.workId || '');
    const cached = openedCache.get(id);
    const base = cached ? { ...cached } : {};
    return { ...base, ...work, workId: id || work.workId };
  }

  const api = {
    dataDir: resolvedDataDir,
    session,
    browser,

    
    async status() {
      const st = await session.status();
      return {
        loggedIn: Boolean(st.loggedIn),
        uid: st.uid || null,
        savedAt: st.savedAt || null,
        expiresAt: st.expiresAt || null,
        cookieCount: st.cookieCount || 0,
        encrypted: Boolean(st.encrypted),
      };
    },

    
    async statusOnline() {
      const v = await session.verifyOnline();
      return { ...(await api.status()), online: Boolean(v.loggedIn), onlineCheckedAt: new Date().toISOString(), finalUrl: v.finalUrl };
    },

    
    async login({ username, password, onNeedHuman, timeoutMs = 300000, force = false } = {}) {
      
      
      const res = await doLogin({
        username,
        password,
        session,
        browser: httpOnly ? null : browser,
        onNeedHuman,
        timeoutMs,
        dataDir: resolvedDataDir,
        log: logger,
        force,
      });
      return res;
    },

    
    async logout() {
      await session.clear();
      try {
        await browser.clearCookies();
      } catch (e) {
        logger('清理浏览器 Cookie 失败（可忽略）:', e.message);
      }
      try {
        browser.close();
      } catch {
        
      }
      openedCache.clear();
      return { ok: true };
    },

    
    async listCourses() {
      return listCourses(browser, session, {
        log: logger,
        preferHttp: Boolean(httpOnly),
        httpOnly: Boolean(httpOnly),
      });
    },

    
    async listCoursesQuick() {
      return listCourses(browser, session, { log: logger, preferHttp: true, httpOnly: true });
    },

    /** 作业列表（opts.httpOnly=true 时只走纯 HTTP，便于并发刷新） */
    async listWorks(course, opts = {}) {
      if (!course) throw new Error('listWorks 需要课程对象（来自 listCourses）');
      const works = await listWorks(browser, session, course, { log: logger, httpOnly: opts.httpOnly ?? Boolean(httpOnly) });
      for (const w of works) worksCache.set(String(w.workId), w);
      return works;
    },

    
    async board({ concurrency = 3, withWorks = true } = {}) {
      const data = await session.load();
      if (!data || !hasLogin(data) || !Array.isArray(data.cookies) || !data.cookies.length) {
        const err = new Error('还没有登录学习通，无法读取待办看板');
        err.code = 'NO_LOGIN';
        throw err;
      }
      const httpSession = {
        cookies: data.cookies,
        fetch: (url, opts) => fetchWithSession(data, url, opts),
      };
      return collectBoard(httpSession, { log: logger, concurrency, withWorks });
    },

    
    async openUrl(url, { settleMs = 900 } = {}) {
      const target = String(url || '');
      if (!/^https:\/\/[a-z0-9.-]*chaoxing\.(com|cn)(\/|$)/i.test(target)) {
        throw new Error('只允许打开学习通域名下的页面');
      }
      let cdpError = null;
      try {
        const page = await browser.ensureStarted({ headless: false });
        await page.navigate(target, { settleMs });
        try {
          await browser.cdp.send('Page.bringToFront', {}, page.sid, 5000);
        } catch {
          
        }
        return { ok: true, url: target, mode: 'cdp' };
      } catch (e) {
        cdpError = e;
      }
      // 兜底：直接让 Edge 用同一个 profile 开新窗口，不依赖调试端口
      const spawnError = await new Promise((resolve) => {
        let child;
        try {
          child = spawn(findEdge(), [`--user-data-dir=${browser.profileDir}`, '--new-window', target], {
            detached: true,
            stdio: 'ignore',
          });
        } catch (e) {
          resolve(e);
          return;
        }
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            resolve(null);
          }
        }, 2500);
        child.once('error', (e) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(e);
          }
        });
        child.once('exit', (code) => {
          if (!settled && code !== 0) {
            settled = true;
            clearTimeout(timer);
            resolve(new Error('Edge 退出码 ' + code));
          }
        });
        child.unref();
      });
      if (!spawnError) return { ok: true, url: target, mode: 'spawn' };

      const err = new Error(
        '浏览器没打开：' +
          (spawnError.message || String(spawnError)) +
          (cdpError ? '；受控浏览器：' + cdpError.message : '')
      );
      err.code = 'OPEN_FAILED';
      err.url = target;
      throw err;
    },

    
    async openWork(work, opts = {}) {
      const w = resolveWork(work);
      const info = await openWork(browser, session, w, { log: logger, httpOnly: Boolean(httpOnly), ...opts });
      const merged = { ...w, ...info };
      openedCache.set(String(info.workId || w.workId), merged);
      worksCache.set(String(info.workId || w.workId), merged);
      return merged;
    },

    
    async downloadAttachments(work, outDir) {
      const w = resolveWork(work);
      const cached = openedCache.get(String(w.workId));
      return downloadAttachments({
        session,
        work: w,
        attachments: cached && cached.attachments && cached.attachments.length ? cached.attachments : undefined,
        outDir: outDir || path.join(resolvedDataDir, 'attachments', String(w.workId || 'unknown')),
        log: logger,
      });
    },

    
    
    async fillAnswers(work, answers) {
      return fillAnswers(browser, session, resolveWork(work), answers, { log: logger });
    },

    
    async save(work, answers) {
      const res = await saveAnswers(browser, session, resolveWork(work), answers, { log: logger });
      return res;
    },

    
    async saveCurrent(work) {
      return saveCurrentAnswers(browser, session, resolveWork(work), { log: logger });
    },

    
    async submitAnswers(work, answers) {
      return submitAnswers(browser, session, resolveWork(work), answers, { log: logger, dataDir: resolvedDataDir });
    },

    
    async redo(work) {
      return redoWork(browser, session, resolveWork(work), { log: logger });
    },

    
    async captureQuestionScreenshots(work, outDir, opts = {}) {
      return captureQuestionScreenshots(browser, session, resolveWork(work), outDir, { log: logger, ...opts });
    },

    
    async uploadAttachment(work, filePath, opts = {}) {
      return uploadAttachment({
        browser,
        session,
        work: resolveWork(work),
        filePath,
        log: logger,
        ...opts,
      });
    },

    /** 读取作业原文与附件要求，判定是否支持「交自己的文件」（不上传、不提交） */
    async readHandoff(work) {
      return readHandoff(session, resolveWork(work));
    },

    /** 用户确认后，把本地文件作为附件提交到学习通（需 readHandoff 返回的 fingerprint） */
    async submitHandoff(work, filePath, opts = {}) {
      return submitHandoff(browser, session, resolveWork(work), filePath, { log: logger, ...opts });
    },

    
    async close() {
      browser.close();
      return { ok: true };
    },
  };

  return api;
}

export { LoginError };
export default createCx;
