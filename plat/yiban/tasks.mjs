
import fs from 'node:fs';
import path from 'node:path';
import { YibanClient, YibanError } from './api.mjs';
import { endpointUrl } from '../../engine/api.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);

const HITOKOTO = 'https://v1.hitokoto.cn/?c=d';
const LOCAL_TOPICS = [
  '图书馆占座的一天',
  '食堂新窗口试吃',
  '晚自习后的操场',
  '宿舍楼下的猫',
  '早八人的自我修养',
  '周末和室友去逛街',
  '第一次做实验报告',
  '期末周的复习计划',
  '校园里的桂花开了',
  '社团招新现场',
];

const SYSTEM_PROMPT = `你是一名大学生，请围绕给定主题写一条校园日常动态。
要求：
1. 标题不超过 20 个汉字，不要带书名号、引号或 emoji；
2. 正文 60~150 字，1~2 段，口语化，像同学随手发的一条动态，不要营销腔；
3. 内容积极健康：不得出现政治、色情、赌博、暴力、诈骗、贷款、广告引流、二维码、加微信等敏感内容，也不要编造新闻或数据；
4. 只输出 JSON，不要解释、不要代码围栏：
{"title": "标题", "content": "正文"}`;

/** OpenAI 兼容 / Anthropic 兼容的极简对话调用 */
export async function chat(api, apiKey, messages, { maxTokens = 900, temperature = 0.9, timeoutMs = 60000 } = {}) {
  if (!apiKey) throw new YibanError('没有可用的 AI Key，请先在「连接」里配置 AI 接口');
  const url = endpointUrl(api, 'chat');
  const headers = { 'Content-Type': 'application/json' };
  let body;
  if (api.protocol === 'openai') {
    headers.Authorization = `Bearer ${apiKey}`;
    body = {
      model: api.model,
      messages,
      temperature,
      max_tokens: maxTokens,
      response_format: { type: 'json_object' },
    };
  } else {
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
    const sys = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
    body = {
      model: api.model,
      max_tokens: maxTokens,
      temperature,
      system: sys || undefined,
      messages: messages.filter((m) => m.role !== 'system'),
    };
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal });
  } catch (e) {
    throw new YibanError('AI 请求失败：' + (e.name === 'AbortError' ? '超时' : e.message));
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  if (!res.ok) throw new YibanError(`AI 接口返回 ${res.status}：${text.slice(0, 160)}`);
  const js = JSON.parse(text);
  if (api.protocol === 'openai') return String(js.choices?.[0]?.message?.content || '').trim();
  const blocks = Array.isArray(js.content) ? js.content : [];
  return blocks.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
}

function extractJson(text) {
  const s = String(text || '').replace(/```[a-z]*\n?/gi, '').trim();
  try {
    return JSON.parse(s);
  } catch {
    
  }
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(s.slice(start, end + 1));
    } catch {
      return null;
    }
  }
  return null;
}

export async function fetchTopic(log) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 6000);
    const r = await fetch(HITOKOTO, { signal: ctrl.signal });
    clearTimeout(t);
    const js = await r.json();
    if (js && js.hitokoto) return String(js.hitokoto).slice(0, 40);
  } catch {
    log && log('取一言失败，用内置主题');
  }
  return LOCAL_TOPICS[Math.floor(Math.random() * LOCAL_TOPICS.length)];
}

export function htmlFromText(text) {
  return String(text)
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${p.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`)
    .join('');
}

export async function generateDraft({ api, apiKey, titlePre = '', log = () => {} }) {
  const topic = await fetchTopic(log);
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: '请生成内容' },
    { role: 'user', content: `主题：${topic}` },
  ];
  const raw = await chat(api, apiKey, messages, { maxTokens: 900, temperature: 0.9 });
  const obj = extractJson(raw) || {};
  let title = String(obj.title || '').trim().slice(0, 20);
  let content = String(obj.content || '').trim();
  if (!title) title = topic.slice(0, 18);
  if (!content) content = `今天想聊聊${topic}。日子不紧不慢，把小事做好就很满足。`;
  if (content.length > 200) content = content.slice(0, 200);
  const fullTitle = (titlePre + title).slice(0, 25);
  return { title: fullTitle, content, topic };
}

function resolveTarget(orgs, { postType = '', strict = false }) {
  const norm = (s) => String(s || '').trim();
  const wanted = norm(postType);
  const type = wanted.includes('-') ? wanted.split('-')[0] : '';
  const name = wanted.includes('-') ? wanted.split('-').slice(1).join('-') : wanted;
  for (const group of orgs) {
    const list = Array.isArray(group.list) ? group.list : [];
    for (const o of list) {
      if (type && norm(group.orgTypeName) !== type) continue;
      if (!name) continue;
      if (norm(o.name) === name) return { orgId: o.orgId, name: o.name, type: group.orgTypeName };
    }
  }
  for (const group of orgs) {
    for (const o of (group.list || [])) {
      const a = norm(o.name);
      if (a && name && (a.includes(name) || name.includes(a))) return { orgId: o.orgId, name: o.name, type: group.orgTypeName };
    }
  }
  if (!strict) {
    const g = orgs.find((x) => (x.list || []).length);
    const o = g && g.list[0];
    if (o) return { orgId: o.orgId, name: o.name, type: g.orgTypeName };
  }
  throw new YibanError('找不到发帖组织，请检查「发帖类型」配置');
}

