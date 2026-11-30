/*
 * 기록도서관: 결정·선택 화면 (0.4.3, C단계)
 * library.js·lib-kinds.js 다음에 로드. 표 규칙은 decide.js(AILDecide), 결과(outcome)는 kinds.js(AILKinds).
 * - 상세 보기 맨 위 비교표 #d-table: 이 기록 표 / 같은 비교 대상(subject) 기록을 합친 표(항목마다 가장 최근 기준, 기준 날짜)
 *   표 복사(엑셀·구글 시트에 붙여넣기), CSV 저장, 비교표 만들기(Gemini 1번). 키가 없으면 답변 속 마크다운 표를 보여 줌
 * - "내 결정 기록" 화면 #view-decide: 산 것 / 고른 것 / 해결한 것 탭 (outcome.mode buy / choose / solve)
 *   각 탭 안에서 했어요 / 아직 / 안 했어요, 한 줄 = "목적 → 결과", 안 한 사유 통계(mode별), 추천 대신 고른 것(offList)
 */
(() => {
  'use strict';
  const L = window.AILLib;
  const K = window.AILKinds;
  const D = window.AILDecide;
  const { $, esc } = L;
  const S = () => L.state;
  const byId = id => S().all.find(x => x.id === id);

  // ───────── 공용: 표 그리기·복사·저장 ─────────
  function tableHtml(t, curId) {
    const merged = t.rows.some(r => r.at);
    return `<div class="dt-wrap"><table class="dt">
      <thead><tr><th scope="col">항목</th>${t.cols.map(c => `<th scope="col">${esc(c)}</th>`).join('')}${merged ? '<th scope="col">기준</th>' : ''}</tr></thead>
      <tbody>${t.rows.map(r => `<tr${merged && r.id === curId ? ' class="cur"' : ''}><th scope="row">${esc(r.item)}</th>${r.cells.map(c => `<td>${esc(c || '-')}</td>`).join('')}` +
        (merged ? `<td class="dt-at">${r.id === curId ? esc(L.fmtDate(r.at)) : `<button type="button" class="linkbtn" data-dact="open" data-id="${esc(r.id)}" title="이 값이 나온 기록 열기">${esc(L.fmtDate(r.at))}</button>`}</td>` : '') + '</tr>').join('')}</tbody>
    </table></div>`;
  }

  async function copyTable(t) {
    const tsv = D.toTSV(t);
    const g = tsv.split('\n').map(l => l.split('\t'));
    const html = `<table>${g.map((r, i) => `<tr>${r.map(c => i ? `<td>${esc(c)}</td>` : `<th>${esc(c)}</th>`).join('')}</tr>`).join('')}</table>`;
    try {
      // 표 모양(html)과 탭으로 나눈 글자를 같이: 엑셀·구글 시트에 붙이면 칸이 나뉨
      await navigator.clipboard.write([new ClipboardItem({
        'text/plain': new Blob([tsv], { type: 'text/plain' }),
        'text/html': new Blob([html], { type: 'text/html' }),
      })]);
    } catch (e) {
      await navigator.clipboard.writeText(tsv);
    }
    L.toast('표를 복사했어요. 엑셀이나 구글 시트에 붙여 넣으면 칸이 나뉘어요.');
  }

  function saveFile(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name.replace(/[\\/:*?"<>|]+/g, ' ').trim();
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  // ───────── 상세 보기 비교표 ─────────
  const view = {}; // id → 'one' | 'merged'
  const busy = new Set();
  let shown = null; // 지금 보이는 표 (복사·저장용)

  function renderDetail(s) {
    const box = $('d-table');
    if (!box || !s) return;
    const isBuy = s._kind && s._kind.kind === 'buy';
    const t = D.tableOf(s);
    if (!isBuy && !s.table) { box.hidden = true; shown = null; return; }
    box.hidden = false;
    const key = !!L.gm().apiKey;
    const making = busy.has(s.id);
    if (!t) {
      shown = null;
      box.innerHTML = `<div class="dt-head"><h3>📊 비교표</h3></div>
        <p class="hint">${making ? 'Gemini가 비교표를 만드는 중이에요…' : key ? '아직 비교표가 없어요. 답변에서 후보와 기준을 뽑아 표로 만들 수 있어요 (Gemini 1번).' : '아직 비교표가 없어요. Gemini 키를 넣으면 답변에서 후보와 기준을 뽑아 표로 만들어요.'}</p>
        ${key ? `<div class="row"><button type="button" data-dact="make" data-id="${esc(s.id)}"${making ? ' disabled' : ''}>✦ 비교표 만들기</button></div>` : ''}`;
      return;
    }
    const group = s.table ? D.sameSubject(s, S().all) : [];
    const canMerge = group.length > 1;
    const mode = canMerge ? (view[s.id] || 'merged') : 'one';
    const show = mode === 'merged' ? D.mergeTables(group) : t;
    shown = { t: show, subject: t.subject || s.title, at: s.createdAt };
    const by = t.by === 'answer' ? '답변 속 표를 그대로 보여 줘요' : 'Gemini가 답변에서 정리한 표';
    box.innerHTML = `<div class="dt-head">
        <h3>📊 비교표${t.subject ? ` <span class="dt-subj">${esc(t.subject)}</span>` : ''}</h3>
        <span class="kb-asof">${mode === 'merged' ? '항목마다 가장 최근 기준' : esc(K.asOf(s))}</span>
        ${canMerge ? `<div class="study-mode dt-switch" role="group" aria-label="표 범위">
          <button type="button" data-dact="view" data-v="one" data-id="${esc(s.id)}" aria-pressed="${mode === 'one'}">이 기록</button>
          <button type="button" data-dact="view" data-v="merged" data-id="${esc(s.id)}" aria-pressed="${mode === 'merged'}">같은 대상 ${group.length}개 합침</button></div>` : ''}
      </div>
      ${tableHtml(show, s.id)}
      <p class="dt-note">${esc(t.note ? t.note + ' · ' : '')}${esc(by)}${mode === 'merged' ? ' · 같은 항목은 가장 최근 기록 값으로(빈 칸만 예전 기록 값), "기준" 날짜를 누르면 그 기록이 열려요' : ''}</p>
      <div class="row dt-btns">
        <button type="button" data-dact="copy">표 복사 (엑셀·시트)</button>
        <button type="button" data-dact="csv">CSV 저장</button>
        ${key ? `<button type="button" class="link" data-dact="make" data-id="${esc(s.id)}"${making ? ' disabled' : ''}>${making ? '만드는 중…' : s.table ? '다시 만들기' : '✦ Gemini로 정리하기'}</button>` : ''}
      </div>`;
  }

  async function makeOne(id) {
    const s = byId(id);
    const g = L.gm();
    if (!s || !g.apiKey || busy.has(id)) return;
    busy.add(id);
    if (S().openId === id) renderDetail(s);
    try {
      const got = await AILGemini.makeTables([s], { subjects: D.subjectsOf(S().all.filter(x => x.id !== id)) },
        { apiKey: g.apiKey, model: g.model || AILGemini.DEFAULT_MODEL });
      if (!got[id]) { L.toast('비교할 후보를 찾지 못했어요 (후보가 하나뿐인 대화일 수 있어요).'); return; }
      await AILDB.patch(id, { table: got[id] });
      s.table = got[id];
      L.index(s);
      L.obsSoon();
      L.toast('비교표를 만들었어요.');
    } catch (e) {
      L.toast('비교표를 만들지 못했어요: ' + String(e && e.message || e));
    } finally {
      busy.delete(id);
      if (S().openId === id) renderDetail(byId(id));
    }
  }

  // ───────── "내 결정 기록" 화면 ─────────
  const TABS = [
    { mode: 'buy', label: '산 것', ico: '🛒', done: '샀어요', notyet: '고민 중', dropped: '안 샀어요' },
    { mode: 'choose', label: '고른 것', ico: '🎯', done: '정했어요', notyet: '아직 못 정함', dropped: '안 하기로 함' },
    { mode: 'solve', label: '해결한 것', ico: '🔧', done: '해결했어요', notyet: '아직 해결 중', dropped: '포기함' },
  ];
  let tab = null;

  function decided() {
    return S().all.map(s => ({ s, o: K.outcomeOf(s) })).filter(x => x.o && TABS.some(t => t.mode === x.o.mode))
      .sort((a, b) => (b.o.at || b.s.createdAt) - (a.o.at || a.s.createdAt));
  }

  function rowHtml({ s, o }) {
    const p = K.purposeOf(s) || s.title;
    const res = K.outcomeText({ ...o, askAt: null });
    return `<li class="dc-row">
      <button type="button" class="dc-main" data-dact="open" data-id="${esc(s.id)}"><b>${esc(p)}</b> <span class="dc-arrow">→</span> ${esc(res)}</button>
      <p class="dc-meta">${o.offList ? '<span class="dc-off">추천 대신 고름</span>' : ''}${esc(s.title)} · ${esc(L.fmtDate(o.at || s.createdAt))}` +
      (o.status === 'notyet' && o.askAt ? ` · ${esc(L.fmtDate(o.askAt))}에 다시 물어봐요` : '') + (o.note ? ` · 메모: ${esc(o.note)}` : '') + '</p></li>';
  }

  function render() {
    const box = $('dc-body');
    if (!box) return;
    const all = decided();
    const by = m => all.filter(x => x.o.mode === m);
    // 아직 답하지 않은 것 (확인할 것): 이 화면에서도 바로 답하게
    const now = Date.now();
    const asks = S().all.filter(s => K.askOf(s, now) === 'follow').sort((a, b) => b.createdAt - a.createdAt);
    const askBy = m => asks.filter(s => K.followOf(s).mode === m);
    if (!tab) tab = (TABS.find(t => by(t.mode).length || askBy(t.mode).length) || TABS[0]).mode;
    $('dc-tabs').innerHTML = TABS.map(t => `<button type="button" data-dact="tab" data-v="${t.mode}" aria-pressed="${tab === t.mode}">${t.ico} ${t.label} <span class="n">${by(t.mode).length}</span>` +
      (askBy(t.mode).length ? `<span class="dc-askn" title="확인할 것">📥${askBy(t.mode).length}</span>` : '') + '</button>').join('');
    const T = TABS.find(t => t.mode === tab);
    const list = by(tab);
    const mine = askBy(tab);
    const ASK_MAX = 10;
    const card = window.AILKindsUI && window.AILKindsUI.askCardHtml;
    const pend = mine.length && card ? `<section class="dc-sec dc-asks"><h3>📥 확인할 것 <span class="n">${mine.length}</span></h3>
      <p class="hint">한가할 때 답해 주세요. 답하면 아래 목록으로 옮겨져요.</p>
      <ol class="dc-list">${mine.slice(0, ASK_MAX).map(card).join('')}</ol>
      ${mine.length > ASK_MAX ? `<p class="hint">그 밖에 ${mine.length - ASK_MAX}개는 위 것들에 답하면 이어서 나와요.</p>` : ''}</section>` : '';
    if (!list.length) {
      box.innerHTML = pend + `<div class="empty" data-ico="${T.ico}"><h2>아직 ${T.label}이 없어요</h2><p>"확인할 것"에 답하면 여기에 모여요.</p></div>`;
      return;
    }
    const sec = (st, label) => {
      const items = list.filter(x => x.o.status === st);
      return items.length ? `<section class="dc-sec"><h3>${esc(label)} <span class="n">${items.length}</span></h3><ol class="dc-list">${items.map(rowHtml).join('')}</ol></section>` : '';
    };
    // 안 한 사유 통계 (이 탭만)
    const reasons = new Map();
    list.filter(x => x.o.status === 'dropped').forEach(x => { const r = x.o.reason || '사유 안 적음'; reasons.set(r, (reasons.get(r) || 0) + 1); });
    const rs = [...reasons.entries()].sort((a, b) => b[1] - a[1]);
    const max = rs.length ? rs[0][1] : 1;
    const stats = rs.length ? `<section class="dc-sec dc-stats"><h3>${esc(T.dropped)} 사유</h3><ul>${rs.map(([r, n]) =>
      `<li><span class="dc-r">${esc(r)}</span><span class="dc-bar"><i style="width:${Math.round(n / max * 100)}%"></i></span><b>${n}</b></li>`).join('')}</ul></section>` : '';
    // 추천 대신 고른 것
    const off = list.filter(x => x.o.offList);
    const offs = off.length ? `<section class="dc-sec"><h3>추천 대신 고른 것 <span class="n">${off.length}</span></h3>
      <p class="hint">Gemini 답변의 후보 말고 다른 걸 골랐던 기록이에요. 내 기준을 알 수 있어요.</p>
      <ul class="dc-offlist">${off.map(({ s, o }) => `<li><button type="button" class="linkbtn" data-dact="open" data-id="${esc(s.id)}">${esc(o.pick || '-')}</button>` +
        ` <span class="dc-meta">${esc(K.purposeOf(s) || s.title)}${o.reason ? ` · 이유: ${esc(o.reason)}` : ''}</span></li>`).join('')}</ul></section>` : '';
    box.innerHTML = pend + sec('done', T.done) + sec('notyet', T.notyet) + sec('dropped', T.dropped) + stats + offs +
      `<div class="row"><button type="button" class="link" data-dact="csv-all">이 목록 CSV 저장</button></div>`;
  }

  function csvAll() {
    const T = TABS.find(t => t.mode === tab);
    const rows = [['날짜', '목적', '결과', '상태', '고른 것', '가격', '사유', '추천 대신', '메모', '기록 제목']];
    decided().filter(x => x.o.mode === tab).forEach(({ s, o }) => rows.push([
      D.ymd(o.at || s.createdAt), K.purposeOf(s), K.outcomeText({ ...o, askAt: null }), T[o.status] || o.status,
      o.pick || '', o.price || '', o.reason || '', o.offList ? '예' : '', o.note || '', s.title,
    ]));
    const cell = c => /[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : String(c);
    saveFile(`내 결정 기록-${T.label}-${D.ymd()}.csv`, '﻿' + rows.map(r => r.map(cell).join(',')).join('\r\n'), 'text/csv');
  }

  // ───────── 클릭 ─────────
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-dact]');
    if (!b) return;
    const id = b.dataset.id;
    switch (b.dataset.dact) {
      case 'open': L.openDetail(id); return;
      case 'view': view[id] = b.dataset.v; renderDetail(byId(id)); return;
      case 'copy': if (shown) copyTable(shown.t).catch(err => L.toast('복사하지 못했어요: ' + err.message)); return;
      case 'csv': if (shown) saveFile(`비교표-${shown.subject}-${D.ymd(shown.at)}.csv`, D.toCSV(shown.t), 'text/csv'); return;
      case 'make': makeOne(id); return;
      case 'tab': tab = b.dataset.v; render(); return;
      case 'csv-all': csvAll(); return;
      default:
    }
  });

  window.AILDecideUI = { renderDetail, render };
})();
