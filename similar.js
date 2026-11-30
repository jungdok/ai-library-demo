/*
 * 기록도서관: 비슷한 기록 찾기 (0.3.6), 말로 찾기 search (0.3.7)
 * 도서관 페이지(library.js)에서만 씁니다.
 * - 의미(Gemini 임베딩): 기록에 emb(Float32Array), embModel, embSig가 있으면 코사인 유사도로 비교.
 * - 낱말 겹침: 임베딩이 없으면 제목·질문·답변의 낱말 조각(한글은 두 글자씩)을 TF-IDF로 비교. API 키 없이 동작.
 */
(function (root) {
  'use strict';

  const EMB_DIM = 768;
  const EMB_MIN = 0.62;  // 의미 비교: 이보다 낮으면 "비슷하지 않음" (실제로 써 보며 조절)
  const WORD_MIN = 0.06; // 낱말 비교: 이보다 낮으면 "비슷하지 않음" (시험: 관련 0.08~0.3, 무관 0.02 안팎)

  // ───────── 임베딩에 넣을 글 ─────────
  // 기록이 바뀌면(질문 추가, 카드 생성) embSig가 달라져서 다시 만들 대상이 됨
  const embSig = rec => `${(rec.turns || []).length}|${rec.summary ? 1 : 0}|${String(rec.title || '').length}`;

  function embText(rec) {
    const turns = rec.turns || [];
    const parts = [rec.title || ''];
    const qs = turns.map(t => t.q).filter(q => q && q !== rec.title);
    if (qs.length) parts.push(qs.join(' / '));
    if (rec.summary) parts.push(rec.summary);
    if ((rec.keyPoints || []).length) parts.push(rec.keyPoints.join(' '));
    const a = turns.map(t => t.a || '').join('\n')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[#*`|>]/g, ' ').replace(/\s+/g, ' ');
    parts.push(a);
    return parts.join('\n').slice(0, 2000);
  }

  const hasEmb = (rec, model) => !!(rec && rec.emb && rec.emb.length && (!model || rec.embModel === model));
  const embFresh = (rec, model) => hasEmb(rec, model) && rec.embSig === embSig(rec);

  function cosine(a, b) {
    let dot = 0, na = 0, nb = 0;
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
    return na && nb ? dot / Math.sqrt(na * nb) : 0;
  }

  // ───────── 낱말 겹침 (TF-IDF) ─────────
  const HANGUL = /[가-힣]/;

  function addTokens(map, text, weight) {
    const words = String(text || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
    for (const w of words) {
      if (HANGUL.test(w)) {
        if (w.length < 2) continue;
        for (let i = 0; i < w.length - 1; i++) {
          const g = w.slice(i, i + 2);
          map.set(g, (map.get(g) || 0) + weight);
        }
      } else if (w.length >= 2 && !/^\d+$/.test(w)) {
        map.set(w, (map.get(w) || 0) + weight);
      }
    }
  }

  function rawGrams(rec) {
    const m = new Map();
    const turns = rec.turns || [];
    addTokens(m, rec.title, 3);
    addTokens(m, turns.map(t => t.q).join(' '), 2);
    addTokens(m, (rec.tags || []).join(' '), 2);
    addTokens(m, rec.summary || '', 2);
    addTokens(m, turns.map(t => t.a || '').join(' ').replace(/\([^)]*https?:[^)]*\)/g, ' ').slice(0, 1500), 1);
    return m;
  }

  // 모든 기록의 낱말 벡터를 한 번에 만듦 (도서관이 다시 읽힐 때마다 새로)
  function buildWordIndex(recs) {
    const raw = new Map();
    const df = new Map();
    for (const r of recs) {
      const m = rawGrams(r);
      raw.set(r.id, m);
      for (const g of m.keys()) df.set(g, (df.get(g) || 0) + 1);
    }
    const N = recs.length || 1;
    const vecs = new Map();
    for (const [id, m] of raw) {
      const v = new Map();
      let norm = 0;
      for (const [g, tf] of m) {
        const d = df.get(g);
        if (d > N * 0.5 && N > 10) continue; // 거의 모든 기록에 나오는 조각(니다, 습니 등)은 무시
        const w = (1 + Math.log(tf)) * Math.log(1 + N / d);
        v.set(g, w);
        norm += w * w;
      }
      vecs.set(id, { v, norm: Math.sqrt(norm) || 1 });
    }
    vecs.df = df; // 검색어 벡터 만들 때 씀
    vecs.N = N;
    return vecs;
  }

  // 검색어 → 낱말 벡터 (기록 색인과 같은 방식)
  function queryVec(text, idx) {
    const m = new Map();
    addTokens(m, text, 1);
    const v = new Map();
    let norm = 0;
    for (const [g, tf] of m) {
      const d = idx.df.get(g);
      if (!d) continue;
      const w = (1 + Math.log(tf)) * Math.log(1 + idx.N / d);
      v.set(g, w);
      norm += w * w;
    }
    return { v, norm: Math.sqrt(norm) || 1 };
  }

  // 말로 찾기 (0.3.7): 검색어와 뜻·낱말이 비슷한 기록. qEmb(검색어 임베딩)가 있으면 의미로, 없으면 낱말 조각으로.
  // 돌려주는 값: { by: 'emb' | 'words', items: [{ rec, score }] }
  const QUERY_EMB_MIN = 0.55;  // 검색어-기록 의미 비교 기준 (검색어는 짧아서 기록끼리보다 낮게)
  const QUERY_WORD_MIN = 0.05;
  function search(query, recs, opts) {
    const n = (opts && opts.n) || 10;
    if (opts && opts.qEmb) {
      const items = recs.filter(r => hasEmb(r, opts.model))
        .map(r => ({ rec: r, score: cosine(opts.qEmb, r.emb) }))
        .filter(x => x.score >= QUERY_EMB_MIN)
        .sort((a, b) => b.score - a.score).slice(0, n);
      return { by: 'emb', items };
    }
    const idx = opts && opts.wordIndex;
    if (!idx) return { by: 'words', items: [] };
    const qv = queryVec(query, idx);
    if (!qv.v.size) return { by: 'words', items: [] };
    const items = recs.map(r => { const v = idx.get(r.id); return { rec: r, score: v ? wordScore(qv, v) : 0 }; })
      .filter(x => x.score >= QUERY_WORD_MIN)
      .sort((a, b) => b.score - a.score).slice(0, n);
    return { by: 'words', items };
  }

  function wordScore(a, b) {
    const [s, l] = a.v.size < b.v.size ? [a, b] : [b, a];
    let dot = 0;
    for (const [g, w] of s.v) { const w2 = l.v.get(g); if (w2) dot += w * w2; }
    return dot / (a.norm * b.norm);
  }

  // ───────── 비슷한 기록 찾기 ─────────
  // 돌려주는 값: { by: 'emb' | 'words', items: [{ rec, score }] }
  function find(target, recs, opts) {
    const n = (opts && opts.n) || 5;
    const model = opts && opts.model;
    const others = recs.filter(r => r.id !== target.id && !(target.threadId && r.threadId === target.threadId));
    if (hasEmb(target, model)) {
      const items = others.filter(r => hasEmb(r, target.embModel))
        .map(r => ({ rec: r, score: cosine(target.emb, r.emb) }))
        .filter(x => x.score >= EMB_MIN)
        .sort((a, b) => b.score - a.score).slice(0, n);
      // 임베딩이 있는 기록이 아직 적으면 낱말 비교로 채움
      if (items.length >= Math.min(n, 3) || !(opts && opts.wordIndex)) return { by: 'emb', items };
    }
    const idx = opts && opts.wordIndex;
    const tv = idx && idx.get(target.id);
    if (!tv) return { by: 'words', items: [] };
    const items = others.map(r => { const v = idx.get(r.id); return { rec: r, score: v ? wordScore(tv, v) : 0 }; })
      .filter(x => x.score >= WORD_MIN)
      .sort((a, b) => b.score - a.score).slice(0, n);
    return { by: 'words', items };
  }

  root.AILSimilar = { EMB_DIM, EMB_MIN, WORD_MIN, embSig, embText, hasEmb, embFresh, cosine, buildWordIndex, find, search };
})(typeof globalThis !== 'undefined' ? globalThis : self);
