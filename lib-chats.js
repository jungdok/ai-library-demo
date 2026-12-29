// lib-chats.js — AI 비서 대화 저장 (0.4.18, `window.AILChatsUI`, lib-quick.js 다음 로드, 스타일 styles/chats.css)
// - 저장: library.js renderChat 끝에서 CHUI('changed') → 0.4초 모았다가 AILDB.saveChat (기다리는 답·오류 말풍선 빼고)
//   대화 = { id: 'c<시각>', title(첫 질문), msgs, createdAt, updatedAt, pinned } → db.js meta store 'chat-<id>', 백업 파일 chats
// - 위 막대 #ch-bar: ＋ 새 대화 / 지금 대화 제목 / 📋 복사 / 🗂 지난 대화(#ch-panel: 찾기·고정·지우기+되돌리기·저장 켜기/끄기)
// - 빈 화면에는 최근 대화 3개(#ch-recent), 누르면 이어서 물어보기 (Gemini에는 지금처럼 마지막 6개 말풍선만 감)
// - 제외 키워드(settings.privacyWords)가 내 질문에 있으면 그 대화는 저장 안 하고, 이미 저장된 건 지움
// - 설정 settings.chatSave (기본 켜짐). 끄면 새로 저장 안 함 (저장된 건 그대로)
(function () {
  'use strict';
  const L = window.AILLib;
  if (!L || !L.chat || !window.AILDB || !AILDB.saveChat) return;
  const { $, esc } = L;
  const chat = L.chat;
  const KEEP = ['role', 'text', 'ids', 'refs', 'followups', 'hint', 'via', 'action', 'google', 'error', 'at'];
  const RECENT = 3;

  let list = [];       // 저장된 대화 (최근 것부터)
  let saveOn = true;   // settings.chatSave
  let words = [];      // settings.privacyWords
  let blocked = null;  // 지금 대화에 걸린 제외 키워드
  let saveT = 0;
  let panelQ = '';

  const newId = () => 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const meText = msgs => (msgs.find(m => m.role === 'me') || {}).text || '';
  const titleOf = msgs => String(meText(msgs)).replace(/\s+/g, ' ').trim().slice(0, 60) || '새 대화';
  const clone = o => JSON.parse(JSON.stringify(o));
  const cur = () => list.find(c => c.id === chat.threadId) || null;

  function clean(log) {
    return log.filter(m => !m.pending && (m.role === 'me' || m.role === 'ai')).map(m => {
      const o = {};
      for (const k of KEEP) if (m[k] !== undefined && m[k] !== null && m[k] !== false) o[k] = m[k];
      return o;
    });
  }

  function privacyHit(log) {
    if (!words.length || !window.AILPrivacy) return null;
    for (const m of log) if (m.role === 'me') { const w = AILPrivacy.hit(m.text, words); if (w) return w; }
    return null;
  }

  // ───────── 저장 ─────────
  function changed() {
    const now = Date.now();
    for (const m of chat.log) if (!m.pending && !m.at) m.at = now;
    renderBar();
    renderRecent();
    clearTimeout(saveT);
    if (chat.busy) return; // 답이 오면 renderChat이 다시 부름
    saveT = setTimeout(saveNow, 400);
  }

  async function saveNow() {
    if (chat.busy) return;
    const msgs = clean(chat.log);
    const id = chat.threadId;
    // 마지막 질문을 고치느라 다 지웠으면: 저장해 둔 것도 지움 (빈 대화는 남기지 않음)
    if (!msgs.some(m => m.role === 'me')) {
      if (id && list.some(c => c.id === id)) { await AILDB.dropChat(id).catch(() => {}); list = list.filter(c => c.id !== id); renderAll(); }
      return;
    }
    blocked = privacyHit(msgs);
    if (blocked) {
      if (id && list.some(c => c.id === id)) { await AILDB.dropChat(id).catch(() => {}); list = list.filter(c => c.id !== id); }
      renderAll();
      return;
    }
    if (!saveOn) { renderBar(); return; }
    const old = id && list.find(c => c.id === id);
    if (old && JSON.stringify(old.msgs) === JSON.stringify(msgs)) return; // 바뀐 게 없음
    const c = old
      ? { ...old, msgs, title: old.titleBy === 'user' ? old.title : titleOf(msgs), updatedAt: Date.now() }
      : { id: id || newId(), title: titleOf(msgs), msgs, createdAt: (msgs[0] && msgs[0].at) || Date.now(), updatedAt: Date.now(), pinned: false };
    chat.threadId = c.id;
    try {
      await AILDB.saveChat(c);
      list = [c, ...list.filter(x => x.id !== c.id)];
    } catch (e) {
      L.toast('대화를 저장하지 못했어요: ' + (e && e.message || e));
    }
    renderAll();
  }

  // ───────── 열기·새 대화·지우기 ─────────
  function busyNote() {
    if (!chat.busy) return false;
    L.toast('답을 기다리는 중이에요. 멈추거나(■) 답이 온 뒤에 바꿔 주세요.');
    return true;
  }

  async function flush() {
    if (saveT) { clearTimeout(saveT); saveT = 0; await saveNow(); }
  }

  async function newChat(focus = true) {
    if (busyNote()) return;
    await flush();
    chat.log.length = 0;
    chat.threadId = null;
    chat.sugg = null;
    blocked = null;
    closePanel();
    L.renderChat();
    if (focus) setTimeout(() => $('ch-in').focus(), 30);
  }

  async function openChat(id) {
    if (busyNote()) return;
    const c = list.find(x => x.id === id);
    if (!c) return;
    await flush();
    chat.log.length = 0;
    chat.log.push(...clone(c.msgs));
    chat.threadId = c.id;
    chat.sugg = null;
    blocked = null;
    closePanel();
    if (L.state.view !== 'chat') L.showView('chat'); else L.renderChat();
    setTimeout(() => $('ch-in').focus(), 30);
  }

  async function removeChat(id) {
    const c = list.find(x => x.id === id);
    if (!c) return;
    const wasOpen = chat.threadId === id;
    if (wasOpen && busyNote()) return;
    await AILDB.dropChat(id);
    list = list.filter(x => x.id !== id);
    if (wasOpen) { chat.log.length = 0; chat.threadId = null; chat.sugg = null; L.renderChat(); }
    renderAll();
    L.toast(`"${c.title.slice(0, 24)}" 대화를 지웠어요.`, async () => {
      await AILDB.saveChat(c);
      list = [c, ...list.filter(x => x.id !== c.id)].sort(byTime);
      if (wasOpen && !chat.log.length && !chat.busy) openChat(c.id);
      else renderAll();
    });
  }

  async function togglePin(id) {
    const c = list.find(x => x.id === id);
    if (!c) return;
    c.pinned = !c.pinned;
    await AILDB.saveChat(c);
    renderAll();
  }

  const byTime = (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0);

  // ───────── 마크다운으로 복사 ─────────
  function toMarkdown(c) {
    const recs = L.state.all;
    const d = new Date(c.createdAt);
    const out = [`# ${c.title}`, '', `AI 비서 대화 · ${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, ''];
    for (const m of c.msgs) {
      if (m.role === 'me') { out.push(`**나:** ${m.text}`, ''); continue; }
      out.push(`**비서:** ${String(m.text || '').trim()}`, '');
      const ids = (m.ids || []).map(id => recs.find(s => s.id === id)).filter(Boolean);
      if (ids.length) {
        out.push(...ids.map((s, k) => `${m.refs ? `[${k + 1}] ` : '- '}${s.title}${s.callNo ? ` (${s.callNo})` : ''}`), '');
      }
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  }

  async function copyChat() {
    await flush();
    const c = cur() || (chat.log.length ? { title: titleOf(chat.log), createdAt: Date.now(), msgs: clean(chat.log) } : null);
    if (!c) return;
    try { await navigator.clipboard.writeText(toMarkdown(c)); L.toast('대화를 마크다운으로 복사했어요. 노트에 붙여 넣어 보세요.'); }
    catch (e) { L.toast('복사하지 못했어요: ' + (e && e.message || e)); }
  }

  // ───────── 화면 ─────────
  const md = t => { const d = new Date(t); return (d.getMonth() + 1) + '월 ' + d.getDate() + '일'; };
  function whenText(t) {
    const day = L.startOfDay(Date.now());
    if (t >= day) { const d = new Date(t); return '오늘 ' + d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0'); }
    if (t >= day - L.DAY) return '어제';
    return md(t);
  }
  function groupOf(c) {
    if (c.pinned) return '📌 고정';
    const day = L.startOfDay(Date.now());
    const t = c.updatedAt || 0;
    if (t >= day) return '오늘';
    if (t >= day - L.DAY) return '어제';
    if (t >= day - 7 * L.DAY) return '지난 7일';
    if (t >= day - 30 * L.DAY) return '지난 30일';
    return '그전';
  }
  const asks = c => c.msgs.filter(m => m.role === 'me').length;

  function renderBar() {
    const bar = $('ch-bar');
    if (!bar) return;
    const has = chat.log.some(m => m.role === 'me');
    const c = cur();
    $('ch-title').textContent = has ? (c ? c.title : titleOf(chat.log)) : '';
    let note = '';
    if (has && blocked) note = `🔒 제외 키워드("${blocked}")가 있어 이 대화는 저장하지 않아요`;
    else if (has && !saveOn) note = '대화 저장이 꺼져 있어요';
    $('ch-savenote').textContent = note;
    $('ch-savenote').hidden = !note;
    $('ch-copy').hidden = !has;
    $('ch-new').disabled = !has;
    $('ch-hist-n').textContent = list.length || '';
  }

  function renderRecent() {
    const box = $('ch-recent');
    if (!box) return;
    const show = !chat.log.length && list.length;
    box.hidden = !show;
    if (!show) { box.innerHTML = ''; return; }
    const items = list.slice().sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || byTime(a, b)).slice(0, RECENT);
    box.innerHTML = `<p class="chr-h">이어서 물어보기</p>` + items.map(c => `
      <button type="button" class="chr-item" data-chat-open="${esc(c.id)}">
        <span class="chr-t">${c.pinned ? '📌 ' : ''}${esc(c.title)}</span>
        <span class="chr-m">${esc(whenText(c.updatedAt))} · 질문 ${asks(c)}개</span></button>`).join('') +
      (list.length > RECENT ? `<button type="button" class="chr-more" data-chat-hist>지난 대화 ${list.length}개 모두 보기</button>` : '');
  }

  function match(c, q) {
    if (!q) return true;
    const k = q.toLowerCase().replace(/\s+/g, '');
    const hay = (c.title + ' ' + c.msgs.map(m => m.text || '').join(' ')).toLowerCase().replace(/\s+/g, '');
    return hay.includes(k);
  }

  function renderPanel() {
    const ul = $('chp-list');
    if (!ul || $('ch-panel').hidden) return;
    const items = list.filter(c => match(c, panelQ))
      .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || byTime(a, b));
    let lastG = '';
    ul.innerHTML = items.map(c => {
      const g = groupOf(c);
      const head = g !== lastG ? `<li class="chp-g">${esc(g)}</li>` : '';
      lastG = g;
      const lastAi = [...c.msgs].reverse().find(m => m.role === 'ai' && m.text);
      const line = lastAi ? L.plain(lastAi.text).replace(/\s+/g, ' ').slice(0, 70) : '';
      return head + `<li class="chp-item${c.id === chat.threadId ? ' on' : ''}" data-id="${esc(c.id)}">
        <button type="button" class="chp-open" data-chat-open="${esc(c.id)}">
          <span class="chp-t">${esc(c.title)}</span>
          <span class="chp-l">${esc(line)}</span>
          <span class="chp-m">${esc(whenText(c.updatedAt))} · 질문 ${asks(c)}개</span></button>
        <div class="chp-acts">
          <button type="button" data-chat-pin="${esc(c.id)}" title="${c.pinned ? '고정 풀기' : '위에 고정'}" aria-label="${c.pinned ? '고정 풀기' : '위에 고정'}">${c.pinned ? '📌' : '📍'}</button>
          <button type="button" data-chat-del="${esc(c.id)}" title="지우기" aria-label="지우기">🗑</button>
        </div></li>`;
    }).join('');
    $('chp-none').hidden = !!items.length;
    $('chp-none').textContent = list.length ? `"${panelQ}" 들어간 대화를 못 찾았어요.` : '아직 저장된 대화가 없어요. 비서에게 물어보면 여기에 쌓여요.';
    $('set-chat-save').checked = saveOn;
  }

  function renderAll() { renderBar(); renderRecent(); renderPanel(); }

  function openPanel() {
    $('ch-panel').hidden = false;
    $('ch-hist').setAttribute('aria-expanded', 'true');
    renderPanel();
    setTimeout(() => $('chp-q').focus(), 30);
    reload(); // 다른 탭에서 저장한 것까지
  }
  function closePanel() {
    if (!$('ch-panel')) return;
    $('ch-panel').hidden = true;
    $('ch-hist').setAttribute('aria-expanded', 'false');
  }

  async function reload() {
    try { list = await AILDB.listChats(); } catch (e) { list = []; }
    renderAll();
  }

  // ───────── 이벤트 ─────────
  const view = $('view-chat');
  if (view) {
    view.addEventListener('click', e => {
      const o = e.target.closest('[data-chat-open]');
      if (o) { e.stopPropagation(); openChat(o.dataset.chatOpen); return; }
      const p = e.target.closest('[data-chat-pin]');
      if (p) { togglePin(p.dataset.chatPin); return; }
      const d = e.target.closest('[data-chat-del]');
      if (d) { removeChat(d.dataset.chatDel); return; }
      if (e.target.closest('[data-chat-hist]')) { openPanel(); return; }
    });
    $('ch-new').addEventListener('click', () => newChat());
    $('ch-copy').addEventListener('click', copyChat);
    $('ch-hist').addEventListener('click', () => ($('ch-panel').hidden ? openPanel() : closePanel()));
    $('chp-close').addEventListener('click', closePanel);
    $('chp-q').addEventListener('input', e => { panelQ = e.target.value.trim(); renderPanel(); });
    $('ch-panel').addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePanel(); $('ch-hist').focus(); }
    });
    $('set-chat-save').addEventListener('change', async e => {
      saveOn = e.target.checked;
      const r = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...((r && r.settings) || {}), chatSave: saveOn } });
      L.toast(saveOn ? '이제 대화를 저장해요.' : '이제 새 대화는 저장하지 않아요. 저장된 대화는 그대로 있어요.');
      if (saveOn) changed(); else renderAll();
    });
  }

  // 설정 바뀌면 (제외 키워드·저장 켜기) 다시 읽기
  function readSettings(st) {
    st = st || {};
    saveOn = st.chatSave !== false;
    words = Array.isArray(st.privacyWords) ? st.privacyWords : [];
  }
  chrome.storage.onChanged && chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'local' && ch.settings) { readSettings(ch.settings.newValue); renderAll(); }
  });
  // 페이지를 닫기 직전에 남은 저장
  addEventListener('pagehide', () => { if (saveT) saveNow(); });

  chrome.storage.local.get('settings').then(r => { readSettings(r && r.settings); return reload(); }).catch(() => reload());

  window.AILChatsUI = { changed, reload, newChat, openChat, removeChat, toMarkdown, list: () => list };
})();
