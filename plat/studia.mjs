
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createStudia({ dataDir, appRoot, getConfig, log = () => {} }) {
  const dir = path.join(dataDir, 'studia');
  fs.mkdirSync(dir, { recursive: true });
  let child = null;
  let token = '';
  let port = 0;
  let root = '';
  let startedAt = 0;
  let lastError = '';
  let starting = null;
  let rootSource = '';

  const outFile = path.join(dir, 'stdout.log');
  const errFile = path.join(dir, 'stderr.log');

  // 内置运行时优先：runtime\python\python.exe，其次 studia\.venv，最后系统 Python。
  function pythonBin(r) {
    const bundled = appRoot ? path.join(appRoot, 'runtime', 'python', 'python.exe') : '';
    if (bundled && fs.existsSync(bundled)) return { cmd: bundled, args: [], source: 'bundled' };
    const venv = path.join(r, '.venv', 'Scripts', 'python.exe');
    if (fs.existsSync(venv)) return { cmd: venv, args: [], source: 'venv' };
    const sys = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python312', 'python.exe');
    if (fs.existsSync(sys)) return { cmd: sys, args: [], source: 'system' };
    return { cmd: process.env.PYTHON || 'python', args: [], source: 'path' };
  }

  // 源码目录：配置里显式写了就用它，否则用随包内置的 studia/。
  function resolveRoot(cfg) {
    const explicit = String(cfg.root || '').replace(/[\\/]+$/, '');
    if (explicit && fs.existsSync(path.join(explicit, 'web', 'server.py'))) return { root: explicit, source: 'external' };
    const bundled = appRoot ? path.join(appRoot, 'studia') : '';
    if (bundled && fs.existsSync(path.join(bundled, 'web', 'server.py'))) return { root: bundled, source: 'bundled' };
    return { root: explicit, source: 'missing' };
  }

  function tail(file, n = 4000) {
    try {
      const s = fs.readFileSync(file, 'utf8');
      return s.slice(-n);
    } catch {
      return '';
    }
  }

  function readToken() {
    const text = tail(outFile, 8000);
    const m = text.match(/http:\/\/127\.0\.0\.1:(\d+)\/\?t=([A-Za-z0-9_-]+)/);
    return m ? { port: Number(m[1]), token: m[2] } : null;
  }

  async function healthy() {
    if (!port) return false;
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 2500);
      const r = await fetch(`http://127.0.0.1:${port}/api/mode`, { signal: ctrl.signal });
      clearTimeout(t);
      if (!r.ok) return false;
      const js = await r.json();
      return js && js.mode === 'local';
    } catch {
      return false;
    }
  }

  async function start() {
    if (starting) return starting;
    starting = (async () => {
      const cfg = getConfig().studia || {};
      if (cfg.enabled === false) throw new Error('设置里已关闭「智慧树/职教云」');
      const picked = resolveRoot(cfg);
      root = picked.root;
      rootSource = picked.source;
      port = Number(cfg.port || 8720);
      if (!root || !fs.existsSync(path.join(root, 'web', 'server.py'))) {
        throw new Error('找不到 studia 目录（内置 studia/ 或配置项 studia.root）');
      }
      if (await healthy()) {
        const t = readToken();
        if (t && t.port === port) token = t.token;
        return status();
      }
      fs.writeFileSync(outFile, '', 'utf8');
      fs.writeFileSync(errFile, '', 'utf8');
      lastError = '';
      const out = fs.openSync(outFile, 'a');
      const err = fs.openSync(errFile, 'a');
      const py = pythonBin(root);
      const code = `import os, sys; sys.path.insert(0, os.getcwd()); from web.server import serve; serve(port=${port}, open_browser=False)`;
      log(`启动 studia 后端：${py.cmd} (${py.source}) cwd=${root} -c "…serve(port=${port})"`);
      child = spawn(py.cmd, [...py.args, '-c', code], {
        cwd: root,
        stdio: ['ignore', out, err],
        windowsHide: true,
        env: { ...process.env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' },
      });
      child.on('exit', (c) => {
        log(`studia 后端已退出（code=${c}）`);
        child = null;
        token = '';
      });
      startedAt = Date.now();
      
      for (let i = 0; i < 60; i++) {
        await sleep(500);
        const t = readToken();
        if (t) {
          token = t.token;
          port = t.port;
          if (await healthy()) {
            log(`studia 后端就绪：http://127.0.0.1:${port}`);
            return status();
          }
        }
      }
      lastError = (tail(errFile, 1200) || tail(outFile, 1200) || '启动超时').trim();
      throw new Error('studia 后端启动失败：' + lastError.slice(-600));
    })();
    try {
      return await starting;
    } finally {
      starting = null;
    }
  }

  async function stop() {
    if (!child) return { ok: true, stopped: false };
    try {
      child.kill();
    } catch {
      
    }
    await sleep(800);
    if (child) {
      try {
        spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      } catch {
        
      }
    }
    child = null;
    token = '';
    log('studia 后端已停止');
    return { ok: true, stopped: true };
  }

  async function request(apiPath, { method = 'GET', body, timeoutMs = 30000 } = {}) {
    if (!child) await start();
    if (!token) {
      const t = readToken();
      if (t) token = t.token;
    }
    const url = `http://127.0.0.1:${port}${apiPath}`;
    const headers = { 'X-Studia-Token': token };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctrl.signal,
      });
    } catch (e) {
      clearTimeout(timer);
      throw new Error(`连接 studia 后端失败：${e.name === 'AbortError' ? '超时' : e.message}`);
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text();
    let js = null;
    try {
      js = JSON.parse(text);
    } catch {
      js = { error: text.slice(0, 300) };
    }
    if (!res.ok) {
      const err = new Error((js && js.error) || `studia 接口 ${res.status}`);
      err.status = res.status;
      err.body = js;
      throw err;
    }
    return js;
  }

  async function status() {
    const cfg = getConfig().studia || {};
    if (!root) {
      const picked = resolveRoot(cfg);
      root = picked.root || '';
      rootSource = picked.source;
      port = Number(cfg.port || 8720);
    }
    const running = Boolean(child) && (await healthy());
    return {
      ok: true,
      enabled: cfg.enabled !== false,
      running,
      port,
      root,
      rootSource,
      startedAt,
      error: lastError,
      startLog: tail(outFile, 500),
      url: running && token ? `http://127.0.0.1:${port}/?t=${token}` : '',
    };
  }

  return {
    dir,
    start,
    stop,
    status,
    request,
    get running() {
      return Boolean(child);
    },
  };
}