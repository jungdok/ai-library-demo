// lib-fresh.js — 신선도 화면 (0.4.15, `window.AILFreshUI`, lib-archive.js 다음 로드, 스타일 styles/fresh.css)
// - 목록: 다시 확인할 때가 된 기록에 "🕒 다시 확인" 칩 (library.js recordItemHtml이 FUI('chip', s)로 부름)
// - 상세 #d-fresh: "○월 ○일 기준 · 가격·요금" 한 줄 + 구글에서 다시 찾기 / 확인했어요(그때부터 다시 셈) / 종류 바꾸기(안 바뀌는 정보 포함)
// - 설정 #panel-fresh: 켜기/끄기(settings.freshMark, 기본 켜짐), 종류별 기간, 다시 확인할 기록 목록
// 규칙은 fresh.js(AILFresh). 기록 칸 fresh { cat, why, by, at, ok }
(function () {
  'use strict';
  const L = window.AILLib;
  const F = window.AILFresh;
  if (!L || !F) return;
  const { $, esc } = L;
  const S = () => L.state;
  const PAGE = 20;

  let on = true;     // settings.freshMark
  let shown = PAGE;  // 설정 목록에 보여 줄 개수

  const md = t => { const d = new Date(t); return (d.getMonth() + 1) + '월 ' + d.getDate() + '일'; };

  function chip(s) {
    if (!on) return '';
    const f = F.of(s);
    if (!f.stale) return '';
    return `<span class="chip fresh" title="${esc(F.asOf(s))} · ${esc(f.why)}">🕒 다시 확인</span>`;
  }

  // ───────── 상세 ─────────
  function renderDetail(s) {
    const box = $('d-fresh');
    if (!box) return;
    const f = F.of(s);
    if (!on || f.cat === 'none') { box.hidden = true; box.innerHTML = ''; return; }
    const okLine = f.ok && f.ok >= f.asked ? ` · ${md(f.ok)}에 확인함` : '';
    const opts = F.CATS.map(c => `<option value="${c.id}"${c.id === f.cat ? ' selected' : ''}>${c.icon} ${esc(c.label)} (${c.days}일)</option>`).join('') +
      `<option value="none">잘 안 바뀌는 정보예요</option>`;
    box.className = 'freshbox' + (f.stale ? ' stale' : '');
    box.innerHTML = `
      <p class="fr-line"><b>${f.stale ? '🕒 다시 확인해 보세요' : f.icon + ' ' + esc(F.asOf(s))}</b>
        <span class="fr-sub">${f.stale ? esc(F.asOf(s)) + ` (${esc(F.ago(f.asked))})` + okLine + ' · ' : esc(f.label) + okLine + ' · '}${esc(f.why)}${f.by === 'rule' ? ' (낱말로 추측)' : ''}</span></p>
      ${f.stale ? '' : `<p class="fr-sub">${md(f.due)}쯤 지나면 "다시 확인" 표시가 붙어요.</p>`}
      <div class="fr-acts">
        <a href="${esc(F.searchUrl(s))}" target="_blank" rel="noopener noreferrer" class="btnlink">🔎 구글에서 다시 찾기</a>
        <button type="button" data-fact="ok">✅ 확인했어요</button>
        <select data-fact="cat" aria-label="바뀌는 정보 종류">${opts}</select>
      </div>`;
    box.hidden = false;
  }

  async function save(id, fresh) {
    await AILDB.patch(id, { fresh });
    const s = S().all.find(x => x.id === id);
    if (s) s.fresh = fresh;
    L.renderList();
    if (S().openId === id) L.openDetail(id, true);
    renderPanel();
    L.obsSoon();
  }

  function confirmOk(id) {
    const s = S().all.find(x => x.id === id);
    if (!s) return;
    const f = F.of(s);
    const prev = s.fresh || null;
    save(id, { ...(prev || { cat: f.cat, by: 'rule', at: Date.now() }), ok: Date.now() });
    L.toast(`확인했어요. ${f.days}일 뒤에 다시 알려 드릴게요.`, () => save(id, prev));
  }

  function setCat(id, cat) {
    const s = S().all.find(x => x.id === id);
    if (!s || !F.IDS.includes(cat)) return;
    const prev = s.fresh || null;
    save(id, { cat, why: '', by: 'user', at: Date.now(), ok: (prev && prev.ok) || 0 });
    if (cat === 'none') L.toast('이 기록에는 "다시 확인" 표시를 안 붙여요.', () => save(id, prev));
  }

  const d = $('d-fresh');
  if (d) {
    d.addEventListener('click', e => {
      const b = e.target.closest('[data-fact="ok"]');
      if (b && S().openId) confirmOk(S().openId);
    });
    d.addEventListener('change', e => {
      const sel = e.target.closest('[data-fact="cat"]');
      if (sel && S().openId) setCat(S().openId, sel.value);
    });
  }

  // ───────── 설정 ─────────
  const staleList = () => S().all.filter(s => s._shelf !== 'junk' && F.isStale(s))
    .sort((a, b) => F.of(a).due - F.of(b).due);

  function renderPanel() {
    const list = $('fr-list');
    if (!list) return;
    const cb = $('set-fresh');
    if (cb) cb.checked = on;
    $('fr-cats').innerHTML = F.CATS.map(c => `<li>${c.icon} <b>${esc(c.label)}</b> ${c.days}일${c.words.length ? ` <span class="fr-words">(${esc(c.words.slice(0, 5).join(', '))} …)</span>` : ' <span class="fr-words">(결정·선택, 일회성 조회 기록)</span>'}</li>`).join('');
    const all = staleList();
    $('fr-count').textContent = !on ? '꺼져 있어요.' : all.length ? `지금 다시 확인할 기록 ${all.length}개 (오래된 것부터)` : '지금 다시 확인할 기록은 없어요.';
    const items = on ? all.slice(0, shown) : [];
    list.innerHTML = items.map(s => {
      const f = F.of(s);
      return `<li class="fr-item" data-id="${esc(s.id)}">
        <div class="fr-main"><button type="button" class="fr-title" data-fact="open">${esc(s.title)}</button>
          <p class="fr-sub">${f.icon} ${esc(f.label)} · ${esc(F.asOf(s))} (${esc(F.ago(f.asked))})</p></div>
        <div class="fr-acts"><a href="${esc(F.searchUrl(s))}" target="_blank" rel="noopener noreferrer" class="btnlink">🔎 다시 찾기</a>
          <button type="button" data-fact="ok">✅ 확인했어요</button></div></li>`;
    }).join('');
    $('fr-more').hidden = !on || all.length <= shown;
  }

  const panel = $('panel-fresh');
  if (panel) {
    panel.addEventListener('click', e => {
      const b = e.target.closest('[data-fact]');
      if (b && b.dataset.fact === 'more') { shown += PAGE; renderPanel(); return; }
      const li = e.target.closest('.fr-item');
      if (!b || !li) return;
      if (b.dataset.fact === 'open') L.openDetail(li.dataset.id);
      if (b.dataset.fact === 'ok') confirmOk(li.dataset.id);
    });
    $('set-fresh').addEventListener('change', async e => {
      on = e.target.checked;
      const r = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...((r && r.settings) || {}), freshMark: on } });
      $('fr-msg').textContent = on ? '켰어요.' : '껐어요. 목록·상세 보기에 표시가 안 나와요.';
      L.renderList();
      if (S().openId) L.openDetail(S().openId, true);
      renderPanel();
    });
  }

  // 설정 화면을 열 때·기록이 바뀔 때 목록 다시 그리기
  document.addEventListener('click', e => { if (e.target.closest('[data-view="settings"]')) setTimeout(renderPanel, 0); });
  chrome.runtime.onMessage.addListener(msg => { if (msg && msg.type === 'ail:changed') setTimeout(renderPanel, 1500); });

  chrome.storage.local.get('settings').then(r => {
    on = ((r && r.settings) || {}).freshMark !== false;
    if (S().all.length) L.renderList();
    renderPanel();
  }).catch(() => {});

  window.AILFreshUI = { chip, renderDetail, renderPanel, isOn: () => on };
})();
