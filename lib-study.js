/*
 * 기록도서관: 복습 화면 (0.4.2, B단계 "다시 읽기" 중심)
 * library.js·lib-kinds.js 다음에 로드. library.js 안쪽 함수는 window.AILLib, 판단 규칙은 kinds.js(AILKinds).
 * - 다시 읽기 모드(기본): 답을 숨기지 않고 제목·요약·핵심(방법은 단계 목록)·맥락을 바로 보여 줌, 전문은 접어 둠
 * - 퀴즈 모드: 예전 "답 보기 → 3단계 채점"과 직접 써보는 퀴즈 (library.js의 showQuizCard·reveal·checkAnswer)
 * - 처리: 확인했어요(seen) / 내일 다시(again) / 넘기기(skip) / 빼기(off) / 이전 / 되돌리기, 모두 AILDB.reviewAct로 log에 남김
 * - 단축키는 e.code로 (한/영 상관없이), 글 쓰는 칸에서는 안 먹음, Space는 스크롤용으로 비워 둠
 * - 오늘 처리 개수는 localStorage(이 브라우저에만)에 두어 그만뒀다 다시 시작해도 이어서 셈
 * - 설정 "복습" 패널(기본 방식, 복습에 넣을 유형), 목록 선택 모드의 "복습에서 빼기 / 다시 넣기"
 */
