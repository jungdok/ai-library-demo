// lib-hint.js — AI 비서에서 스스로 떠올리게 돕기 (0.4.6, E단계)
// 기억 서가(지식·개념 + 방법·사용법) 기록에 대해 물으면 바로 답하지 않고
//   1) 언제·어떤 맥락에서 찾았는지 → 2) 단서 한두 개 → 3) 답
// 순서로 보여 줌. 버튼: 떠올랐어요 / 힌트 더 / 답 보기.
// 결정·선택·일회성 기록이 근거면 바로 답하고 "○월 기준이라 지금은 바뀌었을 수 있어요"를 붙임.
// 설정 settings.chatHint (기본 켜짐). 비서 입력창 아래 체크로 켜고 끔.
// library.js가 HUI('함수')로 부름. 메시지 객체 m.hint = { rid, ctx[], clues[], step, end: null|'got'|'shown' }
(function () {
  'use strict';
  const L = () => window.AILLib || {};
  const K = window.AILKinds;
  const C = window.AILContext;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const WHERE = { text: '구글 AI 모드', lens: '구글 렌즈', claude: '클로드', gemini: '제미나이' };
  const CHANGING = ['buy', 'once']; // 바뀌는 정보 (가격·요금·영업시간·일정 등)

  let on = true;
  chrome.storage.local.get('settings').then(r => {
    on = !(r && r.settings && r.settings.chatHint === false);
    const box = document.getElementById('ch-hint');
    if (box) box.checked = on;
  }).catch(() => {});

  document.addEventListener('change', async e => {
    if (!e.target.closest('#ch-hint')) return;
    on = e.target.checked;
    const r = await chrome.storage.local.get('settings').catch(() => ({}));
    await chrome.storage.local.set({ settings: { ...((r && r.settings) || {}), chatHint: on } });
    const t = L().toast;
    if (t) t(on ? '기억 기록은 힌트부터 보여 드릴게요 💡' : '이제 바로 답해 드릴게요');
  });

  // 이 질문에 힌트 모드를 쓸지 (Gemini에 단서도 같이 달라고 할지)
  // "정리해 줘", "목록", "바로 알려 줘" 같은 건 힌트 없이
  const DIRECT = /정리|요약|목록|리스트|몇\s*개|비교|바로|그냥\s*알려|답만|힌트\s*(없이|말고)|전부|모두/;
  function wants(q) {
    return on && !DIRECT.test(String(q || ''));
  }

  const isMem = rec => !!rec && K.isMemory(rec);
  const kindId = rec => (rec._kind || K.kindOf(rec)).kind;

  // 주인공 기록: Gemini가 고른 번호(main), 없으면 첫 번째
  function mainOf(recs, r) {
    if (r && Number.isInteger(r.main)) return r.main > 0 ? recs[r.main - 1] || null : null;
    return recs[0] || null;
  }

  function partOfDay(h) {
    return h < 5 ? '새벽' : h < 11 ? '아침' : h < 14 ? '점심 무렵' : h < 18 ? '오후' : h < 22 ? '저녁' : '밤';
  }

  // 1단계: 언제·어떤 맥락에서 찾았는지 (키 없이, 제목·답은 안 보여 줌)
  function contextLines(rec) {
    const lib = L();
    const all = (lib.state && lib.state.all) || [];
    const d = new Date(rec.createdAt);
    const out = [];
    const ago = lib.ago ? lib.ago(rec.createdAt).replace(/\s*저장$/, '') : '';
    out.push(`📅 ${lib.fmtDate ? lib.fmtDate(rec.createdAt) : d.toLocaleDateString()} ${partOfDay(d.getHours())}에 ${WHERE[rec.type] || 'AI'}에서 찾아봤어요${ago ? ` (${ago})` : ''}`);
    const b = C && C.bundleOf(rec);
    if (b) out.push(`🧩 「${b}」 묶음에 있는 기록이에요`);
    else if (lib.topicOf) { const t = lib.topicOf(rec); if (t && t.name) out.push(`📚 ${t.name} 서가에 있어요`); }
    if (rec.era && C) out.push(`🏛️ 시대: ${C.eraText(rec.era)}`);
    const purpose = (rec.outcome && rec.outcome.purpose) || rec.purpose;
    if (purpose) out.push(`🎯 그때 목적: ${purpose}`);
    if (C) {
      const near = C.dayAround(rec, all, 2);
      const names = [...near.before, ...near.after].map(r => `"${String(r.title || '').slice(0, 20)}"`);
      if (names.length) out.push(`🔗 그날 앞뒤로 ${names.join(', ')}도 찾아봤어요`);
    }
    const turns = (rec.turns || []).length;
    if (turns >= 3) out.push(`💬 이어서 ${turns}번이나 물어본 대화예요`);
    return out;
  }

  // 키가 없을 때 단서: 핵심 포인트 앞부분만 (뒤는 가림)
  function localClues(rec) {
    const kp = (rec.keyPoints || []).map(s => String(s).trim()).filter(Boolean);
    return kp.slice(0, 2).map(s => {
      const cut = Math.max(6, Math.round(s.length * 0.4));
      return s.length <= cut + 2 ? s.slice(0, Math.max(3, Math.round(s.length / 2))) + ' …' : s.slice(0, cut) + ' …';
    });
  }

  // 힌트 상태 만들기. 기억 서가 기록이 아니면 null (→ 바로 답)
  function make(q, recs, r) {
    const rec = mainOf(recs, r);
    if (!isMem(rec)) return null;
    const clues = r ? (r.clues || []).filter(Boolean).slice(0, 2) : localClues(rec);
    return { rid: rec.id, ctx: contextLines(rec), clues, step: 0, end: null };
  }

  // 바로 답할 때: 근거가 결정·선택·일회성 기록이면 "○월 기준" 한 줄
  function asOfNote(recs, r) {
    const rec = mainOf(recs, r) || recs[0];
    // 0.4.15: 신선도 규칙이 있으면 그걸로 (가격·일정 낱말이 있는 지식 기록도 포함)
    if (rec && window.AILFresh) {
      const f = window.AILFresh.of(rec);
      if (f.cat === 'none') return '';
      return `\n\n🕒 ${window.AILFresh.asOf(rec)}이라 지금은 바뀌었을 수 있어요.` + (f.stale ? ' 다시 확인해 보세요.' : '');
    }
    if (!rec || !CHANGING.includes(kindId(rec))) return '';
    return `\n\n🕒 ${K.asOf(rec)}이라 지금은 바뀌었을 수 있어요.`;
  }

  // 아직 답을 안 본 힌트 말풍선 (i = chat.log 번호)
  function pendingHtml(m, i) {
    const h = m.hint;
    const shown = h.clues.slice(0, h.step);
    const more = h.step < h.clues.length;
    return `<div class="bubble hint-box">
        <p class="hint-q">🤔 바로 답하기 전에, 먼저 떠올려 볼까요?</p>
        <ul class="hint-ctx">${h.ctx.map(t => `<li>${esc(t)}</li>`).join('')}</ul>
        ${shown.length ? `<ol class="hint-clues">${shown.map((c, k) => `<li><b>단서 ${k + 1}</b> ${esc(c)}</li>`).join('')}</ol>` : ''}
      </div>
      <div class="msg-acts hint-acts">
        <button type="button" class="primary" data-hint="got" data-i="${i}">💡 떠올랐어요</button>
        ${more ? `<button type="button" data-hint="more" data-i="${i}">힌트 더 (${h.step + 1}/${h.clues.length})</button>` : ''}
        <button type="button" data-hint="show" data-i="${i}">답 보기</button>
      </div>`;
  }

  // 답을 본 뒤 맨 위에 붙는 한 줄
  function doneLine(m) {
    const h = m.hint;
    if (h.end === 'got') return `<p class="hint-done got">👏 떠올렸어요! 아래 답과 맞는지 확인해 보세요.${h.graded ? ' (다음 복습을 뒤로 미뤘어요)' : ''}</p>`;
    return `<p class="hint-done">💡 ${h.step ? `단서 ${h.step}개를 보고` : '바로'} 답을 열었어요.</p>`;
  }

  // 버튼 처리. 화면은 library.js가 다시 그림
  function act(m, a) {
    const h = m && m.hint;
    if (!h || h.end) return;
    if (a === 'more') { h.step = Math.min(h.clues.length, h.step + 1); return; }
    if (a === 'show') { h.end = 'shown'; return; }
    if (a === 'got') {
      h.end = 'got';
      // 복습 대상 기록이면 '확인했어요'(seen)처럼 다음 복습을 미룸
      const lib = L();
      const rec = ((lib.state && lib.state.all) || []).find(s => s.id === h.rid);
      if (rec && K.inReview(rec, lib.state.reviewKinds) && !(rec.review && rec.review.off)) {
        h.graded = true;
        AILDB.reviewAct(rec.id, 'seen', 'chat').then(() => lib.load && lib.load()).catch(() => {});
      }
    }
  }

  window.AILHint = { wants, make, asOfNote, pendingHtml, doneLine, act, contextLines, isOn: () => on };
})();
