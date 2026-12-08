
import fs from 'node:fs';
import path from 'node:path';
import { YibanClient, YibanError } from './api.mjs';
import { runTasks, runMaximize } from './tasks.mjs';
import { Browser } from '../../cx/browser.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createYiban({ dataDir, getConfig, getAi, log = () => {}, serverPort = 8766, events = null }) {
  const dir = path.join(dataDir, 'yiban');
  fs.mkdirSync(dir, { recursive: true });
  const clients = new Map();
  let login = null; 
  let busy = false;
  let lastRun = null;
  let browser = null;
  let stopRequested = false;
  let balanceCache = { at: 0, account: '', money: null };

  const say = (m) => {
    log(m);
    if (events && typeof events.info === 'function') events.info(m);
  };

  function clientFor(account) {
    const key = String(account || '').trim();
    if (!key) throw new YibanError('请填写易班账号（手机号）');
    if (!clients.has(key)) clients.set(key, new YibanClient({ account: key, dataDir, log }));
    return clients.get(key);
  }

  function getBrowser() {
    if (!browser) {
      browser = new Browser({
        port: 9345,
        dataDir,
        profileDir: path.join(dataDir, 'yiban-edge'),
        headless: false,
        log,
      });
    }
    return browser;
  }

  function savedAccounts() {
    try {
      return fs
        .readdirSync(dir)
        .filter((f) => /^session-.+\.json$/.test(f))
        .map((f) => f.slice('session-'.length, -'.json'.length));
    } catch {
      return [];
    }
  }

  function sessionList() {
    const cfg = getConfig();
    const configured = (cfg.accounts || []).map((a) => String(a.username || a.account || '')).filter(Boolean);
    const all = new Set([...configured, ...savedAccounts()]);
    return [...all].map((account) => {
      const c = clientFor(account);
      const has = c.loadSession();
      return {
        account,
        configured: configured.includes(account),
        loggedIn: has,
        ageHours: has ? Math.round(c.ageHours * 10) / 10 : null,
      };
    });
  }

  async function status({ light = false } = {}) {
    const cfg = getConfig();
    const accounts = sessionList();
    for (const a of accounts) {
      if (!a.loggedIn) continue;
      if (light) {
        a.valid = true;
        continue;
      }
      try {
        a.valid = await clientFor(a.account).probe();
      } catch {
        a.valid = false;
      }
      if (!a.valid) a.loggedIn = false;
    }
    // 网薪：60 秒缓存；light 模式只读缓存，避免状态轮询频繁打接口
    let moneyValue = balanceCache.money;
    let moneyAccount = balanceCache.account;
    const firstValid = accounts.find((a) => a.loggedIn);
    if (firstValid) {
      moneyAccount = firstValid.account;
      const fresh = balanceCache.account === firstValid.account && Date.now() - balanceCache.at < 60000;
      if (!fresh && !light) {
        try {
          const r = await clientFor(firstValid.account).money();
          balanceCache = { at: Date.now(), account: firstValid.account, money: r.money };
          moneyValue = r.money;
        } catch {
          
        }
      }
    }
    return {
      ok: true,
      accounts,
      money: { account: moneyAccount || '', value: moneyValue == null ? null : Number(moneyValue) },
      login: login
        ? { account: login.account, phase: login.phase, phone: login.phone || '', error: login.error || '' }
        : null,
      busy,
      lastRun,
      config: {
        postType: cfg.postType || '',
        postBoard: cfg.postBoard || '',
        titlePre: cfg.titlePre || '',
        tasks: cfg.tasks || {},
        limits: cfg.limits || {},
        maximizeRounds: cfg.maximizeRounds || 6,
      },
    };
  }

  async function waitCaptcha(page, timeoutMs = 180000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      let raw = '';
      try {
        raw = await page.eval(`(document.getElementById('data') && document.getElementById('data').innerText) || ''`, { timeoutMs: 5000 });
      } catch {
        raw = '';
      }
      const text = String(raw || '').trim();
      if (text && text.includes('{')) {
        try {
          const obj = JSON.parse(text);
          if (obj && obj.rid) return obj;
        } catch {
          
        }
      }
      await sleep(1200);
    }
    throw new YibanError('等待验证码超时（3 分钟），请重试', { code: 'CAPTCHA_TIMEOUT' });
  }

  
  async function beginLogin({ account, password, keys, keysTime }) {
    const page = await getBrowser().ensureStarted({ headless: false });
    const captchaUrl = `http://127.0.0.1:${serverPort}/yiban-captcha.html`;
    await page.navigate(captchaUrl, { settleMs: 1500 });
    say('请在打开的 Edge 窗口里完成点选验证码…');
    let cap;
    try {
      cap = await waitCaptcha(page);
    } finally {
      // 留在验证码页方便用户重试；登录后由用户自行关闭
    }
    const client = clientFor(account);
    client.setCaptcha(cap.rid, cap.yt);
    const r = await client.submitLogin({ account, password, keys, keysTime });
    if (r.ok) {
      login = { account, phase: 'done', client };
      say('易班登录成功：' + account);
      return { ok: true };
    }
    const code = String(r.code || '');
    if (code === '717') {
      const phone = String((r.payload && r.payload.message) || '').replace(/[^\d*]/g, '') || '';
      login = { account, phase: 'sms', phone, client, keys, keysTime, password };
      say(`新设备登录，需要短信验证码（${phone || '手机号'}）`);
      return { ok: false, needSms: true, phone, message: '新设备登录，需要短信验证码' };
    }
    login = { account, phase: 'failed', error: r.message || ('登录失败 code=' + code) };
    throw new YibanError(r.message || '登录失败（code=' + code + '）');
  }

  async function sendSms() {
    if (!login || login.phase !== 'sms') throw new YibanError('当前没有等待短信验证的登录');
    const r = await login.client.sendSmsCode({ accountPhone: login.phone, rid: login.client.rid, yt: login.client.yt });
    say('已请求发送短信验证码');
    return r;
  }

  async function submitSms(vcode) {
    if (!login || login.phase !== 'sms') throw new YibanError('当前没有等待短信验证的登录');
    const code = String(vcode || '').trim();
    if (!/^\d{4,8}$/.test(code)) throw new YibanError('短信验证码格式不对');
    const chk = await login.client.checkSmsCode({ accountPhone: login.phone, vcode: code });
    const okCode = String((chk && chk.code) || '');
    if (!(okCode === '200' || okCode === '0')) {
      throw new YibanError('短信验证码未通过：' + JSON.stringify(chk).slice(0, 120));
    }
    const r = await login.client.submitLogin({
      account: login.account,
      password: login.password,
      keys: login.keys,
      keysTime: login.keysTime,
      isTrust: true,
    });
    if (r.ok) {
      say('易班登录成功（已信任本机）：' + login.account);
      login = { account: login.account, phase: 'done', client: login.client };
      return { ok: true };
    }
    throw new YibanError(r.message || '短信验证后登录仍失败');
  }

  async function loginAccount({ account, password }) {
    const acc = String(account || '').trim();
    const pwd = String(password || '');
    if (!acc) throw new YibanError('请填写易班账号（手机号）');
    if (!pwd) throw new YibanError('请填写易班密码');
    const client = clientFor(acc);
    const { keys, keysTime } = await client.fetchLoginKeys();
    if (!keys || !keysTime) throw new YibanError('没能读取登录页公钥，请稍后重试（可能需要网络能访问 yiban.cn）');
    login = { account: acc, phase: 'captcha', client, keys, keysTime, password: pwd };
    return beginLogin({ account: acc, password: pwd, keys, keysTime });
  }

  
  async function importSession(file) {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const account = path.basename(file).replace(/^session-/, '').replace(/\.json$/, '');
    const client = clientFor(account);
    for (const [k, v] of Object.entries(raw.cookies || {})) client.cookies.set(k, String(v));
    client.smdid = String(raw.smdid || '');
    client.savedAt = Number(raw.saved_at || 0) || 0;
    const ok = await client.probe().catch(() => false);
    if (!ok) throw new YibanError('导入的会话已失效，请重新登录');
    client.saveSession();
    say('已导入易班会话：' + account);
    return { ok: true, account };
  }

  async function logout(account) {
    const c = clientFor(account);
    c.clearSession();
    login = null;
    say('已退出易班：' + account);
    return { ok: true };
  }

  async function runOnce({ account } = {}) {
    if (busy) throw new YibanError('易班任务正在运行，请稍后');
    stopRequested = false;
    const cfg = getConfig();
    const acc = String(account || (cfg.accounts && cfg.accounts[0] && (cfg.accounts[0].username || cfg.accounts[0].account)) || '').trim();
    if (!acc) throw new YibanError('还没有配置易班账号');
    const client = clientFor(acc);
    if (!client.loadSession()) {
      const list = savedAccounts();
      if (list.length) client.loadSession();
      else throw new YibanError('还没有易班登录态，请先登录');
    }
    busy = true;
    const startedAt = Date.now();
    const summary = [];
    try {
      say(`易班任务开始（${acc}）`);
      const ai = getAi();
      const items = await runTasks({ client, config: cfg, ai, log: say, stop: () => stopRequested });
      summary.push(...items);
      const money = await client.money().catch(() => ({ money: null }));
      lastRun = {
        account: acc,
        startedAt,
        endedAt: Date.now(),
        items: summary,
        money: money.money,
      };
      say(`易班任务结束：${summary.map((s) => `${s.name}${s.ok ? '✓' : '✗'}`).join(' ')}，网薪 ${money.money ?? '未知'}`);
      return lastRun;
    } finally {
      busy = false;
    }
  }

  
  async function maximize({ account, maxRounds } = {}) {
    if (busy) throw new YibanError('易班任务正在运行，请稍后');
    stopRequested = false;
    const cfg = getConfig();
    const acc = String(account || (cfg.accounts && cfg.accounts[0] && (cfg.accounts[0].username || cfg.accounts[0].account)) || '').trim();
    if (!acc) throw new YibanError('还没有配置易班账号');
    const client = clientFor(acc);
    if (!client.loadSession()) {
      const list = savedAccounts();
      if (list.length) client.loadSession();
      else throw new YibanError('还没有易班登录态，请先登录');
    }
    const rounds = Math.max(2, Math.min(12, Number(maxRounds || cfg.maximizeRounds || 6)));
    busy = true;
    const startedAt = Date.now();
    try {
      say(`易班刷满网薪开始（${acc}），最多 ${rounds} 轮`);
      const res = await runMaximize({
        client,
        config: cfg,
        ai: getAi(),
        log: say,
        stop: () => stopRequested,
        maxRounds: rounds,
      });
      lastRun = {
        account: acc,
        mode: 'maximize',
        startedAt,
        endedAt: Date.now(),
        money: res.end,
        startMoney: res.start,
        rounds: res.rounds,
        items: (res.rounds || []).length ? res.rounds[res.rounds.length - 1].items : [],
      };
      if (res.end != null) balanceCache = { at: Date.now(), account: acc, money: res.end };
      say(`易班刷满结束：网薪 ${res.start} → ${res.end}（+${(res.end || 0) - (res.start || 0)}）`);
      return lastRun;
    } finally {
      busy = false;
    }
  }

  async function money(account) {
    const cfg = getConfig();
    const acc = String(account || (cfg.accounts && cfg.accounts[0] && (cfg.accounts[0].username || cfg.accounts[0].account)) || '').trim();
    const client = clientFor(acc);
    if (!client.loadSession()) throw new YibanError('还没有易班登录态，请先登录');
    const r = await client.money();
    balanceCache = { at: Date.now(), account: acc, money: r.money };
    return { ok: r.ok, money: r.money, account: acc };
  }

  async function peek(account) {
    const cfg = getConfig();
    const acc = String(account || (cfg.accounts && cfg.accounts[0] && (cfg.accounts[0].username || cfg.accounts[0].account)) || '').trim();
    const client = clientFor(acc);
    if (!client.loadSession()) throw new YibanError('还没有易班登录态，请先登录');
    const orgs = await client.myOrgs();
    const flat = [];
    for (const g of orgs) {
      for (const o of (g.list || [])) flat.push({ type: g.orgTypeName, name: o.name, orgId: o.orgId });
    }
    let boards = [];
    if (flat.length) boards = await client.boardList(flat[0].orgId).catch(() => []);
    const money = await client.money().catch(() => ({ money: null }));
    return {
      ok: true,
      account: acc,
      orgs: flat.slice(0, 80),
      sampleBoards: boards.map((b) => ({ id: b.id, name: b.name })),
      money: money.money,
    };
  }

  return {
    dir,
    peek,
    status,
    login: loginAccount,
    sendSms,
    submitSms,
    importSession,
    logout,
    run: runOnce,
    maximize,
    money,
    clientFor,
    stop: async () => {
      stopRequested = true;
      // 登录验证码阶段不要关浏览器，否则用户正在点选的窗口会消失
      if (browser && !(login && login.phase === 'captcha')) {
        const b = browser;
        browser = null;
        try {
          await b.shutdown();
        } catch {
          
        }
      }
      return { ok: true, stopped: true };
    },
  };
}