(() => {
  'use strict';
  const L = window.AILLib;
  const K = window.AILKinds;
  const { $, esc } = L;
  const S = () => L.state;
  const byId = id => S().all.find(x => x.id === id);

  const ACT_LABEL = { seen: '확인했어요', again: '내일 다시', skip: '넘기기', off: '복습에서 뺌', good: '기억났어요', hard: '가물가물' };
  // 위쪽 개수: 퀴즈의 기억났어요·가물가물은 "확인", 까먹었어요는 "내일"로 셈
  const TALLY_OF = { seen: 'seen', good: 'seen', hard: 'seen', again: 'again', skip: 'skip', off: 'off' };

  // ───────── 오늘 처리한 개수 (그만뒀다 다시 시작해도 이어서) ─────────
  const TALLY_KEY = 'ail-study-tally';
  const today = () => new Date().toDateString();
  const zero = () => ({ seen: 0, again: 0, skip: 0, off: 0 });
  function loadTally() {
    try {
      const t = JSON.parse(localStorage.getItem(TALLY_KEY) || 'null');
      if (t && t.day === today() && t.n) return { ...zero(), ...t.n };
    } catch (e) { /* 없어도 됨 */ }
    return zero();
  }
  function saveTally(n) {
    try { localStorage.setItem(TALLY_KEY, JSON.stringify({ day: today(), n })); } catch (e) { /* 없어도 됨 */ }
  }
  function tallyAdd(a, d) {
    const st = S().study;
    const k = TALLY_OF[a];
    if (!st || !k) return;
    st.n[k] = Math.max(0, (st.n[k] || 0) + d);
    saveTally(st.n);
  }

  // ───────── 시작·끝 ─────────
  function start() {
    const due = L.dueList();
    if (!due.length) return;
    S().study = {
      ids: due.map(s => s.id), pos: 0, mode: S().studyMode === 'quiz' ? 'quiz' : 'read',
      revealed: false, done: {}, orig: {}, undo: [], n: loadTally(), busy: false,
    };
    $('study').hidden = false;
    document.body.style.overflow = 'hidden';
    toggleHelp(false);
    show();
  }

  function close() {
    S().study = null;
    $('study').hidden = true;
    document.body.style.overflow = $('drawer').hidden ? '' : 'hidden';
    chrome.runtime.sendMessage({ type: 'ail:recount' }).catch(() => {});
    L.render();
  }

  function tallyText(n) {
    const parts = [`확인 ${n.seen}`];
    if (n.again) parts.push(`내일 ${n.again}`);
    parts.push(`넘김 ${n.skip}`, `뺌 ${n.off}`);
    return '오늘 ' + parts.join(' · ');
  }

  // ───────── 카드 보여 주기 ─────────
  function show() {
    const st = S().study;
    if (!st) return;
    // 그사이 지워진 기록은 건너뜀
    while (st.pos < st.ids.length && !byId(st.ids[st.pos])) st.ids.splice(st.pos, 1);
    const s = byId(st.ids[st.pos]);
    if (!s) { finish(); return; }
    st.revealed = false;
    const r = AILDB.reviewOf(s);
    $('s-done').hidden = true;
    $('s-body').hidden = false;
    $('s-foot').hidden = false;
    $('s-pos').textContent = `${st.pos + 1} / ${st.ids.length}`;
    $('s-tally').textContent = tallyText(st.n);
    document.querySelectorAll('#study [data-smode]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.smode === st.mode)));
    $('s-call').textContent = s.callNo || '';
    $('s-when').textContent = L.ago(s.createdAt);
    $('s-step').textContent = r.count ? `${r.count + 1}번째 복습` : '첫 복습';
    $('s-title').textContent = s.title;
    const was = st.done[s.id];
    $('s-was').hidden = !was;
    $('s-was').textContent = was ? `이미 "${ACT_LABEL[was]}" 처리한 카드예요. 다른 버튼을 누르면 바꿔요. 그냥 다음은 →` : '';
    const read = st.mode === 'read';
    $('s-read').hidden = !read;
    $('s-quiz').hidden = read;
    $('s-readbar').hidden = !read;
    if (read) {
      $('s-read').innerHTML = readHtml(s);
      $('s-grade').hidden = true;
      $('r-seen').textContent = L.daysText(AILDB.plan(s).good.days) + ' 다시';
    } else {
      $('s-read').innerHTML = '';
      L.showQuizCard(s);
    }
    const nav = $('s-foot');
    nav.querySelector('[data-sact="prev"]').disabled = st.pos === 0;
    nav.querySelector('[data-sact="undo"]').disabled = !st.undo.length;
    const body = $('s-body');
    body.tabIndex = -1;
    body.scrollTop = 0;
    body.focus({ preventScroll: true }); // Space로 긴 답변 스크롤
  }

  // 방법·사용법: 답변에서 번호 목록(1. 2. 3.)을 찾아 단계로
  function stepsOf(s) {
    const out = [];
    for (const t of s.turns || []) {
      for (const line of String(t.a || '').split('\n')) {
        const m = line.match(/^\s{0,3}(\d{1,2})[.)]\s+(.+)/);
        if (m) out.push(L.plain(m[2]).replace(/\s+/g, ' ').trim().slice(0, 140));
        if (out.length >= 10) return out;
      }
      if (out.length >= 3) return out;
    }
    return out.length >= 3 ? out : [];
  }

  // 같은 날 앞뒤로 찾은 것 (언제 왜 찾았는지 떠올리기용)
  function sameDay(s, n) {
    const day = L.startOfDay(s.createdAt);
    return S().all.filter(x => x.id !== s.id && L.startOfDay(x.createdAt) === day)
      .sort((a, b) => Math.abs(a.createdAt - s.createdAt) - Math.abs(b.createdAt - s.createdAt)).slice(0, n);
  }

  function readHtml(s) {
    const kd = s._kind || K.kindOf(s);
    const how = kd.kind === 'how';
    const h = [];
    // 맥락: 언제, 왜, 같은 날 찾은 것 (지식·개념 위주. D단계에서 주제 묶음이 더해짐)
    const ctx = [`${L.fmtDate(s.createdAt)}에 찾아봄`];
    const purpose = K.purposeOf(s);
    if (purpose) ctx.push(`목적: ${purpose}`);
    const near = kd.kind === 'know' ? sameDay(s, 3) : [];
    h.push(`<p class="sr-ctx"><span class="kb-badge">${K.icon(kd.kind)} ${esc(K.label(kd.kind))}</span> ${esc(ctx.join(' · '))}` +
      (near.length ? `<br><span class="sr-near">같은 날 찾은 것: ${near.map(x => esc(x.title)).join(' / ')}</span>` : '') + '</p>');
    if (s.thumbnail) h.push(`<img class="sr-thumb" src="${esc(s.thumbnail)}" alt="렌즈로 찾아본 사진">`);
    // 요약 (없으면 답변 앞부분)
    if (s.summary) h.push(`<p class="sr-sum">${esc(s.summary)}</p>`);
    else {
      const head = L.plain(((s.turns || [])[0] || {}).a || '').replace(/\s+/g, ' ').trim();
      if (head) h.push(`<p class="sr-sum sr-head">${esc(head.slice(0, 320))}${head.length > 320 ? '…' : ''}</p>`);
    }
    // 핵심: 방법은 단계 목록, 지식은 핵심 포인트
    const kp = s.keyPoints || [];
    const steps = how ? stepsOf(s) : [];
    if (steps.length) h.push(`<h4 class="sr-h">순서</h4><ol class="sr-steps">${steps.map(x => `<li>${esc(x)}</li>`).join('')}</ol>`);
    if (kp.length) {
      const asSteps = how && !steps.length; // 방법인데 답변에 번호 목록이 없으면 핵심 포인트를 순서로
      h.push(`<h4 class="sr-h">${asSteps ? '순서·핵심' : '핵심'}</h4>` +
        (asSteps ? '<ol class="sr-steps">' : '<ul class="sr-kp">') + kp.map(x => `<li>${esc(x)}</li>`).join('') + (asSteps ? '</ol>' : '</ul>'));
    }
    if (!L.hasCard(s) && L.gm().apiKey) h.push('<p class="hint">아직 복습 카드(요약·핵심)가 없어서 답변 앞부분을 보여 줘요. 저장 2분 뒤 자동으로 만들어지거나, 상세 보기에서 만들 수 있어요.</p>');
    // 질문과 답변 전문은 접어 둠 (O)
    const qn = (s.turns || []).length;
    h.push(`<details class="fullans sr-full" id="s-fullbox"><summary>질문${qn > 1 ? ` ${qn}개` : ''}과 답변 전문 <kbd>O</kbd></summary>${L.turnsHtml(s, true)}</details>`);
    return h.join('');
  }

  function finish() {
    const st = S().study;
    if (!st) return;
    st.pos = st.ids.length;
    $('s-body').hidden = true;
    $('s-foot').hidden = true;
    $('s-done').hidden = false;
    $('s-pos').textContent = '';
    $('s-tally').textContent = tallyText(st.n);
    const n = st.n;
    const left = L.dueList().length;
    const tomorrow = L.startOfDay(Date.now()) + L.DAY;
    const dues = S().all.filter(s => !AILDB.reviewOf(s).off && K.inReview(s, S().reviewKinds))
      .map(s => AILDB.reviewOf(s).due).filter(d => d >= tomorrow).sort((a, b) => a - b);
    const next = dues[0];
    const nextN = next ? dues.filter(d => L.startOfDay(d) === L.startOfDay(next)).length : 0;
    $('s-done').querySelector('h2').textContent = left ? '여기까지 했어요' : '오늘 복습 끝';
    $('s-done-msg').innerHTML = `오늘 <b>확인 ${n.seen}</b> · 내일 다시 ${n.again} · 넘김 ${n.skip} · 뺌 ${n.off}` +
      (left ? `<br>아직 ${left}개가 남았어요. 다시 시작하면 남은 것부터 보여 줘요.` : '') +
      (next ? `<br>다음 복습은 <b>${esc(L.fmtDate(next))}</b>, ${nextN}개예요.` : '');
    $('s-done-back').hidden = !st.ids.length;
    chrome.runtime.sendMessage({ type: 'ail:recount' }).catch(() => {});
    $('s-done-close').focus();
  }

  // ───────── 처리 ─────────
  // 빨리 연달아 눌러도 빠지지 않게 하나씩 차례로 (저장이 끝나야 다음 처리)
  let chain = Promise.resolve();
  const queue = fn => { chain = chain.then(fn).catch(() => {}); return chain; };

  // 다음에 볼 카드: 지금 뒤로 아직 안 한 것, 없으면 앞쪽에 안 한 것, 다 했으면 끝
  function advance() {
    const st = S().study;
    const n = st.ids.length;
    for (let i = st.pos + 1; i < n; i++) if (!st.done[st.ids[i]]) { st.pos = i; show(); return; }
    for (let i = 0; i < Math.min(st.pos, n); i++) if (!st.done[st.ids[i]]) { st.pos = i; show(); return; }
    finish();
  }

  async function act(a) {
    const st = S().study;
    if (!st || st.busy || st.pos >= st.ids.length) return;
    const id = st.ids[st.pos];
    const s = byId(id);
    if (!s) return;
    const prevAct = st.done[id] || null;
    if (a === 'skip' && prevAct) { // 이미 처리한 카드: 그냥 다음으로
      if (st.pos + 1 < st.ids.length) { st.pos++; show(); } else finish();
      return;
    }
    st.busy = true;
    const before = s.review ? JSON.parse(JSON.stringify(s.review)) : null;
    try {
      if (prevAct) { // 다시 처리: 처음 상태로 돌려 놓고 새로
        await AILDB.setReview(id, st.orig[id]);
        tallyAdd(prevAct, -1);
      } else {
        st.orig[id] = before;
      }
      const rec = await AILDB.reviewAct(id, a, st.mode);
      if (rec) s.review = rec.review;
      st.done[id] = a;
      tallyAdd(a, 1);
      st.undo.push({ id, before, prevAct, a });
      if (st.undo.length > 100) st.undo.shift();
    } catch (e) {
      L.toast('저장하지 못했어요: ' + String(e && e.message || e));
      return;
    } finally {
      st.busy = false;
    }
    if (a === 'off') L.toast('복습에서 뺐어요. 기록은 그대로예요. (되돌리기 Z)');
    chrome.runtime.sendMessage({ type: 'ail:recount' }).catch(() => {});
    advance();
  }

  async function undo() {
    const st = S().study;
    if (!st || st.busy) return;
    const u = st.undo.pop();
    if (!u) { L.toast('되돌릴 처리가 없어요.'); return; }
    st.busy = true;
    try {
      await AILDB.setReview(u.id, u.before);
      const s = byId(u.id);
      if (s) s.review = u.before;
      tallyAdd(u.a, -1);
      if (u.prevAct) { st.done[u.id] = u.prevAct; tallyAdd(u.prevAct, 1); } else { delete st.done[u.id]; delete st.orig[u.id]; }
    } finally {
      st.busy = false;
    }
    const i = st.ids.indexOf(u.id);
    st.pos = i < 0 ? 0 : i;
    show();
    L.toast(`"${ACT_LABEL[u.a]}"를 되돌렸어요.`);
    chrome.runtime.sendMessage({ type: 'ail:recount' }).catch(() => {});
  }

  function prev() {
    const st = S().study;
    if (!st) return;
    if (st.pos >= st.ids.length) { st.pos = st.ids.length - 1; show(); return; } // 끝 화면에서
    if (st.pos > 0) { st.pos--; show(); }
  }

  function toggleFull() {
    const st = S().study;
    if (!st) return;
    if (st.mode === 'quiz') {
      if (!st.revealed) { L.reveal(); return; }
      const d = $('s-answer').querySelector('details');
      if (d) d.open = !d.open;
      return;
    }
    const d = $('s-fullbox');
    if (!d) return;
    d.open = !d.open;
    if (d.open) d.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  function openInLibrary() {
    const st = S().study;
    const id = st && st.ids[st.pos];
    if (!id) return;
    chrome.tabs.create({ url: chrome.runtime.getURL('library.html') + '#' + encodeURIComponent(id) });
  }

  function setMode(m) {
    const st = S().study;
    if (!st || st.mode === m) return;
    st.mode = m === 'quiz' ? 'quiz' : 'read';
    if (st.pos < st.ids.length) show();
  }

  const KEYS = [
    ['Enter', '확인했어요 (퀴즈: 답 보기)'], ['R', '내일 다시'], ['→', '넘기기 (처리한 카드면 그냥 다음)'], ['←', '이전 카드'],
    ['X', '복습에서 빼기'], ['Z', '방금 처리 되돌리기'], ['O', '전문 펼치기/접기'], ['L', '도서관 새 탭에서 이 기록 열기'],
    ['1 · 2 · 3', '퀴즈: 까먹었어요 · 가물가물 · 기억났어요'], ['Ctrl+Enter', '퀴즈: 쓴 답 채점받기'], ['Space', '긴 답변 아래로'],
    ['Esc', '그만하기'], ['?', '이 목록 열기/닫기'],
  ];
  function toggleHelp(on) {
    const box = $('s-help');
    const open = on === undefined ? box.hidden : on;
    box.hidden = !open;
    $('s-keys').setAttribute('aria-expanded', String(open));
    if (open && !box.innerHTML) {
      box.innerHTML = `<p><b>단축키</b> (한/영 상관없이 돼요. 글 쓰는 칸에서는 안 먹어요)</p><dl>${KEYS.map(([k, v]) => `<div><dt><kbd>${esc(k)}</kbd></dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`;
    }
  }

  // ───────── 버튼 ─────────
  $('study').addEventListener('click', e => {
    const m = e.target.closest('[data-smode]');
    if (m) { setMode(m.dataset.smode); return; }
    const g = e.target.closest('#s-grade [data-grade]');
    if (g) { if (S().study && S().study.revealed) queue(() => act(g.dataset.grade)); return; }
    const b = e.target.closest('[data-sact]');
    if (!b) return;
    const a = b.dataset.sact;
    if (a === 'seen' || a === 'again' || a === 'skip' || a === 'off') queue(() => act(a));
    else if (a === 'prev') queue(prev);
    else if (a === 'undo') queue(undo);
    else if (a === 'full') toggleFull();
    else if (a === 'open') openInLibrary();
  });
  $('s-close').addEventListener('click', close);
  $('s-done-close').addEventListener('click', close);
  $('s-done-back').addEventListener('click', prev);
  $('s-keys').addEventListener('click', () => toggleHelp());

  // ───────── 단축키 (e.code 기준) ─────────
  document.addEventListener('keydown', e => {
    if ($('study').hidden) return;
    const st = S().study;
    const t = e.target;
    const typing = t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable);
    if (e.code === 'Escape') {
      e.preventDefault();
      if (!$('s-help').hidden) toggleHelp(false);
      else if (typing) t.blur();
      else close();
      return;
    }
    if (typing) {
      // 답 쓰는 칸: Ctrl+Enter = 채점받기, 나머지는 글자로
      if (t.id === 's-ans' && (e.code === 'Enter' || e.code === 'NumpadEnter') && (e.ctrlKey || e.metaKey)) { e.preventDefault(); L.checkAnswer(); }
      return;
    }
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey || !st) return;
    const code = e.code;
    if (code === 'Slash') { e.preventDefault(); toggleHelp(); return; }
    const done = !$('s-done').hidden;
    if (done) {
      if (code === 'ArrowLeft') { e.preventDefault(); queue(prev); }
      else if (code === 'KeyZ') { e.preventDefault(); queue(undo); }
      else if (code === 'Enter' || code === 'NumpadEnter') { e.preventDefault(); close(); }
      return;
    }
    const read = st.mode === 'read';
    switch (code) {
      case 'Enter': case 'NumpadEnter':
        if (read) queue(() => act('seen'));
        else if (!st.revealed) L.reveal();
        else return; // 퀴즈에서 답을 본 뒤: 골라 둔(추천) 버튼에 포커스가 있으면 그 버튼이 눌림
        break;
      case 'KeyR': if (!read) return; queue(() => act('again')); break;
      case 'ArrowRight': queue(() => act('skip')); break;
      case 'ArrowLeft': queue(prev); break;
      case 'KeyX': queue(() => act('off')); break;
      case 'KeyZ': queue(undo); break;
      case 'KeyO': toggleFull(); break;
      case 'KeyL': openInLibrary(); break;
      case 'Digit1': case 'Numpad1': case 'Digit2': case 'Numpad2': case 'Digit3': case 'Numpad3': {
        if (read || !st.revealed) return;
        const g = { 1: 'again', 2: 'hard', 3: 'good' }[code.slice(-1)];
        queue(() => act(g));
        break;
      }
      default: return;
    }
    e.preventDefault();
  });

  // ───────── 설정: 복습 패널 ─────────
  async function getSettings() {
    const r = await chrome.storage.local.get('settings').catch(() => ({}));
    return (r && r.settings) || {};
  }
  async function putSettings(patch) {
    const cur = await getSettings();
    await chrome.storage.local.set({ settings: { ...cur, ...patch } });
  }

  async function renderPanel() {
    const box = $('set-review-kinds');
    if (!box) return;
    const st = await getSettings();
    const kinds = Array.isArray(st.reviewKinds) && st.reviewKinds.length ? st.reviewKinds : K.REVIEW_KINDS;
    const mode = st.studyMode === 'quiz' ? 'quiz' : 'read';
    document.querySelectorAll('input[name="study-mode"]').forEach(r => { r.checked = r.value === mode; });
    const n = {};
    S().all.forEach(s => { const k = (s._kind || K.kindOf(s)).kind; n[k] = (n[k] || 0) + 1; });
    box.innerHTML = K.KINDS.map(k => `<label class="check"><input type="checkbox" value="${k.id}"${kinds.includes(k.id) ? ' checked' : ''}> ${k.ico} ${esc(k.label)} <span class="n">${n[k.id] || 0}</span></label>`).join('');
  }

  document.addEventListener('change', async e => {
    const r = e.target.closest('input[name="study-mode"]');
    if (r) {
      await putSettings({ studyMode: r.value });
      S().studyMode = r.value;
      $('set-review-msg').textContent = `기본 복습 방식: ${r.value === 'quiz' ? '퀴즈' : '다시 읽기'}`;
      return;
    }
    const c = e.target.closest('#set-review-kinds input');
    if (!c) return;
    const list = [...document.querySelectorAll('#set-review-kinds input:checked')].map(x => x.value);
    if (!list.length) { c.checked = true; $('set-review-msg').textContent = '한 가지는 골라 주세요.'; return; }
    await putSettings({ reviewKinds: list });
    S().reviewKinds = list;
    $('set-review-msg').textContent = `복습할 기록이 오늘 ${L.dueList().length}개가 됐어요.`;
    L.render();
    chrome.runtime.sendMessage({ type: 'ail:recount' }).catch(() => {});
  });

  // ───────── 목록 선택 모드: 여러 개 복습에서 빼기 / 다시 넣기 ─────────
  async function bulk(off) {
    const sel = S().sel;
    if (!sel || !sel.size) return;
    const list = [...sel].map(byId).filter(Boolean);
    const before = list.map(s => [s.id, s.review ? JSON.parse(JSON.stringify(s.review)) : null]);
    for (const s of list) {
      const rec = await AILDB.reviewAct(s.id, off ? 'off' : 'on');
      if (rec) s.review = rec.review;
    }
    L.render();
    chrome.runtime.sendMessage({ type: 'ail:recount' }).catch(() => {});
    L.toast(`${list.length}개를 ${off ? '복습에서 뺐어요' : '복습에 다시 넣었어요'}.`, async () => {
      for (const [id, rv] of before) {
        await AILDB.setReview(id, rv);
        const s = byId(id);
        if (s) s.review = rv;
      }
      L.render();
      chrome.runtime.sendMessage({ type: 'ail:recount' }).catch(() => {});
    });
  }
  $('sel-off').addEventListener('click', () => bulk(true));
  $('sel-on').addEventListener('click', () => bulk(false));

  window.AILStudy = { start, close, renderPanel };
  // 설정 화면을 열 때마다 library.js showView가 renderPanel을 부름
  renderPanel().catch(() => {});
})();
