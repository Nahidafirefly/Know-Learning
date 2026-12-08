/**
 * Know Learning (Chaoxing · Zhihuishu · Yiban Assistant) v1.19.0
 * Copyright (c) 2026 Yu Mile. All rights reserved.
 * SPDX-License-Identifier: LicenseRef-Academic-NonCommercial-1.0
 * Powered by DeepSeek（AI 辅助开发）
 */
/**
 * board.mjs — 统一待办看板（只读）
 *
 * 聚合四类待办，全部只用 HTTP + 已保存登录态，不启动浏览器、不提交任何内容：
 *   1) 作业    {moocDomain}/mooc2/work/list
 *   2) 考试    {mooc1}/exam-ans/mooc2/exam/exam-list（参数必须是小写 courseid/clazzid，enc=课程页 examEnc）
 *   3) 任务点  https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/studentcourse（章节列表里的“N个待完成任务点”）
 *   4) AI 实践 https://mobilelearn.chaoxing.com/v2/apis/active/student/activelist（activeType=77）
 *
 * 任何一门课程失败都只记在 errors 里，不阻塞其它课程。
 */
import { listCoursesViaHttp, getCoursePageParams } from './course.mjs';
import { parseWorkList } from './works.mjs';

const MOOC = 'https://mooc1.chaoxing.com';
const MOOC2 = 'https://mooc2-ans.chaoxing.com';
const MOBILE = 'https://mobilelearn.chaoxing.com';

const PENDING_WORK = /未交|待做|未做|进行中|未开始|未完成|待提交|未提交/;

