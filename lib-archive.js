// lib-archive.js — 보관함 확인 (0.4.13, `window.AILArchiveUI`, lib-settings.js 다음 로드)
// - 보관함 = 유형 junk (0.4.13에 "정리 대상"에서 이름만 바꿈). 지우지 않고 내려 둔 기록.
// - 확인 대상: 보관함인데 내가 아직 확인 안 한 것 (kindBy가 gemini 또는 제목 규칙). 확인하면 kindBy 'user'.
// - 일주일에 한 번 첫 화면 #archive-check에 묶어서 보여 줌 (storage.local 'archiveReview' { at }: 마지막으로 다 보거나 "다음 주에"를 누른 때)
//   리포트의 "보관함 확인하기"(data-archive-open)·설정 "지금 보관함 확인하기"로는 언제든 열 수 있음
// - 기록마다: 맞아요(보관함에 둠) / 아니에요 → 유형 고르기 (내 기준 예시로 저장) / 휴지통 (되돌리기 알림)
// - 설정 #panel-archive: 보관함 기준 글 (settings.archiveRules, 비어 있으면 kinds.js ARCHIVE_RULES 초안)
// - library.js가 첫 화면을 그릴 때 부르는 AILKindsUI.renderInbox를 감싸서 같이 그림 (library.js는 안 고침)
(function () {
  'use strict';
  const L = window.AILLib;
  const K = window.AILKinds;
  const KUI = window.AILKindsUI;
  if (!L || !K || !KUI) return;
  const { $, esc } = L;
  const S = () => L.state;
  const DAY = 86400000;
  const WEEK = 7 * DAY;
  const KEY = 'archiveReview';
  const PAGE = 20;

  let lastAt = 0;      // 마지막으로 확인을 끝낸 때
  let forced = false;  // 주기와 상관없이 열기
  let open = false;    // 목록 펼침
  let shown = PAGE;
  let done = { ok: 0, back: 0, trash: 0 }; // 이번에 처리한 것 (끝 인사·활동 로그용)

  const pending = () => S().all.filter(s => s._shelf === 'junk' && s._kind && s._kind.by !== 'user')
    .sort((a, b) => b.createdAt - a.createdAt);
  const due = n => n > 0 && (forced || !lastAt || Date.now() - lastAt >= WEEK);
  const log = msg => { if (window.AILActivity) AILActivity.add({ type: 'archive', msg }); };

  async function finish(why) {
    lastAt = Date.now();
    await chrome.storage.local.set({ [KEY]: { at: lastAt } });
    const n = done.ok + done.back + done.trash;
    if (n) log(`보관함 확인: 맞아요 ${done.ok}개, 도서관으로 돌려놓음 ${done.back}개, 휴지통 ${done.trash}개` + (why ? ` (${why})` : ''));
    done = { ok: 0, back: 0, trash: 0 };
    forced = false;
    open = false;
  }

  function itemHtml(s) {
    const a = String(((s.turns || [])[0] || {}).a || '').replace(/[#*`>|_\-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90);
    const why = s._kind.why || (s._kind.by === 'rule' ? '제목 규칙' : '');
    const kinds = K.KINDS.filter(k => k.id !== 'junk');
    return `<li class="ac-item" data-id="${esc(s.id)}">
      <div class="ac-main">
        <button type="button" class="ac-title" data-aact="open">${esc(s.title)}</button>
        <p class="ac-sub">${esc(L.fmtDate(s.createdAt))}${why ? ` · ${esc(why)}` : ''}${s._kind.by === 'rule' ? ' · 제목으로 추측' : ''}</p>
        ${a ? `<p class="ac-ans">${esc(a)}${a.length >= 90 ? '…' : ''}</p>` : '<p class="ac-ans">(답변이 거의 없어요)</p>'}
      </div>
      <div class="ac-acts">
        <button type="button" data-aact="ok" title="보관함에 그대로 둬요">맞아요</button>
        <select data-aact="back" aria-label="아니에요: 유형 고르기">
          <option value="">아니에요 ▾</option>
          ${kinds.map(k => `<option value="${k.id}">${k.ico} ${esc(k.label)}</option>`).join('')}
        </select>
        <button type="button" class="ac-trash" data-aact="trash" title="휴지통으로 (30일 안에 되살릴 수 있어요)">휴지통</button>
      </div>
    </li>`;
  }

  function render() {
    const box = $('archive-check');
    if (!box) return;
    const st = S();
    const list = pending();
    if (!st.all.length || st.q || !due(list.length)) {
      box.hidden = true;
      if (forced && !list.length) forced = false;
      return;
    }
    box.hidden = false;
    const head = `<button type="button" class="ac-head" data-aact="toggle" aria-expanded="${open}">
        <span class="ico" aria-hidden="true">📦</span><b>보관함 확인</b><span class="ac-n">${list.length}</span>
        <span class="ac-what">다시 볼 일 없어 보여서 지우지 않고 내려 둔 기록이에요. 맞는지 봐 주세요</span>
        <span class="ac-arrow">${open ? '접기' : '열기'}</span>
      </button>`;
    if (!open) { box.innerHTML = head; return; }
    box.innerHTML = head + `
      <ol class="ac-list">${list.slice(0, shown).map(itemHtml).join('')}</ol>
      ${list.length > shown ? `<button type="button" class="linkbtn ac-more" data-aact="more">${list.length - shown}개 더 보기</button>` : ''}
      <div class="ac-foot">
        <button type="button" class="primary" data-aact="all-ok">남은 ${list.length}개 모두 맞아요</button>
        <button type="button" class="linkbtn" data-aact="later" title="일주일 뒤에 다시 물어봐요">다음 주에 볼게요</button>
        <button type="button" class="linkbtn" data-aact="rules">기준 고치기</button>
      </div>`;
  }

  // 보관함 확인 화면 열기 (리포트 버튼·설정 버튼)
  function openCheck() {
    if (!pending().length) {
      L.toast('보관함에 확인할 기록이 없어요.');
      return;
    }
    forced = true;
    open = true;
    shown = PAGE;
    if (S().q) { const q = $('q'); if (q) { q.value = ''; q.dispatchEvent(new Event('input')); } }
    L.showView('library');
    render();
    setTimeout(() => { const b = $('archive-check'); if (b && !b.hidden) b.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, 50);
  }

  async function afterAct() {
    L.renderCounts();
    L.renderList();
    if (!pending().length) {
      await finish();
      L.toast('보관함 확인을 다 했어요. 다음 주에 또 물어볼게요.');
    }
    render();
  }

  async function confirmAll() {
    const list = pending();
    if (!list.length) return;
    const fields = { kind: 'junk', kindBy: 'user', kindWhy: '보관함 확인함', kindSure: true };
    for (const s of list) {
      await AILDB.patch(s.id, fields);
      Object.assign(s, fields);
      L.index(s);
    }
    done.ok += list.length;
    L.obsSoon();
    await afterAct();
  }

  async function trash(id) {
    const s = S().all.find(x => x.id === id);
    if (!s) return;
    await AILDB.remove(id);
    done.trash++;
    log(`휴지통으로 옮김 (보관함 확인): ${String(s.title || '').slice(0, 60)}`);
    await L.load();
    chrome.runtime.sendMessage({ type: 'ail:recount' }).catch(() => {});
    L.toast('휴지통으로 옮겼어요. 30일 안에는 되살릴 수 있어요.', async () => {
      await AILDB.restore(id);
      done.trash = Math.max(0, done.trash - 1);
      await L.load();
      render();
    });
    await afterAct();
  }

  const box = $('archive-check');
  if (box) {
    box.addEventListener('click', async e => {
      const b = e.target.closest('[data-aact]');
      if (!b || b.tagName === 'SELECT') return;
      const act = b.dataset.aact;
      const id = b.closest('.ac-item') && b.closest('.ac-item').dataset.id;
      if (act === 'toggle') { open = !open; shown = PAGE; render(); return; }
      if (act === 'more') { shown += PAGE; render(); return; }
      if (act === 'open') { L.openDetail(id); return; }
      if (act === 'rules') { L.showView('settings'); if (window.AILSettings) AILSettings.open('set-archive-rules'); $('set-archive-rules').focus(); return; }
      if (act === 'later') { await finish('다음 주에'); render(); L.toast('다음 주에 다시 물어볼게요.'); return; }
      if (act === 'all-ok') { await confirmAll(); return; }
      if (act === 'ok') { done.ok++; await KUI.setKind(id, 'junk'); await afterAct(); return; } // 내 기준 예시로도 남음
      if (act === 'trash') { await trash(id); return; }
    });
    box.addEventListener('change', async e => {
      const sel = e.target.closest('select[data-aact="back"]');
      if (!sel || !sel.value) return;
      const id = sel.closest('.ac-item').dataset.id;
      done.back++;
      await KUI.setKind(id, sel.value); // 내 기준 예시로 저장 → 다음 분류 때 Gemini가 참고
      await afterAct();
    });
  }

  // 리포트 화면의 "보관함 확인하기" 버튼 (lib-kinds.js renderReportJunk)
  document.addEventListener('click', e => { if (e.target.closest('[data-archive-open]')) openCheck(); });

  // ───────── 설정: 보관함 기준 ─────────
  const ta = $('set-archive-rules');
  async function patchSettings(patch) {
    const r = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...((r && r.settings) || {}), ...patch } });
  }
  if (ta) {
    chrome.storage.local.get('settings').then(r => { ta.value = K.archiveRules(((r && r.settings) || {}).archiveRules); }).catch(() => {});
    let t = null;
    const save = async () => {
      t = null;
      const v = ta.value.trim();
      // 초안과 같으면 비워 둠 → 나중에 초안이 좋아지면 자동으로 따라감
      await patchSettings({ archiveRules: v === K.ARCHIVE_RULES ? '' : v });
      $('ar-msg').textContent = v ? '저장했어요. 다음 분류부터 이 기준을 써요.' : '비워서 처음 초안을 써요.';
      if (!v) ta.value = K.ARCHIVE_RULES;
    };
    ta.addEventListener('input', () => { clearTimeout(t); $('ar-msg').textContent = '저장 중…'; t = setTimeout(save, 800); });
    ta.addEventListener('blur', () => { if (t) { clearTimeout(t); save(); } });
    $('ar-reset').addEventListener('click', async () => {
      ta.value = K.ARCHIVE_RULES;
      await patchSettings({ archiveRules: '' });
      $('ar-msg').textContent = '처음 초안으로 되돌렸어요.';
    });
    $('ar-now').addEventListener('click', openCheck);
  }

  // library.js가 첫 화면을 그릴 때(KUI('renderInbox')) 보관함 확인도 같이 그림
  const origInbox = KUI.renderInbox;
  KUI.renderInbox = function () { const r = origInbox.apply(this, arguments); try { render(); } catch (e) { console.warn('[기록도서관] 보관함 확인', e); } return r; };

  chrome.storage.local.get(KEY).then(r => { lastAt = ((r && r[KEY]) || {}).at || 0; render(); }).catch(() => {});
  window.AILArchiveUI = { open: openCheck, render, pending };
})();
