
// 站点是 Vue 单页应用，所有业务接口都挂在 https://stu.ityxb.com/back/ 下，
// 登录后还需要在请求头里带 login-name（登录账号），否则接口会返回 needLogin。


import { CookieJar } from '../../cx/session.mjs';

export const HOST = 'https://stu.ityxb.com';
export const API_PREFIX = '/back/';

export class ItyxbError extends Error {
  constructor(message, { code = 'ITYXB_ERROR', raw } = {}) {
    super(message);
    this.name = 'ItyxbError';
    this.code = code;
    this.raw = raw;
  }
}

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
  'Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0';

function defaultHeaders() {
  return {
    'User-Agent': UA,
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    Origin: HOST,
    Referer: HOST + '/',
    'X-Requested-With': 'XMLHttpRequest',
  };
}


const WORK_STATUS_NAME = { 0: '未开始', 1: '进行中', 2: '已结束', 3: '已提交', 4: '已批阅' };
function statusNameOf(status) {
  return WORK_STATUS_NAME[Number(status)] || '';
}

function formEncode(obj) {
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(obj || {})) {
    if (v === undefined || v === null) continue;
    usp.append(k, String(v));
  }
  return usp.toString();
}


export function createClient({ jar, loginName = '', log } = {}) {
  const cookieJar = jar || new CookieJar();
  let name = loginName;

  function cookieHeader() {
    return cookieJar.headerFor(HOST + '/');
  }

  async function request(pathname, { method = 'GET', query, form, json, timeoutMs = 25000, raw = false } = {}) {
    const url = new URL(API_PREFIX + pathname.replace(/^\//, ''), HOST);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v === undefined || v === null || v === '') continue;
        url.searchParams.set(k, String(v));
      }
    }
    const headers = defaultHeaders();
    const cookie = cookieHeader();
    if (cookie) headers.Cookie = cookie;
    if (name) headers['login-name'] = name;
    let body;
    if (form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
      body = formEncode(form);
    } else if (json !== undefined) {
      headers['Content-Type'] = 'application/json; charset=UTF-8';
      body = JSON.stringify(json);
    }
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    let res;
    try {
      res = await fetch(url, { method, headers, body, signal: ac.signal, redirect: 'manual' });
    } catch (e) {
      throw new ItyxbError(`请求失败：${e.message}`, { code: e.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK' });
    } finally {
      clearTimeout(timer);
    }
    // 站点用 Set-Cookie 维持登录态（CookieJar.setFromResponse 需要 fetch Response 对象）
    cookieJar.setFromResponse(url.href, res);
    const text = await res.text();
    if (raw) return { res, text };
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new ItyxbError(`接口返回的不是 JSON（HTTP ${res.status}）：${text.slice(0, 200)}`, {
        code: 'BAD_RESPONSE',
        raw: text.slice(0, 2000),
      });
    }
    if (data && (data.resultObject === 'needLogin' || data.code === 171000 || data.code === 171001)) {
      throw new ItyxbError('登录态已失效，请重新登录', { code: 'NEED_LOGIN', raw: data });
    }
    return data;
  }

  return {
    get jar() {
      return cookieJar;
    },
    get loginName() {
      return name;
    },
    set loginName(v) {
      name = String(v || '');
    },
    cookieHeader,
    request,

    
    async login({ username, password }) {
      const data = await request('bxg_anon/login', {
        method: 'POST',
        form: { username, password, automaticLogon: false },
        timeoutMs: 30000,
      });
      if (!data || data.success !== true) {
        const msg = (data && (data.errorMessage || data.message)) || '账号或密码不正确';
        const code = /密码|账号|用户/.test(msg) ? 'BAD_CREDENTIALS' : 'LOGIN_FAILED';
        throw new ItyxbError(msg, { code, raw: data });
      }
      const user = data.resultObject && typeof data.resultObject === 'object' ? data.resultObject : data.data || {};
      name = String(user.login_name || user.loginName || username);
      return { ok: true, user };
    },

    
    async courses({ pageSize = 100 } = {}) {
      const out = [];
      const seen = new Set();
      for (const type of [1, 2]) {
        let data;
        try {
          data = await request('bxg/course/getHaveList', {
            method: 'POST',
            form: { type, pageNumber: 1, pageSize },
          });
        } catch (e) {
          if (e.code === 'NEED_LOGIN') throw e;
          log?.(`课程列表(type=${type}) 读取失败：${e.message}`);
          continue;
        }
        const items = (data && data.success && data.resultObject && data.resultObject.items) || [];
        for (const it of items) {
          const id = it.id || it.courseId;
          if (!id || seen.has(String(id))) continue;
          seen.add(String(id));
          out.push({
            id,
            name: it.name || it.courseName || '',
            photo: it.photo || '',
            type,
            raw: it,
          });
        }
      }
      return out;
    },

    
    async busyworks({ courseId, type = '', status = '', pageSize = 50 } = {}) {
      const data = await request('bxg/my/busywork/list', {
        query: { courseId, type, status, name: '', pageNumber: 1, pageSize },
        timeoutMs: 30000,
      });
      if (!data || data.success !== true) {
        throw new ItyxbError((data && (data.errorMessage || data.message)) || '读取作业列表失败', {
          code: 'LIST_FAILED',
          raw: data,
        });
      }
      const obj = data.resultObject || {};
      const items = obj.items || obj.list || [];
      
      
      return items.map((it) => ({
        id: it.busyworkId ?? it.id,
        name: it.paper_tpl_name || it.name || it.title || '未命名作业',
        status: it.status,
        statusText: it.statusText || statusNameOf(it.status),
        periodText: it.startEndStatusText || '',
        startTime: it.start_time || '',
        endTime: it.end_time || it.endTime || '',
        score: it.score === null || it.score === undefined ? null : it.score,
        publishAnswer: it.publishAnswer === true,
        isEnd: it.is_end === 1 || it.is_end === true,
        courseId: it.courseId || courseId,
        raw: it,
      }));
    },

    /** 校验作业是否可进入：POST bxg/my/busywork/valiBusywork {busyworkId}。 */
    async valiBusywork(busyworkId) {
      const data = await request('bxg/my/busywork/valiBusywork', {
        method: 'POST',
        form: { busyworkId },
        timeoutMs: 20000,
      });
      if (data && data.success === false) {
        throw new ItyxbError((data.errorMessage || data.message) || '这个作业当前不能作答', {
          code: 'NOT_ALLOWED',
          raw: data,
        });
      }
      return data;
    },

    
    async startBusywork(busyworkId) {
      const data = await request('bxg/my/busywork/startBusywork', {
        method: 'POST',
        form: { busyworkId },
        timeoutMs: 30000,
      });
      if (!data || data.success !== true) {
        throw new ItyxbError((data && (data.errorMessage || data.message)) || '无法进入作业', {
          code: 'START_FAILED',
          raw: data,
        });
      }
      return data.resultObject || data.data || {};
    },

    
    async findBusywork(busyworkId) {
      const data = await request('bxg/my/busywork/findStudentBusywork', { query: { busyworkId } });
      return (data && (data.resultObject || data.data)) || {};
    },

    
    async saveAnswer({ busyworkId, questionId, answer }) {
      const data = await request('bxg/my/busywork/updateStudentAns', {
        method: 'POST',
        form: { busyworkId, busyworkQuestionId: questionId, answer },
      });
      return data;
    },

    
    /**
     * 交卷：POST bxg/my/busywork/submitStudentBusywork。
     * 站点要求带 `data`（未同步成功的答案 JSON 数组字符串，正常情况下是 "[]"），
     * 缺这个字段服务端只回「系统繁忙，请稍后再试……」。
     */
    async submitBusywork(busyworkId, { data = '[]' } = {}) {
      const res = await request('bxg/my/busywork/submitStudentBusywork', {
        method: 'POST',
        form: { busyworkId, data: typeof data === 'string' ? data : JSON.stringify(data) },
        timeoutMs: 60000,
      });
      return res;
    },

    
    async wechatQr() {
      const data = await request('bxg_anon/wechat/qrCode', { timeoutMs: 20000 });
      const o = (data && data.resultObject) || {};
      if (!o.qrcodeUrl || !o.sceneStr) {
        throw new ItyxbError('没有拿到微信登录二维码', { code: 'QR_FAILED', raw: data });
      }
      return { url: String(o.qrcodeUrl), scene: String(o.sceneStr) };
    },

    /**
     * 微信扫码登录第二步：GET bxg_anon/wechat/check?id=<sceneStr>。
     * resultObject.code：0 = 扫码并确认成功（Cookie 已下发）；1 = 已扫码待绑定；其它 = 继续等。
     */
    async wechatCheck(scene) {
      const data = await request('bxg_anon/wechat/check', { query: { id: scene }, timeoutMs: 15000 });
      const o = (data && data.resultObject) || {};
      return { code: o.code, openId: o.openId, success: data && data.success, raw: data };
    },

    
    async userDetail() {
      let data;
      try {
        data = await request('bxg/user/detail', { method: 'POST', form: {}, timeoutMs: 15000 });
      } catch {
        data = await request('bxg/user/detail', { timeoutMs: 15000 });
      }
      const o = (data && (data.resultObject || data.data)) || null;
      return o && typeof o === 'object' ? o : null;
    },

    async logout() {
      try {
        await request('logout', { method: 'POST', form: {} });
      } catch {
        
      }
    },
  };
}