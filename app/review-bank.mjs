import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { newDocx } from '../engine/docgen.mjs';

const UNGROUPED = '待归纳';
const UNNAMED_COURSE = '未命名课程';
const UNNAMED_WORK = '未命名作业';
const TYPE_LABELS = new Map([
  ['single', '单选题'], ['multiple', '多选题'], ['judge', '判断题'],
  ['blank', '填空题'], ['short', '简答题'], ['essay', '简答题'],
  ['calc', '计算题'], ['matching', '匹配题'],
]);
const queues = new Map();

// Serialize operations for the same data directory, including privacy deletion.
function enqueue(filePath, operation) {
  const result = (queues.get(filePath) ?? Promise.resolve()).then(operation);
  const next = result.catch(() => {});
  queues.set(filePath, next);
  void next.then(() => {
    if (queues.get(filePath) === next) queues.delete(filePath);
  });
  return result;
}

function xmlText(value) {
  if (typeof value !== 'string') return '';
  // XML 1.0 disallows controls, isolated surrogates, and U+FFFE/U+FFFF.
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/gu, '')
    .replace(/\r\n?/g, '\n').trim();
}

function inlineText(value) {
  return xmlText(value).replace(/\s+/g, ' ');
}

function normalize(value) {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function id(value) {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : inlineText(value);
}

function platformKey(value) {
  const key = inlineText(value).toLowerCase();
  if (!key) throw new TypeError('缺少复习归档平台');
  return key;
}

function metadataName(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    value = value.name ?? value.title ?? value.label;
  }
  const text = inlineText(value);
  return text === UNGROUPED ? '' : text;
}

function normalizeQuestion(question, workKnowledgePoint) {
  const q = typeof question === 'string' ? { stem: question } : question;
  if (!q || typeof q !== 'object') return null;
  const stem = xmlText(q.stem) || xmlText(q.text) || xmlText(q.title) || xmlText(q.question);
  if (!stem) return null;
  const inputOptions = q.opts ?? q.options;
  // Persist only the option text, not keys or markers such as isCorrect.
  const options = Array.isArray(inputOptions)
    ? inputOptions.map((opt) => xmlText(typeof opt === 'string' ? opt : opt?.text ?? opt?.content)).filter(Boolean)
    : [];
  // Some existing parsers retain platform metadata on raw; read only named labels.
  const explicit = metadataName(q.knowledgePoint) || metadataName(q.raw?.knowledgePoint);
  const chapter = metadataName(q.chapterName) || metadataName(q.chapterTitle) || metadataName(q.chapter)
    || metadataName(q.raw?.chapterName) || metadataName(q.raw?.chapterTitle) || metadataName(q.raw?.chapter);
  const type = inlineText(q.type).toLowerCase();
  return {
    key: digest([normalize(stem), options.map(normalize)]), stem, options,
    type: TYPE_LABELS.has(type) ? type : '',
    blanks: Number.isSafeInteger(q.blanks) && q.blanks > 0 ? q.blanks : 0,
    knowledgePoint: explicit || chapter || workKnowledgePoint || UNGROUPED,
    groupingRank: explicit ? 3 : chapter ? 2 : workKnowledgePoint ? 1 : 0,
  };
}

async function loadArchive(filePath) {
  try {
    const archive = JSON.parse(await readFile(filePath, 'utf8'));
    if (archive?.version === 1 && Array.isArray(archive.courses)) return archive;
  } catch (error) {
    if (error.code === 'ENOENT') return { version: 1, courses: [] };
    if (!(error instanceof SyntaxError)) throw error;
  }
  // A JSON parser error may include snippets of private data; don't propagate it.
  throw new Error('复习归档格式无效');
}

function describe(course) {
  return {
    platform: course.platform, courseId: course.courseId, courseName: course.courseName,
    workCount: course.works.length,
    questionCount: course.works.reduce((sum, work) => sum + work.questions.length, 0),
    updatedAt: course.updatedAt,
  };
}

