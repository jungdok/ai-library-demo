/*
 * 기록도서관: 맥락 찾기 규칙 (0.4.5, D단계)
 * 도서관 페이지(lib-context.js, lib-kinds.js), background.js(알림·자동 정리), offscreen(옵시디언)이 함께 씀. 화면(DOM)은 쓰지 않음.
 *
 * 기록에 저장되는 칸 (DB 버전 그대로 3)
 *   bundle: { name, by: 'gemini' | 'user', at }  주제 묶음 이름 (예: "공양왕 고증", "와인 발효", "프리미어 편집")
 *     같은 걸 여러 번 찾아본 기록끼리 같은 이름. Gemini에 이미 있는 이름을 같이 줘서 다시 쓰게 함
 *   era: { label, from, to }  역사 기록의 시대 (예: "고려 말", 1388, 1392). 기원전은 음수. 역사가 아니면 없음
 * 키가 없거나 아직 안 묶은 기록은 낱말 비교로 잠깐 묶어 보여 줌 (저장 안 함, by: 'words')
 */
(function (root) {
  'use strict';

  const cut = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
  const keyOf = s => String(s || '').toLowerCase().replace(/[\s·.,\-_/()[\]'"]+/g, '');
  const MIN_GROUP = 2; // 묶음 화면에 보일 최소 기록 수
  const NO_BUNDLE = new Set(['junk']); // 정리 대상은 묶지 않음

  // ───────── 저장된 칸 다듬기 ─────────
  function normBundle(name, by) {
    const n = cut(name, 20).replace(/^["'#]+|["']+$/g, '');
    if (!n || /^(없음|기타|none|-)$/i.test(n)) return null;
    return { name: n, by: by || 'gemini', at: Date.now() };
  }

  function normEra(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const label = cut(raw.label, 20);
    const num = v => (v === '' || v == null || !isFinite(+v) ? null : Math.round(+v));
    let from = num(raw.from);
    let to = num(raw.to);
    if (from == null && to == null) return null;
    if (from == null) from = to;
    if (to == null || to < from) to = from;
    if (from < -5000 || to > 2100) return null;
    return { label, from, to };
  }

  const bundleOf = rec => (rec && rec.bundle && rec.bundle.name) || '';
  const yearText = y => (y < 0 ? `기원전 ${-y}년` : `${y}년`);
  function eraText(e) {
    if (!e) return '';
    const yrs = e.from === e.to ? yearText(e.from) : `${yearText(e.from)}~${e.to < 0 ? -e.to + '년' : e.to + '년'}`;
    return e.label ? `${e.label} (${yrs})` : yrs;
  }

  // 이미 있는 묶음 이름 (많이 쓴 순). Gemini가 같은 이름을 다시 쓰게
  function namesOf(all) {
    const m = new Map();
    for (const r of all || []) {
      const n = bundleOf(r);
      if (!n) continue;
      const k = keyOf(n);
      const o = m.get(k) || { name: n, n: 0, at: 0 };
      o.n++;
      if ((r.createdAt || 0) > o.at) { o.at = r.createdAt || 0; if (r.bundle.by === 'user') o.name = n; }
      m.set(k, o);
    }
    return [...m.values()].sort((a, b) => b.n - a.n || b.at - a.at).map(o => o.name);
  }

  // 같은 묶음 기록들 (오래된 것부터)
  function sameBundle(rec, all) {
    const k = keyOf(bundleOf(rec));
    if (!k) return [];
    return (all || []).filter(r => keyOf(bundleOf(r)) === k).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  }

  // 저장된 묶음 목록: [{ key, name, recs(오래된 순), by: 'saved', first, last, eraN }]
  function savedGroups(all) {
    const m = new Map();
    for (const r of all || []) {
      const n = bundleOf(r);
      if (!n) continue;
      const k = keyOf(n);
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(r);
    }
    const names = new Map(namesOf(all).map(n => [keyOf(n), n]));
    return [...m].filter(([, recs]) => recs.length >= MIN_GROUP).map(([k, recs]) => group(k, names.get(k) || bundleOf(recs[0]), recs, 'saved'));
  }

  function group(key, name, recs, by) {
    recs = recs.slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    return { key, name, recs, by, first: recs[0].createdAt, last: recs[recs.length - 1].createdAt, eraN: recs.filter(r => r.era).length };
  }

  // 아직 안 묶은 기록을 낱말 비교로 잠깐 묶기 (저장 안 함). near(a) → a와 충분히 비슷한 기록들
  // 사슬처럼 커지지 않게, 묶음 첫 기록과 비슷한 것만 (최대 12개)
  function wordGroups(recs, near) {
    const left = (recs || []).filter(r => !bundleOf(r) && !(r.bundle && r.bundle.by === 'user')).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    const ok = new Set(left.map(r => r.id));
    const used = new Set();
    const out = [];
    for (const a of left) {
      if (used.has(a.id)) continue;
      const g = [a];
      for (const b of near(a) || []) {
        if (g.length >= 12) break;
        if (!ok.has(b.id) || used.has(b.id) || g.includes(b)) continue;
        g.push(b);
      }
      if (g.length < MIN_GROUP) continue;
      g.forEach(r => used.add(r.id));
      out.push(group('w:' + a.id, `"${cut(a.title, 16)}" 비슷한 기록`, g, 'words'));
    }
    return out;
  }

  // 연표 순: 시대가 있는 건 연도순, 없는 건 뒤에 찾은 순
  function byEra(recs) {
    return recs.slice().sort((a, b) => {
      if (a.era && b.era) return a.era.from - b.era.from || a.era.to - b.era.to || a.createdAt - b.createdAt;
      if (a.era) return -1;
      if (b.era) return 1;
      return a.createdAt - b.createdAt;
    });
  }

  // 그날 앞뒤로 찾은 기록: 같은 날, 시간순으로 앞 n개 / 뒤 n개
  function dayAround(rec, all, n) {
    n = n || 2;
    const d = new Date(rec.createdAt);
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const same = (all || []).filter(r => r.id !== rec.id && r.createdAt >= day && r.createdAt < day + 86400000)
      .sort((a, b) => a.createdAt - b.createdAt);
    return {
      before: same.filter(r => r.createdAt <= rec.createdAt).slice(-n),
      after: same.filter(r => r.createdAt > rec.createdAt).slice(0, n),
    };
  }

  // ───────── Gemini에 보낼 설명 (gemini.js) ─────────
  function bundlePrompt(names) {
    const nl = (names || []).slice(0, 60);
    return `bundle: 이 기록이 들어갈 "주제 묶음" 이름 (4~12자). 같은 것을 여러 번 찾아볼 만한 구체적인 덩어리로 (예: "공양왕 고증", "와인 발효", "프리미어 편집", "힉스필드 요금제").
    "역사", "요리"처럼 너무 넓은 이름은 쓰지 마.${nl.length ? ` 아래 이미 있는 묶음 중 같은 덩어리면 그 이름을 글자 그대로 써: ${nl.join(', ')}` : ''}
    정리 대상(junk)처럼 묶을 필요가 없으면 "".
- era: 역사(인물·사건·시대·유물·고증)에 대한 기록이면 시대. label(예: "고려 말", "조선 세종"), from·to(서기 연도 숫자, 기원전은 음수). 역사가 아니면 label "", from 0, to 0.`;
  }
  const ERA_SCHEMA = { type: 'OBJECT', properties: { label: { type: 'STRING' }, from: { type: 'INTEGER' }, to: { type: 'INTEGER' } } };
  // Gemini가 준 era: label이 없고 0,0이면 역사 아님
  const eraFromGemini = raw => (raw && (raw.label || raw.from || raw.to) ? normEra(raw) : null);

  root.AILContext = {
    MIN_GROUP, NO_BUNDLE, keyOf, normBundle, normEra, bundleOf, eraText, namesOf, sameBundle, savedGroups, wordGroups, byEra, dayAround,
    bundlePrompt, ERA_SCHEMA, eraFromGemini,
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
