/*
 * 기록도서관: 기록 유형 화면 (0.4.0, A단계)
 * library.js 다음에 로드. library.js 안쪽 함수는 window.AILLib으로, 판단 규칙은 kinds.js(AILKinds)로.
 * - 왼쪽 "유형" 서가 (기억 / 결정·선택 / 일회성 / 호기심 / 보관함)
 * - 첫 화면 "확인할 것" 상자: 기록마다 문맥에 맞는 후속 질문(0.4.1, followUp: 구매·선택·해결·목적) + 애매한 유형
 *   (하나씩, 맨 위 목적(고치기) → 질문 → 선택지 칩 → "다른 걸로 했어요" 칩, 넘기기·다시 묻지 않기). 답은 outcome 칸에
 * - 상세 보기 맨 위 유형 칸 (유형마다 필요한 칸만)
 * - 설정 "기록 유형" 패널: 새 기록 자동 정리, 기존 기록 일괄 분류, 내 기준 예시
 * - 주간 리포트: 분류 요약 + 보관함으로 내린 기록 → "보관함 확인"(lib-archive.js)
 */
(() => {
  'use strict';
  const L = window.AILLib;
  const K = window.AILKinds;
  const { $, esc } = L;
  const S = () => L.state;
  const DAY = 86400000;

  // ───────── 내 기준 예시 (유형을 직접 고친 기록) ─────────
  let examples = [];
  chrome.storage.local.get(K.EX_KEY).then(r => { examples = (r && r[K.EX_KEY]) || []; renderPanel(); }).catch(() => {});

  // 0.4.13 보관함 기준 (settings.archiveRules, 비어 있으면 kinds.js 초안). Gemini 분류에 같이 보냄
  let archiveRules = '';
  chrome.storage.local.get('settings').then(r => { archiveRules = ((r && r.settings) || {}).archiveRules || ''; }).catch(() => {});
  chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.settings) archiveRules = (ch.settings.newValue || {}).archiveRules || ''; });
  // 0.4.20 내가 확인한 관심사 (AILInterests.promptLine). Gemini 분류에 같이 보냄
  let interests = '';
  const readInterests = v => { interests = window.AILInterests ? AILInterests.promptLine(AILInterests.clean(v)) : ''; };
  chrome.storage.local.get('interests').then(r => readInterests(r && r.interests)).catch(() => {});
  chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.interests) readInterests(ch.interests.newValue); });

  async function addExample(s, kind) {
    const t = String(s.title || '').trim();
    if (!t) return;
    examples = examples.filter(e => e.title !== t).concat({ title: t.slice(0, 80), kind, at: Date.now() }).slice(-K.EX_MAX);
    await chrome.storage.local.set({ [K.EX_KEY]: examples });
  }

  // 같은 날 앞뒤로 찾은 기록 (목적 추측·맥락용)
  function sameDay(s, n) {
    const day = L.startOfDay(s.createdAt);
    return S().all.filter(x => x.id !== s.id && L.startOfDay(x.createdAt) === day)
      .sort((a, b) => Math.abs(a.createdAt - s.createdAt) - Math.abs(b.createdAt - s.createdAt)).slice(0, n || 10);
  }

  // library.js의 복습 카드 만들기가 부름: 유형·후속 질문도 같은 호출로
  function cardOpts(s) {
    const kinds = s.kindBy !== 'user';
    const isBuy = s._kind && s._kind.kind === 'buy';
    return {
      kinds, follow: !s.followUp, examples, neighbors: sameDay(s, 10).map(x => x.title), archiveRules, interests, // 0.4.13 보관함 기준, 0.4.20 관심사
      table: !s.table && (kinds || isBuy), tableSure: !kinds && isBuy, subjects: AILDecide.subjectsOf(S().all), // 0.4.3 비교표
      bundle: !s.bundle, names: AILContext.namesOf(S().all), // 0.4.5 주제 묶음
      fresh: !s.fresh, // 0.4.15 신선도
    };
  }

  // ───────── 저장 ─────────
  async function patchRec(id, fields) {
    const rec = await AILDB.patch(id, fields);
    const s = S().all.find(x => x.id === id);
    if (s && rec) { Object.assign(s, fields); L.index(s); }
    return s;
  }

  function afterChange(id) {
    L.renderCounts();
    L.renderList();
    renderInbox();
    renderPanel();
    renderDecide();
    if (S().openId === id) L.openDetail(id, true);
    L.obsSoon();
  }

  // "내 결정 기록" 화면이 열려 있으면 그 안의 확인할 것도 다시 그림 (0.4.3)
  function renderDecide() {
    if (S().view === 'decide' && window.AILDecideUI) window.AILDecideUI.render();
    if (S().view === 'bundles' && window.AILContextUI) window.AILContextUI.render(); // 0.4.5 묶음 화면
  }

  async function setKind(id, kind) {
    const s = S().all.find(x => x.id === id);
    if (!s || !K.IDS.includes(kind)) return;
    await patchRec(id, { kind, kindBy: 'user', kindWhy: '내가 고른 유형', kindSure: true });
    await addExample(s, kind);
    afterChange(id);
  }

  // 목적 고치기. 결과(outcome)가 있으면 거기 목적도 같이. asAnswer: 일회성 목적 질문에 대한 답이면 outcome도 남김
  async function setPurpose(id, text, asAnswer) {
    const v = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    const s = S().all.find(x => x.id === id);
    if (!v || !s) return false;
    const fields = { purpose: v };
    const o = K.outcomeOf(s);
    if (asAnswer) {
      fields.outcome = { mode: 'purpose', purpose: v, status: 'done', pick: v, price: '', reason: '', note: (o && o.note) || '', offList: !!asAnswer.offList, at: Date.now(), askAt: null };
    } else if (s.outcome) {
      fields.outcome = { ...s.outcome, purpose: v };
    }
    await patchRec(id, fields);
    afterChange(id);
    return true;
  }

  // 후속 질문에 대한 내 답 저장 (0.4.1). notyet이면 2주 뒤 다시
  async function setOutcome(id, ans) {
    const s = S().all.find(x => x.id === id);
    if (!s) return;
    const f = K.followOf(s);
    const prev = K.outcomeOf(s) || {};
    const now = Date.now();
    const o = {
      mode: f.mode === 'none' ? (prev.mode || 'choose') : f.mode,
      purpose: K.purposeOf(s) || f.purpose || '',
      status: ans.status,
      pick: String(ans.pick || '').trim().slice(0, 40),
      price: String(ans.price || '').trim().slice(0, 20),
      reason: String(ans.reason || '').trim().slice(0, 40),
      note: prev.note || '',
      offList: !!ans.offList,
      at: now,
      askAt: ans.status === 'notyet' ? now + K.THINK_DAYS * DAY : null,
    };
    await patchRec(id, { outcome: o });
    afterChange(id);
  }

  async function setNote(id, text) {
    const s = S().all.find(x => x.id === id);
    const o = s && K.outcomeOf(s);
    if (!o) return;
    await patchRec(id, { outcome: { ...o, note: String(text || '').trim().slice(0, 200) } });
    afterChange(id);
    L.toast('메모를 저장했어요.');
  }

  async function setAsk(id, ask) {
    const s = S().all.find(x => x.id === id);
    if (!s) return;
    await patchRec(id, { ask: { ...(s.ask || {}), ...ask } });
    afterChange(id);
  }

  // 0.4.0의 구매 결과(buy)를 outcome 칸에도 적어 둠 (buy는 지우지 않음). 도서관을 열 때 한 번
  let migrated = false;
  async function migrateBuy() {
    if (migrated || !S().all.length) return;
    migrated = true;
    const list = S().all.filter(s => s.buy && s.buy.status && !s.outcome);
    for (const s of list) {
      const o = K.outcomeFromBuy(s.buy);
      if (o) await patchRec(s.id, { outcome: o });
    }
    if (list.length) { renderInbox(); L.obsSoon(); }
  }

  // ───────── 왼쪽 "유형" 서가 ─────────
  function renderKindShelves() {
    const box = $('kind-list');
    if (!box) return;
    const n = {};
    for (const s of S().all) n[s._shelf] = (n[s._shelf] || 0) + 1;
    box.innerHTML = '<h2>유형</h2>' + K.SHELVES.map(sh => {
      const key = 'kind:' + sh.id;
      return `<button type="button" data-shelf="${key}" aria-pressed="${S().view === 'library' && S().shelf === key}"${sh.hint ? ` title="${esc(sh.hint)}"` : ''}>` +
        `<span class="ico" aria-hidden="true">${sh.ico}</span><span>${esc(sh.label)}</span><span class="n">${n[sh.id] || 0}</span></button>`;
    }).join('');
  }

  // ───────── 묻는 칸 (확인할 것 상자와 상세 보기가 같이 씀) ─────────
  // 목적 선택지: Gemini 추측 + 같은 날 다른 기록에 적어 둔 목적
  function purposeChoices(s) {
    const out = [];
    const add = v => { v = String(v || '').trim(); if (v && !out.includes(v)) out.push(v); };
    K.optionsOf(K.followOf(s), s).forEach(x => add(x.pick));
    (s.purposes || []).forEach(add);
    sameDay(s, 12).forEach(x => add(x.purpose));
    return out.slice(0, 5);
  }

  function allPurposes() {
    const m = new Map();
    for (const s of S().all) if (s.purpose) m.set(s.purpose, (m.get(s.purpose) || 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([p]) => p);
  }

  let fuOpen = {}; // id → 펼친 칸 ('done' 산 것 적기 | 'dropped' 사유 | 'other' 다른 걸로)
  let purpEdit = {}; // id → 목적 고치는 중

  // 일회성 목적 질문: 추측 칩 + "다른 이유였어요" (누르면 입력 칸)
  function purposeWidget(s) {
    const f = K.followOf(s);
    const ch = purposeChoices(s);
    const other = f.other || K.MODE.purpose.other;
    const open = fuOpen[s.id] === 'other' || (!ch.length);
    return `<div class="kq" data-kid="${esc(s.id)}">
      <div class="kq-chips">${ch.map(p => `<button type="button" class="kchip${s.purpose === p ? ' on' : ''}" data-kact="purpose" data-val="${esc(p)}">${esc(p)}</button>`).join('')}
        <button type="button" class="kchip other${open && ch.length ? ' on' : ''}" data-kact="fu-other">✏️ ${esc(other)}</button></div>
      ${open ? `<div class="kq-row"><input type="text" class="kq-pick" list="kq-purposes" maxlength="40" placeholder="${esc(K.MODE.purpose.otherQ)} (예: 어벤져스 예매)" aria-label="찾아본 목적" value="${esc(s.purpose && !ch.includes(s.purpose) ? s.purpose : '')}">
      <button type="button" class="kq-save" data-kact="fu-save" data-val="other">저장</button></div>` : ''}
    </div>`;
  }

  // 목적 한 줄 (맨 위, 고칠 수 있게). 결정·선택·해결 질문용
  function purposeLine(s) {
    const f = K.followOf(s);
    const mine = K.purposeOf(s);
    const p = mine || f.purpose || '';
    if (purpEdit[s.id]) {
      return `<div class="kq kq-purp" data-kid="${esc(s.id)}"><div class="kq-row">
        <input type="text" class="kq-pin" list="kq-purposes" maxlength="40" placeholder="왜 찾아봤어요? (예: 홈페이지 메뉴 폰트 정하기)" aria-label="목적" value="${esc(p)}">
        <button type="button" class="kq-save" data-kact="purp-save">저장</button></div></div>`;
    }
    return `<p class="kq-purp" data-kid="${esc(s.id)}"><span aria-hidden="true">🎯</span>
      ${p ? `<b>${esc(p)}</b>${mine ? '' : ' <span class="kq-guess">추측</span>'}` : '<span class="kq-none">목적을 아직 안 적었어요</span>'}
      <button type="button" class="linkbtn" data-kact="purp-edit" data-val="${esc(s.id)}">${p ? '고치기' : '적기'}</button></p>`;
  }

  // 결정·선택·해결 질문의 선택지 칩
  function followWidget(s) {
    const f = K.followOf(s);
    if (f.mode === 'none') return '';
    if (f.mode === 'purpose') return purposeWidget(s);
    const m = K.MODE[f.mode];
    const o = K.outcomeOf(s);
    const open = fuOpen[s.id] || '';
    const opts = K.optionsOf(f, s);
    const isOn = x => !open && o && !o.offList && o.status === x.status && (!x.pick || x.pick === o.pick);
    const chips = opts.map((x, i) => `<button type="button" class="kchip${isOn(x) || (open && open === x.status && !x.pick) ? ' on' : ''}" data-kact="fu" data-val="${i}">${esc(x.label)}</button>`).join('') +
      `<button type="button" class="kchip other${open === 'other' || (!open && o && o.offList) ? ' on' : ''}" data-kact="fu-other">✏️ ${esc(f.other || m.other)}</button>`;
    let more = '';
    if (open === 'done') { // 샀어요: 무엇을·얼마에 (안 써도 됨)
      more = `<div class="kq-row"><input type="text" class="kq-what" maxlength="40" placeholder="무엇을 샀어요? (안 써도 돼요)" aria-label="산 것" value="${esc(o && o.status === 'done' ? o.pick : '')}">
        <input type="text" class="kq-price" maxlength="20" placeholder="가격" aria-label="가격" value="${esc(o && o.price || '')}">
        <button type="button" class="kq-save" data-kact="fu-save" data-val="done">저장</button></div>`;
    } else if (open === 'other') {
      more = `<div class="kq-row"><input type="text" class="kq-pick" maxlength="40" placeholder="${esc(m.otherQ)}" aria-label="${esc(m.otherQ)}" value="${esc(o && o.offList ? o.pick : '')}"></div>
        <div class="kq-row"><input type="text" class="kq-why" maxlength="40" placeholder="왜 그걸로 했어요? (안 써도 돼요)" aria-label="고른 이유" value="${esc(o && o.offList ? o.reason : '')}">
        <button type="button" class="kq-save" data-kact="fu-save" data-val="other">저장</button></div>`;
    } else if (open === 'dropped') {
      const rs = (f.reasons && f.reasons.length ? f.reasons : m.reasons);
      const cur = o && o.status === 'dropped' ? o.reason : '';
      more = `<p class="kq-sub">왜 안 했어요? (안 골라도 돼요)</p>
        <div class="kq-chips">${rs.map(r => `<button type="button" class="kchip${cur === r ? ' on' : ''}" data-kact="fu-reason" data-val="${esc(r)}">${esc(r)}</button>`).join('')}</div>
        <div class="kq-row"><input type="text" class="kq-reason" maxlength="40" placeholder="다른 사유 직접 쓰기" aria-label="사유" value="${esc(cur && !rs.includes(cur) ? cur : '')}">
        <button type="button" class="kq-save" data-kact="fu-save" data-val="dropped">저장</button></div>`;
    }
    return `<div class="kq" data-kid="${esc(s.id)}"><div class="kq-chips">${chips}</div>${more}</div>`;
  }

  function kindWidget(s) {
    const cur = s._kind.kind;
    return `<div class="kq" data-kid="${esc(s.id)}"><div class="kq-chips">${K.KINDS.map(k =>
      `<button type="button" class="kchip${k.id === cur ? ' on' : ''}" data-kact="kind" data-val="${k.id}" title="${esc(k.desc)}">${k.ico} ${esc(k.label)}</button>`).join('')}</div></div>`;
  }

  // 목적 → 결과 한 줄 (예: "동네 카페 메뉴 폰트 정하기 → 프리텐다드로 정했어요")
  function resultLine(s) {
    const p = K.purposeOf(s);
    const t = K.outcomeText(K.outcomeOf(s), L.fmtDate);
    if (!p && !t) return '';
    return p && t ? `${p} → ${t}` : (p || t);
  }

  // ───────── "확인할 것" 상자 ─────────
  let inboxAt = null; // 지금 보고 있는 기록 id
  let inboxOpen = false;
  try { inboxOpen = localStorage.getItem('ail-inbox-open') === '1'; } catch (e) { /* 없어도 됨 */ }

  function inboxList() {
    const now = Date.now();
    return S().all.map(s => ({ s, ask: K.askOf(s, now) })).filter(x => x.ask)
      .map(x => ({ ...x, mode: x.ask === 'follow' ? K.followOf(x.s).mode : 'kind' }))
      .sort((a, b) => b.s.createdAt - a.s.createdAt);
  }

  function renderInbox() {
    const box = $('inbox');
    if (!box) return;
    migrateBuy().catch(() => {});
    const st = S();
    const noKey = !L.gm().apiKey;
    const items = inboxList();
    if (!st.all.length || st.q || (!items.length && !noKey)) { box.hidden = true; return; }
    box.hidden = false;
    let i = items.findIndex(x => x.s.id === inboxAt);
    if (i < 0) i = 0;
    const cur = items[i];
    inboxAt = cur ? cur.s.id : null;
    const keyNote = noKey ? `<p class="ib-key">Gemini 키가 없어서 <b>제목으로만 대충</b> 분류하고 묻고 있어요. <button type="button" class="linkbtn" data-kact="go-key">키 넣으러 가기</button></p>` : '';
    let body = '';
    if (cur && inboxOpen) {
      const s = cur.s;
      const kd = s._kind;
      const f = K.followOf(s);
      const o = K.outcomeOf(s);
      let q = '';
      let top = '';
      let widget = '';
      let sub = L.fmtDate(s.createdAt) + '에 찾아봄';
      if (cur.ask === 'kind') {
        q = '유형이 맞나요? (Gemini가 헷갈려 했어요)';
        sub = `지금은 ${K.label(kd.kind)}${kd.why ? ` · ${kd.why}` : ''}`;
        widget = kindWidget(s);
      } else if (f.mode === 'purpose') {
        q = f.question || K.MODE.purpose.ask();
        widget = purposeWidget(s);
      } else {
        top = purposeLine(s);
        q = f.question || K.MODE[f.mode].ask(s.title);
        sub += ' · ' + K.asOf(s) + (o && o.status === 'notyet' ? ` · 지난번엔 "${K.outcomeText({ ...o, askAt: null })}"` : '');
        widget = followWidget(s);
      }
      body = `<div class="ib-item">
        ${top}
        <button type="button" class="ib-title" data-kact="open" data-val="${esc(s.id)}">${esc(s.title)}</button>
        <p class="ib-sub">${esc(sub)}${f.by === 'rule' && cur.ask === 'follow' ? ' · 제목으로 정한 질문' : ''}</p>
        <p class="ib-q">${K.icon(kd.kind)} ${esc(q)}</p>
        ${widget}
        <div class="ib-foot">
          <button type="button" class="linkbtn" data-kact="skip" data-val="${esc(s.id)}" title="일주일 뒤에 다시 물어봐요">넘기기</button>
          <button type="button" class="linkbtn" data-kact="never" data-val="${esc(s.id)}">다시 묻지 않기</button>
          ${items.length > 1 ? `<span class="ib-pos">${i + 1} / ${items.length}</span>
          <button type="button" class="linkbtn" data-kact="prev" aria-label="앞 기록">‹ 앞</button>
          <button type="button" class="linkbtn" data-kact="next" aria-label="다음 기록">다음 ›</button>` : ''}
        </div>
      </div>`;
    }
    const counts = {};
    items.forEach(x => { counts[x.mode] = (counts[x.mode] || 0) + 1; });
    const what = ['purpose', 'buy', 'choose', 'solve', 'kind'].filter(m => counts[m])
      .map(m => `${m === 'kind' ? '유형' : K.MODE[m].label} ${counts[m]}`).join(' · ');
    box.innerHTML = `<button type="button" class="ib-head" data-kact="toggle" aria-expanded="${inboxOpen && !!cur}">
        <span class="ico" aria-hidden="true">📥</span><b>확인할 것</b><span class="ib-n">${items.length}</span>
        <span class="ib-what">${items.length ? esc(what) + ' · 한가할 때 답해 주세요' : '지금은 없어요'}</span>
        ${items.length ? `<span class="ib-arrow">${inboxOpen ? '접기' : '열기'}</span>` : ''}
      </button>${keyNote}${body}
      <datalist id="kq-purposes">${allPurposes().slice(0, 40).map(p => `<option value="${esc(p)}">`).join('')}</datalist>`;
  }

  function moveInbox(d) {
    const items = inboxList();
    if (!items.length) return;
    let i = items.findIndex(x => x.s.id === inboxAt);
    i = (Math.max(0, i) + d + items.length) % items.length;
    inboxAt = items[i].s.id;
    renderInbox();
  }

  // 답한 뒤 다음 것으로 (지금 기록이 목록에서 빠지니 같은 자리 = 다음 기록)
  function nextAfter(id) {
    return inboxList().findIndex(x => x.s.id === id);
  }

  // ───────── 상세 보기 유형 칸 ─────────
  function renderDetailKind(s) {
    const box = $('d-kind');
    if (!box) return;
    const kd = s._kind;
    const f = K.followOf(s);
    const o = K.outcomeOf(s);
    const by = { user: '내가 고른 유형', gemini: 'Gemini가 고른 유형', rule: '제목으로 추측한 유형' }[kd.by];
    let extra = '';
    const line = resultLine(s);
    if (f.mode === 'purpose' || (kd.kind === 'once' && f.mode === 'none')) {
      const same = s.purpose ? S().all.filter(x => x.id !== s.id && x.purpose === s.purpose) : [];
      extra = `<div class="kb-row"><span class="kb-k">🎯 목적</span><div class="kb-v">${purposeWidget(s)}
        ${same.length ? `<p class="hint">같은 목적 기록 ${same.length}개: ${same.slice(0, 4).map(x =>
          `<button type="button" class="linkbtn" data-kact="open" data-val="${esc(x.id)}">${esc(x.title)}</button>`).join(', ')}</p>` : ''}</div></div>`;
    } else if (f.mode !== 'none' || o) {
      const q = f.mode !== 'none' ? (f.question || K.MODE[f.mode].ask(s.title)) : '';
      extra = `<div class="kb-row"><span class="kb-k">🎯 목적</span><div class="kb-v">${purposeLine(s)}</div></div>
        <div class="kb-row"><span class="kb-k">🧾 결과</span><div class="kb-v">
          ${q ? `<p class="kb-q">${esc(q)}${f.by === 'rule' ? ' <span class="kq-guess">제목으로 정한 질문</span>' : ''}</p>` : ''}
          ${f.mode !== 'none' ? followWidget(s) : ''}
          ${o ? `<div class="kq" data-kid="${esc(s.id)}"><div class="kq-row"><input type="text" class="kq-note" maxlength="200" placeholder="메모 (안 써도 돼요)" aria-label="결과 메모" value="${esc(o.note || '')}">
            <button type="button" class="kq-save" data-kact="note-save">저장</button></div></div>` : ''}
        </div></div>`;
    }
    box.className = 'kindbox k-' + kd.kind;
    box.innerHTML = `${line ? `<p class="kb-result">🎯 ${esc(line)}</p>` : ''}<div class="kb-top">
        <span class="kb-badge">${K.icon(kd.kind)} ${esc(K.label(kd.kind))}</span>
        ${kd.kind === 'buy' ? `<span class="kb-asof">${esc(K.asOf(s))}</span>` : ''}
        <span class="kb-why">${esc(kd.why || '')}</span>
        <label class="kb-change"><span class="vh">유형 바꾸기</span>
          <select data-kact="kind-select" data-kid="${esc(s.id)}" aria-label="유형 바꾸기">
            ${K.KINDS.map(k => `<option value="${k.id}"${k.id === kd.kind ? ' selected' : ''}>${k.ico} ${esc(k.label)}</option>`).join('')}
          </select></label>
      </div>
      <p class="kb-by">${esc(by)}${kd.by === 'rule' ? ' · Gemini 키가 있으면 저장할 때 다시 정해요' : ''}</p>${extra}`;
  }

  // ───────── 클릭·입력 처리 ─────────
  const widgetOf = el => el.closest('.kq, .kq-purp');
  const recOf = id => S().all.find(x => x.id === id);
  // 같은 기록의 칸이 여러 화면에 있을 수 있어서 지금 보이는 것에
  const focusIn = (id, sel) => setTimeout(() => {
    const all = [...document.querySelectorAll(`[data-kid="${CSS.escape(id)}"] ${sel || 'input'}`)];
    const w = all.find(x => x.offsetParent !== null) || all[0];
    if (w) w.focus();
  }, 0);

  // 답 저장 + 상자는 다음 기록으로
  async function answer(id, fn) {
    const i = nextAfter(id);
    delete fuOpen[id];
    await fn();
    pickAt(i);
  }

  document.addEventListener('click', async e => {
    const b = e.target.closest('[data-kact]');
    if (!b || b.tagName === 'SELECT') return;
    const act = b.dataset.kact;
    const kq = widgetOf(b);
    const id = (kq && kq.dataset.kid) || b.dataset.val;
    const val = b.dataset.val;
    switch (act) {
      case 'toggle':
        inboxOpen = !inboxOpen;
        try { localStorage.setItem('ail-inbox-open', inboxOpen ? '1' : '0'); } catch (err) { /* 없어도 됨 */ }
        renderInbox();
        return;
      case 'go-key': L.setGmFocus(); return;
      case 'open': L.openDetail(val); return;
      case 'prev': moveInbox(-1); return;
      case 'next': moveInbox(1); return;
      case 'skip': {
        const i = nextAfter(val);
        await setAsk(val, { skip: Date.now() + K.SKIP_DAYS * DAY });
        pickAt(i);
        L.toast('일주일 뒤에 다시 물어볼게요.');
        return;
      }
      case 'never': {
        const i = nextAfter(val);
        await setAsk(val, { never: true });
        pickAt(i);
        L.toast('이 기록은 다시 묻지 않을게요.');
        return;
      }
      case 'kind': { const i = nextAfter(id); await setKind(id, val); pickAt(i); return; }
      case 'purpose': answer(id, () => setPurpose(id, val, { offList: false })); return;
      case 'purp-edit': purpEdit[id] = true; rerender(id); focusIn(id, '.kq-pin'); return;
      case 'purp-save': {
        const v = kq.querySelector('.kq-pin').value;
        delete purpEdit[id];
        if (!(await setPurpose(id, v))) rerender(id);
        return;
      }
      case 'fu': { // 선택지 칩
        const s = recOf(id);
        if (!s) return;
        const f = K.followOf(s);
        const x = K.optionsOf(f, s)[Number(val)];
        if (!x) return;
        if (x.status === 'done' && f.mode === 'buy' && !x.pick) { fuOpen[id] = 'done'; rerender(id); focusIn(id, '.kq-what'); return; }
        if (x.status === 'dropped') { fuOpen[id] = 'dropped'; rerender(id); return; }
        await answer(id, () => setOutcome(id, { status: x.status, pick: x.pick }));
        if (x.status === 'notyet') L.toast('2주 뒤에 다시 물어볼게요.');
        return;
      }
      case 'fu-other': fuOpen[id] = 'other'; rerender(id); focusIn(id, '.kq-pick'); return;
      case 'fu-reason': answer(id, () => setOutcome(id, { status: 'dropped', reason: val })); return;
      case 'fu-save': {
        const s = recOf(id);
        if (!s) return;
        const get = sel => { const el = kq.querySelector(sel); return el ? el.value.trim() : ''; };
        if (val === 'other') {
          const pick = get('.kq-pick');
          if (!pick) { focusIn(id, '.kq-pick'); return; }
          if (K.followOf(s).mode === 'purpose') { answer(id, () => setPurpose(id, pick, { offList: purposeChoices(s).length > 0 })); return; }
          answer(id, () => setOutcome(id, { status: 'done', pick, reason: get('.kq-why'), offList: true }));
        } else if (val === 'done') {
          answer(id, () => setOutcome(id, { status: 'done', pick: get('.kq-what'), price: get('.kq-price') }));
        } else {
          answer(id, () => setOutcome(id, { status: 'dropped', reason: get('.kq-reason') }));
        }
        return;
      }
      case 'note-save': setNote(id, kq.querySelector('.kq-note').value); return;
      case 'kind-batch': runBatch('kind'); return;
      case 'follow-batch': runBatch('follow'); return;
      case 'table-batch': runBatch('table'); return;
      case 'bundle-batch': runBatch('bundle'); return;
      case 'ex-clear':
        if (!confirm(`내 기준 예시 ${examples.length}개를 지울까요? 기록의 유형은 그대로예요.`)) return;
        examples = [];
        await chrome.storage.local.set({ [K.EX_KEY]: [] });
        renderPanel();
        return;
      default:
    }
  });

  // 답한 뒤: 같은 자리(= 원래 다음 기록)를 보여 줌
  function pickAt(i) {
    if (i < 0) { renderInbox(); return; } // 상세 보기에서 답한 경우: 상자에서 보던 건 그대로
    const items = inboxList();
    inboxAt = items.length ? items[Math.min(Math.max(0, i), items.length - 1)].s.id : null;
    renderInbox();
  }

  function rerender(id) {
    renderInbox();
    renderDecide();
    const s = recOf(id);
    if (s && S().openId === id) renderDetailKind(s);
  }

  document.addEventListener('change', e => {
    const sel = e.target.closest('[data-kact="kind-select"]');
    if (sel) setKind(sel.dataset.kid, sel.value);
  });

  // 입력 칸에서 Enter = 저장
  document.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
    const kq = e.target.closest && e.target.closest('.kq');
    if (!kq || e.target.tagName !== 'INPUT') return;
    e.preventDefault();
    const save = kq.querySelector('.kq-save');
    if (save) save.click();
  });

  // ───────── 설정: 기록 유형 패널 ─────────
  let batch = null; // { stop, what: 'kind' | 'follow' }
  const needKind = () => {
    const redo = $('kd-redo') && $('kd-redo').checked;
    return S().all.filter(s => s.kindBy !== 'user' && (redo || s.kindBy !== 'gemini'));
  };
  // 후속 질문이 없는 결정·선택·일회성 기록 (이미 끝난 답이 있거나 다시 묻지 않기면 뺌)
  const needFollow = () => S().all.filter(s => {
    if (s.followUp || (s.ask && s.ask.never)) return false;
    if (!['buy', 'once'].includes(s._kind.kind)) return false;
    const o = K.outcomeOf(s);
    if (o && o.status !== 'notyet') return false;
    if (s._kind.kind === 'once' && s.purpose) return false;
    return true;
  });

  // 비교표가 없는 결정·선택 기록 (답변이 너무 짧으면 뺌) (0.4.3)
  const needTable = () => S().all.filter(s => s._kind.kind === 'buy' && !s.table &&
    (s.turns || []).reduce((n, t) => n + String(t.a || '').length, 0) > 200);

  // 아직 주제 묶음을 안 정한 기록 (정리 대상 빼고) (0.4.5)
  const needBundle = () => S().all.filter(s => !s.bundle && !AILContext.NO_BUNDLE.has(s._kind.kind));

  const JOBS = {
    kind: { size: 20, btn: 'kd-batch', label: n => `일괄 분류 (${n}개, Gemini 호출 ${Math.ceil(n / 20)}번)`, none: '모두 분류했어요', need: needKind, verb: '분류하는', end: n => `기록 ${n}개의 유형을 정했어요.` },
    table: { size: 5, btn: 'kd-table', label: n => `비교표 만들기 (${n}개, Gemini 호출 ${Math.ceil(n / 5)}번)`, none: '비교표를 다 만들었어요', need: needTable, verb: '비교표 만드는', end: n => `기록 ${n}개의 비교표를 만들었어요.` },
    bundle: { size: 30, btn: 'kd-bundle', label: n => `주제 묶음 만들기 (${n}개, Gemini 호출 ${Math.ceil(n / 30)}번)`, none: '모두 묶었어요', need: needBundle, verb: '묶는', end: n => `기록 ${n}개를 주제 묶음으로 정리했어요.` },
    follow: { size: 10, btn: 'kd-follow', label: n => `후속 질문 만들기 (${n}개, Gemini 호출 ${Math.ceil(n / 10)}번)`, none: '후속 질문을 다 만들었어요', need: needFollow, verb: '후속 질문 만드는', end: n => `기록 ${n}개의 후속 질문을 만들었어요.` },
  };

  async function renderPanel() {
    if (!$('panel-kinds')) return;
    const all = S().all;
    const by = { user: 0, gemini: 0, rule: 0 };
    all.forEach(s => { if (s._kind) by[s._kind.by]++; });
    const fu = { gemini: 0, mode: {} };
    all.forEach(s => { if (s.followUp) { fu.gemini++; fu.mode[s.followUp.mode] = (fu.mode[s.followUp.mode] || 0) + 1; } });
    const r = await chrome.storage.local.get(['autoCardInfo', 'cardQueue']).catch(() => ({}));
    const info = (r && r.autoCardInfo) || {};
    const q = ((r && r.cardQueue) || []).length;
    const rows = [
      ['정한 기록', `Gemini ${by.gemini}개 · 내가 고름 ${by.user}개 · 제목으로 추측 ${by.rule}개`],
      ['후속 질문', fu.gemini ? `Gemini가 만든 것 ${fu.gemini}개 (${['buy', 'choose', 'solve', 'purpose', 'none'].filter(m => fu.mode[m]).map(m => `${m === 'none' ? '안 물음' : K.MODE[m].label} ${fu.mode[m]}`).join(' · ')})` : '아직 없어요 (제목으로 정한 질문을 써요)'],
      ['새 기록 자동 정리', info.at ? `${L.fmtTime(info.at)}${info.count ? ` · 지금까지 ${info.count}개` : ''}${q ? ` · 기다리는 기록 ${q}개` : ''}` : (q ? `기다리는 기록 ${q}개` : '아직 없어요')],
      ['내 기준 예시', `${examples.length}개 (최근 ${K.EX_SEND}개를 Gemini에 같이 보내요)`],
    ];
    if (info.error) rows.push(['문제', info.error]);
    $('kd-info').innerHTML = rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');
    $('kd-ex-clear').hidden = !examples.length;
    for (const [what, job] of Object.entries(JOBS)) {
      const btn = $(job.btn);
      if (!btn) continue;
      if (batch) { if (batch.what !== what) btn.disabled = true; continue; }
      const n = job.need().length;
      btn.textContent = n ? job.label(n) : job.none;
      btn.disabled = !n;
    }
  }

  // 한 묶음 보내고 결과 저장
  async function runChunk(what, recs, cfg) {
    let n = 0;
    if (what === 'kind') {
      const got = await AILGemini.classifyKinds(recs, { examples, topics: S().topics, archiveRules, interests }, cfg);
      for (const s of recs) {
        const r = got[s.id];
        if (!r || s.kindBy === 'user') continue; // 그사이 직접 고른 건 그대로
        const fields = { kind: r.kind, kindBy: 'gemini', kindWhy: r.kindWhy, kindSure: r.kindSure, purposes: r.purposes };
        if (r.topic && !L.userFixed(s)) Object.assign(fields, { topic: r.topic, topicBy: 'gemini' });
        await patchRec(s.id, fields);
        n++;
      }
    } else if (what === 'table') {
      const got = await AILGemini.makeTables(recs, { subjects: AILDecide.subjectsOf(S().all) }, cfg);
      for (const s of recs) {
        if (!got[s.id] || s.table) continue;
        await patchRec(s.id, { table: got[s.id] });
        n++;
      }
    } else if (what === 'bundle') {
      const got = await AILGemini.makeBundles(recs, { names: AILContext.namesOf(S().all) }, cfg);
      for (const s of recs) {
        const r = got[s.id];
        if (!r || s.bundle) continue; // 그사이 직접 정한 건 그대로
        const fields = { bundle: r.bundle || { name: '', by: 'gemini', at: Date.now() } };
        if (r.era && !s.era) fields.era = r.era;
        await patchRec(s.id, fields);
        n++;
      }
    } else {
      const got = await AILGemini.followUps(recs, { neighbors: s => sameDay(s, 6).map(x => x.title) }, cfg);
      for (const s of recs) {
        const r = got[s.id];
        if (!r || s.followUp) continue;
        const fields = { followUp: r.followUp };
        if (r.purposes && !(s.purposes || []).length) fields.purposes = r.purposes;
        await patchRec(s.id, fields);
        n++;
      }
    }
    return n;
  }

  // 일괄 분류 / 후속 질문 만들기 (천천히, 진행률, 429면 40초 쉬고 두 번까지)
  async function runBatch(what) {
    const job = JOBS[what];
    const btn = $(job.btn);
    const msg = $('kd-msg');
    const bar = $('kd-bar');
    if (batch) {
      if (batch.what === what) { batch.stop = true; btn.textContent = '멈추는 중…'; }
      return;
    }
    const g = L.gm();
    if (!g.apiKey) { msg.textContent = '아래 "Gemini (AI 기능)" 칸에 API 키를 먼저 넣어 주세요.'; L.setGmFocus(); return; }
    const ids = job.need().sort((a, b) => a.createdAt - b.createdAt).map(s => s.id);
    if (!ids.length) return;
    const size = job.size;
    const chunks = Math.ceil(ids.length / size);
    batch = { stop: false, what };
    renderPanel();
    btn.textContent = '멈추기';
    btn.disabled = false;
    bar.hidden = false;
    bar.max = ids.length;
    bar.value = 0;
    let done = 0;
    let err = '';
    const cfg = { apiKey: g.apiKey, model: g.model || AILGemini.DEFAULT_MODEL };
    for (let c = 0; c < chunks && !batch.stop; c++) {
      const recs = ids.slice(c * size, (c + 1) * size).map(id => S().all.find(x => x.id === id)).filter(Boolean);
      msg.textContent = `${job.verb} 중 (${c + 1}/${chunks}묶음, ${done}/${ids.length}개)… 이 페이지를 닫지 마세요.`;
      let tries = 0;
      while (!batch.stop) {
        try {
          done += await runChunk(what, recs, cfg);
          break;
        } catch (e) {
          if (e && e.status === 429 && tries++ < 2) {
            msg.textContent = `무료 한도에 걸려서 40초 쉬는 중이에요 (${c + 1}/${chunks}묶음)…`;
            await L.wait(40000);
            continue;
          }
          err = String(e && e.message || e);
          break;
        }
      }
      bar.value = Math.min(ids.length, (c + 1) * size);
      L.renderCounts();
      L.renderList();
      renderInbox();
      if (err) break;
      if (c < chunks - 1 && !batch.stop) await L.wait(6000);
    }
    const stopped = batch.stop;
    batch = null;
    bar.hidden = true;
    // 0.4.12 활동 로그
    if (window.AILActivity && (done || err)) AILActivity.add({ type: 'batch', level: err ? 'error' : 'ok',
      msg: `일괄 작업: ${job.end(done)}` + (err ? ` 멈춘 이유: ${err}` : (stopped ? ' (중간에 멈춤)' : '')) });
    msg.textContent = job.end(done) + (err ? ` 멈춘 이유: ${err} (다시 누르면 남은 것부터 이어서 해요)` : (stopped ? ' (중간에 멈춤. 다시 누르면 이어서 해요)' : ' "확인할 것" 상자에 물어볼 게 생겼을 수 있어요.'));
    renderPanel();
    L.obsSoon();
  }

  async function loadAutoCard() {
    const r = await chrome.storage.local.get('settings');
    $('set-autocard').checked = ((r && r.settings) || {}).autoCard !== false;
  }

  $('set-autocard').addEventListener('change', async e => {
    const r = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...((r && r.settings) || {}), autoCard: e.target.checked } });
  });
  $('kd-redo').addEventListener('change', renderPanel);
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'local' && (ch.autoCardInfo || ch.cardQueue)) renderPanel();
  });

  // ───────── 주간 리포트 ─────────
  // library.js buildReport가 부름: 그 주 기록의 분류 요약 (마크다운 줄들)
  function reportLines(recs) {
    if (!recs.length) return [];
    const n = {};
    recs.forEach(s => { n[s._shelf] = (n[s._shelf] || 0) + 1; });
    const parts = K.SHELVES.filter(sh => n[sh.id]).map(sh => `${sh.label} ${n[sh.id]}`);
    const lines = ['## 이번 주 분류', '', `- ${parts.join(' · ')}`];
    const once = recs.filter(s => s.purpose);
    if (once.length) {
      const m = new Map();
      once.forEach(s => m.set(s.purpose, (m.get(s.purpose) || 0) + 1));
      lines.push(`- 찾아본 목적: ${[...m.entries()].map(([p, c]) => c > 1 ? `${p}(${c})` : p).join(', ')}`);
    }
    // 결정·선택·해결 결과 (0.4.1)
    const decided = recs.map(s => ({ s, o: K.outcomeOf(s) })).filter(x => x.o && x.o.mode !== 'purpose');
    if (decided.length) {
      lines.push(`- 결정·결과: ${decided.map(({ s, o }) => `${(K.purposeOf(s) || s.title).slice(0, 24)} → ${K.outcomeText({ ...o, askAt: null })}`).join(' / ')}`);
    }
    if (n.junk) lines.push(`- 다시 볼 일 없어 보이는 ${n.junk}개는 지우지 않고 보관함으로 내렸어요. 도서관 첫 화면 "보관함 확인"에서 맞는지 봐 주세요.`);
    lines.push('');
    return lines;
  }

  const junkOf = (weekStart, weekEnd) => S().all.filter(s => s._shelf === 'junk' && s.createdAt >= weekStart && s.createdAt < weekEnd);

  // 리포트 화면 아래: 그 주에 보관함으로 내린 기록 (0.4.13: 휴지통 버튼 대신 "보관함 확인", 지우는 건 확인 화면에서 하나씩 직접)
  function renderReportJunk(rp) {
    const box = $('rp-junk');
    if (!box) return;
    const list = rp ? junkOf(rp.weekStart, rp.weekEnd) : [];
    box.hidden = !list.length;
    if (!list.length) return;
    box.innerHTML = `<p><b>보관함으로 내린 기록 ${list.length}개</b> (지우지 않았어요) · ${list.slice(0, 5).map(s => esc(s.title.slice(0, 20))).join(', ')}${list.length > 5 ? ' …' : ''}</p>
      <button type="button" data-archive-open>📦 보관함 확인하기</button>`;
  }

  // 확인할 것 카드 하나 (내 결정 기록 화면에서 씀, 0.4.3). 답하는 칸·버튼은 위 클릭 처리를 그대로 씀
  function askCardHtml(s) {
    const f = K.followOf(s);
    const o = K.outcomeOf(s);
    const q = f.question || (K.MODE[f.mode] && K.MODE[f.mode].ask(s.title)) || '';
    const sub = L.fmtDate(s.createdAt) + '에 찾아봄 · ' + K.asOf(s) +
      (o && o.status === 'notyet' ? ` · 지난번엔 "${K.outcomeText({ ...o, askAt: null })}"` : '') + (f.by === 'rule' ? ' · 제목으로 정한 질문' : '');
    return `<li class="dc-ask">
      ${f.mode === 'purpose' ? '' : purposeLine(s)}
      <button type="button" class="ib-title" data-kact="open" data-val="${esc(s.id)}">${esc(s.title)}</button>
      <p class="ib-sub">${esc(sub)}</p>
      <p class="ib-q">${K.icon(s._kind.kind)} ${esc(q)}</p>
      ${followWidget(s)}
      <div class="ib-foot">
        <button type="button" class="linkbtn" data-kact="skip" data-val="${esc(s.id)}" title="일주일 뒤에 다시 물어봐요">넘기기</button>
        <button type="button" class="linkbtn" data-kact="never" data-val="${esc(s.id)}">다시 묻지 않기</button>
      </div>
    </li>`;
  }

  window.AILKindsUI = { renderKindShelves, renderInbox, renderDetailKind, cardOpts, reportLines, renderReportJunk, renderPanel, askCardHtml, setKind };
  loadAutoCard().catch(() => {});
})();