function safeFileLabel(label) {
  const safe = inlineText(label).replace(/[<>:"/\\|?*]/g, '_').replace(/^[. ]+|[. ]+$/g, '');
  return Array.from(safe).slice(0, 48).join('') || '课程';
}

function optionLabel(index) {
  return index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
}

export function createReviewBank({ dataDir }) {
  if (typeof dataDir !== 'string' || !dataDir.trim()) throw new TypeError('缺少复习归档数据目录');
  const directory = path.resolve(dataDir);
  const filePath = path.join(directory, 'review-bank.json');
  const tempPath = `${filePath}.tmp`;

  async function saveArchive(archive) {
    await mkdir(directory, { recursive: true });
    try {
      await writeFile(tempPath, JSON.stringify(archive), { mode: 0o600 });
      await rename(tempPath, filePath);
    } finally {
      await rm(tempPath, { force: true });
    }
  }

  async function record({ platform, courseId, courseName, workId, workName, questions, knowledgePoint }) {
    const keyPlatform = platformKey(platform);
    const incomingCourseName = inlineText(courseName);
    const explicitCourseId = id(courseId);
    if (!explicitCourseId && !incomingCourseName) return null;
    const keyCourse = explicitCourseId || `title:${digest(normalize(incomingCourseName))}`;
    const workPoint = metadataName(knowledgePoint);
    const incoming = (Array.isArray(questions) ? questions : [])
      .map((q) => normalizeQuestion(q, workPoint)).filter(Boolean);
    if (!incoming.length) return null;
    const incomingWorkName = inlineText(workName);
    const explicitWorkId = id(workId);
    const keyWork = explicitWorkId ? `id:${explicitWorkId}` : incomingWorkName
      ? `title:${digest(normalize(incomingWorkName))}` : `content:${digest(incoming.map((q) => q.key).sort())}`;

    return enqueue(filePath, async () => {
      const archive = await loadArchive(filePath);
      const now = new Date().toISOString();
      let course = archive.courses.find((c) => c.platform === keyPlatform && c.courseId === keyCourse);
      let changed = false;
      if (!course) {
        course = { platform: keyPlatform, courseId: keyCourse, courseName: UNNAMED_COURSE, works: [] };
        archive.courses.push(course);
        changed = true;
      }
      if (incomingCourseName && incomingCourseName !== course.courseName) {
        course.courseName = incomingCourseName;
        changed = true;
      }
      let work = course.works.find((item) => item.key === keyWork);
      if (!work) {
        work = { key: keyWork, name: UNNAMED_WORK, questions: [] };
        course.works.push(work);
        changed = true;
      }
      if (incomingWorkName && incomingWorkName !== work.name) {
        work.name = incomingWorkName;
        changed = true;
      }
      const byKey = new Map(work.questions.map((q) => [q.key, q]));
      for (const q of incoming) {
        const previous = byKey.get(q.key);
        if (!previous) {
          work.questions.push(q);
          byKey.set(q.key, q);
          changed = true;
          continue;
        }
        if (q.groupingRank > previous.groupingRank) {
          previous.knowledgePoint = q.knowledgePoint;
          previous.groupingRank = q.groupingRank;
          changed = true;
        }
        if (!previous.type && q.type) {
          previous.type = q.type;
          changed = true;
        }
        if (!previous.blanks && q.blanks) {
          previous.blanks = q.blanks;
          changed = true;
        }
      }
      if (changed) {
        course.updatedAt = now;
        await saveArchive(archive);
      }
      return describe(course);
    });
  }

  async function courses(platform) {
    const keyPlatform = platformKey(platform);
    return enqueue(filePath, async () => {
      const archive = await loadArchive(filePath);
      return archive.courses.filter((course) => course.platform === keyPlatform).map(describe)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.courseName.localeCompare(b.courseName, 'zh-CN') || a.courseId.localeCompare(b.courseId));
    });
  }

  async function exportCourse({ platform, courseId, outDir, onProgress, limit }) {
    const keyPlatform = platformKey(platform);
    const keyCourse = id(courseId);
    if (!keyCourse) throw new TypeError('请选择复习课程');
    if (typeof outDir !== 'string' || !outDir.trim()) throw new TypeError('缺少复习导出目录');
    const cap = limit == null ? Infinity : Number(limit);
    if (limit != null && (!Number.isSafeInteger(cap) || cap < 1)) throw new TypeError('复习导出数量须为正整数');

    return enqueue(filePath, async () => {
      const archive = await loadArchive(filePath);
      const course = archive.courses.find((c) => c.platform === keyPlatform && c.courseId === keyCourse);
      if (!course) throw new Error('找不到选中的复习课程');

      const groups = new Map();
      let questionCount = 0;
      let workCount = 0;
      for (const work of course.works) {
        const selected = work.questions.slice(0, cap - questionCount);
        if (selected.length) workCount++;
        for (const question of selected) {
          const label = question.knowledgePoint;
          if (!groups.has(label)) groups.set(label, []);
          groups.get(label).push({ workName: work.name, question });
        }
        questionCount += selected.length;
        if (questionCount >= cap) break;
      }

      const title = `${course.courseName} · 课程复习题库`;
      const blocks = [{ type: 'p', text: `共 ${questionCount} 题 · ${workCount} 份作业（不含答案）` }];
      let number = 0;
      const orderedGroups = [...groups.entries()].sort(([a], [b]) =>
        a === UNGROUPED ? Number(b !== UNGROUPED) : b === UNGROUPED ? -1 : a.localeCompare(b, 'zh-CN'));
      for (const [label, rows] of orderedGroups) {
        blocks.push({ type: 'h1', text: label });
        for (const { workName, question } of rows) {
          const label = TYPE_LABELS.get(question.type);
          blocks.push({ type: 'p', text: `${++number}. ${label ? `【${label}】` : ''}${question.stem}` });
          question.options.forEach((text, index) => {
            blocks.push({ type: 'p', text: `    ${optionLabel(index)}. ${text}` });
          });
          if (question.blanks) blocks.push({ type: 'p', text: `    填空数：${question.blanks}` });
          blocks.push({ type: 'p', text: `    来源：${course.courseName} / ${workName}` }, { type: 'spacer' });
        }
      }
      const filename = `${safeFileLabel(course.courseName)}-复习题库-${randomUUID()}.docx`;
      const exportedPath = path.resolve(outDir, filename);
      onProgress?.({ phase: 'render', done: 0, total: 1, note: '正在生成复习题库 Word' });
      newDocx({ title, blocks, outPath: exportedPath });
      onProgress?.({ phase: 'done', done: 1, total: 1, note: '复习题库 Word 已生成' });
      return { ...describe(course), workCount, questionCount, filename, filePath: exportedPath };
    });
  }

  async function clear() {
    return enqueue(filePath, async () => {
      await rm(tempPath, { force: true });
      await rm(filePath, { force: true });
    });
  }

  return { record, courses, exportCourse, clear };
}
