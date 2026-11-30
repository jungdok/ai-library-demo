// lib-settings.js — 설정 화면 접기·펼치기와 Gemini 사용량 (0.4.9)
// - 설정 칸(section.panel)마다 제목을 누르면 접고 펼침. 펼친 칸은 localStorage 'ail-set-open'에 기억 (처음엔 모두 접힘)
// - 접힌 칸 안의 입력칸에 포커스가 가거나 다른 화면이 그 칸으로 보내면(AILSettings.open) 자동으로 펼침
// - Gemini 칸: 오늘 Gemini를 무엇 때문에 몇 번 불렀는지(storage.local geminiUsage), 새 기록 자동 정리 켜고 끄기
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const view = $('view-settings');
  if (!view) return;
  const KEY = 'ail-set-open';
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ───────── 접기·펼치기 ─────────
  const panels = () => [...view.querySelectorAll(':scope > section.panel')];
  const keyOf = p => p.id || p.getAttribute('aria-labelledby') || '';
  function readOpen() {
    try { return new Set(JSON.parse(localStorage.getItem(KEY) || '[]')); } catch (e) { return new Set(); }
  }
  function saveOpen() {
    const list = panels().filter(p => !p.classList.contains('folded')).map(keyOf);
    try { localStorage.setItem(KEY, JSON.stringify(list)); } catch (e) { /* 무시 */ }
  }
  function setFold(p, folded, save) {
    p.classList.toggle('folded', folded);
    const h = p.querySelector(':scope > h3');
    if (h) h.setAttribute('aria-expanded', String(!folded));
    if (save !== false) { saveOpen(); renderAllBtn(); }
  }
  function renderAllBtn() {
    const b = $('set-foldall');
    if (b) b.textContent = panels().some(p => p.classList.contains('folded')) ? '모두 펼치기' : '모두 접기';
  }

  const opened = readOpen();
  for (const p of panels()) {
    p.classList.add('fold');
    const h = p.querySelector(':scope > h3');
    if (!h) continue;
    h.setAttribute('role', 'button');
    h.setAttribute('tabindex', '0');
    setFold(p, !opened.has(keyOf(p)), false);
  }
  renderAllBtn();

  view.addEventListener('click', e => {
    if (e.target.closest('#set-foldall')) {
      const anyFolded = panels().some(p => p.classList.contains('folded'));
      panels().forEach(p => setFold(p, !anyFolded, false));
      saveOpen(); renderAllBtn();
      return;
    }
    const h = e.target.closest('section.panel.fold > h3');
    if (!h || e.target.closest('a, button, input, label')) return;
    const p = h.parentElement;
    setFold(p, !p.classList.contains('folded'));
  });
  view.addEventListener('keydown', e => {
    const h = e.target.closest('section.panel.fold > h3');
    if (!h || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    setFold(h.parentElement, !h.parentElement.classList.contains('folded'));
  });
  // 접힌 칸 안으로 포커스가 들어가면 펼치기 (예: Gemini 키 넣으라고 보낼 때)
  view.addEventListener('focusin', e => {
    const p = e.target.closest('section.panel.fold.folded');
    if (p && !e.target.matches('section.panel > h3')) setFold(p, false);
  }, true);

  // 다른 화면에서 "설정의 ○○ 칸으로" 보낼 때 (요소나 id)
  function open(el) {
    const p = typeof el === 'string' ? $(el) : el;
    const panel = p && p.closest('section.panel');
    if (panel && panel.classList.contains('folded')) setFold(panel, false);
  }
  // 다시 불러오기 직후 안내(#reload-msg)가 보이게
  // (library.js가 먼저 주소의 #reloaded를 지우고 안내 글을 넣어 둠)
  { const m = $('reload-msg'); if (m && /^다시 불러왔어요/.test(m.textContent)) open(m); }

  // ───────── Gemini 사용량 ─────────
  const USE_KEY = (window.AILGemini && AILGemini.USE_KEY) || 'geminiUsage';
  function today() { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; }
  // 0.4.14: 모델마다 막대 게이지 (오늘 = 태평양 날짜, 한도가 다시 채워지는 때까지 남은 시간, 자동 정리 멈춤 상태)
  const G = () => window.AILGemini;
  const hm = t => { const d = new Date(t); return `${d.getHours() < 12 ? '오전' : '오후'} ${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')}`; };
  const left = ms => { const m = Math.max(0, Math.round(ms / 60000)); return m >= 60 ? `${Math.floor(m / 60)}시간 ${m % 60}분` : `${m}분`; };
  async function renderUsage() {
    const box = $('gm-usage');
    if (!box || !G()) return;
    const r = await chrome.storage.local.get([USE_KEY, 'settings', 'cardQueue', 'gemini', 'autoCardPaused']).catch(() => ({}));
    const st = (r && r.settings) || {};
    const main = (((r && r.gemini) || {}).model || '').trim() || G().DEFAULT_MODEL;
    const day = G().quotaDay();
    const raw = r && r[USE_KEY];
    const u = raw && raw.day === day ? raw : { total: 0, by: {}, models: {}, over: 0, limits: (raw && raw.limits) || {} };
    const ac = $('gm-autocard');
    if (ac) ac.checked = st.autoCard !== false;
    const stopPct = Number.isFinite(+st.autoCardStopPct) && st.autoCardStopPct !== '' ? +st.autoCardStopPct : 80;
    if ($('gm-stop') && document.activeElement !== $('gm-stop')) $('gm-stop').value = String(stopPct);
    if ($('gm-limit') && document.activeElement !== $('gm-limit')) $('gm-limit').value = +st.geminiLimit > 0 ? String(st.geminiLimit) : '';
    const waiting = ((r && r.cardQueue) || []).length;
    const rows = [];

    // 막대: 기본 모델은 늘, 그 밖에 오늘 쓴 모델
    const models = [main, ...Object.keys(u.models || {}).filter(m => m !== main)];
    rows.push('<ul class="gm-gauges">' + models.map(m => {
      const used = (u.models || {})[m] || 0;
      const lim = G().limitFor(u, st, m, main);
      const pct = lim ? Math.min(100, Math.round(used / lim * 100)) : 0;
      const lvl = !lim ? 'unk' : pct >= 100 ? 'full' : stopPct && pct >= stopPct ? 'high' : pct >= 60 ? 'mid' : 'ok';
      const src = !lim ? '' : (m === main && +st.geminiLimit > 0 ? '내가 넣은 한도' : '한도 초과 오류에서 알아낸 한도');
      return `<li class="gm-gauge ${lvl}">
        <div class="gm-g-top"><span class="gm-g-name">${esc(m)}${m === main ? ' <small>(기본)</small>' : ''}</span>
          <b>${used}${lim ? ` / ${lim}번 (${pct}%)` : '번 · 한도 모름'}</b></div>
        <div class="gm-bar" role="progressbar" aria-label="${esc(m)} 오늘 사용량" aria-valuemin="0" aria-valuemax="${lim || 0}" aria-valuenow="${used}">
          <i style="width:${lim ? pct : 0}%"></i>${lim && stopPct && stopPct < 100 ? `<s style="left:${stopPct}%" title="여기서 자동 정리 멈춤"></s>` : ''}</div>
        ${src ? `<p class="sub">${src}</p>` : ''}
      </li>`;
    }).join('') + '</ul>');

    const reset = G().nextReset();
    const isToday = new Date(reset).toDateString() === new Date().toDateString();
    rows.push(`<p class="sub">⏰ 한도는 <b>${isToday ? '오늘' : '내일'} ${hm(reset)}</b>에 다시 채워져요 (${left(reset - Date.now())} 뒤, 미국 태평양 시간 자정).</p>`);
    const p = r && r.autoCardPaused;
    if (p && p.day === day && st.autoCard !== false) rows.push(`<p class="gm-paused">⏸ 자동 정리 멈춤: ${esc(p.why)} · ${hm(p.until)}쯤 다시 시작해요</p>`);

    if (u.total) {
      const by = Object.entries(u.by || {}).sort((a, b) => b[1] - a[1]).map(([k, n]) => `<li><span>${esc(k)}</span><b>${n}번</b></li>`).join('');
      rows.push(`<p>오늘 모두 <b>${u.total}번</b> 불렀어요${u.over ? ` (그중 <b class="warn">${u.over}번</b>은 한도 초과로 거절됨)` : ''}.</p>`);
      rows.push(`<ul class="gm-use-list">${by}</ul>`);
      if (u.lastOver) {
        const why = G().quotaWhy ? G().quotaWhy(u.lastOver.msg) : '';
        rows.push(`<p class="sub">마지막 한도 초과: ${hm(u.lastOver.at)} · ${esc(u.lastOver.what)} · ${esc(why)}</p>`);
      }
    } else rows.push('<p>오늘은 아직 Gemini를 안 불렀어요.</p>');
    if (waiting && st.autoCard !== false) rows.push(`<p class="sub">자동 정리를 기다리는 기록 ${waiting}개 (5초에 하나씩)</p>`);
    rows.push('<p class="sub">한도는 모델마다 따로예요. 세는 건 이 브라우저에서 부른 것만이라, 다른 곳에서 같은 키를 쓰면 실제로는 더 많이 썼을 수 있어요.</p>');
    box.innerHTML = rows.join('');
  }
  renderUsage();
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'local' && (ch[USE_KEY] || ch.settings || ch.cardQueue || ch.gemini || ch.autoCardPaused)) renderUsage();
  });
  setInterval(() => { if (!document.hidden && !$('view-settings').hidden) renderUsage(); }, 60000); // 남은 시간 다시 그리기
  // 하루 한도·멈춤 기준 저장
  document.addEventListener('change', async e => {
    const el = e.target.closest('#gm-limit, #gm-stop');
    if (!el) return;
    const r = await chrome.storage.local.get('settings').catch(() => ({}));
    const lim = Math.round(+$('gm-limit').value);
    await chrome.storage.local.set({ settings: { ...((r && r.settings) || {}),
      geminiLimit: lim > 0 ? lim : 0, autoCardStopPct: +$('gm-stop').value } });
  });
  // Gemini 칸의 자동 정리 체크 = 기록 유형 칸의 체크(#set-autocard)와 같은 설정
  document.addEventListener('change', async e => {
    if (!e.target.closest('#gm-autocard')) return;
    const on = e.target.checked;
    const other = $('set-autocard');
    if (other) { other.checked = on; other.dispatchEvent(new Event('change', { bubbles: true })); }
    else {
      const r = await chrome.storage.local.get('settings').catch(() => ({}));
      await chrome.storage.local.set({ settings: { ...((r && r.settings) || {}), autoCard: on } });
    }
  });

  // ───────── 자동 정리 시간대·하루 최대 (0.4.10, background.js cardWindow와 같은 기본값) ─────────
  const hourOpts = (sel, last) => {
    if (!sel || sel.options.length) return;
    for (let h = 0; h <= (last ? 24 : 23); h++) sel.add(new Option(h === 24 ? '24시 (자정)' : `${h}시`, String(h)));
  };
  hourOpts($('gm-from'), false);
  hourOpts($('gm-to'), true);
  async function renderWhen() {
    const r = await chrome.storage.local.get(['settings', 'autoCardDay']).catch(() => ({}));
    const st = (r && r.settings) || {};
    const from = Number.isInteger(st.autoCardFrom) ? st.autoCardFrom : 9;
    const to = Number.isInteger(st.autoCardTo) ? st.autoCardTo : 18;
    const max = Number.isInteger(st.autoCardMax) ? st.autoCardMax : 10;
    if ($('gm-from')) $('gm-from').value = String(from);
    if ($('gm-to')) $('gm-to').value = String(to);
    if ($('gm-max')) $('gm-max').value = String(max);
    const on = st.autoCard !== false;
    ['gm-from', 'gm-to', 'gm-max'].forEach(id => { if ($(id)) $(id).disabled = !on; });
    const d = (r && r.autoCardDay) || {};
    const n = d.day === today() ? d.n : 0;
    const msg = $('gm-when-msg');
    if (msg) {
      msg.textContent = !on ? '자동 정리가 꺼져 있어요.'
        : `${from === to || (from === 0 && to === 24) ? '하루 종일' : `${from}시~${to}시`}에만, 하루 ${max ? `${max}개까지` : '제한 없이'} 정리해요. 오늘 ${n}개 했어요.` +
          ' 시간 밖에 저장된 기록은 기다렸다가 다음 시간에 정리해요.';
    }
  }
  renderWhen();
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'local' && (ch.settings || ch.autoCardDay)) renderWhen();
  });
  document.addEventListener('change', async e => {
    const s = e.target.closest('#gm-from, #gm-to, #gm-max');
    if (!s) return;
    // 끝 24시는 그대로 저장 (background inHours: 9~24 = 9시부터 자정 전까지, 0~24 = 하루 종일)
    const r = await chrome.storage.local.get('settings').catch(() => ({}));
    await chrome.storage.local.set({ settings: { ...((r && r.settings) || {}),
      autoCardFrom: +$('gm-from').value, autoCardTo: +$('gm-to').value, autoCardMax: +$('gm-max').value } });
  });

  window.AILSettings = { open, renderUsage };
})();