function stripTags(html) {
  return String(html || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function attrOf(tag, name) {
  const m = String(tag || '').match(new RegExp(`\\b${name}\\s*=\\s*(["'])([^"']*)\\1`, 'i'));
  return m ? m[2] : '';
}

function cookieFid(session) {
  const list = (session && session.cookies) || [];
  const c = list.find((x) => String(x.name || '').toLowerCase() === 'fid');
  return c ? String(c.value || '') : '';
}


function toIso(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  const m = s.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}


export function parseExamList(html) {
  const src = String(html || '');
  if (/参数传递不正确/.test(src)) return [];
  const out = [];
  const seen = new Set();
  const liRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
  let m;
  while ((m = liRe.exec(src))) {
    const chunk = m[1];
    const call = chunk.match(/goTest\s*\(([^)]*)\)/);
    if (!call) continue;
    const args = call[1].split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, ''));
    const examId = String(args[1] || '');
    if (!examId || seen.has(examId)) continue;
    seen.add(examId);
    const name = stripTags((chunk.match(/class=["'][^"']*overHidden2[^"']*["'][^>]*>([\s\S]*?)<\//) || [])[1] || '');
    const status = stripTags((chunk.match(/class=["'][^"']*\bstatus\b[^"']*["'][^>]*>([\s\S]*?)<\//) || [])[1] || '');
    const timeChunk = (chunk.match(/class=["'][^"']*\btime\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/) || [])[1] || '';
    const timeText = stripTags(timeChunk);
    const left = (timeText.match(/剩余\s*([^<]+)/) || [])[1] || '';
    out.push({
      examId,
      title: name || '未命名考试',
      status: status || '待做',
      left: left.trim(),
      due: toIso(args[3] || ''),
      courseId: String(args[0] || ''),
      paperId: String(args[4] || ''),
      retest: String(args[5] || '') === 'true',
      openEnc: String(args[6] || ''),
      cpi: (attrOf((src.match(/<input[^>]*id=["']cpi["'][^>]*>/i) || [''])[0], 'value') || ''),
      classId: (attrOf((src.match(/<input[^>]*id=["']classId["'][^>]*>/i) || [''])[0], 'value') || ''),
    });
  }
  return out;
}


export function parseExamMeta(html) {
  const text = stripTags(html).replace(/\s+/g, ' ');
  const duration = (text.match(/考试时长（分钟）\s*(\d+)/) || [])[1] || '';
  const window_ = (text.match(/考试时间\s*([\d-]+\s*[\d:]+)\s*至\s*([\d-]+\s*[\d:]+)/) || []).slice(1);
  const place = (text.match(/考试地点\s*(\S+)/) || [])[1] || '';
  const needSign = /添加签名|我已阅读并同意/.test(text);
  return {
    durationMin: duration ? Number(duration) : null,
    startText: window_[0] || '',
    endText: window_[1] || '',
    place,
    needSign,
  };
}


export function parseChapterTasks(html) {
  const src = String(html || '');
  const header = stripTags(src.slice(0, Math.min(src.length, 20000)));
  const overall = header.match(/已完成任务点\s*[:：]?\s*(\d+)\s*\/\s*(\d+)/);
  const result = {
    done: overall ? Number(overall[1]) : 0,
    total: overall ? Number(overall[2]) : 0,
    chapters: [],
  };
  const re = /<div\b[^>]*class=["'][^"']*\bchapter_item\b[^"']*["'][^>]*>/gi;
  const marks = [];
  let m;
  while ((m = re.exec(src))) marks.push({ start: m.index, end: re.lastIndex, tag: m[0] });
  for (let i = 0; i < marks.length; i++) {
    const { end, tag } = marks[i];
    const chunkEnd = i + 1 < marks.length ? marks[i + 1].start : src.length;
    const chunk = src.slice(end, chunkEnd);
    const pending = (chunk.match(/bntHoverTips[^>]*>\s*(\d+)\s*个待完成任务点/) || [])[1];
    if (!pending || Number(pending) <= 0) continue;
    const id = (attrOf(tag, 'id').match(/cur(\d+)/) || [])[1] || '';
    if (!id || result.chapters.some((c) => c.id === id)) continue;
    const nameChunk = (chunk.match(/class=["'][^"']*catalog_name[^"']*["'][^>]*>([\s\S]*?)<\/div>/) || [])[1] || '';
    const name = stripTags(nameChunk);
    result.chapters.push({ id, name: name || attrOf(tag, 'title') || '未命名章节', pending: Number(pending) });
  }
  return result;
}


export function parsePractices(json) {
  const list = (json && json.data && json.data.activeList) || [];
  const out = [];
  for (const a of list) {
    if (String(a.activeType) !== '77' && String(a.type) !== '77') continue;
    const status = Number(a.status);
    if (status === 2) continue; 
    const title = a.nameOne || a.nameTwo || 'AI 实践';
    let stuUrl = '';
    try {
      const content = typeof a.content === 'string' ? JSON.parse(a.content) : a.content;
      stuUrl = (content && content.stuUrl) || '';
    } catch {
      stuUrl = '';
    }
    out.push({
      activeId: String(a.id || ''),
      title: stripTags(title) || 'AI 实践',
      status: status === 1 ? '进行中' : '未开始',
      left: status === 1 ? '进行中' : '',
      startAt: a.startTime ? new Date(Number(a.startTime)).toISOString() : null,
      due: a.endTime ? new Date(Number(a.endTime)).toISOString() : null,
      stuUrl,
    });
  }
  return out;
}


function inferDueFromLeft(left) {
  const s = String(left || '');
  let ms = 0;
  const d = s.match(/(\d+)\s*天/);
  const h = s.match(/(\d+)\s*小时/);
  const m = s.match(/(\d+)\s*分钟/);
  if (d) ms += Number(d[1]) * 86400000;
  if (h) ms += Number(h[1]) * 3600000;
  if (m) ms += Number(m[1]) * 60000;
  return ms > 0 ? new Date(Date.now() + ms).toISOString() : null;
}


export function parseChapterCards(html) {
  const src = String(html || '');
  const m = src.match(/"attachments"\s*:\s*(\[[\s\S]*?\])\s*,\s*"coursename"/);
  if (!m) return [];
  let list;
  try {
    list = JSON.parse(m[1]);
  } catch {
    return [];
  }
  const out = [];
  for (const a of Array.isArray(list) ? list : []) {
    const prop = (a && a.property) || {};
    const workId = String(prop.workid || a.workid || '').trim();
    if (!workId) continue;
    out.push({
      workId,
      enc: String(a.enc || prop.enc || ''),
      title: String(prop.title || '').trim() || '章节测验',
      worktype: String(prop.worktype || ''),
      module: String(prop.module || ''),
    });
  }
  return out;
}

function buildWorkUrl(p) {
  const base = String(p.moocDomain || MOOC).replace(/\/+$/, '');
  const q = new URLSearchParams({
    courseId: p.courseId,
    classId: p.classId,
    cpi: p.cpi || '',
    ut: p.ut || 's',
    t: p.t || String(Date.now()),
    stuenc: p.enc || '',
    enc: p.workEnc || '',
  });
  return `${base}/mooc2/work/list?${q.toString()}`;
}

function buildExamUrl(p) {
  const q = new URLSearchParams({
    courseid: p.courseId,
    clazzid: p.classId,
    cpi: p.cpi || '',
    ut: p.ut || 's',
    t: p.t || String(Date.now()),
    stuenc: p.enc || '',
    enc: p.examEnc || '',
  });
  return `${MOOC}/exam-ans/mooc2/exam/exam-list?${q.toString()}`;
}

function buildChapterUrl(p) {
  const q = new URLSearchParams({
    courseid: p.courseId,
    clazzid: p.classId,
    cpi: p.cpi || '',
    enc: p.enc || '',
    t: p.t || String(Date.now()),
    pageHeader: '-1',
    v: '2',
  });
  return `${MOOC2}/mooc2-ans/mycourse/studentcourse?${q.toString()}`;
}

function buildActiveUrl(p, fid) {
  const q = new URLSearchParams({
    fid: String(fid || ''),
    courseId: p.courseId,
    classId: p.classId,
    showNotStartedActive: '1',
  });
  return `${MOBILE}/v2/apis/active/student/activelist?${q.toString()}`;
}

async function mapLimit(list, limit, fn) {
  const out = new Array(list.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, list.length)) }, async () => {
    while (true) {
      const i = next++;
      if (i >= list.length) return;
      out[i] = await fn(list[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

async function collectCourse(session, course, { fid, log = () => {}, withWorks = true } = {}) {
  const errors = [];
  const items = [];
  let progress = null;
  const base = {
    courseId: course.courseId,
    classId: course.classId,
    courseName: course.name || '',
    entryUrl: course.entryUrl || '',
  };
  let p;
  try {
    p = await getCoursePageParams(session, course, { log, requireWorkEnc: false });
  } catch (e) {
    errors.push(`课程页参数：${e.message}`);
    p = {
      ...base,
      cpi: course.cpi || '',
      enc: course.enc || '',
      workEnc: course.workEnc || '',
      examEnc: course.examEnc || '',
      ut: 's',
      t: String(Date.now()),
      moocDomain: MOOC,
      finished: false,
    };
  }
  const referer = p.entryUrl || course.entryUrl;

  
  if (p.finished) {
    return { course: { ...base, finished: true }, finished: true, items: [], errors: [] };
  }

  
  if (withWorks && p.workEnc) {
    try {
      const url = buildWorkUrl(p);
      const r = await session.fetch(url, { referer });
      const works = parseWorkList(r.text, { baseUrl: url });
      for (const w of works) {
        const status = w.status || '';
        if (status && !PENDING_WORK.test(status)) continue;
        items.push({
          id: `work:${w.workId}`,
          kind: 'work',
          workId: w.workId,
          title: w.name || '未命名作业',
          status: status || '待完成',
          left: w.left || '',
          due: inferDueFromLeft(w.left),
          url: w.url,
          courseName: base.courseName,
          courseId: base.courseId,
          detail: { workId: w.workId, kind: w.kind, answerId: w.answerId || '' },
        });
      }
    } catch (e) {
      errors.push(`作业：${e.message}`);
    }
  }

  
  if (p.examEnc) {
    try {
      const url = buildExamUrl(p);
      const r = await session.fetch(url, { referer });
      for (const ex of parseExamList(r.text)) {
        if (ex.status && /已结束|已批阅/.test(ex.status)) continue;
        const examUrl =
          `https://mooc1.chaoxing.com/exam-ans/exam/test/examcode/examnotes?courseId=${ex.courseId || p.courseId}` +
          `&classId=${ex.classId || p.classId}&examId=${ex.examId}&cpi=${ex.cpi || p.cpi || 0}` +
          (ex.retest ? '&reset=true' : '');
        let meta = null;
        try {
          const mr = await session.fetch(examUrl, { referer: url });
          meta = parseExamMeta(mr.text);
        } catch {
          meta = null;
        }
        items.push({
          id: `exam:${ex.examId}`,
          kind: 'exam',
          examId: ex.examId,
          title: ex.title,
          status: ex.status,
          left: ex.left || '',
          due: ex.due,
          url: examUrl,
          courseName: base.courseName,
          courseId: base.courseId,
          detail: { examId: ex.examId, deadline: ex.due, examUrl, paperId: ex.paperId, openEnc: ex.openEnc, retest: ex.retest, meta },
        });
      }
    } catch (e) {
      errors.push(`考试：${e.message}`);
    }
  }

  
  try {
    const url = buildChapterUrl(p);
    const r = await session.fetch(url, { referer });
    const chap = parseChapterTasks(r.text);
    for (const c of chap.chapters) {
      
      let quiz = null;
      let quizEntry = '';
      try {
        const cardsUrl = `https://mooc1.chaoxing.com/mooc-ans/knowledge/cards?clazzid=${p.classId}&courseid=${p.courseId}&knowledgeid=${c.id}&num=0&ut=s&cpi=${p.cpi || ''}&v=20160407-1`;
        const cr = await session.fetch(cardsUrl, {
          referer: url,
          headers: { 'x-requested-with': 'XMLHttpRequest', accept: 'text/html, */*' },
        });
        const found = parseChapterCards(cr.text);
        if (found.length) quiz = found[0];
        
        
        const srcMatch = String(cr.text || '').match(/_(?:src)="([^"]*\/mooc-ans\/api\/work[^"]*)"/);
        if (srcMatch) {
          const raw = String(srcMatch[1]).replace(/&amp;/g, '&');
          quizEntry = raw.startsWith('http') ? raw : `https://mooc1.chaoxing.com${raw.startsWith('/') ? '' : '/'}${raw}`;
        }
      } catch (e) {
        errors.push(`章节「${c.name}」测验信息：${e.message}`);
      }
      items.push({
        id: `task:${base.courseId}:${c.id}`,
        kind: 'task',
        title: quiz ? quiz.title : c.name,
        status: '待完成',
        left: `${c.pending} 个任务点`,
        due: null,
        url,
        courseName: base.courseName,
        courseId: base.courseId,
        detail: {
          chapterId: c.id,
          chapterName: c.name,
          pending: c.pending,
          done: chap.done,
          total: chap.total,
          classId: p.classId,
          cpi: p.cpi || '',
          workId: quiz ? quiz.workId : null,
          workEnc: quiz ? quiz.enc : '',
          workTitle: quiz ? quiz.title : '',
          workUrl: quiz
            ? quizEntry ||
              `https://mooc1.chaoxing.com/mooc-ans/knowledge/cards?clazzid=${p.classId}&courseid=${p.courseId}&knowledgeid=${c.id}&num=0&ut=s&cpi=${p.cpi || ''}&v=20160407-1`
            : '',
        },
      });
    }
    if (chap.total) progress = { done: chap.done, total: chap.total };
  } catch (e) {
    errors.push(`任务点：${e.message}`);
  }

  
  if (fid) {
    try {
      const url = buildActiveUrl(p, fid);
      const r = await session.fetch(url, {
        referer: `${MOBILE}/page/active/stuActiveList`,
        headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      });
      let json = null;
      try {
        json = JSON.parse(r.text);
      } catch {
        json = null;
      }
      for (const pr of parsePractices(json)) {
        items.push({
          id: `practice:${base.courseId}:${pr.activeId}`,
          kind: 'practice',
          title: pr.title,
          status: pr.status,
          left: pr.left,
          due: pr.due,
          url: pr.stuUrl || `${MOBILE}/page/active/stuActiveList?courseId=${base.courseId}&classId=${base.classId}`,
          courseName: base.courseName,
          courseId: base.courseId,
          detail: { activeId: pr.activeId, startAt: pr.startAt, stuUrl: pr.stuUrl },
        });
      }
    } catch (e) {
      errors.push(`AI 实践：${e.message}`);
    }
  }

  return { course: { ...base, finished: false, progress }, finished: false, items, errors };
}


export async function collectBoard(session, { log = () => {}, concurrency = 3, withWorks = true, courses = null } = {}) {
  const list = courses || (await listCoursesViaHttp(session, { log }));
  const fid = cookieFid(session);
  const results = await mapLimit(list, concurrency, (course) => collectCourse(session, course, { fid, log, withWorks }));

  const items = [];
  const errors = [];
  const courseStats = [];
  const finishedCourses = [];
  for (const r of results) {
    if (r.finished) {
      finishedCourses.push({ name: r.course.courseName, courseId: r.course.courseId, classId: r.course.classId });
      courseStats.push({ ...r.course, counts: { work: 0, exam: 0, task: 0, practice: 0 }, errors: [] });
      continue;
    }
    items.push(...r.items);
    for (const e of r.errors) errors.push(`${r.course.courseName}｜${e}`);
    courseStats.push({
      ...r.course,
      counts: {
        work: r.items.filter((i) => i.kind === 'work').length,
        exam: r.items.filter((i) => i.kind === 'exam').length,
        task: r.items.filter((i) => i.kind === 'task').length,
        practice: r.items.filter((i) => i.kind === 'practice').length,
      },
      errors: r.errors,
    });
  }

  // 学习通已截止的一律不上看板：状态词已截止/已结束/已批阅，或截止时间早于现在
  const isPending = (i) => {
    if (/已完成|已结束|已批阅|已截止/.test(i.status || '')) return false;
    const t = i.due ? Date.parse(i.due) : NaN;
    return !(Number.isFinite(t) && t < Date.now());
  };
  const pending = items.filter(isPending);
  const byTime = (a, b) => {
    const ta = a.due ? Date.parse(a.due) : Number.MAX_SAFE_INTEGER;
    const tb = b.due ? Date.parse(b.due) : Number.MAX_SAFE_INTEGER;
    if (ta !== tb) return ta - tb;
    return String(a.courseName).localeCompare(String(b.courseName));
  };
  return {
    generatedAt: new Date().toISOString(),
    summary: {
      courses: courseStats.length - finishedCourses.length,
      coursesTotal: courseStats.length,
      finished: finishedCourses.length,
      work: pending.filter((i) => i.kind === 'work').length,
      exam: pending.filter((i) => i.kind === 'exam').length,
      task: pending.filter((i) => i.kind === 'task').length,
      practice: pending.filter((i) => i.kind === 'practice').length,
      total: pending.filter((i) => i.kind !== 'task-summary').length,
    },
    items: pending.slice().sort(byTime),
    courses: courseStats,
    finishedCourses,
    errors,
  };
}

export default collectBoard;