function resolveBoard(boards, name, strict = false) {
  const wanted = String(name || '').trim();
  if (wanted) {
    const hit = boards.find((b) => String(b.name).trim() === wanted);
    if (hit) return hit;
  }
  if (!strict && boards.length) return boards[0];
  throw new YibanError('找不到发帖版块，请检查「发帖版块」配置');
}

export function readLimits(dataDir, account) {
  const file = path.join(dataDir, 'yiban', `limits-${account}.json`);
  const today = new Date().toISOString().slice(0, 10);
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (j && j.date === today) return { file, data: j, today };
  } catch {
    
  }
  return { file, data: { date: today, comment: 0 }, today };
}

export function bumpLimit(file, data, key) {
  data[key] = (data[key] || 0) + 1;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data), 'utf8');
}


export async function runTasks({ client, config, ai, log = () => {}, stop = () => false }) {
  const y = config.yiban || {};
  const tasks = { checkin: true, like: true, mmComment: false, post: true, ...(y.tasks || {}) };
  const limits = { up: 30, mm: 5, post: 2, ...(y.limits || {}) };
  const intervals = { up: 3.4, mm: 60, post: 60 };
  const summary = [];
  const push = (name, ok, message) => {
    summary.push({ name, ok, message });
    log(`${ok ? '✓' : '✗'} ${name}：${message}`);
  };

  
  let target = null;
  let boards = [];
  if (tasks.post || tasks.like || tasks.mmComment) {
    try {
      const orgs = await client.myOrgs();
      target = resolveTarget(orgs, { postType: y.postType, strict: y.strictMatch });
      boards = await client.boardList(target.orgId);
      log(`组织：${target.type}-${target.name}（orgId=${target.orgId}）；版块 ${boards.length} 个`);
    } catch (e) {
      log('读取组织/版块失败：' + e.message);
    }
  }
  let board = null;
  try {
    if (boards.length) board = resolveBoard(boards, y.postBoard, y.strictMatch);
  } catch (e) {
    log(e.message);
  }

  if (tasks.checkin && !stop()) {
    try {
      const r = await client.checkin();
      push('签到', r.ok, r.message || (r.ok ? '完成' : '失败'));
    } catch (e) {
      push('签到', false, e.message);
    }
    await sleep(1200);
  }

  if (tasks.like && board && !stop()) {
    let done = 0;
    let fails = 0;
    try {
      const list = await client.threadList({ boardId: board.id, orgId: target.orgId, count: 60 });
      for (const item of list) {
        if (stop()) break;
        if (done >= Number(limits.up || 30)) break;
        if (!item.id || !item.user || !item.user.id) continue;
        if (item.isUp) continue;
        try {
          const r = await client.thumb({ postId: item.id, userId: item.user.id });
          if (r.ok) {
            done += 1;
            fails = 0;
            log(`点赞 ${done}/${limits.up}：${String(item.title || '').slice(0, 24)}`);
          } else {
            fails += 1;
            const raw = JSON.stringify(r.payload || {});
            if (/6012015|频率|太快|过于频繁/.test(raw)) {
              log('触发限流，退避 3.5 秒');
              await sleep(3500);
            }
          }
        } catch (e) {
          fails += 1;
          log('点赞失败：' + e.message);
        }
        if (fails >= 5) {
          log('点赞连续失败 5 次，停止');
          break;
        }
        await sleep(rand(intervals.up, intervals.up + 0.8) * 1000);
      }
      push('点赞', done > 0, `完成 ${done} 条`);
    } catch (e) {
      push('点赞', false, e.message);
    }
  }

  if (tasks.mmComment && !stop()) {
    let done = 0;
    try {
      const list = await client.mmList(40);
      const token = await client.mmToken();
      for (const item of list) {
        if (stop() || done >= Number(limits.mm || 5)) break;
        if (!item.id) continue;
        const text = await fetchTopic(log);
        const r = await client.mmComment({ postId: item.id, text: text.slice(0, 40), csrfToken: token });
        if (r.ok) {
          done += 1;
          log(`喵喵评论 ${done}/${limits.mm}`);
        } else {
          const code = String((r.payload || {}).code || '');
          if (code === '110') {
            log('喵喵评论触发验证码，停止');
            break;
          }
        }
        await sleep(rand(intervals.mm, intervals.mm + 2) * 1000);
      }
      push('喵喵评论', done > 0, `完成 ${done} 条`);
    } catch (e) {
      push('喵喵评论', false, e.message);
    }
  }

  if (tasks.post && board && !stop()) {
    const want = Math.max(0, Math.min(Number(limits.post || 2), 5));
    let done = 0;
    const results = [];
    for (let i = 0; i < want; i++) {
      if (stop()) break;
      try {
        const draft = await generateDraft({ api: ai.api, apiKey: ai.apiKey, titlePre: y.titlePre || '', log });
        if (await client.titleExists(draft.title).catch(() => false)) {
          draft.title = (y.titlePre || '') + new Date().toISOString().slice(5, 19).replace(/[-:T]/g, '');
        }
        const contentHtml = htmlFromText(draft.content);
        const summaryText = draft.content.replace(/\s+/g, ' ').trim().slice(0, 60);
        const r = await client.submitPost({
          title: draft.title,
          contentHtml,
          summary: summaryText,
          boardId: board.id,
          orgId: target.orgId,
        });
        if (!r.ok) {
          const ncode = String((r.payload || {}).ncode || '');
          if (ncode === '6011007') {
            draft.title = draft.title.slice(0, 20);
            const retry = await client.submitPost({
              title: draft.title,
              contentHtml,
              summary: summaryText,
              boardId: board.id,
              orgId: target.orgId,
            });
            if (!retry.ok) throw new YibanError('发帖失败：' + JSON.stringify(retry.payload).slice(0, 120));
          } else {
            throw new YibanError('发帖失败：' + JSON.stringify(r.payload).slice(0, 120));
          }
        }
        done += 1;
        results.push({ title: draft.title, content: draft.content });
        log(`已发帖：${draft.title}`);
        await sleep(rand(intervals.post, intervals.post + 4) * 1000);
      } catch (e) {
        log('发帖失败：' + e.message);
        break;
      }
    }
    push('AI 发帖', done > 0, `完成 ${done} 篇`);
    
    try {
      const list = await client.postList(20);
      const now = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
      const dir = path.join(client.dataDir, 'yiban');
      fs.mkdirSync(dir, { recursive: true });
      for (const r of results) {
        const hit = list.find((x) => String(x.title) === r.title);
        const url = hit ? hit.url : '';
        const line = `\n------------------------------------------------------------------------\n文章标题: ${r.title}\n发帖时间: ${stamp}\n文章链接: ${url}\n------------------------------------------------------------------------\n`;
        fs.appendFileSync(path.join(dir, 'output.txt'), line, 'utf8');
        fs.appendFileSync(path.join(dir, 'posts.jsonl'), JSON.stringify({ title: r.title, time: stamp, url, content: r.content, dryRun: false }) + '\n', 'utf8');
      }
    } catch (e) {
      log('记录发帖结果失败：' + e.message);
    }
  }

  return summary;
}


