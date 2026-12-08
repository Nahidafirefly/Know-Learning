
import fs from 'node:fs';
import path from 'node:path';
import { normalizePaper } from './questions.mjs';
import { writeQuestionBank } from '../../app/exporter.mjs';

const MAX_QUESTIONS = 150;
const CACHE_DAYS = 3;

function cacheDir() {
  const dir = path.join(process.cwd(), 'data', 'cache', 'ityxb-questions');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function readCache(courseId, workId) {
  try {
    const file = path.join(cacheDir(), `${courseId}-${workId}.json`);
    const st = fs.statSync(file);
    if (Date.now() - st.mtimeMs > CACHE_DAYS * 86400000) return null;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(data.questions) ? data.questions : null;
  } catch {
    return null;
  }
}

function writeCache(courseId, workId, name, questions) {
  try {
    const file = path.join(cacheDir(), `${courseId}-${workId}.json`);
    fs.writeFileSync(file, JSON.stringify({ workId, name, savedAt: new Date().toISOString(), questions }));
  } catch {
    
  }
}

export async function exportItyxbCourse({ client, course, api, apiKey, outDir, limit = MAX_QUESTIONS, includeUnstarted = false, log = () => {}, onProgress = () => {} }) {
  if (!course || !course.id) throw new Error('缺少课程信息');
  const cap = Math.max(1, Math.min(MAX_QUESTIONS, Number(limit) || MAX_QUESTIONS));

  const works = (await client.busyworks({ courseId: course.id, pageSize: 100 })) || [];
  log(`课程「${course.name}」共 ${works.length} 项作业`);
  onProgress({ phase: 'collect', done: 0, total: works.length, note: '正在抓作业题目' });

  const collected = [];
  const errors = [];
  let opened = 0;
  let cachedCount = 0;
  let startedCount = 0;

  for (const w of works) {
    if (collected.length >= cap) break;
    const cached = readCache(course.id, w.id);
    if (cached) {
      cachedCount++;
      for (const q of cached) collected.push({ q, workName: w.name, workId: w.id, source: 'busywork' });
      log(`「${w.name}」命中缓存 ${cached.length} 题`);
      opened++;
      onProgress({ phase: 'collect', done: opened, total: works.length, note: '正在抓作业题目（缓存）' });
      continue;
    }

    let questions = null;
    try {
      const paper = await client.findBusywork(w.id);
      const parsed = normalizePaper(paper);
      questions = (parsed.questions || []).filter((q) => q && q.stem);
      log(`「${w.name}」读作答记录，抓到 ${questions.length} 题`);
    } catch (e1) {
      if (includeUnstarted) {
        try {
          const paper = await client.startBusywork(w.id);
          startedCount++;
          const parsed = normalizePaper(paper);
          questions = (parsed.questions || []).filter((q) => q && q.stem);
          log(`「${w.name}」开始作答并抓到 ${questions.length} 题（会记一次作答记录）`);
        } catch (e2) {
          errors.push(`「${w.name}」：${e2.message}`);
          log(`「${w.name}」抓题失败：${e2.message}`);
        }
      } else {
        errors.push(`「${w.name}」：尚未开始作答（${e1.message}）`);
        log(`「${w.name}」跳过：还没开始作答（勾选「包含未开始」可让程序替你开始）`);
      }
    }

    if (questions) {
      writeCache(course.id, w.id, w.name, questions);
      for (const q of questions) collected.push({ q, workName: w.name, workId: w.id, source: 'busywork' });
    }
    opened++;
    onProgress({ phase: 'collect', done: opened, total: works.length, note: '正在抓作业题目' });
  }

  if (cachedCount) log(`其中 ${cachedCount} 项作业来自本地题目缓存`);
  if (startedCount) log(`有 ${startedCount} 项作业是本次才开始作答的`);

  if (!collected.length) {
    throw new Error(`没有抓到题目${errors.length ? `；原因：${errors.slice(0, 3).join('；')}` : ''}`);
  }

  const res = await writeQuestionBank({
    collected,
    courseName: course.name,
    api,
    apiKey,
    outDir,
    limit: cap,
    log,
    onProgress,
    errors,
  });
  return { ...res, started: startedCount, cached: cachedCount };
}

export default { exportItyxbCourse };