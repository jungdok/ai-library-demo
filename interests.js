/*
 * 기록도서관: 내 관심사 (0.4.20, window.AILInterests)
 * 도서관이 짐작한 "내 관심사"를 내가 보고 고치고 지우는 기능의 규칙. 화면(DOM)은 안 씀.
 * library(lib-interests.js), background.js(자동 정리·알림), offscreen(옵시디언)이 함께 씀.
 *
 * 저장: chrome.storage.local 'interests' = { list: [항목], geminiAt }
 *   항목 { id, name, why, words: [낱말], by: 'rule'|'gemini'|'user', state: 'on'|'maybe'|'no', quiet, at }
 *     on = 내가 맞다고 한 것 / maybe = Gemini가 짐작해서 확인 기다리는 것 / no = 아니라고 한 것 (다시 안 짐작)
 *     quiet = 이 관심사 기록은 "전에 물어봤어요" 알림을 안 띄움
 * 낱말 규칙 짐작(묶음·태그)은 저장하지 않고 그때그때 계산 (derive). 내가 누르면 그때 저장.
 * 쓰는 곳: Gemini 자동 정리·일괄 분류 지시문(promptLine, 호출 수 그대로), 알림(isQuiet), AI 비서 추천 질문, 옵시디언 index.md
 */
