// lib-recall.js — "전에 물어봤어요" 알림 다듬기 설정 (0.4.21, `window.AILRecallUI`, lib-interests.js 다음, 스타일 styles/interests.css 아래쪽)
// 알림 칸(#panel-recall-tune): 카드 위치 #set-recall-pos(settings.recallPos), 저절로 맞추기 #set-recall-auto(settings.recallAuto, 기본 켜짐),
//   지금 기준값 #rc-tune + 처음으로 [data-rc=reset], 최근 30일 반응 #rc-stats, 다시 안 띄우기 #rc-mute(모두 다시 띄우기),
//   시험해 보기 #rc-test → background 'ail:recall' {test:true} → 후보 6개와 점수·통과 여부 (#rc-test-out)
// 반응 기록은 background가 storage.local.recallFb { tune:{words,emb}, events, mute } 에 씀 (recall-ui.js → 'ail:recall-fb')
(function () {
  'use strict';
  const L = window.AILLib;
  if (!L || !document.getElementById('panel-recall-tune')) return;
  const { $, esc } = L;
  const KEY = 'recallFb';
  const BASE = { words: { strict: 0.35, normal: 0.22, loose: 0.12 }, emb: { strict: 0.78, normal: 0.72, loose: 0.66 } }; // background RECALL_MIN과 같게
  const LEVEL = { strict: '아주 비슷할 때만', normal: '보통', loose: '조금만 비슷해도' };

  const settings = async () => ((await chrome.storage.local.get('settings')).settings || {});
  const fbOf = async () => {
    const v = (await chrome.storage.local.get(KEY))[KEY] || {};
    return { tune: { words: 0, emb: 0, ...(v.tune || {}) }, events: Array.isArray(v.events) ? v.events : [], mute: Array.isArray(v.mute) ? v.mute : [] };
  };
  async function setSetting(patch) {
    const st = await settings();
    await chrome.storage.local.set({ settings: { ...st, ...patch } });
  }
  const n2 = x => (Math.round(x * 100) / 100).toFixed(2);

  async function render() {
    const st = await settings();
    const fb = await fbOf();
    $('set-recall-pos').value = ['tr', 'br', 'tl', 'bl'].includes(st.recallPos) ? st.recallPos : 'tr';
    $('set-recall-auto').checked = st.recallAuto !== false;
    const on = st.recall !== false;
    $('set-recall-pos').disabled = $('set-recall-auto').disabled = !on;

    // 기준값: 보통 0.22 → 지금 0.26
    const level = BASE.words[st.recallLevel] ? st.recallLevel : 'normal';
    const by = st.recallGemini ? 'emb' : 'words';
    const base = BASE[by][level];
    const t = st.recallAuto !== false ? (fb.tune[by] || 0) : 0;
    const what = by === 'emb' ? 'Gemini 뜻 비교' : '낱말 비교';
    $('rc-tune').innerHTML = `지금 기준값 (${what}, "${LEVEL[level]}"): <b>${n2(base + t)}</b>` +
      (Math.abs(t) >= 0.005 ? ` · 처음 ${n2(base)}에서 내 반응으로 ${t > 0 ? '조금 올렸어요(덜 띄움)' : '조금 내렸어요(더 띄움)'} <button type="button" class="link" data-rc="reset">처음으로</button>` : ' · 아직 그대로예요');

    // 최근 30일
    const since = Date.now() - 30 * 86400000;
    const ev = fb.events.filter(e => e.at >= since);
    const c = a => ev.filter(e => e.a === a).length;
    const shown = c('show');
    $('rc-stats').innerHTML = shown
      ? `<span>최근 30일 알림 <b>${shown}</b>번</span><span>기억나요 <b>${c('good')}</b></span><span>다시 볼래요 <b>${c('open')}</b></span>` +
        `<span>관련 없어요 <b>${c('wrong')}</b></span><span>그냥 닫음·사라짐 <b>${c('close') + c('timeout')}</b></span>`
      : '<span>최근 30일 동안 띄운 알림이 아직 없어요.</span>';

    // 다시 안 띄우기
    const m = $('rc-mute');
    m.hidden = !fb.mute.length;
    if (fb.mute.length) {
      const titles = (L.state.all || []).filter(s => fb.mute.includes(s.id)).slice(0, 3).map(s => `"${esc(String(s.title).slice(0, 20))}"`);
      m.innerHTML = `다시 안 띄우기로 한 기록 <b>${fb.mute.length}</b>개${titles.length ? ` (${titles.join(', ')}${fb.mute.length > titles.length ? ' …' : ''})` : ''}
        <button type="button" class="link" data-rc="unmute">모두 다시 띄우기</button>`;
    }
  }

  async function test(e) {
    e.preventDefault();
    const q = $('rc-test-q').value.trim();
    const out = $('rc-test-out');
    if (q.length < 4) { out.innerHTML = '<p class="hint">네 글자 넘게 적어 주세요.</p>'; return; }
    out.innerHTML = '<p class="hint">찾는 중…</p>';
    const res = await new Promise(r => chrome.runtime.sendMessage({ type: 'ail:recall', q, test: true }, x => r(chrome.runtime.lastError ? null : x)));
    if (!res || !res.ok) { out.innerHTML = `<p class="hint">시험하지 못했어요. ${esc((res && res.error) || '')}</p>`; return; }
    if (res.blocked) { out.innerHTML = '<p class="hint">🔒 제외 키워드가 들어 있어서 알림을 찾지 않아요.</p>'; return; }
    const list = res.list || [];
    const win = list.find(x => x.pass);
    const head = win
      ? `<p class="rc-verdict ok">🔔 이 질문이면 <b>${esc(win.title)}</b> 카드가 떠요.</p>`
      : `<p class="rc-verdict">🔕 이 질문이면 알림이 안 떠요.${list.length ? '' : ' 비슷한 기록이 없어요.'}</p>`;
    out.innerHTML = head + (list.length ? `<p class="hint">기준값 ${n2(res.min)} (${res.by === 'emb' ? 'Gemini 뜻 비교' : '낱말 비교'}) · 가까운 기록 ${list.length}개 (같은 기록 3일 쉬기는 여기선 빼고 봐요)</p>
      <ol class="rc-list">${list.map(x => `<li class="${x.pass ? 'pass' : ''}">
        <button type="button" class="rc-rec" data-rc-rec="${esc(x.id)}">${esc(String(x.title).slice(0, 40))}</button>
        <span class="rc-score">${n2(x.score)}</span>
        <span class="rc-why">${x.pass ? '통과' : esc(x.why)}</span></li>`).join('')}</ol>` : '');
  }

  // ───────── 연결 ─────────
  $('set-recall-pos').addEventListener('change', e => setSetting({ recallPos: e.target.value }));
  $('set-recall-auto').addEventListener('change', e => setSetting({ recallAuto: e.target.checked }).then(render));
  $('rc-test').addEventListener('submit', test);
  $('panel-recall-tune').addEventListener('click', async e => {
    const r = e.target.closest('[data-rc-rec]');
    if (r) { L.openDetail(r.dataset.rcRec); return; }
    const b = e.target.closest('[data-rc]');
    if (!b) return;
    const fb = await fbOf();
    const before = JSON.parse(JSON.stringify(fb));
    if (b.dataset.rc === 'reset') fb.tune = { words: 0, emb: 0 };
    if (b.dataset.rc === 'unmute') fb.mute = [];
    await chrome.storage.local.set({ [KEY]: fb });
    L.toast(b.dataset.rc === 'reset' ? '기준값을 처음으로 돌렸어요.' : '모두 다시 띄울게요.', async () => { await chrome.storage.local.set({ [KEY]: before }); });
  });
  chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && (ch[KEY] || ch.settings)) render(); });
  document.addEventListener('click', e => { if (e.target.closest('[data-view="settings"]')) setTimeout(render, 0); });
  render();
  window.AILRecallUI = { render };
})();
