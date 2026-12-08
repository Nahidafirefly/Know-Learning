
const TYPE_MAP = {
  0: 'single',
  1: 'multi',
  2: 'judge',
  3: 'blank',
  4: 'short',
  5: 'short',
};


const JUMP_MAP = {
  danxuan: 'single',
  duoxuan: 'multi',
  panduan: 'judge',
  tiankong: 'blank',
  jianda: 'short',
  jieda: 'short',
  biancheng: 'short',
  program: 'short',
};

const TYPE_NAME_MAP = [
  [/单选/, 'single'],
  [/多选|不定项/, 'multi'],
  [/判断/, 'judge'],
  [/填空/, 'blank'],
  [/简答|问答|论述|编程|程序|计算|分析/, 'short'],
];

function pick(obj, keys, dflt = '') {
  for (const k of keys) {
    const v = obj && obj[k];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return dflt;
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}


function parseOptions(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return [];
  const s = value.trim();
  if (s[0] !== '[') return [];
  try {
    const arr = JSON.parse(s);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function inferType(item, groupType) {
  if (groupType) return groupType;
  const jump = String(pick(item, ['typeJump', 'type', 'jump'], '')).toLowerCase();
  if (JUMP_MAP[jump]) return JUMP_MAP[jump];
  const name = String(pick(item, ['typeName', 'questionTypeName', 'typeStr'], ''));
  for (const [re, type] of TYPE_NAME_MAP) if (re.test(name)) return type;
  const n = Number(pick(item, ['questionType', 'qtype', 'typeId'], NaN));
  if (Number.isFinite(n) && TYPE_MAP[n]) return TYPE_MAP[n];
  const opts = parseOptions(pick(item, ['options', 'optionList', 'items', 'choices'], []));
  if (opts.length === 2) {
    const texts = opts.map((o) => stripHtml(typeof o === 'string' ? o : pick(o, ['content', 'text', 'optionContent', 'option'])));
    if (texts.every((x) => /^(正确|错误|对|错|是|否|true|false|√|×)$/i.test(x))) return 'judge';
  }
  if (opts.length > 0) return 'single';
  return 'short';
}

function normalizeOptions(item) {
  const raw = parseOptions(pick(item, ['options', 'optionList', 'choices', 'items'], []));
  return raw.map((o, i) => {
    if (typeof o === 'string') return { key: String.fromCharCode(65 + i), text: stripHtml(o) };
    const key = String(pick(o, ['key', 'optionKey', 'optionCode', 'label', 'code'], ''));
    const text = stripHtml(pick(o, ['content', 'text', 'optionContent', 'option', 'title']));
    const letter = (key || String.fromCharCode(65 + i)).trim().toUpperCase();
    return { key: letter, text: text || letter };
  });
}

function normalizeOptionKey(text, i) {
  
  const s = String(text || '').trim();
  const m = s.match(/^([A-Za-z])\s*[、.．)）:：]?\s*(.*)$/s);
  if (m && m[1] && m[2] !== undefined) {
    return { key: m[1].toUpperCase(), text: m[2].trim() || s };
  }
  return { key: String.fromCharCode(65 + i), text: stripHtml(s) };
}


function normalizeOptionList(item) {
  const list = pick(item, ['questionOptionList', 'optionList', 'optionsList'], []);
  if (!Array.isArray(list) || !list.length) return [];
  return list.map((o, i) => {
    const raw = typeof o === 'string' ? o : pick(o, ['text', 'content', 'optionContent', 'option']);
    const { key, text } = normalizeOptionKey(raw, i);
    return { key, text };
  });
}

function blankCountOf(item) {
  const stu = pick(item, ['stuAnswer'], '');
  if (typeof stu === 'string' && /^\[/.test(stu.trim())) {
    try {
      const arr = JSON.parse(stu);
      if (Array.isArray(arr) && arr.length) return arr.length;
    } catch {
      
    }
  }
  const n = Number(pick(item, ['blankCount', 'blankNum', 'spaceNum', 'tiankongSize'], 0));
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function normalizeOne(item, index, groupType) {
  const qid = String(
    
    pick(item, ['busyworkQuestionId', 'id', 'questionId', 'epQuestionId', 'ep_question_id'], `q${index + 1}`),
  );
  const stem = stripHtml(
    pick(
      item,
      ['questionContentText', 'questionContent', 'stem', 'content', 'title', 'questionStem', 'name'],
      '',
    ),
  ).slice(0, 4000);
  const type = inferType(item, groupType);
  let opts = [];
  if (type !== 'short' && type !== 'blank') {
    opts = normalizeOptionList(item);
    if (!opts.length) opts = normalizeOptions(item);
  }
  if (type === 'judge' && opts.length) {
    
  }
  return {
    qid,
    type,
    typename: pick(item, ['typeName', 'questionTypeName'], ''),
    stem,
    opts,
    blanks: type === 'blank' ? blankCountOf(item) : 0,
    required: true,
    index,
    raw: item,
  };
}

const TYPE_GROUPS = ['danxuan', 'duoxuan', 'panduan', 'tiankong', 'jianda', 'jieda', 'biancheng', 'program'];

function collectQuestions(root) {
  const out = [];
  // 形态零（传智 startBusywork 实测）：按题型分组 {danxuan:{qNum,lists:[...]}, duoxuan, panduan, …}
  for (const g of TYPE_GROUPS) {
    const group = root[g];
    const lists = group && (Array.isArray(group) ? group : group.lists || group.questions || group.list);
    if (!Array.isArray(lists) || !lists.length) continue;
    const groupType = JUMP_MAP[g] || '';
    for (const q of lists) out.push(normalizeOne(q, out.length, groupType));
  }
  if (out.length) return out;
  
  const groups = pick(root, ['paperData', 'questionGroups', 'groups'], []);
  if (Array.isArray(groups) && groups.length) {
    for (const g of groups) {
      const jump = String(pick(g, ['typeJump', 'type', 'jump'], '')).toLowerCase();
      const groupType = JUMP_MAP[jump] || '';
      const lists = pick(g, ['lists', 'questions', 'list', 'items'], []);
      if (!Array.isArray(lists)) continue;
      for (const q of lists) out.push(normalizeOne(q, out.length, groupType));
    }
    if (out.length) return out;
  }
  
  const candidates = [
    root.questionList,
    root.questions,
    root.busyworkQuestions,
    root.paperQuestions,
    root.items,
    root.cases,
    root.list,
  ];
  for (const c of candidates) {
    if (Array.isArray(c) && c.length) {
      for (const q of c) out.push(normalizeOne(q, out.length, ''));
      break;
    }
  }
  return out;
}


export function normalizePaper(paper) {
  const root = (paper && (paper.resultObject || paper.data || paper)) || {};
  const questions = collectQuestions(root).filter((q) => q.stem || q.opts.length);
  return {
    title: String(pick(root, ['name', 'title', 'busyworkName', 'paperName', 'testName'], '')),
    total: Number(pick(root, ['questionTotal', 'questionsNumber', 'total', 'questionCount'], questions.length)) || questions.length,
    questions,
    rawKeys: Object.keys(root).slice(0, 30),
  };
}


function letterIndex(letter, optsLength) {
  const s = String(letter || '').trim().toUpperCase();
  if (/^\d+$/.test(s)) return Number(s);
  if (/^[A-Z]$/.test(s)) return s.charCodeAt(0) - 65;
  return -1;
}


export function encodeAnswer(question, answer) {
  const type = question.type;
  if (type === 'multi') {
    const list = Array.isArray(answer) ? answer : String(answer || '').toUpperCase().match(/[A-Z]/g) || [];
    const idx = list
      .map((x) => letterIndex(x, question.opts.length))
      .filter((n) => n >= 0)
      .sort((a, b) => a - b);
    return [...new Set(idx)].join(',');
  }
  if (type === 'single') {
    const idx = letterIndex(Array.isArray(answer) ? answer[0] : answer, question.opts.length);
    return idx >= 0 ? String(idx) : '';
  }
  if (type === 'judge') {
    const s = String(answer ?? '').trim();
    if (/^(true|对|正确|√|是|1)$/i.test(s)) return '对';
    if (/^(false|错|错误|×|否|0)$/i.test(s)) return '错';
    
    const idx = letterIndex(s, question.opts.length);
    if (idx >= 0 && question.opts[idx]) {
      const text = question.opts[idx].text;
      if (/^(正确|对|是|√|true)$/i.test(text)) return '对';
      if (/^(错误|错|否|×|false)$/i.test(text)) return '错';
    }
    return s;
  }
  if (type === 'blank') {
    const arr = Array.isArray(answer)
      ? answer
      : String(answer ?? '')
          .split(/[|｜;；\n]/)
          .map((x) => x.trim())
          .filter(Boolean);
    return JSON.stringify(arr.length ? arr : [String(answer ?? '')]);
  }
  
  return JSON.stringify(String(answer ?? ''));
}


export function objectiveQuestions(questions) {
  const set = new Set(['single', 'multi', 'judge', 'blank']);
  return questions.filter((q) => set.has(q.type));
}