(function (root) {
  'use strict';

  const KEY = 'interests';
  const MAX = 40;           // 저장하는 항목 수 (아니에요 포함)
  const MAX_MAYBE = 12;     // 확인 기다리는 짐작은 이만큼만
  const MIN_RECS = 3;       // 규칙 짐작: 기록이 이만큼은 있어야
  const cut = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
  const keyOf = s => String(s || '').toLowerCase().replace(/[\s·.,\-_/()[\]'"#]+/g, '');
  // 관심사 이름에 흔히 붙지만 혼자서는 뜻이 없는 낱말 (매칭에서 뺌)
  const GENERIC = new Set(['방법', '정리', '추천', '비교', '관련', '기록', '공부', '정보', '이유', '차이', '사용법', '사용', '하는법', '원리', '뜻', '종류', '고르기', '구매', '선택']);

  function wordsOf(name, extra) {
    const out = [];
    const add = w => {
      w = cut(w, 20).toLowerCase();
      if (w.length < 2 || GENERIC.has(w) || out.includes(w)) return;
      out.push(w);
    };
    String(name || '').split(/[\s·,/&+()\-]+/).forEach(add);
    (Array.isArray(extra) ? extra : String(extra || '').split(/[,\n]/)).forEach(add);
    return out.slice(0, 8);
  }

  function norm(it) {
    if (!it || typeof it !== 'object') return null;
    const name = cut(it.name, 24);
    if (!name) return null;
    return {
      id: it.id || 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name,
      why: cut(it.why, 80),
      words: wordsOf(name, it.words),
      by: ['rule', 'gemini', 'user'].includes(it.by) ? it.by : 'user',
      state: ['on', 'maybe', 'no'].includes(it.state) ? it.state : 'on',
      quiet: !!it.quiet,
      at: it.at || Date.now(),
    };
  }

  function clean(data) {
    const list = [];
    const seen = new Set();
    for (const raw of (data && data.list) || []) {
      const it = norm(raw);
      if (!it || seen.has(keyOf(it.name))) continue;
      seen.add(keyOf(it.name));
      list.push(it);
    }
    return { list: list.slice(0, MAX), geminiAt: (data && data.geminiAt) || 0 };
  }

  async function load() {
    try { return clean((await chrome.storage.local.get(KEY))[KEY]); } catch (e) { return clean(null); }
  }
  async function save(data) {
    const d = clean(data);
    await chrome.storage.local.set({ [KEY]: d });
    return d;
  }

  const find = (data, name) => (data.list || []).find(x => keyOf(x.name) === keyOf(name));

  // ───────── 기록과 맞춰 보기 ─────────
  function hayOf(rec) {
    const parts = [rec.title, ...(rec.turns || []).map(t => t && t.q), (rec.bundle && rec.bundle.name) || '', (rec.tags || []).join(' '), rec.topic || ''];
    return parts.join(' ').toLowerCase();
  }

  function matches(rec, it) {
    if (!rec || !it) return false;
    const k = keyOf(it.name);
    if (rec.bundle && rec.bundle.name && keyOf(rec.bundle.name) === k) return true;
    if ((rec.tags || []).some(t => keyOf(t) === k)) return true;
    const ws = it.words && it.words.length ? it.words : wordsOf(it.name);
    if (!ws.length) return false;
    const hay = hayOf(rec);
    const n = ws.filter(w => hay.includes(w)).length;
    return n >= Math.max(1, Math.ceil(ws.length / 2));
  }

  const recsOf = (it, recs) => (recs || []).filter(r => matches(r, it)).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  // ───────── 규칙으로 짐작 (저장 안 함) ─────────
  // 주제 묶음(Gemini가 붙인 이름)과 내가 단 태그 중 기록이 3개 넘는 것. 이미 목록에 있는 이름(아니에요 포함)은 빼고
  function derive(recs, data) {
    const C = root.AILContext;
    const known = new Set(((data && data.list) || []).map(x => keyOf(x.name)));
    const m = new Map();
    const put = (name, rec, src) => {
      const k = keyOf(name);
      if (!k || k.length < 2 || known.has(k)) return;
      const o = m.get(k) || { name: cut(name, 24), key: k, src, recs: [] };
      if (!o.recs.includes(rec)) o.recs.push(rec);
      m.set(k, o);
    };
    for (const r of recs || []) {
      if (r.kind === 'junk' && r.kindBy === 'user') continue;
      const b = C ? C.bundleOf(r) : (r.bundle && r.bundle.name);
      if (b) put(b, r, 'bundle');
      for (const t of r.tags || []) put(t, r, 'tag');
    }
    const now = Date.now();
    // 이미 목록에 있는 관심사(맞아요·아니에요·짐작)의 기록들: 이 기록이 대부분인 짐작은 같은 것이라 뺌
    const taken = ((data && data.list) || []).map(it => new Set(recsOf(it, recs).map(r => r.id))).filter(x => x.size);
    const overlaps = (ids, set) => { let k = 0; for (const id of ids) if (set.has(id)) k++; return k / Math.min(ids.size, set.size) >= 0.7; };
    // 기록이 70% 넘게 같은 짐작(같은 기록의 묶음과 태그 등)은 하나로: 묶음 > 태그, 기록 많은 것 먼저
    const groups = [];
    for (const o of [...m.values()].filter(x => x.recs.length >= MIN_RECS)
      .sort((a, b) => (a.src === 'bundle' ? 0 : 1) - (b.src === 'bundle' ? 0 : 1) || b.recs.length - a.recs.length)) {
      const ids = new Set(o.recs.map(r => r.id));
      if (taken.some(t => overlaps(ids, t))) continue;
      const same = groups.find(g => { let k = 0; for (const r of g.recs) if (ids.has(r.id)) k++; return k / Math.min(ids.size, g.recs.length) >= 0.7; });
      if (same) { (same.also = same.also || []).push(o.src === 'tag' ? '#' + o.name : o.name); continue; }
      groups.push(o);
    }
    // 묶음·태그 짐작이 적으면 (Gemini 정리 전, 키 없음) 낱말로 채움
    if (groups.length < 8) {
      const used = new Set([...known, ...groups.map(o => o.key)]);
      const busy = [...taken, ...groups.map(g => new Set(g.recs.map(r => r.id)))];
      const ws = wordGuess((recs || []).filter(r => !(r.kind === 'junk' && r.kindBy === 'user')), used, 8 - groups.length, busy);
      for (const g of ws) if (!used.has(keyOf(g.name))) groups.push({ name: g.name, key: keyOf(g.name), src: 'words', recs: g.recs.slice(), words: g.name.split(' ') });
    }
    return groups.map(o => {
      o.recs.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      const last = o.recs[0].createdAt || 0;
      const days = Math.max(0, (now - last) / 86400000);
      const why = (o.src === 'tag' ? `내가 단 태그 #${o.name} · 기록 ${o.recs.length}개`
        : o.src === 'words' ? `질문에 "${o.words[0]}" 낱말이 나온 기록 ${o.recs.length}개 (서로 다른 날)`
        : `"${o.name}" 묶음 · 기록 ${o.recs.length}개`) + (o.also ? ` (${o.also.slice(0, 2).join(', ')}도 같은 기록)` : '');
      return {
        name: o.name, words: o.words || [], by: 'rule', state: 'maybe', src: o.src, n: o.recs.length, last, ids: o.recs.slice(0, 5).map(r => r.id),
        why, score: o.recs.length * (o.src === 'words' ? 0.8 : 1) + Math.max(0, 3 - days / 30),
      };
    }).sort((a, b) => b.score - a.score).slice(0, 12);
  }

  // ───────── 낱말로 짐작 (키 없이, 묶음·태그가 없을 때) ─────────
  // 제목·질문에 여러 번(서로 다른 기록 3개 이상) 나온 낱말. 같은 기록들에 같이 나오는 낱말은 하나로 합침 ("와인" + "탄닌")
  const JOSA = /(에서는|에서|으로는|으로|에게|까지|부터|이랑|하고|처럼|보다|이란|이라|이나|라는|이는|에는|와는|과는|은|는|이|가|을|를|의|에|로|와|과|도|만|랑|란)$/;
  const STOP = new Set(('뭐야 뭐지 뭔가 무엇 무슨 어떻게 어떤 어디 언제 얼마 얼마나 누가 누구 있나요 있어 있나 없어 하는 하는법 되는 되나 되나요 좋은 좋아 가장 제일 정말 진짜 ' +
    '그리고 그냥 이거 그거 저거 이것 그것 여기 거기 때문 경우 정도 이유 방법 차이 추천 비교 관련 정리 알려 알려줘 알려줘요 설명 설명해 의미 뜻 ' +
    '하면 하나 하나요 해야 해줘 할까 할때 때는 같은 다른 많이 너무 요즘 최근 오늘 내일 어제 지금 한국 사람 사용 사용법 이란 이라는 입니다 인가요 인가 ' +
    'ai google 구글 검색 질문 대한 대해 어떤게 뭐가 뭘까 왜죠 왜요 인지 할수 수있 확인 이미지 사진 화면 업로드 첨부 ' +
    'the a an of to in on at is are be and or for with from by it this that what how why who which found my your').split(/\s+/));
  function tokensOf(text) {
    const out = new Set();
    for (let w of String(text || '').toLowerCase().split(/[^0-9a-z가-힣]+/)) {
      if (!w) continue;
      if (/[가-힣]/.test(w) && w.length >= 3) w = w.replace(JOSA, '');
      if (w.length < 2 || /\d/.test(w) || STOP.has(w) || GENERIC.has(w)) continue;
      if (/(요|죠|까|니|나요|세요|해줘|할까|인가)$/.test(w) && w.length <= 4) continue; // 말끝
      out.add(w);
    }
    return out;
  }
  // taken: 이미 목록에 있는 관심사들의 기록 id 묶음 (그 기록이 대부분인 낱말은 같은 관심사라서 뺌)
  function wordGuess(recs, known, want, taken) {
    const df = new Map(); // 낱말 → 기록들
    for (const r of recs || []) {
      const toks = tokensOf([r.title, ...(r.type === 'lens' ? [] : (r.turns || []).map(t => t && t.q))].join(' '));
      for (const t of toks) { if (!df.has(t)) df.set(t, []); df.get(t).push(r); }
    }
    const minN = Math.max(3, Math.round((recs || []).length * 0.015));
    const maxN = Math.max(8, Math.round((recs || []).length * 0.4)); // 너무 흔한 낱말은 관심사가 아님
    const dayN = rs => new Set(rs.map(r => new Date(r.createdAt || 0).toDateString())).size;
    // 하루에 몰아서 찾은 건 관심사보다 그날 일이라서, 서로 다른 날 2번 이상 나온 낱말만
    const words = [...df].filter(([w, rs]) => rs.length >= minN && rs.length <= maxN && !known.has(keyOf(w)) && dayN(rs) >= 2)
      .sort((a, b) => b[1].length * Math.min(3, dayN(b[1])) - a[1].length * Math.min(3, dayN(a[1])));
    const picked = (taken || []).map(ids => ({ ids, words: [], taken: true }));
    for (const [w, rs] of words) {
      const set = new Set(rs.map(r => r.id));
      // 이미 고른 낱말과 기록이 70% 넘게 겹치면 그 낱말의 짝으로
      const same = picked.find(p => { let k = 0; for (const id of set) if (p.ids.has(id)) k++; return k / set.size >= 0.7; });
      if (same) { if (!same.taken && same.words.length < 4) same.words.push(w); continue; }
      picked.push({ w, words: [w], ids: set, recs: rs });
      if (picked.filter(p => !p.taken).length >= (want || 8)) break;
    }
    return picked.filter(p => !p.taken).map(p => {
      // 짝 낱말이 거의 늘 같이 나오면 이름에 붙임 ("와인 탄닌")
      const pair = p.words[1] && p.recs.filter(r => tokensOf(r.title + ' ' + ((r.turns || [])[0] || {}).q).has(p.words[1])).length >= p.recs.length * 0.6 ? p.words[1] : '';
      return { name: pair ? `${p.w} ${pair}` : p.w, words: p.words, recs: p.recs, src: 'words' };
    });
  }

  // ───────── 고치기 ─────────
  function upsert(data, item) {
    const d = clean(data);
    const it = norm(item);
    if (!it) return d;
    const i = d.list.findIndex(x => keyOf(x.name) === keyOf(it.name) || x.id === it.id);
    if (i >= 0) d.list[i] = { ...d.list[i], ...it, id: d.list[i].id };
    else d.list.unshift(it);
    return trim(d);
  }

  function trim(d) {
    // 확인 기다리는 짐작이 너무 많으면 오래된 것부터 버림 (내가 누른 건 안 버림)
    let maybe = d.list.filter(x => x.state === 'maybe').sort((a, b) => b.at - a.at);
    const drop = new Set(maybe.slice(MAX_MAYBE).map(x => x.id));
    d.list = d.list.filter(x => !drop.has(x.id));
    if (d.list.length > MAX) {
      // 그래도 많으면 아니에요 중 오래된 것부터
      const no = d.list.filter(x => x.state === 'no').sort((a, b) => a.at - b.at);
      const cutN = d.list.length - MAX;
      const gone = new Set(no.slice(0, cutN).map(x => x.id));
      d.list = d.list.filter(x => !gone.has(x.id)).slice(0, MAX);
    }
    return d;
  }

  // Gemini가 짐작한 것 넣기: 이미 있는 이름(아니에요 포함)은 건드리지 않음
  function addGuesses(data, guesses) {
    let d = clean(data);
    let n = 0;
    for (const g of guesses || []) {
      if (!g || !g.name || find(d, g.name)) continue;
      d = upsert(d, { name: g.name, why: g.why, words: g.words, by: 'gemini', state: 'maybe', at: Date.now() });
      n++;
    }
    d.geminiAt = Date.now();
    return { data: d, added: n };
  }

  // 백업에서 가져오기: 내 것에 없는 이름만 더함
  function merge(local, incoming) {
    let d = clean(local);
    for (const it of (incoming && incoming.list) || []) if (it && it.name && !find(d, it.name)) d = upsert(d, it);
    return d;
  }

  // ───────── 다른 곳에서 쓰기 ─────────
  const onList = data => ((data && data.list) || []).filter(x => x.state === 'on');

  // Gemini 지시문 한 덩어리 (확인한 것·아니라고 한 것이 없으면 빈 글 → 지시문 그대로)
  function promptLine(data) {
    const on = onList(data).map(x => x.name).slice(0, 20);
    const no = ((data && data.list) || []).filter(x => x.state === 'no').map(x => x.name).slice(0, 15);
    if (!on.length && !no.length) return '';
    return '\n[내 관심사] ' + (on.length ? `내가 확인한 관심사: ${on.join(', ')}.` : '') + (no.length ? ` 관심사가 아니라고 한 것: ${no.join(', ')}.` : '') +
      (on.length ? ' 관심사와 관련된 기록은 보관함(junk)으로 보내지 말고, 묶음 이름을 정할 땐 맞는 관심사 이름이 있으면 그걸 써 줘.' : '');
  }

  // 이 기록이 "알림 안 받기"한 관심사에 들어가면 true
  function isQuiet(rec, data) {
    for (const it of (data && data.list) || []) if (it.quiet && it.state !== 'no' && matches(rec, it)) return true;
    return false;
  }

  // Gemini로 짐작하기 (gemini.js guessInterests / weeklySummary가 씀)
  const SCHEMA = {
    type: 'ARRAY',
    items: {
      type: 'OBJECT',
      properties: { name: { type: 'STRING' }, why: { type: 'STRING' }, words: { type: 'ARRAY', items: { type: 'STRING' } } },
      required: ['name', 'why'],
    },
  };
  function guessPrompt(data) {
    const on = onList(data).map(x => x.name);
    const no = ((data && data.list) || []).filter(x => x.state === 'no').map(x => x.name);
    return `interests: 이 기록들로 짐작한 내 관심사 3~6개. 한 번 찾고 만 게 아니라 여러 번 이어서 찾아본 주제만.
  name은 10자 안팎의 짧은 이름 (예: "와인 양조", "프리미어 편집", "고려 말 역사"), why는 그렇게 본 근거 한 줄 ("~를 여러 번 찾아봐서"),
  words는 이 관심사 기록에 자주 나오는 낱말 2~4개.` +
      (on.length ? `\n  이미 확인한 관심사(다시 내지 마): ${on.join(', ')}` : '') +
      (no.length ? `\n  관심사가 아니라고 한 것(내지 마): ${no.join(', ')}` : '');
  }
  function fromGemini(arr, data) {
    const out = [];
    for (const g of Array.isArray(arr) ? arr : []) {
      const name = cut(g && g.name, 24);
      if (!name || (data && find(data, name)) || out.some(x => keyOf(x.name) === keyOf(name))) continue;
      out.push({ name, why: cut(g.why, 80), words: wordsOf(name, g.words) });
    }
    return out.slice(0, 6);
  }

  root.AILInterests = {
    KEY, keyOf, wordsOf, load, save, clean, find, matches, recsOf, derive, upsert, addGuesses, merge,
    onList, promptLine, isQuiet, SCHEMA, guessPrompt, fromGemini,
  };
})(typeof self !== 'undefined' ? self : this);
