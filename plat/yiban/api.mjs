
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const YIBAN_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36';

export const LOGIN_URL = 'https://www.yiban.cn/login?go=https%3A%2F%2Fwww.yiban.cn%2F';
export const API = 'https://s.yiban.cn';
export const MM = 'https://ymm.yiban.cn/mm';
export const MOBILE = 'https://m.yiban.cn';

export class YibanError extends Error {
  constructor(message, { code = null, raw = null } = {}) {
    super(message);
    this.name = 'YibanError';
    this.code = code;
    this.raw = raw;
  }
}

function htmlDecode(s) {
  return String(s)
    .replace(/&#10;|&#xA;/gi, '\n')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

export function encryptPassword(pem, password) {
  const key = htmlDecode(pem).trim();
  const enc = crypto.publicEncrypt(
    { key, padding: crypto.constants.RSA_PKCS1_PADDING },
    Buffer.from(String(password), 'utf8')
  );
  return enc.toString('base64');
}

export function yibanHeaders(extra = {}) {
  return {
    'User-Agent': YIBAN_UA,
    Accept: 'application/json, text/javascript, */*; q=0.01',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    'X-Requested-With': 'XMLHttpRequest',
    Origin: 'https://www.yiban.cn',
    'Sec-Fetch-Dest': 'empty',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Site': 'same-origin',
    ...extra,
  };
}

export class YibanClient {
  constructor({ account, dataDir, log = () => {} }) {
    this.account = String(account || '').trim();
    this.dataDir = dataDir;
    this.log = log;
    this.dir = path.join(dataDir, 'yiban');
    this.cookies = new Map();
    this.smdid = '';
    this.savedAt = 0;
    this.rid = '';
    this.yt = '';
  }

  get sessionFile() {
    return path.join(this.dir, `session-${this.account}.json`);
  }

  loadSession() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.sessionFile, 'utf8'));
      if (!raw || !raw.cookies) return false;
      for (const [k, v] of Object.entries(raw.cookies)) this.cookies.set(k, String(v));
      this.smdid = String(raw.smdid || '');
      this.savedAt = Number(raw.saved_at || 0) || 0;
      return this.cookies.size > 0;
    } catch {
      return false;
    }
  }

  saveSession() {
    fs.mkdirSync(this.dir, { recursive: true });
    const data = {
      saved_at: Date.now() / 1000,
      cookies: Object.fromEntries(this.cookies),
      smdid: this.smdid,
    };
    fs.writeFileSync(this.sessionFile, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    this.savedAt = data.saved_at;
  }

  clearSession() {
    this.cookies.clear();
    this.smdid = '';
    this.savedAt = 0;
    try {
      fs.unlinkSync(this.sessionFile);
    } catch {
      
    }
  }

  get ageHours() {
    if (!this.savedAt) return Infinity;
    return (Date.now() / 1000 - this.savedAt) / 3600;
  }

  cookieHeader() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  absorbSetCookies(res) {
    const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const line of list) {
      const [pair] = String(line).split(';');
      const idx = pair.indexOf('=');
      if (idx <= 0) continue;
      const name = pair.slice(0, idx).trim();
      const value = pair.slice(idx + 1).trim();
      if (!name) continue;
      if (/^deleted$/i.test(value)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  
  async request(url, { method = 'GET', form, json, headers = {}, referer, timeoutMs = 30000, allowHtml = false } = {}) {
    const h = yibanHeaders({ Referer: referer || 'https://s.yiban.cn/', ...headers });
    const cookie = this.cookieHeader();
    if (cookie) h.Cookie = cookie;
    if (this.smdid) h.smdid = this.smdid;
    let body;
    if (form) {
      h['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
      body = new URLSearchParams(form).toString();
    } else if (json) {
      h['Content-Type'] = 'application/json';
      h.Accept = 'application/json, text/plain, */*';
      body = JSON.stringify(json);
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res;
    try {
      res = await fetch(url, { method, headers: h, body, signal: ctrl.signal, redirect: 'follow' });
    } catch (e) {
      throw new YibanError(`请求失败：${e.name === 'AbortError' ? '超时' : e.message}（${url}）`);
    } finally {
      clearTimeout(timer);
    }
    this.absorbSetCookies(res);
    const text = await res.text();
    const isHtml = /^\s*<!doctype|^\s*<html/i.test(text);
    if (isHtml && !allowHtml) {
      throw new YibanError('登录态已失效（接口返回了页面而不是 JSON），请重新登录', { code: 'NEED_LOGIN', raw: text.slice(0, 200) });
    }
    let js = null;
    if (!isHtml) {
      try {
        js = JSON.parse(text);
      } catch {
        js = null;
      }
    }
    return { status: res.status, text, json: js, contentType: res.headers.get('content-type') || '' };
  }

  static ok(payload) {
    if (!payload) return false;
    const code = String(payload.code ?? payload.ncode ?? '');
    return code === '200' || code === '0';
  }

  async probe() {
    const r = await this.request(`${API}/api/org/getMyOrgs`, { referer: 'https://s.yiban.cn/' });
    return Boolean(r.json && YibanClient.ok(r.json) && r.json.data);
  }

  
  async fetchLoginKeys() {
    const r = await this.request(LOGIN_URL, { referer: LOGIN_URL, allowHtml: true, timeoutMs: 25000 });
    const html = r.text || '';
    const pick = (name) => {
      const re = new RegExp(name + "\\s*=\\s*(['\"])([^'\"]*)\\1", 'i');
      return (html.match(re) || [])[2] || '';
    };
    const keys = pick('data-keys').replace(/\\r?\\n/g, '\n');
    const keysTime = pick('data-keys-time');
    return { keys: keys ? htmlDecode(keys).trim() : '', keysTime: keysTime.trim(), html };
  }

  
  async submitLogin({ account, password, keys, keysTime, isTrust = false }) {
    const form = {
      account,
      password: encryptPassword(keys, password),
      keysTime,
      captcha: '',
      rid: this.rid || '',
      yt: this.yt || '',
    };
    if (isTrust) form.is_trust = '1';
    const r = await this.request('https://www.yiban.cn/login/doLoginAjax', {
      method: 'POST',
      form,
      referer: LOGIN_URL,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
      timeoutMs: 25000,
    });
    const payload = r.json || {};
    const code = String(payload.code ?? '');
    if (code === '200' || code === '0') {
      if (this.yt) this.smdid = this.yt;
      this.saveSession();
      return { ok: true, code, payload };
    }
    return { ok: false, code, payload, message: String(payload.message || payload.msg || '登录失败') };
  }

  setCaptcha(rid, yt) {
    this.rid = String(rid || '');
    this.yt = String(yt || '');
    if (this.yt) this.smdid = this.yt;
  }

  async sendSmsCode({ accountPhone, rid, yt }) {
    const r = await this.request('https://www.yiban.cn/login/sendVcodeAjax', {
      method: 'POST',
      form: { account: accountPhone, rid: rid || this.rid, yt: yt || this.yt },
      referer: LOGIN_URL,
    });
    return r.json || {};
  }

  async checkSmsCode({ accountPhone, vcode }) {
    const r = await this.request('https://www.yiban.cn/login/checkVcodeAjax', {
      method: 'POST',
      form: { account: accountPhone, vcode },
      referer: LOGIN_URL,
    });
    return r.json || {};
  }

  
  async myOrgs() {
    const r = await this.request(`${API}/api/org/getMyOrgs`, { referer: 'https://s.yiban.cn/' });
    if (!r.json || !YibanClient.ok(r.json)) throw new YibanError('读取组织失败：' + (r.json && (r.json.message || r.json.msg)) || '响应异常');
    return r.json.data || [];
  }

  async boardList(orgId) {
    const r = await this.request(`${API}/api/board/list?orgId=${encodeURIComponent(orgId)}`, { referer: 'https://s.yiban.cn/' });
    if (!r.json || !YibanClient.ok(r.json)) throw new YibanError('读取版块失败');
    return r.json.data || [];
  }

  async csrfToken() {
    const r = await this.request(`${API}/api/security/getToken`, { method: 'POST', referer: 'https://s.yiban.cn/' });
    const t = r.json && r.json.data && r.json.data.csrfToken;
    if (!t) throw new YibanError('取 csrfToken 失败');
    return t;
  }

  async submitPost({ title, contentHtml, summary, boardId, orgId }) {
    const csrfToken = await this.csrfToken();
    const r = await this.request(`${API}/api/post/web`, {
      method: 'POST',
      json: {
        channel: [{ boardId: String(boardId), orgId: String(orgId) }],
        attach: [],
        content: contentHtml,
        csrfToken,
        hasVLink: 0,
        isWeb: 1,
        summary,
        thumbType: 1,
        title,
      },
      headers: { Referer: 'https://www.yiban.cn/', platform: 'yiban_web' },
      timeoutMs: 30000,
    });
    const payload = r.json || {};
    return { ok: YibanClient.ok(payload), payload };
  }

  async postList(count = 20) {
    const r = await this.request(`${API}/api/my/postListForWeb?offset=0&count=${count}`, { referer: 'https://s.yiban.cn/' });
    return (r.json && r.json.data && r.json.data.list) || [];
  }

  async titleExists(title) {
    const r = await this.request(`${API}/api/index/getPostByName`, {
      method: 'POST',
      form: { title },
      referer: 'https://s.yiban.cn/',
    });
    return Boolean(r.json && r.json.data && r.json.data.exist);
  }

  async checkin() {
    await this.request(`${MOBILE}/api/v4/home?modules=checkin`, { referer: `${MOBILE}/`, allowHtml: true }).catch(() => null);
    const q = await this.request(`${MOBILE}/api/v4/checkin/question`, { referer: `${MOBILE}/` });
    const qdata = (q.json && q.json.data) || {};
    const survey = (qdata.survey && qdata.survey.question) || {};
    const options = survey.option || [];
    if (!options.length) return { ok: true, skipped: true, message: '今天没有签到答题（可能已签到）' };
    const r = await this.request(`${MOBILE}/api/v4/checkin/answer`, {
      method: 'POST',
      json: { optionId: options[0].id },
      referer: `${MOBILE}/`,
    });
    const ok = String(r.json && r.json.data && r.json.data.status) === '1';
    return { ok, message: ok ? '签到成功' : '签到未成功：' + JSON.stringify(r.json && (r.json.message || r.json.data)) };
  }

  async threadList({ boardId, orgId, count = 60 }) {
    const r = await this.request(
      `${API}/api/forum/getListByBoard?offset=0&count=${count}&boardId=${encodeURIComponent(boardId)}&orgId=${encodeURIComponent(orgId)}`,
      { referer: 'https://s.yiban.cn/' }
    );
    const list = (r.json && r.json.data && r.json.data.list) || [];
    return list;
  }

  async thumb({ postId, userId }) {
    const r = await this.request(`${API}/api/post/thumb`, {
      method: 'POST',
      json: { action: 'up', postId: String(postId), userId: String(userId) },
      referer: 'https://s.yiban.cn/',
    });
    return { ok: YibanClient.ok(r.json), payload: r.json };
  }

  async mmList(count = 40) {
    const r = await this.request(`${MM}/mm/index/index?offset=0&count=${count}`, { referer: 'https://ymm.yiban.cn/app/' });
    return (r.json && r.json.data && r.json.data.list) || [];
  }

  async mmToken() {
    const r = await this.request(`${MM}/mm/security/getToken`, { referer: 'https://ymm.yiban.cn/app/' });
    const t = r.json && r.json.data && r.json.data.csrfToken;
    if (!t) throw new YibanError('取喵喵 csrfToken 失败');
    return t;
  }

  async mmComment({ postId, text, csrfToken }) {
    const r = await this.request(`${MM}/mm/index/comment`, {
      method: 'POST',
      json: { postId: String(postId), comment: text, csrfToken },
      referer: 'https://ymm.yiban.cn/app/',
      headers: { platform: 'yiban_web', Referer: 'https://ymm.yiban.cn/app/' },
    });
    return { ok: YibanClient.ok(r.json), payload: r.json };
  }

  async money() {
    const r = await this.request(`${API}/api/gift/getMoneyInfo`, {
      referer: 'https://s.yiban.cn/',
      headers: { platform: 'yiban_web' },
    });
    const raw = r.json && r.json.data && r.json.data.money;
    const n = Number(String(raw ?? '').replace(/[^\d.]/g, ''));
    return { ok: Number.isFinite(n), money: Number.isFinite(n) ? Math.trunc(n) : null };
  }
}