export async function runMaximize({ client, config, ai, log = () => {}, stop = () => false, maxRounds = 6, onRound = null }) {
  const rounds = Math.max(2, Math.min(12, Number(maxRounds) || 6));
  const moneyOf = async () => {
    try {
      const r = await client.money();
      const v = Number(r && r.money);
      return Number.isFinite(v) ? v : null;
    } catch {
      return null;
    }
  };

  const start = await moneyOf();
  if (start === null) {
    log('刷满：首次查询网薪失败，先确认易班登录态是否还有效');
    return { ok: false, reason: 'no-balance', start: null, end: null, rounds: [] };
  }
  const y = config.yiban || {};
  const perRoundPosts = Math.max(0, Math.min(Number((y.limits || {}).post == null ? 2 : (y.limits || {}).post), 5));
  log(`刷满网薪开始：当前 ${start}，最多 ${rounds} 轮，每轮最多 ${perRoundPosts} 篇 AI 帖（连续 2 轮不增长自动停）`);

  const history = [];
  let last = start;
  let noGain = 0;
  for (let i = 1; i <= rounds; i += 1) {
    if (stop()) {
      log('刷满：已停止');
      break;
    }
    log(`—— 第 ${i}/${rounds} 轮开始（当前网薪 ${last}）——`);
    const items = await runTasks({ client, config, ai, log, stop });
    await sleep(3000); 
    const after = await moneyOf();
    if (after === null) {
      log('刷满：查询网薪失败，停止（答案/发帖可能已生效，稍后手动刷新余额确认）');
      break;
    }
    const gain = after - last;
    history.push({ round: i, before: last, after, gain, items });
    log(`刷满第 ${i}/${rounds} 轮：网薪 ${last} → ${after}（${gain > 0 ? '+' : ''}${gain}）`);
    if (onRound) onRound({ round: i, before: last, after, gain, items });
    last = after;
    noGain = gain > 0 ? 0 : noGain + 1;
    if (noGain >= 2) {
      log('连续 2 轮网薪没有增长，判定已达当日上限，停止');
      break;
    }
    if (i < rounds && !stop()) await sleep(3000);
  }
  log(`刷满网薪结束：${start} → ${last}（共 +${last - start}）`);
  return { ok: true, start, end: last, rounds: history };
}