/* 기록도서관: 도서관 페이지 */
(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const state = {
    all: [],
    shelf: 'all',
    period: 'all',
    sort: 'new',
    q: '',
    openId: null,
    study: null, // { ids, pos, revealed, done }
    view: 'library', // 'library' | 'settings' | 'trash'
    trash: [],
    topics: AILTopics.DEFAULT_TOPICS.slice(), // 주제 서가 목록 (settings.topics)
    notes: [], // 정리 노트 (0.3.7)
    reports: [], // 주간 리포트 (0.3.13)
    sel: null, // 과제용 내보내기로 고른 기록 id (Set), 고르는 중이 아니면 null
    weeklyGemini: true,
  };
  const DAY = 86400000;
  // 새 기능 파일(lib-kinds.js)의 화면 함수 부르기. 그 파일은 library.js 다음에 로드돼서 window.AILKindsUI에 함수를 둠
  window.AILLib = window.AILLib || {};
  const KUI = (name, ...a) => { const u = window.AILKindsUI; if (u && typeof u[name] === 'function') return u[name](...a); };
  // AI 비서 힌트 모드 (0.4.6, lib-hint.js)
  const HUI = (name, ...a) => { const u = window.AILHint; if (u && typeof u[name] === 'function') return u[name](...a); };
  // 신선도 "다시 확인" (0.4.15, lib-fresh.js)
  const FUI = (name, ...a) => { const u = window.AILFreshUI; if (u && typeof u[name] === 'function') return u[name](...a); };
  // AI 비서 대화 저장 (0.4.18, lib-chats.js)
  const CHUI = (name, ...a) => { const u = window.AILChatsUI; if (u && typeof u[name] === 'function') return u[name](...a); };
  const LONG_TURNS = 3; // '질문 많은 대화' 서가: 질문이 이만큼 이상인 대화

  // ───────── 유틸 ─────────
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const plain = md => String(md || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^\s*(#{1,6}|[-*]|\d+\.|>|\|)\s*/gm, '')
    .replace(/[*`|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  function fmtDate(ts) {
    const d = new Date(ts);
    const now = new Date();
    const md = `${d.getMonth() + 1}월 ${d.getDate()}일`;
    return d.getFullYear() === now.getFullYear() ? md : `${d.getFullYear()}년 ${md}`;
  }

  function ago(ts) {
    const days = Math.floor((startOfDay(Date.now()) - startOfDay(ts)) / DAY);
    if (days <= 0) return '오늘 저장';
    if (days === 1) return '어제 저장';
    if (days < 30) return `${days}일 전 저장`;
    if (days < 365) return `${Math.floor(days / 30)}달 전 저장`;
    return `${Math.floor(days / 365)}년 전 저장`;
  }

  function startOfDay(ts) {
    const d = new Date(ts);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  function startOfWeek(ts) {
    const d = new Date(startOfDay(ts));
    const dow = (d.getDay() + 6) % 7; // 월요일 시작
    return d.getTime() - dow * DAY;
  }

  function startOfMonth(ts) {
    const d = new Date(ts);
    return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  }

  function hostOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return ''; }
  }

  function terms() {
    return state.q.toLowerCase().split(/\s+/).filter(Boolean);
  }

  function highlight(text, ts) {
    let h = esc(text);
    for (const t of ts) {
      if (t.startsWith('#') || t.length < 1) continue;
      const re = new RegExp(esc(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
      h = h.replace(re, m => `<mark>${m}</mark>`);
    }
    return h;
  }

  // ───────── 마크다운 → HTML (안전하게 escape 후 변환) ─────────
  function inline(s) {
    return s
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\s][^*]*?)\*(?!\*)/g, '$1<em>$2</em>');
  }

  function tableHtml(rows) {
    const cells = r => r.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => inline(c.trim().replace(/\\\|/g, '|')));
    const body = rows.filter(r => !/^\|\s*:?-{3,}/.test(r.trim()));
    if (!body.length) return '';
    const [head, ...rest] = body;
    return '<div class="tablewrap"><table><thead><tr>' + cells(head).map(c => `<th>${c}</th>`).join('') +
      '</tr></thead><tbody>' + rest.map(r => '<tr>' + cells(r).map(c => `<td>${c}</td>`).join('') + '</tr>').join('') +
      '</tbody></table></div>';
  }

  function renderMd(md) {
    const lines = esc(md || '').split('\n');
    let html = '';
    let para = [];
    const lists = [];
    const flush = () => {
      if (para.length) { html += '<p>' + para.map(inline).join('<br>') + '</p>'; para = []; }
    };
    const closeLists = (toIndent = -1) => {
      while (lists.length && lists[lists.length - 1].indent > toIndent) html += `</li></${lists.pop().type}>`;
    };
    let i = 0;
    while (i < lines.length) {
      const l = lines[i];
      if (/^```/.test(l)) {
        flush(); closeLists();
        const code = [];
        i++;
        while (i < lines.length && !/^```/.test(lines[i])) code.push(lines[i++]);
        i++;
        html += '<pre><code>' + code.join('\n') + '</code></pre>';
        continue;
      }
      const h = l.match(/^(#{1,6})\s+(.*)$/);
      if (h) {
        flush(); closeLists();
        const tag = h[1].length <= 3 ? 'h4' : 'h5';
        html += `<${tag}>${inline(h[2])}</${tag}>`;
        i++;
        continue;
      }
      const li = l.match(/^(\s*)([-*]|\d+\.)\s+(.*)$/);
      if (li) {
        flush();
        const indent = li[1].length;
        const type = /\d/.test(li[2]) ? 'ol' : 'ul';
        const top = lists[lists.length - 1];
        if (!top || indent > top.indent) {
          html += `<${type}><li>`;
          lists.push({ type, indent });
        } else {
          closeLists(indent);
          const t2 = lists[lists.length - 1];
          if (t2 && t2.indent === indent) html += '</li><li>';
          else { html += `<${type}><li>`; lists.push({ type, indent }); }
        }
        html += inline(li[3]);
        i++;
        continue;
      }
      if (/^\|.*\|\s*$/.test(l.trim())) {
        flush(); closeLists();
        const rows = [];
        while (i < lines.length && /^\|.*\|\s*$/.test(lines[i].trim())) rows.push(lines[i++]);
        html += tableHtml(rows);
        continue;
      }
      if (/^&gt;\s?/.test(l)) {
        flush(); closeLists();
        const q = [];
        while (i < lines.length && /^&gt;\s?/.test(lines[i])) q.push(lines[i++].replace(/^&gt;\s?/, ''));
        html += '<blockquote>' + q.map(inline).join('<br>') + '</blockquote>';
        continue;
      }
      if (/^-{3,}$/.test(l.trim())) { flush(); closeLists(); html += '<hr>'; i++; continue; }
      if (!l.trim()) { flush(); closeLists(); i++; continue; }
      if (lists.length) { html += '<br>' + inline(l.trim()); i++; continue; }
      para.push(l.trim());
      i++;
    }
    flush();
    closeLists();
    return html;
  }

  // ───────── 데이터 ─────────
  function index(s) {
    s._hay = [s.title, ...(s.turns || []).map(t => t.q + ' ' + t.a), (s.tags || []).join(' '), s.memo || '',
      s.summary || '', (s.keyPoints || []).join(' '), s.purpose || '', (s.buy && s.buy.what) || '', (s.outcome && [s.outcome.pick, s.outcome.purpose, s.outcome.note].join(' ')) || '',
      (s.followUp && s.followUp.purpose) || ''].join(' ').toLowerCase();
    s._tags = (s.tags || []).map(t => t.toLowerCase());
    s._guess = AILTopics.guess(s, state.topics); // 낱말로 추측한 주제 (저장 안 함)
    s._kind = AILKinds.kindOf(s); // 기록 유형 (0.4.0, kinds.js) { kind, by, why, sure }
    s._shelf = AILKinds.shelfOfKind(s._kind.kind); // 유형 서가: mem | buy | once | fun | junk
    wordIdx = null; // 비슷한 기록 찾기용 낱말 색인은 필요할 때 다시 만듦
  }

  // ───────── 비슷한 기록 (0.3.6) ─────────
  let wordIdx = null;
  const getWordIdx = () => wordIdx || (wordIdx = AILSimilar.buildWordIndex(state.all));

  function renderSimilar(s) {
    const r = AILSimilar.find(s, state.all, { n: 5, model: AILGemini.EMBED_MODEL, wordIndex: getWordIdx() });
    $('d-similar').hidden = !r.items.length;
    $('d-sim-list').innerHTML = r.items.map(({ rec }) => {
      const tp = topicOf(rec).name;
      return `<li><button type="button" data-open="${esc(rec.id)}">
        <span class="callno">${esc(rec.callNo || '')}</span>
        <span class="t">${esc(rec.title)}</span>
        <span class="m">${fmtDate(rec.createdAt)}${tp ? ' · ' + esc(tp) : ''}</span>
      </button></li>`;
    }).join('');
    $('d-sim-how').textContent = r.by === 'emb' ? '뜻이 비슷한 기록이에요 (Gemini).'
      : '낱말이 겹치는 기록이에요.' + (gm.apiKey ? ' 설정 → 비슷한 기록 찾기에서 준비하면 뜻으로 찾아요.' : '');
  }

  const topicOf = s => AILTopics.topicOf(s, state.topics);
  // 내가 직접 고른 주제(미분류 포함)라서 Gemini가 바꾸면 안 되는 기록
  const userFixed = s => s.topicBy === 'user' && (!s.topic || state.topics.includes(s.topic));

  async function load() {
    const [list, trash, notes, reports] = await Promise.all([AILDB.getAll(), AILDB.listTrash(), AILDB.listNotes(), AILDB.listReports()]);
    for (const s of list) index(s);
    state.all = list;
    state.trash = trash;
    state.notes = notes;
    state.reports = reports;
    if (state.sel) for (const id of [...state.sel]) if (!list.some(s => s.id === id)) state.sel.delete(id);
    render();
    renderTrash();
    renderNotes();
    renderReports();
    renderSel();
    renderHero();
    setTimeout(() => autoWeekly().catch(() => {}), 2000); // Gemini 키를 읽어 올 시간
  }

  // ───────── 화면 바꾸기 (도서관 / 설정 / 휴지통 / 정리 노트) ─────────
  const VIEWS = ['library', 'chat', 'settings', 'trash', 'notes', 'reports', 'decide', 'bundles'];
  const CUI = (name, ...a) => { const u = window.AILContextUI; if (u && typeof u[name] === 'function') return u[name](...a); }; // 맥락·주제 묶음 (lib-context.js, 0.4.5)
  const DUI = (name, ...a) => { const u = window.AILDecideUI; if (u && typeof u[name] === 'function') return u[name](...a); };
  function showView(v) {
    state.view = v;
    document.body.dataset.view = v; // 좁은 화면에서 도서관 밖이면 위쪽 서가 숨김 (styles/responsive.css)
    for (const name of VIEWS) $('view-' + name).hidden = v !== name;
    document.querySelectorAll('.railnav [data-view]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === v)));
    document.querySelectorAll('.shelf:not(.railnav) [data-shelf]').forEach(b =>
      b.setAttribute('aria-pressed', String(v === 'library' && b.dataset.shelf === state.shelf)));
    if (v === 'trash') renderTrash();
    if (v === 'notes') renderNotes();
    if (v === 'reports') renderReports();
    if (v === 'settings') SUI('renderPanel');
    if (v === 'bundles') CUI('render');
    if (v === 'decide') DUI('render'); // 내 결정 기록 (lib-decide.js, 0.4.3) // 복습 패널 (lib-study.js, 0.4.2)
    if (v === 'chat') { renderChat(); setTimeout(() => $('ch-in').focus(), 50); }
    window.scrollTo(0, 0);
  }

  // ───────── 주제별 정리 노트 (0.3.7) ─────────
  const NOTE_MAX = 30; // 노트 하나에 넣는 최근 기록 수
  let noteOpen = null; // 보고 있는 노트 id
  let noteBusy = null; // 만드는 중인 노트 id

  const noteId = (kind, key) => `note-${kind}-${key}`;
  const noteLabel = (kind, key) => kind === 'tag' ? '#' + key : kind === 'bundle' ? '🧩 ' + key : key;

  function noteSources(kind, key) {
    // 0.4.5: kind 'bundle'이면 주제 묶음(context.js)
    if (kind === 'bundle') return state.all.filter(s => AILContext.keyOf(AILContext.bundleOf(s)) === AILContext.keyOf(key)).sort((a, b) => b.createdAt - a.createdAt);
    return state.all.filter(s => kind === 'tag'
      ? (s.tags || []).some(t => t.toLowerCase() === key.toLowerCase())
      : topicOf(s).name === key)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  function renderNoteOptions() {
    const sel = $('nt-src');
    const keep = sel.value;
    const tops = state.topics.map(t => [t, noteSources('topic', t).length]).filter(([, n]) => n >= 2);
    const tagN = new Map();
    for (const s of state.all) for (const t of s.tags || []) tagN.set(t, (tagN.get(t) || 0) + 1);
    const tags = [...tagN].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]);
    sel.innerHTML = (tops.length ? `<optgroup label="주제">${tops.map(([t, n]) =>
      `<option value="topic:${esc(t)}">${esc(t)} (${n}개)</option>`).join('')}</optgroup>` : '') +
      (tags.length ? `<optgroup label="태그">${tags.map(([t, n]) =>
        `<option value="tag:${esc(t)}">#${esc(t)} (${n}개)</option>`).join('')}</optgroup>` : '') +
      ((bun => bun.length ? `<optgroup label="주제 묶음">${bun.map(g =>
        `<option value="bundle:${esc(g.name)}">🧩 ${esc(g.name)} (${g.recs.length}개)</option>`).join('')}</optgroup>` : '')(AILContext.savedGroups(state.all)));
    if (keep && [...sel.options].some(o => o.value === keep)) sel.value = keep;
    $('nt-make').disabled = !sel.options.length || !!noteBusy;
  }

  function renderNotes() {
    $('notes-n').textContent = state.notes.length || '';
    if (state.view !== 'notes') return;
    renderNoteOptions();
    const notes = [...state.notes].sort((a, b) => b.updatedAt - a.updatedAt);
    $('nt-none').hidden = !!notes.length;
    $('nt-list').innerHTML = notes.map(n => `<li><button type="button" class="card" data-note="${esc(n.id)}">
      <span class="spine"><span class="callno">${esc(noteLabel(n.kind, n.key))}</span><span class="date">${fmtDate(n.updatedAt)}</span></span>
      <span class="body">
        <span class="title">${esc(n.title)}</span>
        <span class="ex">${esc(plain(n.body).slice(0, 160))}</span>
        <span class="chips"><span class="chip">기록 ${(n.sourceIds || []).length}개</span>${
          noteSources(n.kind, n.key).slice(0, NOTE_MAX).some(s => !(n.sourceIds || []).includes(s.id)) ? '<span class="chip due">새 기록 있음</span>' : ''}</span>
      </span><span class="star"></span>
    </button></li>`).join('');
    const showing = noteOpen && state.notes.find(n => n.id === noteOpen);
    $('nt-home').hidden = !!showing;
    $('nt-view').hidden = !showing;
    if (showing) renderNoteView(showing);
  }

  // [1], [2, 5] 같은 번호를 원본 기록 링크로
  function linkRefs(html, ids) {
    return html.replace(/\[(\d+(?:\s*,\s*\d+)*)\]/g, (m, nums) => nums.split(/\s*,\s*/).map(x => {
      const id = ids[(+x) - 1];
      return id && state.all.some(s => s.id === id)
        ? `<button type="button" class="ref" data-open="${esc(id)}" title="원본 기록 열기">${x}</button>` : `<sup>${x}</sup>`;
    }).join(''));
  }

  function renderNoteView(n) {
    $('nt-title').textContent = n.title;
    $('nt-meta').textContent = `${noteLabel(n.kind, n.key)} · 기록 ${(n.sourceIds || []).length}개 · ${fmtTime(n.updatedAt)}에 만듦`;
    $('nt-body').innerHTML = linkRefs(renderMd(n.body), n.sourceIds || []);
    $('nt-src-list').innerHTML = (n.sourceIds || []).map((id, i) => {
      const s = state.all.find(x => x.id === id);
      return s ? `<li><button type="button" data-open="${esc(id)}"><span class="callno">${i + 1}</span>
        <span class="t">${esc(s.title)}</span><span class="m">${fmtDate(s.createdAt)}</span></button></li>`
        : `<li class="gone"><span class="callno">${i + 1}</span> 지운 기록</li>`;
    }).join('');
    $('nt-redo').disabled = !!noteBusy;
    $('nt-redo').textContent = noteBusy === n.id ? '만드는 중…' : '다시 만들기';
  }

  function openNote(id) {
    noteOpen = id;
    renderNotes();
    window.scrollTo(0, 0);
  }

  async function makeNote(kind, key) {
    const msg = $('nt-msg');
    if (!gm.apiKey) {
      msg.textContent = '정리 노트는 Gemini가 만들어요. 설정 → Gemini (AI 기능)에 API 키를 먼저 넣어 주세요.';
      return;
    }
    if (noteBusy) return;
    const recs = noteSources(kind, key).slice(0, NOTE_MAX);
    if (recs.length < 2) { msg.textContent = '기록이 2개 이상 있어야 노트를 만들 수 있어요.'; return; }
    const id = noteId(kind, key);
    noteBusy = id;
    msg.textContent = `"${noteLabel(kind, key)}" 기록 ${recs.length}개로 노트를 만드는 중이에요 (30초쯤 걸려요)…`;
    renderNotes();
    try {
      const out = await AILGemini.makeNote(recs, noteLabel(kind, key), { apiKey: gm.apiKey, model: gm.model || AILGemini.DEFAULT_MODEL });
      const old = state.notes.find(n => n.id === id);
      const now = Date.now();
      const note = { id, kind, key, title: out.title, body: out.body, sourceIds: recs.map(s => s.id),
        model: gm.model || AILGemini.DEFAULT_MODEL, createdAt: old ? old.createdAt : now, updatedAt: now };
      await AILDB.putNote(note);
      state.notes = state.notes.filter(n => n.id !== id).concat(note);
      msg.textContent = '노트를 만들었어요.';
      noteBusy = null;
      openNote(id);
    } catch (e) {
      noteBusy = null;
      msg.textContent = '노트를 만들지 못했어요: ' + String(e && e.message || e);
      renderNotes();
    }
  }

  function noteMarkdown(n) {
    const src = (n.sourceIds || []).map((id, i) => {
      const s = state.all.find(x => x.id === id);
      return s ? `${i + 1}. ${s.title} (${fmtDate(s.createdAt)})${s.url ? ' ' + s.url : ''}` : `${i + 1}. (지운 기록)`;
    });
    return `# ${n.title}\n\n${n.body}\n\n## 원본 기록\n${src.join('\n')}\n`;
  }

  // ───────── 알림 (아래쪽 작은 상자) ─────────
  let toastT = null;
  let toastUndo = null;
  function toast(text, undo) {
    clearTimeout(toastT);
    $('toast-msg').textContent = text;
    toastUndo = undo || null;
    $('toast-undo').hidden = !undo;
    $('toast').hidden = false;
    toastT = setTimeout(() => { $('toast').hidden = true; toastUndo = null; }, undo ? 8000 : 4000);
  }

  // ───────── 휴지통 ─────────
  function renderTrash() {
    const items = [...state.trash].sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
    $('trash-n').textContent = items.length || '';
    $('trash-empty').hidden = !items.length;
    $('trash-none').hidden = !!items.length;
    const now = Date.now();
    $('trash-list').innerHTML = items.map(s => {
      const left = Math.max(0, Math.ceil(((s.deletedAt || now) + AILDB.TRASH_DAYS * DAY - now) / DAY));
      return `<li class="trash-item">
        <span class="spine"><span class="callno">${esc(s.callNo || '')}</span><span class="date">${fmtDate(s.createdAt)}</span></span>
        <span class="body">
          <span class="title">${esc(s.title)}</span>
          <span class="ex">${fmtDate(s.deletedAt || now)}에 지움 · ${left ? `${left}일 뒤 저절로 지워져요` : '곧 지워져요'}</span>
        </span>
        <span class="trash-btns">
          <button type="button" data-restore="${esc(s.id)}">되살리기</button>
          <button type="button" data-purge="${esc(s.id)}" class="danger">바로 지우기</button>
        </span>
      </li>`;
    }).join('');
  }

  async function moveToTrash(id) {
    const s = state.all.find(x => x.id === id);
    if (!s) return;
    await AILDB.remove(id);
    state.all = state.all.filter(x => x.id !== id);
    state.trash.push({ ...s, deletedAt: Date.now() });
    closeDetail();
    render();
    renderTrash();
    chrome.runtime.sendMessage({ type: 'ail:recount' }).catch(() => {});
    toast(`"${s.title.slice(0, 30)}"을(를) 휴지통으로 옮겼어요.`, () => restoreFromTrash(id));
  }

  async function restoreFromTrash(id) {
    const rec = await AILDB.restore(id);
    if (!rec) return;
    await load();
    chrome.runtime.sendMessage({ type: 'ail:recount' }).catch(() => {});
    toast(`"${String(rec.title || '').slice(0, 30)}"을(를) 되살렸어요.`);
  }

  async function purgeFromTrash(ids) {
    const n = await AILDB.purge(ids);
    state.trash = await AILDB.listTrash();
    renderTrash();
    toast(`기록 ${n}개를 완전히 지웠어요.`);
  }

  // noSearch: 검색어는 빼고 서가·기간만 적용 (말로 찾기 후보)
  function filtered(noSearch) {
    const now = Date.now();
    const since = { all: 0, today: startOfDay(now), week: startOfWeek(now), month: startOfMonth(now) }[state.period] || 0;
    const ts = noSearch ? [] : terms();
    let out = state.all.filter(s => {
      if (state.shelf === 'text' && s.type !== 'text') return false;
      if (state.shelf === 'lens' && s.type !== 'lens') return false;
      if (state.shelf === 'claude' && s.type !== 'claude') return false;
      if (state.shelf === 'gemini' && s.type !== 'gemini') return false;
      if (state.shelf === 'fav' && !s.favorite) return false;
      if (state.shelf === 'long' && (s.turns || []).length < LONG_TURNS) return false;
      if (state.shelf.startsWith('topic:') && (topicOf(s).name || '') !== state.shelf.slice(6)) return false;
      if (state.shelf.startsWith('kind:') && s._shelf !== state.shelf.slice(5)) return false;
      if (s.createdAt < since) return false;
      for (const t of ts) {
        if (t.startsWith('#') && t.length > 1) {
          if (!s._tags.some(tag => tag.includes(t.slice(1)))) return false;
        } else if (!s._hay.includes(t)) return false;
      }
      return true;
    });
    const nTurns = s => (s.turns || []).length;
    const sorters = {
      old: (a, b) => a.createdAt - b.createdAt,
      turns: (a, b) => nTurns(b) - nTurns(a) || b.createdAt - a.createdAt, // 질문 많은순 (같으면 최신순)
      updated: (a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt),
    };
    out.sort(sorters[state.sort] || ((a, b) => b.createdAt - a.createdAt));
    return out;
  }

  // ───────── 렌더링 ─────────
  function render() {
    renderCounts();
    renderStats();
    renderReview();
    renderList();
    renderBatchButton();
    renderSimInfo();
    KUI('renderInbox');
    KUI('renderPanel');
    if (state.view === 'decide') DUI('render');
    if (state.view === 'bundles') CUI('render');
    CUI('renderCount');
    if (state.openId) {
      const editing = document.activeElement && ['d-memo', 'd-tag-in'].includes(document.activeElement.id);
      if (!editing) openDetail(state.openId, true);
    }
  }

  function renderCounts() {
    const c = { all: state.all.length, text: 0, lens: 0, claude: 0, gemini: 0, fav: 0, long: 0 };
    for (const s of state.all) {
      if (c[s.type] !== undefined && s.type !== 'all') c[s.type]++; else c.text++;
      if (s.favorite) c.fav++;
      if ((s.turns || []).length >= LONG_TURNS) c.long++;
    }
    document.querySelectorAll('[data-count]').forEach(el => { el.textContent = c[el.dataset.count]; });
    renderTopics();
    KUI('renderKindShelves');
  }

  // ───────── 주제 서가 (왼쪽 "주제" 여닫이 칸) ─────────
  function renderTopics() {
    const n = new Map(state.topics.map(t => [t, 0]));
    let none = 0;
    for (const s of state.all) {
      const t = topicOf(s).name;
      if (t && n.has(t)) n.set(t, n.get(t) + 1); else none++;
    }
    // 지금 고른 주제가 목록에서 사라졌으면 전체로
    if (state.shelf.startsWith('topic:') && state.shelf !== 'topic:' && !n.has(state.shelf.slice(6))) state.shelf = 'all';
    const btn = (key, label, count) => `<button type="button" data-shelf="${esc(key)}" aria-pressed="${state.view === 'library' && state.shelf === key}">` +
      `<span class="ico" aria-hidden="true">${key === 'topic:' ? '🗃️' : topicIcon(label)}</span><span>${esc(label)}</span><span class="n">${count}</span></button>`;
    $('topic-list').innerHTML = state.topics.map(t => btn('topic:' + t, t, n.get(t))).join('') +
      (none ? btn('topic:', '미분류', none) : '');
  }

  // 주제 이름 → 토스페이스 아이콘 (낱말로 대충 맞춤, 없으면 📁)
  const TOPIC_ICONS = [
    [/수업|공부|학교|강의|시험/, '📚'], [/여행|관광/, '✈️'], [/코딩|개발|프로그래밍/, '💻'], [/AI|인공지능|프로그램/, '🤖'],
    [/IT|기기|전자|폰|컴퓨터/, '📱'], [/건강|의료|병원|약/, '🩺'], [/경제|돈|금융|투자/, '💰'], [/생활|살림|집/, '🏠'],
    [/요리|음식|맛집|레시피/, '🍳'], [/음악|피아노|악기/, '🎵'], [/운동|스포츠|헬스/, '⚽'], [/디자인|어도비|그림|미술/, '🎨'],
    [/역사|문화|인문/, '🏛️'], [/과학|자연/, '🔬'], [/영어|언어|외국어/, '🔤'], [/게임/, '🎮'], [/영화|드라마|연예|미디어/, '🎬'],
    [/일|직장|취업|진로/, '💼'], [/호기심|잡학|상식/, '💡'], [/법|행정|정치|사회/, '⚖️'], [/기타|그 밖/, '📦'],
  ];
  function topicIcon(name) {
    for (const [re, ico] of TOPIC_ICONS) if (re.test(name || '')) return ico;
    return '📁';
  }

  function selectShelf(key) {
    state.shelf = key;
    showView('library');
    renderList();
  }

  function renderStats() {
    const now = Date.now();
    const w = startOfWeek(now);
    const m = startOfMonth(now);
    $('st-week').textContent = state.all.filter(s => s.createdAt >= w).length + '건';
    $('st-month').textContent = state.all.filter(s => s.createdAt >= m).length + '건';
    $('st-turns').textContent = state.all.reduce((n, s) => n + (s.turns || []).length, 0) + '개';
    $('st-due').textContent = dueList().length + '개';
  }

  // ───────── 망각곡선 복습 ─────────
  // 0.4.2: 복습 대상 유형만 (기본 지식·개념 + 방법·사용법, 설정 reviewKinds)
  function dueList() {
    const now = Date.now();
    return state.all.filter(s => AILDB.isDue(s, now) && AILKinds.inReview(s, state.reviewKinds))
      .sort((a, b) => AILDB.reviewOf(a).due - AILDB.reviewOf(b).due);
  }

  function daysText(days) {
    if (days <= 1) return '내일';
    if (days < 30) return `${days}일 뒤`;
    if (days < 365) return `${Math.round(days / 30)}달 뒤`;
    return `${Math.round(days / 365)}년 뒤`;
  }

  function reviewLabel(s) {
    const r = AILDB.reviewOf(s);
    if (r.off) return '복습에서 뺀 기록';
    const when = AILDB.isDue(s) ? '오늘' : fmtDate(r.due);
    return `다음 복습 ${when}` + (r.count ? `, 지금까지 ${r.count}번 복습` : ', 아직 복습 전');
  }

  function renderReview() {
    const box = $('review');
    if (!state.all.length || state.q) { box.hidden = true; return; }
    const today = new Date();
    $('stamp-date').textContent = `${String(today.getMonth() + 1).padStart(2, '0')}.${String(today.getDate()).padStart(2, '0')}`;
    const due = dueList();
    const list = $('rv-list');
    if (due.length) {
      $('rv-sum').textContent = `복습할 기록 ${due.length}개`;
      list.innerHTML = due.slice(0, 3).map(s => `<li><span class="callno">${esc(s.callNo || '')}</span>${esc(s.title)}</li>`).join('') +
        (due.length > 3 ? `<li>그 밖에 ${due.length - 3}개</li>` : '');
      $('rv-start').hidden = false;
    } else {
      const tomorrow = startOfDay(Date.now()) + DAY;
      const upcoming = state.all.filter(s => !AILDB.reviewOf(s).off)
        .map(s => AILDB.reviewOf(s).due).filter(d => d >= tomorrow).sort((a, b) => a - b)[0];
      $('rv-sum').textContent = '오늘 복습은 끝났어요';
      list.innerHTML = upcoming ? `<li>다음 복습은 ${fmtDate(upcoming)}이에요</li>` : '';
      $('rv-start').hidden = true;
    }
    renderCardsButton(due);
    box.hidden = false;
  }

  // 전체 서가에서는 기억 서가(지식+방법)를 먼저, 나머지는 아래 "그 밖의 기록"으로 (0.4.0)
  // 검색 중이면 나머지도 바로 보여 주고, 아니면 눌러야 펼쳐짐. 정리 대상은 맨 끝.
  const REST_ORDER = { buy: 1, once: 2, fun: 3, junk: 4 };
  function renderList() {
    let items = filtered();
    let rest = [];
    if (state.shelf === 'all') {
      rest = items.filter(s => s._shelf !== 'mem').sort((a, b) => (REST_ORDER[a._shelf] || 0) - (REST_ORDER[b._shelf] || 0));
      items = items.filter(s => s._shelf === 'mem');
    }
    const ts = terms();
    const list = $('list');
    const total = items.length + rest.length;
    $('empty').hidden = state.all.length > 0;
    $('nomatch').hidden = !(state.all.length > 0 && total === 0);
    $('count').textContent = !state.all.length ? ''
      : state.shelf === 'all' ? `기억 ${items.length}개` + (rest.length ? ` · 그 밖 ${rest.length}개` : '') + (total === state.all.length ? '' : ` (전체 ${state.all.length}개 중)`)
      : (total === state.all.length ? `기록 ${total}개` : `기록 ${state.all.length}개 중 ${total}개`);
    const showRest = rest.length && (state.showRest || ts.length || state.sel);
    const restHead = !rest.length ? '' : `<li class="rest-head"><button type="button" data-rest aria-expanded="${!!showRest}">` +
      `<span>${ts.length ? '다른 서가에서 찾은 기록' : '그 밖의 기록'} ${rest.length}개</span>` +
      `<span class="rest-kinds">${AILKinds.SHELVES.filter(sh => sh.id !== 'mem').map(sh => [sh, rest.filter(s => s._shelf === sh.id).length])
        .filter(([, n]) => n).map(([sh, n]) => `${sh.label} ${n}`).join(' · ')}</span>` +
      `<span class="rest-arrow" aria-hidden="true">${showRest ? '접기' : '펼치기'}</span></button></li>`;
    list.innerHTML = items.map(s => recordItemHtml(s, ts)).join('') + restHead + (showRest ? rest.map(s => recordItemHtml(s, ts)).join('') : '');
    $('note-here').hidden = !(state.shelf.startsWith('topic:') && state.shelf !== 'topic:' && items.length >= 2);
    renderSem(items);
    markSel();
  }

  // ───────── 말로 찾기: "비슷한 의미" 구역 (0.3.7) ─────────
  const semEmbCache = new Map(); // 검색어 → Gemini 임베딩 (이 페이지 열려 있는 동안만)
  let semBusy = false;

  function renderSem(shown) {
    const q = state.q;
    const box = $('sem');
    if (!q || q.startsWith('#') || q.length < 2 || !state.all.length) { box.hidden = true; return; }
    const shownIds = new Set(shown.map(s => s.id));
    const pool = filtered(true).filter(s => !shownIds.has(s.id)); // 서가·기간은 지키고, 이미 위에 나온 건 빼기
    const qEmb = semEmbCache.get(q);
    const r = AILSimilar.search(q, pool, { n: 10, qEmb, model: AILGemini.EMBED_MODEL, wordIndex: getWordIdx() });
    const ready = state.all.some(s => AILSimilar.hasEmb(s, AILGemini.EMBED_MODEL));
    $('sem-go').hidden = !gm.apiKey || !ready || !!qEmb;
    $('sem-go').disabled = semBusy;
    $('sem-go').textContent = semBusy ? '찾는 중…' : '✦ Gemini로 뜻 찾기 (Enter)';
    $('sem-list').innerHTML = r.items.map(x => recordItemHtml(x.rec, [])).join('');
    $('sem-how').textContent = r.items.length
      ? (r.by === 'emb' ? '검색어와 뜻이 비슷한 기록이에요 (Gemini).' : '검색어의 낱말 조각이 겹치는 기록이에요.')
      : (qEmb ? '뜻이 비슷한 기록을 더 찾지 못했어요.' : '낱말 조각으로는 더 찾지 못했어요.') +
        (!gm.apiKey ? '' : !ready ? ' 설정 → 비슷한 기록 찾기에서 Gemini로 준비하면 뜻으로도 찾아요.' : '');
    box.hidden = !r.items.length && $('sem-go').hidden && !qEmb;
    if (r.items.length) $('nomatch').hidden = true;
  }

  async function semGo() {
    const q = state.q;
    if (!q || semBusy || !gm.apiKey || semEmbCache.has(q)) return;
    semBusy = true;
    renderList();
    try {
      const [v] = await AILGemini.embed([q], { apiKey: gm.apiKey }, 'RETRIEVAL_QUERY');
      semEmbCache.set(q, v);
    } catch (e) {
      $('sem-how').textContent = '뜻으로 찾지 못했어요: ' + String(e && e.message || e);
      semBusy = false;
      $('sem-go').disabled = false;
      $('sem-go').textContent = '✦ Gemini로 뜻 찾기 (Enter)';
      return;
    }
    semBusy = false;
    if (state.q === q) renderList();
  }

  // 목록 한 줄 (기록 카드). 복습 카드를 그리는 cardHtml과 이름이 겹치지 않게 주의 (0.3.7에서 겹쳐서 목록이 깨졌음)
  function recordItemHtml(s, ts) {
    {
      const first = s.turns[0] || { a: '' };
      let ex = plain(first.a);
      // 검색어가 있으면 그 낱말이 나오는 부분부터 보여줌
      const t = ts.find(x => !x.startsWith('#'));
      if (t) {
        const all = plain(s.turns.map(x => x.a).join(' '));
        const at = all.toLowerCase().indexOf(t);
        if (at > 60) ex = '…' + all.slice(at - 40);
        else if (at >= 0) ex = all;
      }
      const chips = [];
      if (AILDB.isDue(s)) chips.push('<span class="chip due">오늘 복습</span>');
      if (s.type === 'lens') chips.push('<span class="chip lens">렌즈</span>');
      if (s.type === 'claude') chips.push('<span class="chip site">클로드</span>');
      if (s.type === 'gemini') chips.push('<span class="chip site">제미나이</span>');
      const kd = s._kind;
      if (kd && kd.kind !== 'know' && !state.shelf.startsWith('kind:')) {
        chips.push(`<span class="chip kind k-${kd.kind}${kd.by === 'rule' ? ' guess' : ''}">${AILKinds.icon(kd.kind)} ${esc(AILKinds.BY_ID[kd.kind].short)}</span>`);
      }
      if (s.purpose) chips.push(`<span class="chip purpose">🎯 ${esc(s.purpose)}</span>`);
      const tp = topicOf(s);
      if (tp.name && !state.shelf.startsWith('topic:')) chips.push(`<span class="chip topic${tp.by === 'words' ? ' guess' : ''}">${esc(tp.name)}</span>`);
      if (s.turns.length > 1) chips.push(`<span class="chip">질문 ${s.turns.length}개</span>`);
      if (s.turns.some(x => x.rough)) chips.push('<span class="chip rough">통째로 저장됨</span>');
      const fc = FUI('chip', s); // 0.4.15 신선도 "다시 확인"
      if (fc) chips.push(fc);
      (s.tags || []).slice(0, 5).forEach(tag => chips.push(`<span class="chip">#${esc(tag)}</span>`));
      return `<li><button type="button" class="card" data-id="${esc(s.id)}">
        <span class="spine"><span class="callno">${esc(s.callNo || '')}</span><span class="date">${fmtDate(s.createdAt)}</span></span>
        <span class="body">
          <span class="title">${highlight(s.title, ts)}</span>
          <span class="ex">${highlight(ex.slice(0, 220), ts)}</span>
          ${chips.length ? `<span class="chips">${chips.join('')}</span>` : ''}
        </span>
        <span class="star" aria-label="${s.favorite ? '즐겨찾기' : ''}">${s.favorite ? '★' : ''}</span>
      </button></li>`;
    }
  }

  // ───────── 상세 보기 ─────────
  let lastFocus = null;

  function openDetail(id, quiet) {
    const s = state.all.find(x => x.id === id);
    if (!s) { closeDetail(); return; }
    if (!quiet) lastFocus = document.activeElement;
    state.openId = id;
    $('d-call').textContent = s.callNo || '';
    $('d-date').textContent = fmtDate(s.createdAt);
    const type = $('d-type');
    type.textContent = TYPE_LABEL[s.type] || 'AI 모드';
    type.className = 'badge' + (s.type === 'lens' ? ' lens' : s.type === 'claude' || s.type === 'gemini' ? ' site' : '');
    $('d-title').textContent = s.title;
    $('d-fav').setAttribute('aria-pressed', String(!!s.favorite));
    $('d-fav').textContent = s.favorite ? '★ 즐겨찾기됨' : '☆ 즐겨찾기';
    const open = $('d-open');
    open.hidden = !s.url;
    open.href = s.url || '#';
    const th = $('d-thumb');
    th.hidden = !s.thumbnail;
    if (s.thumbnail) th.src = s.thumbnail;
    $('d-rough').hidden = !s.turns.some(t => t.rough);

    if (!quiet) { $('d-card-msg').textContent = ''; delete $('d-card-msg').dataset.keep; }
    renderDetailCard(s);
    $('d-turns').innerHTML = turnsHtml(s);
    renderSimilar(s);
    $('d-review').textContent = reviewLabel(s);
    $('d-review-toggle').textContent = AILDB.reviewOf(s).off ? '복습에 다시 넣기' : '복습에서 빼기';

    renderTags(s);
    renderDetailTopic(s);
    KUI('renderDetailKind', s, quiet);
    DUI('renderDetail', s); // 비교표 (0.4.3)
    CUI('renderDetail', s); // 맥락 (0.4.5)
    FUI('renderDetail', s); // 신선도 (0.4.15)
    if (document.activeElement !== $('d-memo')) $('d-memo').value = s.memo || '';
    if (!quiet) $('d-memo-st').textContent = '';

    const drawer = $('drawer');
    if (drawer.hidden) {
      drawer.hidden = false;
      document.body.style.overflow = 'hidden';
      $('drawer').querySelector('.sheet').scrollTop = 0;
      $('drawer').querySelector('.sheet').focus();
    }
    if (!quiet && location.hash !== '#' + encodeURIComponent(id)) {
      history.replaceState(null, '', '#' + encodeURIComponent(id));
    }
  }

  function turnsHtml(s, inStudy) {
    return s.turns.map((t, i) => `
      <section class="turn">
        ${inStudy && s.turns.length === 1 && t.q === s.title ? '' : `<p class="ask">${s.turns.length > 1 ? `<span class="n">질문 ${i + 1}</span>` : ''}${esc(t.q)}</p>`}
        <div class="md">${renderMd(t.a) || '<p>답변이 저장되지 않았어요.</p>'}</div>
        ${(t.sources || []).length ? `<details class="sources"><summary>출처 ${t.sources.length}개</summary><ul>${
          t.sources.map(src => `<li><a href="${esc(src.url)}" target="_blank" rel="noopener noreferrer">${esc(src.title)}</a><span class="host">${esc(hostOf(src.url))}</span></li>`).join('')
        }</ul></details>` : ''}
      </section>`).join('');
  }

  // ───────── 복습 모드 ─────────
  // 0.4.2: 복습 진행(다시 읽기 모드, 버튼·단축키, 이전·넘기기·빼기·되돌리기, 끝 화면)은 lib-study.js(AILStudy).
  // 여기에는 퀴즈 모드의 카드 앞면·답 보기·직접 써보는 퀴즈만 남김. state.study는 lib-study.js가 만듦.
  const SUI = (name, ...a) => { const u = window.AILStudy; if (u && typeof u[name] === 'function') return u[name](...a); };
  function startStudy() { SUI('start'); }
  function closeStudy() { SUI('close'); }

  // 퀴즈 모드 카드 앞면 (lib-study.js가 부름)
  function showQuizCard(s) {
    const st = state.study;
    st.revealed = false;
    const qs = s.turns.map(t => t.q).filter(q => q && q !== s.title);
    $('s-qs').innerHTML = s.turns.length > 1 ? s.turns.map(t => `<li>${esc(t.q)}</li>`).join('') : (qs.length ? `<li>${esc(qs[0])}</li>` : '');
    const rq = s.recallQs || [];
    $('s-recall').hidden = !rq.length;
    $('s-recall-list').innerHTML = rq.map(q => `<li>${esc(q)}</li>`).join('');
    $('s-card').hidden = true;
    $('s-card').innerHTML = '';
    // 직접 써보는 퀴즈 (0.3.10): 키가 있을 때만 채점 칸
    st.check = null;
    st.checking = false;
    $('s-try').hidden = !gm.apiKey;
    $('s-check').hidden = !gm.apiKey;
    $('s-check').disabled = false;
    $('s-ans').value = '';
    $('s-try-msg').textContent = '';
    $('s-result').hidden = true;
    $('s-result').innerHTML = '';
    document.querySelectorAll('#s-grade [data-grade]').forEach(b => b.classList.remove('suggested'));
    $('s-front').hidden = false;
    $('s-answer').hidden = true;
    $('s-answer').innerHTML = '';
    $('s-grade').hidden = true;
  }

  function reveal() {
    const st = state.study;
    const s = st && state.all.find(x => x.id === st.ids[st.pos]);
    if (!s || st.revealed || st.mode !== 'quiz') return;
    st.revealed = true;
    if (hasCard(s)) {
      $('s-card').innerHTML = cardHtml(s, false);
      $('s-card').hidden = false;
      $('s-answer').innerHTML = `<details class="fullans"><summary>원래 답변 전체 보기</summary>${turnsHtml(s, true)}</details>`;
    } else {
      $('s-answer').innerHTML = turnsHtml(s, true);
    }
    $('s-answer').hidden = false;
    $('s-front').hidden = true;
    const p = AILDB.plan(s);
    $('g-again').textContent = daysText(p.again.days);
    $('g-hard').textContent = daysText(p.hard.days);
    $('g-good').textContent = daysText(p.good.days);
    $('s-grade').hidden = false;
    renderCheck();
  }

  // ───────── 직접 써보는 퀴즈 (0.3.10) ─────────
  const quizQuestions = s => (s.recallQs || []).length ? s.recallQs
    : (s.turns.length > 1 ? s.turns.map(t => t.q).filter(Boolean) : [s.title]);
  const VERDICT = {
    correct: { label: '맞았어요', grade: 'good' },
    partial: { label: '부분적으로 맞았어요', grade: 'hard' },
    wrong: { label: '아쉬워요', grade: 'again' },
  };

  async function checkAnswer() {
    const st = state.study;
    const s = st && state.all.find(x => x.id === st.ids[st.pos]);
    if (!s || st.revealed || st.checking) return;
    const answer = $('s-ans').value.trim();
    if (!answer) { $('s-try-msg').textContent = '먼저 떠올린 내용을 적어 주세요. 쓰기 싫으면 "답 보기"를 눌러도 돼요.'; $('s-ans').focus(); return; }
    st.checking = true;
    $('s-check').disabled = true;
    $('s-try-msg').textContent = 'Gemini가 채점하는 중이에요 (10초쯤)…';
    const id = s.id;
    try {
      const r = await AILGemini.gradeAnswer(s, quizQuestions(s), answer, { apiKey: gm.apiKey, model: gm.model || AILGemini.DEFAULT_MODEL });
      if (!state.study || state.study.ids[state.study.pos] !== id) return; // 그사이 다음 카드로 넘어감
      st.check = { ...r, answer };
      reveal();
    } catch (e) {
      $('s-try-msg').textContent = '채점하지 못했어요: ' + String(e && e.message || e) + ' ("답 보기"로 직접 비교해도 돼요)';
      $('s-check').disabled = false;
    } finally {
      st.checking = false;
    }
  }

  function renderCheck() {
    const st = state.study;
    const box = $('s-result');
    const c = st && st.check;
    document.querySelectorAll('#s-grade [data-grade]').forEach(b => b.classList.remove('suggested'));
    if (!c) {
      // 답을 썼지만 채점 없이 답을 본 경우: 내가 쓴 답만 보여 줌
      const mine = $('s-ans').value.trim();
      box.hidden = !mine;
      box.className = 'result';
      box.innerHTML = mine ? `<p class="mine"><b>내가 쓴 답</b>${esc(mine)}</p>` : '';
      return;
    }
    const v = VERDICT[c.verdict] || VERDICT.partial;
    box.className = 'result ' + c.verdict;
    box.innerHTML = `<p class="verdict">${v.label}</p>` +
      (c.good ? `<p><b>잘 기억한 점</b>${esc(c.good)}</p>` : '') +
      (c.missing ? `<p><b>빠진 내용</b>${esc(c.missing)}</p>` : '') +
      `<details><summary>내가 쓴 답</summary><p>${esc(c.answer)}</p></details>` +
      `<p class="hint">채점 결과에 맞춰 아래 버튼 하나를 골라 두었어요. 다르게 느껴지면 다른 걸 눌러도 돼요.</p>`;
    box.hidden = false;
    const btn = document.querySelector(`#s-grade [data-grade="${v.grade}"]`);
    if (btn) { btn.classList.add('suggested'); btn.focus({ preventScroll: true }); }
  }

  function closeDetail() {
    state.openId = null;
    $('drawer').hidden = true;
    document.body.style.overflow = '';
    if (location.hash) history.replaceState(null, '', location.pathname);
    if (lastFocus && lastFocus.isConnected) lastFocus.focus();
  }

  function renderTags(s) {
    $('d-tags').innerHTML = (s.tags || []).map((t, i) =>
      `<span class="tag">#${esc(t)}<button type="button" data-untag="${i}" aria-label="${esc(t)} 태그 지우기">×</button></span>`).join('');
  }

  function renderDetailTopic(s) {
    const tp = topicOf(s);
    $('d-topic').innerHTML = state.topics.map(t => `<option value="${esc(t)}"${t === tp.name ? ' selected' : ''}>${esc(t)}</option>`).join('') +
      `<option value=""${tp.name ? '' : ' selected'}>미분류</option>`;
    $('d-topic-how').textContent = { words: '낱말로 추측한 주제예요. 맞으면 그대로 두고, 틀리면 바꿔 주세요.', gemini: 'Gemini가 고른 주제예요.', user: '내가 고른 주제예요.' }[tp.by] || '';
  }

  async function patchOpen(fields) {
    const id = state.openId;
    if (!id) return null;
    const rec = await AILDB.patch(id, fields);
    const s = state.all.find(x => x.id === id);
    if (s && rec) {
      Object.assign(s, fields);
      index(s);
    }
    return s;
  }

  // ───────── 설정과 백업 ─────────
  const TYPE_LABEL = { text: 'AI 모드', lens: '렌즈', claude: '클로드', gemini: '제미나이' };
  const DEFAULT_SETTINGS = { autoSave: true, showButton: true, saveClaude: true, saveGemini: true, autoBackup: true, autoSync: true, syncTime: '12:00',
    recall: true, recallLevel: 'normal', recallGemini: false, obsidianAuto: true, weeklyGemini: true, autoCard: true,
    reviewKinds: ['know', 'how'], studyMode: 'read' };

  async function loadSettings() {
    const r = await chrome.storage.local.get('settings');
    const st = { ...DEFAULT_SETTINGS, ...((r && r.settings) || {}) };
    $('set-auto').checked = st.autoSave;
    $('set-btn').checked = st.showButton;
    $('set-claude').checked = st.saveClaude;
    state.weeklyGemini = st.weeklyGemini !== false;
    state.reviewKinds = Array.isArray(st.reviewKinds) && st.reviewKinds.length ? st.reviewKinds : DEFAULT_SETTINGS.reviewKinds;
    state.studyMode = st.studyMode === 'quiz' ? 'quiz' : 'read';
    $('set-gemini').checked = st.saveGemini;
    $('set-backup').checked = st.autoBackup;
    $('set-autosync').checked = st.autoSync;
    $('set-synctime').value = /^\d{2}:\d{2}$/.test(st.syncTime) ? st.syncTime : '12:00';
    $('set-synctime').disabled = !st.autoSync;
    $('set-recall').checked = st.recall;
    $('set-recall-level').value = ['strict', 'normal', 'loose'].includes(st.recallLevel) ? st.recallLevel : 'normal';
    $('set-recall-gemini').checked = st.recallGemini;
    $('set-obs-auto').checked = st.obsidianAuto;
    $('set-recall-level').disabled = $('set-recall-gemini').disabled = !st.recall;
    applyTopics(st.topics);
  }

  // 다른 설정 값은 지우지 않고 화면에 있는 것만 바꿔 저장
  async function saveSettings() {
    const r = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({
      settings: {
        ...DEFAULT_SETTINGS, ...((r && r.settings) || {}),
        autoSave: $('set-auto').checked, showButton: $('set-btn').checked, saveClaude: $('set-claude').checked, saveGemini: $('set-gemini').checked, autoBackup: $('set-backup').checked,
        autoSync: $('set-autosync').checked, syncTime: $('set-synctime').value || '12:00',
        recall: $('set-recall').checked, recallLevel: $('set-recall-level').value, recallGemini: $('set-recall-gemini').checked,
        obsidianAuto: $('set-obs-auto').checked,
      },
    });
  }

  // ───────── 옵시디언 연동 (0.3.12, obsidian.js) ─────────
  let obsBusy = false;
  let obsT = null;
  async function renderObsInfo() {
    const info = (await chrome.storage.local.get(AILObsidian.INFO_KEY))[AILObsidian.INFO_KEY] || {};
    const dir = await AILObsidian.getDir().catch(() => null);
    const perm = dir ? await AILObsidian.permission(false).catch(() => 'prompt') : 'none';
    const rows = [['폴더', dir ? esc(dir.label || info.folder || AILObsidian.ROOT_NAME) : '아직 안 골랐어요']];
    if (dir) {
      rows.push(['마지막으로 쓴 때', info.at ? `${fmtTime(info.at)} (새로 쓴 파일 ${info.written || 0}개${info.removed ? `, 지운 파일 ${info.removed}개` : ''})` : '아직 없어요']);
      if (perm !== 'granted') rows.push(['권한', '<b>다시 허락이 필요해요</b> → "폴더 권한 다시 주기"']);
      if (info.error) rows.push(['문제', esc(info.error)]);
    }
    $('obs-info').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
    $('obs-perm').hidden = !dir || perm === 'granted';
    $('obs-now').hidden = $('obs-full').hidden = $('obs-forget').hidden = !dir;
    $('obs-pick').textContent = dir ? '다른 폴더 고르기' : '폴더 고르기';
    return { dir, perm };
  }

  async function obsSync(opts) {
    if (obsBusy) return;
    obsBusy = true;
    if (opts.loud) $('obs-msg').textContent = '옵시디언 폴더에 쓰는 중…';
    try {
      const r = await AILObsidian.sync(opts);
      if (opts.loud) {
        $('obs-msg').textContent = r.ok
          ? `다 썼어요. 새로 쓴 파일 ${r.written}개${r.removed ? `, 지운 파일 ${r.removed}개` : ''} (기록 ${r.total}개).`
          : (r.needPermission ? '폴더 권한이 없어요. "폴더 권한 다시 주기"를 눌러 주세요.' : '쓰지 못했어요: ' + r.error);
      }
    } catch (e) {
      if (opts.loud) $('obs-msg').textContent = '쓰지 못했어요: ' + String(e && e.message || e);
    } finally {
      obsBusy = false;
      renderObsInfo();
    }
  }

  // 도서관에서 기록을 고치면(복습 카드, 주제, 메모 등) 조금 모았다가 옵시디언에도 반영. 권한 없으면 조용히 넘어감
  function obsSoon() {
    clearTimeout(obsT);
    obsT = setTimeout(async () => {
      const st = (await chrome.storage.local.get('settings')).settings || {};
      if (st.obsidianAuto === false) return;
      if (await AILObsidian.permission(false).catch(() => 'none') !== 'granted') { renderObsInfo(); return; }
      obsSync({});
    }, 4000);
  }
  for (const k of Object.keys(AILDB)) {
    if (typeof AILDB[k] !== 'function' || !/^(put|update|upsert|set|remove|restore|trash|purge|empty|import|grade|delete|move)/i.test(k)) continue;
    const f = AILDB[k];
    AILDB[k] = async (...a) => { const r = await f.apply(AILDB, a); obsSoon(); return r; };
  }

  $('obs-pick').addEventListener('click', async () => {
    try {
      const r = await AILObsidian.pick();
      $('obs-msg').textContent = `"${r.label}" 폴더에 연결했어요. 처음이라 모든 기록을 써요…`;
      await obsSync({ loud: true });
    } catch (e) {
      if (e && e.name === 'AbortError') return; // 고르기 취소
      $('obs-msg').textContent = '폴더를 고르지 못했어요: ' + String(e && e.message || e);
    }
  });
  $('obs-perm').addEventListener('click', async () => {
    const p = await AILObsidian.permission(true).catch(() => 'denied');
    if (p === 'granted') obsSync({ loud: true });
    else { $('obs-msg').textContent = '권한을 받지 못했어요. 다시 눌러서 "허용"을 골라 주세요.'; renderObsInfo(); }
  });
  $('obs-now').addEventListener('click', () => obsSync({ loud: true, ask: true }));
  $('obs-full').addEventListener('click', () => obsSync({ loud: true, ask: true, full: true }));
  $('obs-forget').addEventListener('click', async () => {
    if (!confirm('옵시디언 연결을 끊을까요? 이미 만든 md 파일은 그대로 남아요.')) return;
    await AILObsidian.forget();
    $('obs-msg').textContent = '연결을 끊었어요.';
    renderObsInfo();
  });
  $('set-obs-auto').addEventListener('change', saveSettings);

  // ───────── 자동 백업 표시 ─────────
  let bk = { info: null, job: null };
  let bkTimer = null;

  function fmtSize(n) {
    if (!n && n !== 0) return '';
    if (n < 1024) return `${n}B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)}KB`;
    return `${(n / 1024 / 1024).toFixed(1)}MB`;
  }

  function fmtTime(ts) {
    const d = new Date(ts);
    return `${fmtDate(ts)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function renderBackup() {
    const info = bk.info || {};
    const job = bk.job;
    const rows = [];
    if (info.at) {
      rows.push(['마지막 백업', `${fmtTime(info.at)} (${info.auto ? '자동' : '직접'})`]);
      rows.push(['파일 크기', `${fmtSize(info.size)} · 기록 ${info.count || 0}개` + (info.trash ? ` + 휴지통 ${info.trash}개` : '')]);
      if (info.file) rows.push(['저장한 곳', info.file]);
      const next = info.at + 7 * DAY;
      if ($('set-backup').checked) rows.push(['다음 자동 백업', next <= Date.now() ? '곧' : fmtDate(next)]);
    } else {
      rows.push(['마지막 백업', '아직 없어요']);
    }
    $('bk-info').innerHTML = rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');

    const msg = $('bk-msg');
    clearTimeout(bkTimer);
    $('backup-now').disabled = !!job;
    if (job) {
      const waited = Date.now() - job.startedAt;
      if (waited > 8000) {
        msg.textContent = '백업 파일을 저장하는 중이에요. 저장 위치를 묻는 창이 떴다면 저장을 눌러 주세요 (아래 안내 참고).';
        $('bk-howto').open = true;
      } else {
        msg.textContent = '백업하는 중…';
        bkTimer = setTimeout(renderBackup, 8500 - waited);
      }
    } else if (info.error && (!info.at || info.errorAt > info.at)) {
      msg.textContent = info.error;
    } else if (info.warn) {
      msg.textContent = info.warn;
    } else if (info.elsewhere) {
      msg.textContent = '저장 위치를 묻는 창에서 다른 폴더를 골라서 기록도서관-백업 폴더가 아닌 곳에 저장됐어요.';
    } else {
      msg.textContent = '';
    }
    // 백업이 2주 넘게 없거나 문제가 있으면 설정 버튼에 표시
    const stale = !info.at || Date.now() - info.at > 14 * DAY;
    $('set-warn').textContent = (stale && $('set-backup').checked) || info.warn ? '!' : '';
    $('set-warn').title = $('set-warn').textContent ? '백업을 확인해 주세요' : '';
  }

  async function loadBackup() {
    const r = await chrome.storage.local.get(['backupInfo', 'backupJob']);
    bk = { info: (r && r.backupInfo) || null, job: (r && r.backupJob) || null };
    renderBackup();
  }

  async function backupNow() {
    $('backup-now').disabled = true;
    $('bk-msg').textContent = '백업하는 중…';
    const res = await chrome.runtime.sendMessage({ type: 'ail:backup-now' })
      .catch(e => ({ ok: false, error: String(e && e.message || e) }));
    if (!res || !res.ok) {
      $('backup-now').disabled = false;
      $('bk-msg').textContent = '백업하지 못했어요: ' + ((res && res.error) || '');
    }
  }

  async function exportBackup() {
    const data = await AILDB.exportAll();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const d = new Date();
    const a = document.createElement('a');
    a.href = url;
    a.download = `기록도서관-백업-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    $('backup-msg').textContent = `기록 ${data.sessions.length}개를 백업 파일로 내보냈어요.`;
  }

  async function importBackup(file) {
    try {
      const data = JSON.parse(await file.text());
      const list = Array.isArray(data) ? data : data.sessions;
      if (!Array.isArray(list)) throw new Error('기록도서관 백업 파일이 아니에요.');
      const r = await AILDB.importSessions(list, Array.isArray(data.trash) ? data.trash : []);
      const nn = Array.isArray(data.notes) ? await AILDB.importNotes(data.notes) : 0;
      if (Array.isArray(data.reports)) await AILDB.importReports(data.reports);
      if (Array.isArray(data.chats) && AILDB.importChats) { await AILDB.importChats(data.chats); CHUI('reload'); }
      if (data.interests && window.AILInterests) await AILInterests.save(AILInterests.merge(await AILInterests.load(), data.interests)); // 0.4.20
      $('backup-msg').textContent = `새 기록 ${r.added}개를 가져오고, ${r.merged}개는 기존 기록과 합쳤어요.` +
        (r.trashed ? ` 휴지통 기록 ${r.trashed}개도 휴지통에 넣었어요.` : '') + (nn ? ` 정리 노트 ${nn}개도 가져왔어요.` : '');
      await load();
    } catch (e) {
      $('backup-msg').textContent = '가져오지 못했어요: ' + (e && e.message || e);
    }
  }

  // ───────── Gemini 복습 카드 ─────────
  // 접힌 Gemini 칸을 펼치고 키 입력칸으로 (0.4.9, 설정 접기는 lib-settings.js)
  function L_openGm() {
    if (window.AILSettings) AILSettings.open('gm-key');
    $('gm-key').focus();
  }
  let gm = { apiKey: '', model: '' };
  const cardBusy = new Set();
  let batch = null; // 여러 개 만드는 중이면 { stop }

  const hasCard = s => !!(s && s.summary && (s.keyPoints || []).length);

  function cardHtml(s, withRecall) {
    const kp = (s.keyPoints || []).map(k => `<li>${esc(k)}</li>`).join('');
    const rq = withRecall && (s.recallQs || []).length
      ? `<h4>떠올리기 질문</h4><ol class="rq">${s.recallQs.map(q => `<li>${esc(q)}</li>`).join('')}</ol>` : '';
    return `<p class="cardbox-label">복습 카드</p><p class="summary">${esc(s.summary)}</p>` +
      (kp ? `<h4>핵심 포인트</h4><ol class="kp">${kp}</ol>` : '') + rq;
  }

  function renderDetailCard(s) {
    const busy = cardBusy.has(s.id);
    $('d-card-body').innerHTML = hasCard(s) ? cardHtml(s, true) : '';
    $('d-card').classList.toggle('empty-card', !hasCard(s));
    const btn = $('d-card-make');
    btn.disabled = busy;
    btn.textContent = busy ? '카드 만드는 중…' : (hasCard(s) ? '카드 다시 만들기' : '✦ Gemini로 복습 카드 만들기');
    const msg = $('d-card-msg');
    if (!msg.dataset.keep) msg.textContent = hasCard(s) && s.cardAt && !busy ? `${fmtDate(s.cardAt)}에 만듦` : '';
  }

  // 카드 하나 만들어서 저장
  async function makeCardFor(id) {
    const s = state.all.find(x => x.id === id);
    if (!s || cardBusy.has(id)) return null;
    cardBusy.add(id);
    try {
      // 복습 카드와 주제를 한 번의 호출로 (내가 직접 고른 주제는 묻지도 바꾸지도 않음)
      // 0.4.0: 유형·이유·목적 추측도 같은 호출로 (내가 고른 유형은 그대로)
      const card = await AILGemini.makeCard(s, { apiKey: gm.apiKey, model: gm.model || AILGemini.DEFAULT_MODEL },
        userFixed(s) ? null : state.topics, KUI('cardOpts', s) || {});
      if (card.topic) card.topicBy = 'gemini';
      if (card.kind) {
        if (s.kindBy === 'user') ['kind', 'kindWhy', 'kindSure', 'purposes'].forEach(k => delete card[k]);
        else card.kindBy = 'gemini';
      }
      const rec = await AILDB.patch(id, card);
      if (rec) { Object.assign(s, card); index(s); renderCounts(); renderList(); }
      return s;
    } finally {
      cardBusy.delete(id);
    }
  }

  async function makeDetailCard() {
    const id = state.openId;
    const msg = $('d-card-msg');
    msg.dataset.keep = '1';
    if (!gm.apiKey) {
      msg.textContent = '먼저 설정에서 Gemini API 키를 넣어 주세요.';
      closeDetail();
      showView('settings');
      $('gm-key').focus();
      return;
    }
    msg.textContent = 'Gemini가 카드를 만드는 중이에요 (10초쯤 걸려요)…';
    const p = makeCardFor(id);
    const s0 = state.all.find(x => x.id === id);
    if (s0) renderDetailCard(s0);
    try {
      await p;
      msg.textContent = '복습 카드를 만들었어요.';
    } catch (e) {
      msg.textContent = String(e && e.message || e);
    }
    const s = state.all.find(x => x.id === id);
    if (s && state.openId === id) renderDetailCard(s);
    renderReview();
  }

  function renderCardsButton(due) {
    if (batch) return; // 만드는 중에는 그대로 둠
    const btn = $('rv-cards');
    const need = (due || dueList()).filter(s => !hasCard(s));
    btn.hidden = !gm.apiKey || !need.length;
    btn.textContent = `복습 카드 만들기 (${need.length}개)`;
  }

  const wait = ms => new Promise(r => setTimeout(r, ms));

  // 오늘 복습할 기록 중 카드 없는 것만 차례로 만듦 (무료 한도 때문에 천천히)
  async function makeDueCards() {
    const btn = $('rv-cards');
    const msg = $('rv-cards-msg');
    if (batch) { batch.stop = true; btn.textContent = '멈추는 중…'; return; }
    const ids = dueList().filter(s => !hasCard(s)).map(s => s.id);
    if (!ids.length) return;
    batch = { stop: false };
    btn.textContent = '멈추기';
    let ok = 0;
    let err = '';
    for (let i = 0; i < ids.length && !batch.stop; i++) {
      msg.textContent = `카드 만드는 중 (${i + 1}/${ids.length})… 이 페이지를 닫지 마세요.`;
      let tries = 0;
      while (!batch.stop) {
        try { await makeCardFor(ids[i]); ok++; break; } catch (e) {
          if (e && e.status === 429 && tries++ < 2) {
            msg.textContent = `무료 한도에 걸려서 30초 쉬는 중이에요 (${i + 1}/${ids.length})…`;
            await wait(30000);
            continue;
          }
          err = String(e && e.message || e);
          break;
        }
      }
      if (err) break;
      if (i < ids.length - 1 && !batch.stop) await wait(4000);
    }
    const stopped = batch.stop;
    batch = null;
    msg.textContent = `복습 카드 ${ok}개를 만들었어요.` + (err ? ` 멈춘 이유: ${err}` : (stopped ? ' (중간에 멈춤)' : ''));
    if (state.openId) openDetail(state.openId, true);
    renderReview();
  }

  async function loadGemini() {
    const r = await chrome.storage.local.get('gemini');
    const g = (r && r.gemini) || {};
    gm = { apiKey: (g.apiKey || '').trim(), model: (g.model || '').trim() };
    $('gm-key').value = gm.apiKey;
    $('gm-model').value = gm.model;
    renderReview();
  }

  async function saveGemini() {
    const cfg = { apiKey: $('gm-key').value.trim(), model: $('gm-model').value.trim() };
    const msg = $('gm-msg');
    const btn = $('gm-save');
    await AILGemini.setConfig(cfg);
    gm = cfg;
    renderReview();
    if (!cfg.apiKey) { msg.textContent = 'API 키를 지웠어요. 복습 카드 기능이 꺼졌어요.'; return; }
    btn.disabled = true;
    msg.textContent = '연결 확인 중… (모델마다 짧은 답을 하나씩 받아 봐요, 최대 1분)';
    try {
      // 0.4.8: 진짜 답을 받아 보고 모델마다 결과를 보여 줌
      const list = await AILGemini.check({ apiKey: cfg.apiKey, model: cfg.model || AILGemini.DEFAULT_MODEL });
      const lines = list.map(r => `${r.ok ? '✅' : '⚠️'} ${r.model}: ${r.ok ? `${(r.ms / 1000).toFixed(1)}초 만에 답했어요` : r.why}`);
      const okFirst = list[0] && list[0].ok;
      const anyOk = list.some(r => r.ok);
      msg.innerText = (okFirst ? '저장했어요. 잘 연결돼요.'
        : anyOk ? '저장했어요. 기본 모델이 지금 답을 못 해서, 될 때는 ✅ 모델로 자동으로 바꿔 써요.'
        : '저장은 했지만 지금은 모든 모델이 답을 못 해요. 조금 뒤에 다시 "저장"을 눌러 확인해 보세요.') + '\n' + lines.join('\n');
    } catch (e) {
      msg.textContent = '저장은 했지만 연결이 안 돼요: ' + String(e && e.message || e);
    } finally {
      btn.disabled = false;
    }
  }

  // ───────── 주제 서가 설정과 일괄 정리 (0.3.3) ─────────
  function applyTopics(list) {
    state.topics = AILTopics.normalize(list);
    $('tp-text').value = state.topics.join('\n');
    for (const s of state.all) index(s);
    render();
    renderBatchButton();
  }

  async function saveTopics(list) {
    const next = AILTopics.normalize(list);
    const old = state.topics;
    // 줄 개수가 같으면 같은 자리의 이름 바꾸기로 보고, 그 주제의 기록도 새 이름으로 옮김
    let moved = 0;
    if (next.length === old.length) {
      const ren = new Map();
      old.forEach((t, i) => { if (t !== next[i] && !next.includes(t) && !old.includes(next[i])) ren.set(t, next[i]); });
      for (const s of state.all) {
        if (s.topic && ren.has(s.topic)) {
          const topic = ren.get(s.topic);
          await AILDB.patch(s.id, { topic });
          s.topic = topic;
          moved++;
        }
      }
    }
    const r = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...DEFAULT_SETTINGS, ...((r && r.settings) || {}), topics: next } });
    applyTopics(next);
    $('tp-save-msg').textContent = `주제 ${next.length}개를 저장했어요.` + (moved ? ` 기록 ${moved}개를 새 이름으로 옮겼어요.` : '');
  }

  // Gemini나 내가 정하지 않은 기록 (낱말 추측 또는 미분류)
  // '다시 정리' 체크가 켜져 있으면 Gemini가 전에 정한 것도 포함 (내가 고른 건 언제나 빼고)
  const needTopic = () => state.all.filter(s => !userFixed(s) &&
    ($('tp-redo').checked || !(s.topicBy === 'gemini' && state.topics.includes(s.topic))));

  let tpBatch = null;
  function renderBatchButton() {
    if (tpBatch) return;
    const n = needTopic().length;
    $('tp-batch').textContent = `${$('tp-redo').checked ? '다시 정리' : '미분류 일괄 정리'} (${n}개, Gemini 호출 ${Math.ceil(n / 40)}번)`;
    $('tp-batch').disabled = !n;
  }

  async function classifyAll() {
    const btn = $('tp-batch');
    const msg = $('tp-msg');
    if (tpBatch) { tpBatch.stop = true; btn.textContent = '멈추는 중…'; return; }
    if (!gm.apiKey) { msg.textContent = '아래 "Gemini (AI 기능)" 칸에 API 키를 먼저 넣어 주세요.'; L_openGm(); return; }
    const ids = needTopic().map(s => s.id);
    if (!ids.length) return;
    const SIZE = 40;
    const topics = state.topics.slice();
    tpBatch = { stop: false };
    btn.textContent = '멈추기';
    let done = 0;
    let err = '';
    const chunks = Math.ceil(ids.length / SIZE);
    for (let c = 0; c < chunks && !tpBatch.stop; c++) {
      const recs = ids.slice(c * SIZE, (c + 1) * SIZE).map(id => state.all.find(x => x.id === id)).filter(Boolean);
      msg.textContent = `정리하는 중 (${c + 1}/${chunks}묶음)… 이 페이지를 닫지 마세요.`;
      let tries = 0;
      while (!tpBatch.stop) {
        try {
          const got = await AILGemini.classify(recs, topics, { apiKey: gm.apiKey, model: gm.model || AILGemini.DEFAULT_MODEL });
          for (const s of recs) {
            const topic = got[s.id];
            if (!topic || userFixed(s)) continue; // 그사이 직접 고른 건 그대로
            await AILDB.patch(s.id, { topic, topicBy: 'gemini' });
            s.topic = topic;
            s.topicBy = 'gemini';
            done++;
          }
          break;
        } catch (e) {
          if (e && e.status === 429 && tries++ < 2) {
            msg.textContent = `무료 한도에 걸려서 30초 쉬는 중이에요 (${c + 1}/${chunks}묶음)…`;
            await wait(30000);
            continue;
          }
          err = String(e && e.message || e);
          break;
        }
      }
      renderCounts();
      renderList();
      if (err) break;
      if (c < chunks - 1 && !tpBatch.stop) await wait(4000);
    }
    const stopped = tpBatch.stop;
    tpBatch = null;
    msg.textContent = `기록 ${done}개의 주제를 정했어요.` + (err ? ` 멈춘 이유: ${err}` : (stopped ? ' (중간에 멈춤)' : ''));
    renderBatchButton();
    if (state.openId) openDetail(state.openId, true);
  }

  // ───────── 임베딩 준비 (비슷한 기록·말로 찾기, 0.3.6) ─────────
  const needEmb = () => state.all.filter(s => !AILSimilar.embFresh(s, AILGemini.EMBED_MODEL));
  let embBatch = null;
  const EMB_CHUNK = 20;

  function renderSimInfo() {
    const total = state.all.length;
    const need = needEmb().length;
    $('sim-info').innerHTML = `<div><dt>준비된 기록</dt><dd>${total - need} / ${total}개</dd></div>`;
    if (embBatch) return;
    const btn = $('sim-batch');
    btn.disabled = !need;
    btn.textContent = need ? `Gemini로 준비하기 (${need}개, 호출 ${Math.ceil(need / EMB_CHUNK)}번)` : '모두 준비됐어요';
  }

  async function embedAll() {
    const btn = $('sim-batch');
    const msg = $('sim-msg');
    if (embBatch) { embBatch.stop = true; btn.textContent = '멈추는 중…'; return; }
    if (!gm.apiKey) { msg.textContent = '아래 "Gemini (AI 기능)" 칸에 API 키를 먼저 넣어 주세요.'; L_openGm(); return; }
    const ids = needEmb().map(s => s.id);
    if (!ids.length) return;
    embBatch = { stop: false };
    btn.textContent = '멈추기';
    const chunks = Math.ceil(ids.length / EMB_CHUNK);
    let done = 0;
    let err = '';
    for (let c = 0; c < chunks && !embBatch.stop; c++) {
      const recs = ids.slice(c * EMB_CHUNK, (c + 1) * EMB_CHUNK).map(id => state.all.find(x => x.id === id)).filter(Boolean);
      msg.textContent = `준비하는 중 (${c + 1}/${chunks}묶음)… 이 페이지를 닫지 마세요.`;
      let tries = 0;
      while (!embBatch.stop) {
        try {
          const vecs = await AILGemini.embed(recs.map(AILSimilar.embText), { apiKey: gm.apiKey }, 'RETRIEVAL_DOCUMENT');
          for (let i = 0; i < recs.length; i++) {
            if (!vecs[i] || !vecs[i].length) continue;
            const fields = { emb: vecs[i], embModel: AILGemini.EMBED_MODEL, embSig: AILSimilar.embSig(recs[i]) };
            if (await AILDB.patch(recs[i].id, fields)) { Object.assign(recs[i], fields); done++; }
          }
          break;
        } catch (e) {
          if (e && e.status === 429 && tries++ < 3) {
            msg.textContent = `무료 한도에 걸려서 1분 쉬는 중이에요 (${c + 1}/${chunks}묶음)…`;
            await wait(60000);
            continue;
          }
          err = String(e && e.message || e);
          break;
        }
      }
      renderSimInfo();
      if (err) break;
      if (c < chunks - 1 && !embBatch.stop) await wait(5000);
    }
    const stopped = embBatch.stop;
    embBatch = null;
    msg.textContent = `기록 ${done}개를 준비했어요.` + (err ? ` 멈춘 이유: ${err}` : (stopped ? ' (중간에 멈춤)' : ''));
    renderSimInfo();
    if (state.openId) openDetail(state.openId, true);
  }

  // ───────── 확장 프로그램 다시 불러오기 ─────────
  function reloadExtension() {
    const btn = $('reload-ext');
    btn.disabled = true;
    $('reload-msg').textContent = '다시 불러오는 중이에요. 이 페이지는 잠깐 닫혔다가 다시 열려요.';
    chrome.runtime.sendMessage({ type: 'ail:reload' }).then(res => {
      if (res && res.ok === false) throw new Error(res.error);
    }).catch(e => {
      // 다시 불러오면서 연결이 끊기는 건 정상이라 무시. 진짜 오류만 보여 줌
      const m = String(e && e.message || e);
      if (/closed|disconnected|Receiving end/i.test(m)) return;
      btn.disabled = false;
      $('reload-msg').textContent = '다시 불러오지 못했어요: ' + m;
    });
  }

  // ───────── 기록 동기화 ─────────
  function renderSync(job) {
    const running = !!job && job.status === 'running';
    $('sync-start').hidden = running;
    $('sync-all').hidden = running;
    $('sync-stop').hidden = !running;
    $('sync-start').disabled = false;
    $('sync-all').disabled = false;
    $('sync-auto-now').disabled = running;
    if (!job) { $('sync-msg').textContent = ''; return; }
    const nums = `새로 저장 ${job.saved || 0}개` + (job.updated ? `, 새 질문 추가 ${job.updated}개` : '') +
      (job.failed ? `, 실패 ${job.failed}개` : '') + (job.skipped ? `, 이미 있음 ${job.skipped}개` : '');
    if (running && job.auto) {
      $('sync-msg').textContent = `자동 동기화 중: ${job.now || ''}. ${nums}. 작은 창은 끝나면 저절로 닫혀요.`;
    } else if (running) {
      const where = job.limit
        ? `${job.processed || 0}/${job.limit}`
        : `끝까지` + (job.total ? `, 목록 ${job.pos || 0}/${job.total}번째` : '');
      $('sync-msg').textContent = `동기화 중 (${where}): ${job.now || ''}. ${nums}. 구글 탭은 닫지 말고 화면에 띄워 두세요.`;
    } else if (job.status === 'done') {
      if (!job.auto) $('sync-start').textContent = job.reachedEnd ? '처음부터 다시 확인' : '20개 더 가져오기';
      $('sync-msg').textContent = (job.auto ? '자동 동기화 끝: ' : '동기화 끝: ') + `${nums}.` +
        (job.reachedEnd ? ' 기록 목록 끝까지 확인했어요.' : job.caughtUp ? ' 새 대화는 다 가져왔어요.' : '');
    } else if (job.status === 'error') {
      $('sync-msg').textContent = '동기화하지 못했어요: ' + (job.error || '');
    } else {
      $('sync-msg').textContent = `${job.now || '멈췄어요'}. ${nums}.`;
    }
  }

  // limit 0 = 기록 목록 끝까지
  async function startSync(limit) {
    $('sync-start').disabled = true;
    $('sync-all').disabled = true;
    const res = await chrome.runtime.sendMessage({ type: 'ail:sync-start', limit })
      .catch(e => ({ ok: false, error: String(e && e.message || e) }));
    if (!res || !res.ok) {
      $('sync-start').disabled = false;
      $('sync-all').disabled = false;
      $('sync-msg').textContent = '시작하지 못했어요: ' + ((res && res.error) || '');
    }
  }

  // ───────── 자동 동기화 표시 (0.3.1) ─────────
  let syncInfo = null;

  function syncTimeAt(base, hhmm, addDays) {
    const [h, m] = (hhmm || '12:00').split(':').map(Number);
    const d = new Date(base);
    d.setHours(h || 0, m || 0, 0, 0);
    d.setDate(d.getDate() + addDays);
    return d.getTime();
  }

  function renderSyncInfo() {
    const info = syncInfo || {};
    const on = $('set-autosync').checked;
    const time = $('set-synctime').value || '12:00';
    const rows = [];
    if (info.at) {
      rows.push(['마지막 동기화', `${fmtTime(info.at)} (${info.auto ? '자동' : '직접'})`]);
      rows.push(['결과', info.error
        ? info.error
        : `새로 저장 ${info.saved || 0}개` + (info.updated ? `, 새 질문 추가 ${info.updated}개` : '') +
          (info.failed ? `, 실패 ${info.failed}개` : '')]);
    } else {
      rows.push(['마지막 동기화', '아직 없어요']);
    }
    if (on) {
      const now = Date.now();
      let due = syncTimeAt(now, time, 0);
      if (due > now) due = syncTimeAt(now, time, -1); // 가장 최근에 지나간 예정 시각
      const next = syncTimeAt(due, time, 1);
      const tried = info.autoTriedAt && info.autoTriedAt >= due;
      let text;
      if ((info.autoOkAt && info.autoOkAt >= due) || (tried && (info.autoTries || 0) >= 3)) text = fmtTime(next);
      else if (tried && now - info.autoTriedAt < 3600000) text = `${fmtTime(info.autoTriedAt + 3600000)} (다시 시도)`;
      else text = '곧 (몇 분 안에)';
      rows.push(['다음 자동 동기화', text]);
    }
    $('sy-info').innerHTML = rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');
  }

  async function autoSyncNow() {
    $('sync-auto-now').disabled = true;
    $('sy-msg').textContent = '작은 창을 여는 중…';
    const res = await chrome.runtime.sendMessage({ type: 'ail:sync-start', auto: true })
      .catch(e => ({ ok: false, error: String(e && e.message || e) }));
    if (!res || !res.ok) {
      $('sync-auto-now').disabled = false;
      $('sy-msg').textContent = '시작하지 못했어요: ' + ((res && res.error) || '');
    } else {
      $('sy-msg').textContent = '화면 구석의 작은 창에서 동기화하고 있어요. 진행 상황은 왼쪽 "기록 동기화" 아래에 나와요.';
    }
  }

  chrome.storage.local.get('syncInfo').then(r => { syncInfo = (r && r.syncInfo) || null; renderSyncInfo(); });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.syncInfo) { syncInfo = changes.syncInfo.newValue || null; renderSyncInfo(); }
    if (changes.syncJob) renderSync(changes.syncJob.newValue);
    if (changes.backupInfo || changes.backupJob) {
      if (changes.backupInfo) bk.info = changes.backupInfo.newValue || null;
      if (changes.backupJob) bk.job = changes.backupJob.newValue || null;
      renderBackup();
    }
  });
  chrome.storage.local.get('syncJob').then(r => renderSync(r && r.syncJob));

  // ───────── 이벤트 ─────────
  let searchT = null;
  $('q').addEventListener('input', e => {
    clearTimeout(searchT);
    searchT = setTimeout(() => { state.q = e.target.value.trim(); renderReview(); renderList(); }, 120);
  });

  document.addEventListener('click', e => {
    const sh = e.target.closest('[data-shelf]');
    if (sh) { selectShelf(sh.dataset.shelf); return; }
    // body에도 data-view가 있어서(화면 표시용) 버튼만 봄. 안 그러면 빈 곳을 눌러도 도서관으로 돌아감 (0.4.3에서 고침)
    const v = e.target.closest('button[data-view], a[data-view]');
    if (v) showView(state.view === v.dataset.view && v.dataset.view !== 'library' ? 'library' : v.dataset.view);
  });

  $('trash-list').addEventListener('click', e => {
    const r = e.target.closest('[data-restore]');
    if (r) { restoreFromTrash(r.dataset.restore); return; }
    const p = e.target.closest('[data-purge]');
    if (p) {
      const s = state.trash.find(x => x.id === p.dataset.purge);
      if (s && confirm(`"${s.title.slice(0, 40)}" 기록을 완전히 지울까요? 되돌릴 수 없어요.`)) purgeFromTrash([s.id]);
    }
  });
  $('trash-empty').addEventListener('click', () => {
    if (confirm(`휴지통의 기록 ${state.trash.length}개를 모두 완전히 지울까요? 되돌릴 수 없어요.`)) purgeFromTrash(null);
  });
  $('toast-undo').addEventListener('click', () => {
    const f = toastUndo;
    $('toast').hidden = true;
    toastUndo = null;
    if (f) f();
  });
  $('backup-now').addEventListener('click', backupNow);
  $('set-backup').addEventListener('change', () => { saveSettings(); renderBackup(); });
  $('set-autosync').addEventListener('change', () => {
    $('set-synctime').disabled = !$('set-autosync').checked;
    saveSettings(); renderSyncInfo();
  });
  $('set-synctime').addEventListener('change', () => {
    if ($('set-synctime').value) { saveSettings(); renderSyncInfo(); }
  });
  $('sync-auto-now').addEventListener('click', autoSyncNow);
  $('set-recall').addEventListener('change', () => {
    $('set-recall-level').disabled = $('set-recall-gemini').disabled = !$('set-recall').checked;
    saveSettings();
  });
  $('set-recall-level').addEventListener('change', saveSettings);
  $('set-recall-gemini').addEventListener('change', saveSettings);

  // 주제 서가
  try { if (localStorage.getItem('ail-topics-open') === '0') $('topics-box').open = false; } catch (e) { /* 없어도 됨 */ }
  $('topics-box').addEventListener('toggle', () => {
    try { localStorage.setItem('ail-topics-open', $('topics-box').open ? '1' : '0'); } catch (e) { /* 없어도 됨 */ }
  });
  $('topic-edit').addEventListener('click', () => {
    showView('settings');
    if (window.AILSettings) AILSettings.open('panel-topics');
    $('panel-topics').scrollIntoView({ block: 'start' });
  });
  $('tp-save').addEventListener('click', () => saveTopics(AILTopics.parse($('tp-text').value)));
  $('tp-reset').addEventListener('click', () => {
    if (confirm(`주제 목록을 기본 주제 ${AILTopics.DEFAULT_TOPICS.length}개로 되돌릴까요? 기록은 지워지지 않아요.`)) saveTopics(AILTopics.DEFAULT_TOPICS);
  });
  $('tp-batch').addEventListener('click', classifyAll);
  $('tp-redo').addEventListener('change', renderBatchButton);
  $('sim-batch').addEventListener('click', embedAll);

  // 말로 찾기
  $('sem-go').addEventListener('click', semGo);
  $('sem-list').addEventListener('click', e => {
    const card = e.target.closest('.card');
    if (card) openDetail(card.dataset.id);
  });
  $('q').addEventListener('keydown', e => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
    clearTimeout(searchT);
    state.q = e.target.value.trim();
    renderReview();
    renderList();
    semGo();
  });

  // 정리 노트
  $('nt-make').addEventListener('click', () => {
    const v = $('nt-src').value;
    const i = v.indexOf(':');
    if (i > 0) makeNote(v.slice(0, i), v.slice(i + 1));
  });
  $('nt-list').addEventListener('click', e => {
    const b = e.target.closest('[data-note]');
    if (b) openNote(b.dataset.note);
  });
  $('nt-view').addEventListener('click', e => {
    const b = e.target.closest('[data-open]');
    if (b) openDetail(b.dataset.open);
  });
  $('nt-back').addEventListener('click', () => { noteOpen = null; renderNotes(); });
  $('nt-redo').addEventListener('click', () => {
    const n = state.notes.find(x => x.id === noteOpen);
    if (n) { $('nt-meta').textContent = '다시 만드는 중이에요 (30초쯤 걸려요)…'; makeNote(n.kind, n.key); }
  });
  $('nt-copy').addEventListener('click', async () => {
    const n = state.notes.find(x => x.id === noteOpen);
    if (!n) return;
    try { await navigator.clipboard.writeText(noteMarkdown(n)); toast('노트를 마크다운으로 복사했어요.'); } catch (e) { toast('복사하지 못했어요.'); }
  });
  $('nt-del').addEventListener('click', async () => {
    const n = state.notes.find(x => x.id === noteOpen);
    if (!n || !confirm(`"${n.title}" 노트를 지울까요? 원본 기록은 그대로 있어요.`)) return;
    await AILDB.removeNote(n.id);
    state.notes = state.notes.filter(x => x.id !== n.id);
    noteOpen = null;
    renderNotes();
  });
  $('note-here').addEventListener('click', () => {
    const key = state.shelf.slice(6);
    const id = noteId('topic', key);
    noteOpen = state.notes.some(n => n.id === id) ? id : null;
    showView('notes');
    if (!noteOpen) { $('nt-src').value = 'topic:' + key; makeNote('topic', key); }
  });
  $('d-sim-list').addEventListener('click', e => {
    const b = e.target.closest('[data-open]');
    if (!b) return;
    openDetail(b.dataset.open);
    $('drawer').querySelector('.sheet').scrollTop = 0;
  });
  $('d-topic').addEventListener('change', async e => {
    const v = e.target.value;
    const s = await patchOpen({ topic: v || null, topicBy: 'user' });
    if (!s) return;
    renderDetailTopic(s);
    renderCounts();
    renderList();
    renderBatchButton();
  });

  $('period').addEventListener('change', e => { state.period = e.target.value; renderList(); });
  $('sort').addEventListener('change', e => { state.sort = e.target.value; renderList(); });

  $('list').addEventListener('click', e => {
    if (e.target.closest('[data-rest]')) { state.showRest = !state.showRest; renderList(); return; }
    const card = e.target.closest('.card');
    if (!card) return;
    if (state.sel) {
      // 고르는 중: 누르면 고르기/빼기
      const id = card.dataset.id;
      if (state.sel.has(id)) state.sel.delete(id); else state.sel.add(id);
      selDraft = null;
      renderSel();
      return;
    }
    openDetail(card.dataset.id);
  });

  $('rv-start').addEventListener('click', startStudy);
  $('rv-cards').addEventListener('click', makeDueCards);
  $('d-card-make').addEventListener('click', makeDetailCard);
  $('gm-save').addEventListener('click', saveGemini);
  $('gm-key').addEventListener('keydown', e => { if (e.key === 'Enter') saveGemini(); });
  $('gm-model').addEventListener('keydown', e => { if (e.key === 'Enter') saveGemini(); });
  $('s-reveal').addEventListener('click', reveal);
  $('s-check').addEventListener('click', checkAnswer);
  // 채점 버튼·그만하기·빼기 등은 lib-study.js (0.4.2)

  $('d-review-toggle').addEventListener('click', async () => {
    const s = state.all.find(x => x.id === state.openId);
    if (!s) return;
    const rec = await AILDB.setReviewOff(s.id, !AILDB.reviewOf(s).off);
    if (rec) s.review = rec.review;
    openDetail(s.id, true);
    renderReview();
    renderStats();
    renderList();
    chrome.runtime.sendMessage({ type: 'ail:recount' }).catch(() => {});
  });

  $('drawer').addEventListener('click', e => { if (e.target.closest('[data-close]')) closeDetail(); });

  $('d-fav').addEventListener('click', async () => {
    const s = state.all.find(x => x.id === state.openId);
    if (!s) return;
    await patchOpen({ favorite: !s.favorite });
    openDetail(s.id, true);
    renderCounts();
    renderList();
  });

  $('d-del').addEventListener('click', async () => {
    if (state.openId) moveToTrash(state.openId);
  });

  $('d-tag-in').addEventListener('keydown', async e => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    const s = state.all.find(x => x.id === state.openId);
    const v = e.target.value.trim().replace(/^#+/, '').replace(/\s+/g, ' ').slice(0, 30);
    if (!s || !v) return;
    if (!(s.tags || []).some(t => t.toLowerCase() === v.toLowerCase())) {
      await patchOpen({ tags: [...(s.tags || []), v].slice(0, 30) });
      renderTags(s);
      renderList();
    }
    e.target.value = '';
  });

  $('d-tags').addEventListener('click', async e => {
    const b = e.target.closest('[data-untag]');
    if (!b) return;
    const s = state.all.find(x => x.id === state.openId);
    if (!s) return;
    const tags = (s.tags || []).filter((_, i) => i !== +b.dataset.untag);
    await patchOpen({ tags });
    renderTags(s);
    renderList();
  });

  let memoT = null;
  $('d-memo').addEventListener('input', e => {
    clearTimeout(memoT);
    $('d-memo-st').textContent = '';
    const v = e.target.value;
    memoT = setTimeout(async () => {
      await patchOpen({ memo: v });
      $('d-memo-st').textContent = '메모를 저장했어요';
    }, 600);
  });

  $('set-auto').addEventListener('change', saveSettings);
  $('set-btn').addEventListener('change', saveSettings);
  $('set-claude').addEventListener('change', saveSettings);
  $('set-gemini').addEventListener('change', saveSettings);
  $('export').addEventListener('click', exportBackup);
  $('reload-ext').addEventListener('click', reloadExtension);
  $('sync-start').addEventListener('click', () => startSync(20));
  $('sync-all').addEventListener('click', () => startSync(0));
  $('sync-stop').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'ail:sync-stop' }).catch(() => {}));
  $('import').addEventListener('change', e => {
    const f = e.target.files && e.target.files[0];
    if (f) importBackup(f);
    e.target.value = '';
  });

  document.addEventListener('keydown', e => {
    if (!$('study').hidden) return; // 복습 화면 단축키는 lib-study.js (e.code 기준, 0.4.2)
    if (e.key === 'Escape' && !$('drawer').hidden) { closeDetail(); return; }
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
    if (e.key === 'Escape' && state.view !== 'library' && !typing) { showView('library'); return; }
    if (e.key === '/' && !typing && $('drawer').hidden) { e.preventDefault(); showView('library'); $('q').focus(); }
  });

  // ───────── AI 비서 (0.3.16) ─────────
  // 키가 없어도: 복습·기간 질문은 바로 답하고, 나머지는 낱말 조각 검색으로 관련 기록을 보여 줌 (무료).
  // 키가 있으면: 관련 기록을 6개 골라 Gemini가 그걸 근거로 답함 (질문 1번에 호출 1번 + 뜻 검색 준비돼 있으면 임베딩 1번).
  const chat = { log: [], busy: false, sugg: null };
  function greeting() {
    const h = new Date().getHours();
    return h < 5 ? '늦은 밤이에요' : h < 11 ? '좋은 아침이에요' : h < 17 ? '좋은 오후예요' : '좋은 저녁이에요';
  }
  function heroLine() {
    const due = dueList().length;
    const week = state.all.filter(s => s.createdAt >= startOfWeek(Date.now())).length;
    if (!state.all.length) return '아직 모인 기록이 없어요. 구글 AI 모드에서 하나 물어보세요.';
    if (due) return `오늘 다시 볼 기록이 ${due}개 기다려요`;
    if (week) return `이번 주에 ${week}개를 새로 알게 됐어요`;
    return `지금까지 ${state.all.length}개의 질문을 모았어요`;
  }
  function renderHero() {
    const h = new Date().getHours();
    $('hero-ico').textContent = dueList().length ? '🔁' : h < 5 ? '🌙' : h < 11 ? '☀️' : h < 17 ? '😊' : '🌆';
    $('hero-hi').textContent = greeting();
    $('hero-line').textContent = heroLine();
    if (state.view === 'chat') renderChat();
  }
  function topTopic() {
    const cnt = new Map();
    for (const s of state.all) { const t = topicOf(s); if (t.name) cnt.set(t.name, (cnt.get(t.name) || 0) + 1); }
    return [...cnt].sort((a, b) => b[1] - a[1])[0];
  }
  function chatSuggestions() {
    const out = [];
    if (dueList().length) out.push('오늘 복습할 거 뭐 있어?');
    out.push('이번 주에 뭐 물어봤지?');
    // 0.4.20: 확인한 관심사가 있으면 그걸로, 없으면 기록이 가장 많은 주제로
    const it = window.AILInterestsUI && AILInterestsUI.pick();
    const tt = it ? null : topTopic();
    if (it) out.push(`${it} 기록 정리해 줘`);
    else if (tt) out.push(`${tt[0]} 기록 정리해 줘`);
    const recent = state.all.slice().sort((a, b) => b.createdAt - a.createdAt)[Math.floor(Math.random() * Math.min(5, state.all.length))];
    if (recent) out.push(`${String(recent.title).slice(0, 18)} 다시 알려 줘`);
    return out.slice(0, 4);
  }

  // 관련 기록 찾기: 뜻(임베딩, 키와 준비가 있을 때) + 낱말 조각
  async function chatFind(q, n, signal) {
    let qEmb = null;
    const ready = gm.apiKey && state.all.some(s => AILSimilar.hasEmb(s, AILGemini.EMBED_MODEL));
    if (ready) {
      qEmb = semEmbCache.get(q);
      if (!qEmb) {
        // 뜻 검색은 덤이라 10초만 기다림 (안 되면 낱말 검색만으로)
        try { [qEmb] = await AILGemini.embed([q], { apiKey: gm.apiKey, signal, timeout: 10000 }, 'RETRIEVAL_QUERY'); semEmbCache.set(q, qEmb); } catch (e) { qEmb = null; }
      }
    }
    const byWords = AILSimilar.search(q, state.all, { n, wordIndex: getWordIdx() }).items;
    const byEmb = qEmb ? AILSimilar.search(q, state.all, { n, qEmb, model: AILGemini.EMBED_MODEL }).items : [];
    const seen = new Set();
    const out = [];
    // 뜻으로 찾은 것과 낱말로 찾은 것을 번갈아 섞기
    for (let i = 0; i < n && out.length < n; i++) {
      for (const x of [byEmb[i], byWords[i]]) if (x && !seen.has(x.rec.id) && out.length < n) { seen.add(x.rec.id); out.push(x.rec); }
    }
    // 제목에 검색어가 그대로 있으면 맨 앞으로
    const low = q.toLowerCase().replace(/\s*(다시 알려 줘|기록 정리해 줘)$/, '');
    const exact = state.all.find(s => low.length >= 4 && String(s.title || '').toLowerCase().includes(low));
    if (exact && !seen.has(exact.id)) out.unshift(exact);
    else if (exact) { out.splice(out.indexOf(exact), 1); out.unshift(exact); }
    return out.slice(0, n);
  }

  function recLine(s) {
    const t = s.summary || plain((s.turns && s.turns[0] && s.turns[0].a) || '').slice(0, 90);
    return t;
  }

  // 키 없이 바로 답할 수 있는 질문
  function localAnswer(q) {
    if (/복습|다시 볼|외울/.test(q)) {
      const due = dueList();
      return due.length
        ? { text: `오늘 다시 볼 기록이 **${due.length}개** 있어요. 잊어버리기 딱 좋은 때라 지금 보면 오래 기억에 남아요.`, ids: due.slice(0, 6).map(s => s.id), action: 'study' }
        : { text: '오늘은 복습할 기록이 없어요. 내일 다시 알려 드릴게요 🙌', ids: [] };
    }
    const m = q.match(/(오늘|어제|이번\s*주|지난\s*주|이번\s*달)/);
    if (m && /(물어|검색|찾|궁금|뭐|무엇|기록)/.test(q)) {
      const now = Date.now();
      const key = m[1].replace(/\s+/g, '');
      const range = {
        오늘: [startOfDay(now), Infinity],
        어제: [startOfDay(now) - DAY, startOfDay(now)],
        이번주: [startOfWeek(now), Infinity],
        지난주: [startOfWeek(now) - 7 * DAY, startOfWeek(now)],
        이번달: [startOfMonth(now), Infinity],
      }[key];
      const list = state.all.filter(s => s.createdAt >= range[0] && s.createdAt < range[1]).sort((a, b) => b.createdAt - a.createdAt);
      if (!list.length) return { text: `${m[1]}에는 저장된 기록이 없어요.`, ids: [] };
      const cnt = new Map();
      for (const s of list) { const t = topicOf(s).name || '기타'; cnt.set(t, (cnt.get(t) || 0) + 1); }
      const tops = [...cnt].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([t, c]) => `${t} ${c}개`).join(', ');
      return { text: `${m[1]}에 **${list.length}개**를 물어봤어요. 많이 궁금해한 건 ${tops}예요.`, ids: list.slice(0, 6).map(s => s.id) };
    }
    return null;
  }

  // 0.4.7: 답을 기다리는 중에 멈추기 → 내 질문을 입력창으로 돌려놓아 고쳐서 다시 보내기
  function chatStop() {
    if (!chat.busy || !chat.ctrl) return;
    chat.ctrl.abort();
  }
  // 내 마지막 질문(과 그 답)을 지우고 입력창으로
  function chatEditLast() {
    if (chat.busy) return;
    let k = chat.log.length - 1;
    while (k >= 0 && chat.log[k].role !== 'me') k--;
    if (k < 0) return;
    const text = chat.log[k].text;
    chat.log.splice(k);
    renderChat();
    const t = $('ch-in');
    t.value = text;
    autoGrow();
    t.focus();
    t.setSelectionRange(text.length, text.length);
  }
  // 오류 난 답을 지우고 같은 질문 다시 보내기
  function chatRetry() {
    if (chat.busy) return;
    let k = chat.log.length - 1;
    while (k >= 0 && chat.log[k].role !== 'me') k--;
    if (k < 0) return;
    const text = chat.log[k].text;
    chat.log.splice(k);
    chatSend(text);
  }

  async function chatSend(text) {
    text = String(text || '').trim();
    if (!text || chat.busy) return;
    $('ch-in').value = '';
    autoGrow();
    const history = chat.log.slice(-6);
    chat.log.push({ role: 'me', text });
    chat.sugg = null;
    const local = localAnswer(text);
    if (local) { chat.log.push({ role: 'ai', ...local }); renderChat(); return; }
    chat.busy = true;
    const ctrl = chat.ctrl = new AbortController();
    chat.status = '';
    chat.t0 = Date.now();
    chat.log.push({ role: 'ai', pending: true });
    renderChat();
    // 기다린 시간 표시 (몇 초째인지, 무슨 일 중인지)
    const tick = setInterval(() => {
      const el = $('ch-wait-sec');
      if (el) el.textContent = Math.floor((Date.now() - chat.t0) / 1000) + '초';
    }, 1000);
    ctrl.signal.addEventListener('abort', () => clearInterval(tick));
    let msg;
    try {
      const recs = await chatFind(text, 6, ctrl.signal);
      if (ctrl.signal.aborted) throw Object.assign(new Error('멈췄어요.'), { aborted: true });
      const wantHint = !!HUI('wants', text);
      if (gm.apiKey) {
        const r = await AILGemini.askRecords(text, recs, history, {
          apiKey: gm.apiKey, model: gm.model || AILGemini.DEFAULT_MODEL, signal: ctrl.signal, timeout: 40000,
          onStatus: t => { chat.status = t; const el = $('ch-wait-msg'); if (el) el.textContent = t; },
        }, { hint: wantHint });
        msg = { role: 'ai', text: r.answer, ids: recs.map(s => s.id), refs: true, followups: r.followups };
        msg.hint = wantHint ? HUI('make', text, recs, r) || null : null;
        if (!msg.hint) msg.text += HUI('asOfNote', recs, r) || '';
      } else if (recs.length) {
        msg = { role: 'ai', text: `내 기록에서 관련 있어 보이는 걸 **${recs.length}개** 찾았어요. 눌러서 열어 보세요.\n(설정에서 Gemini 키를 넣으면 기록을 읽고 직접 정리해서 답해 드려요.)`, ids: recs.map(s => s.id) };
        msg.hint = wantHint ? HUI('make', text, recs, null) || null : null;
        if (!msg.hint) msg.text += HUI('asOfNote', recs, null) || '';
      } else {
        msg = { role: 'ai', text: '기록에서 비슷한 걸 못 찾았어요. 구글 AI 모드에서 처음 물어보면 다음부터는 제가 기억해 둘게요.', ids: [], google: text };
      }
    } catch (e) {
      msg = (e && e.aborted) || ctrl.signal.aborted ? null
        : { role: 'ai', text: '앗, 답을 만들지 못했어요. ' + (e && e.message || e), ids: [], error: true };
    }
    clearInterval(tick);
    if (msg && !msg.error && gm.apiKey) {
      const used = AILGemini.lastModel();
      if (used && used !== (gm.model || AILGemini.DEFAULT_MODEL)) msg.via = used;
    }
    if (chat.ctrl !== ctrl) return; // 이미 다른 질문으로 넘어감
    chat.busy = false;
    chat.ctrl = null;
    if (!msg) {
      // 멈춤: 기다리던 답을 지우고 내 질문은 입력창으로 (고쳐서 다시 보내기)
      chat.log.pop();
      chatEditLast();
      toast('멈췄어요. 고쳐서 다시 보내 보세요.');
      return;
    }
    chat.log[chat.log.length - 1] = msg;
    renderChat();
  }

  function chatMsgHtml(m, i) {
    if (m.role === 'me') {
      // 마지막 내 질문에는 고치기 버튼 (답을 지우고 입력창으로)
      const last = !chat.busy && !chat.log.slice(i + 1).some(x => x.role === 'me');
      return `<li class="msg me">${last ? '<button type="button" class="msg-edit" data-chat="edit" title="질문 고쳐서 다시 보내기">✏️ 고치기</button>' : ''}<div class="bubble">${esc(m.text)}</div></li>`;
    }
    if (m.pending) {
      const sec = Math.floor((Date.now() - (chat.t0 || Date.now())) / 1000);
      return `<li class="msg ai"><div class="avatar" aria-hidden="true">🤖</div><div class="msg-main">
        <div class="bubble typing" aria-label="생각하는 중"><span></span><span></span><span></span></div>
        <p class="ch-wait"><span id="ch-wait-msg">${esc(chat.status || '내 기록을 읽고 답을 만드는 중…')}</span> · <span id="ch-wait-sec">${sec}초</span> · 멈추려면 ■ 또는 Esc</p></div></li>`;
    }
    // 힌트 모드: 답을 보기 전에는 맥락·단서만 (근거 카드·이어 묻기도 숨김)
    if (m.hint && !m.hint.end && window.AILHint) {
      return `<li class="msg ai hint"><div class="avatar" aria-hidden="true">🤖</div><div class="msg-main">${HUI('pendingHtml', m, i)}</div></li>`;
    }
    const ids = (m.ids || []).filter(id => state.all.some(s => s.id === id));
    let body = (m.hint && m.hint.end ? HUI('doneLine', m) || '' : '') + renderMd(m.text);
    if (m.refs) body = linkRefs(body, m.ids || []);
    const cards = ids.length ? `<div class="msg-cards">${ids.map((id, k) => {
      const s = state.all.find(x => x.id === id);
      return `<button type="button" class="msg-card" data-open="${esc(id)}">
        <span class="mc-top">${m.refs ? `<b>${k + 1}</b>` : ''}<span>${esc(fmtDate(s.createdAt))}</span>${s.type !== 'text' ? `<span>${esc(TYPE_LABEL[s.type] || '')}</span>` : ''}</span>
        <span class="mc-title">${esc(s.title)}</span>
        <span class="mc-line">${esc(recLine(s))}</span></button>`;
    }).join('')}</div>` : '';
    const acts = [];
    if (m.action === 'study') acts.push('<button type="button" class="primary" data-chat="study">지금 복습 시작</button>');
    if (m.error && i === chat.log.length - 1) acts.push('<button type="button" class="primary" data-chat="retry">↻ 다시 보내기</button>');
    if (m.google) acts.push(`<a class="primary" target="_blank" rel="noopener" href="https://www.google.com/search?udm=50&q=${encodeURIComponent(m.google)}">구글 AI 모드에서 물어보기 ↗</a>`);
    const fol = (i === chat.log.length - 1 && (m.followups || []).length)
      ? `<div class="msg-fol">${m.followups.map(f => `<button type="button" data-ask="${esc(f)}">${esc(f)}</button>`).join('')}</div>` : '';
    return `<li class="msg ai${m.error ? ' err' : ''}"><div class="avatar" aria-hidden="true">🤖</div>
      <div class="msg-main"><div class="bubble md">${body}</div>${m.via ? `<p class="ch-wait">기본 모델이 바빠서 ${esc(m.via)}로 답했어요</p>` : ''}${cards}${acts.length ? `<div class="msg-acts">${acts.join('')}</div>` : ''}${fol}</div></li>`;
  }

  function renderChat() {
    const empty = !chat.log.length;
    $('view-chat').classList.toggle('started', !empty);
    $('ch-hi').textContent = greeting();
    $('ch-sub').textContent = state.all.length
      ? `기록 ${state.all.length}개를 알고 있어요. ${heroLine()}.`.replace(/\.\.$/, '.')
      : '아직 기록이 없어요.';
    $('ch-log').innerHTML = chat.log.map(chatMsgHtml).join('');
    if (!chat.sugg) chat.sugg = chatSuggestions();
    $('ch-sugg').innerHTML = (empty ? chat.sugg : []).map(t => `<button type="button" data-ask="${esc(t)}">${esc(t)}</button>`).join('');
    // 기다리는 동안 보내기 버튼 → 멈추기 버튼
    const send = $('ch-send');
    send.classList.toggle('stop', chat.busy);
    send.textContent = chat.busy ? '■' : '↑';
    send.setAttribute('aria-label', chat.busy ? '멈추기' : '보내기');
    send.title = chat.busy ? '멈추기 (Esc)' : '보내기';
    $('ch-foot').textContent = gm.apiKey
      ? '✦ Gemini가 내 기록을 근거로 답해요. 번호를 누르면 원본 기록이 열려요.'
      : '키 없이도 기록을 찾아 드려요. 설정에서 Gemini 키를 넣으면 직접 정리해서 답해요.';
    const last = $('ch-log').lastElementChild;
    if (last) last.scrollIntoView({ block: 'end', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    // 0.4.18: 대화가 바뀔 때마다 저장 (기다리는 중이면 lib-chats가 건너뜀)
    CHUI('changed');
  }

  function autoGrow() {
    const t = $('ch-in');
    t.style.height = 'auto';
    t.style.height = Math.min(160, t.scrollHeight) + 'px';
    t.style.overflowY = t.scrollHeight > 160 ? 'auto' : 'hidden';
  }
  $('ch-form').addEventListener('submit', e => { e.preventDefault(); if (chat.busy) chatStop(); else chatSend($('ch-in').value); });
  $('ch-in').addEventListener('input', autoGrow);
  $('ch-in').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!chat.busy) chatSend($('ch-in').value); }
    // 기다리는 중 Esc = 멈추기 (도서관으로 돌아가지 않게)
    else if (e.key === 'Escape' && chat.busy) { e.preventDefault(); e.stopPropagation(); chatStop(); }
    // 입력창이 비어 있을 때 ↑ = 마지막 질문 고치기
    else if (e.key === 'ArrowUp' && !e.target.value && !chat.busy) { e.preventDefault(); chatEditLast(); }
  });
  $('view-chat').addEventListener('click', e => {
    const a = e.target.closest('[data-ask]');
    if (a) { chatSend(a.dataset.ask); return; }
    const h = e.target.closest('[data-hint]');
    if (h) { HUI('act', chat.log[+h.dataset.i], h.dataset.hint); renderChat(); return; }
    const o = e.target.closest('[data-open]');
    if (o) { openDetail(o.dataset.open); return; }
    if (e.target.closest('[data-chat="study"]')) startStudy();
    if (e.target.closest('[data-chat="edit"]')) chatEditLast();
    if (e.target.closest('[data-chat="retry"]')) chatRetry();
  });

  // 구글에서 새 기록이 저장되면 자동으로 새로고침
  chrome.runtime.onMessage.addListener(msg => {
    if (msg && msg.type === 'ail:changed' && !state.study) load();
  });

  // ───────── 시작 ─────────
  // ───────── 과제용 내보내기 (0.3.13) ─────────
  // 목록에서 "골라서 내보내기" → 기록을 눌러 고름 → 마크다운 파일 / 인쇄용 보기 / Gemini 보고서 초안
  const ymdOf = ts => AILObsidian.ymd(ts);
  let selDraft = null; // Gemini가 만든 초안 { title, body, ids }
  let selBusy = false;

  function setSelMode(on) {
    state.sel = on ? new Set() : null;
    selDraft = null;
    $('selbar').hidden = !on;
    $('sel-toggle').textContent = on ? '고르기 그만' : '여러 개 고르기';
    document.body.classList.toggle('selmode', on);
    renderList();
    renderSel();
  }
  function markSel() {
    if (!state.sel) return;
    document.querySelectorAll('#list .card').forEach(c => c.setAttribute('aria-pressed', String(state.sel.has(c.dataset.id))));
  }
  function renderSel() {
    if (!state.sel) return;
    $('sel-n').textContent = state.sel.size;
    const none = !state.sel.size;
    $('sel-md').disabled = $('sel-print').disabled = $('sel-off').disabled = $('sel-on').disabled = none;
    $('sel-draft').disabled = none || selBusy;
    $('sel-draft').hidden = !gm.apiKey;
    $('sel-md').textContent = selDraft ? '초안 마크다운 파일' : '마크다운 파일';
    $('sel-print').textContent = selDraft ? '초안 인쇄용 보기 (PDF)' : '인쇄용 보기 (PDF)';
    markSel();
  }
  const selRecs = () => state.all.filter(s => state.sel && state.sel.has(s.id)).sort((a, b) => a.createdAt - b.createdAt);

  // 출처 목록: 같은 주소는 한 번만, 확인한 날짜는 처음 본 날
  function sourceRows(recs) {
    const map = new Map();
    for (const r of recs) {
      for (const t of r.turns || []) {
        for (const s of t.sources || []) {
          if (!s.url) continue;
          const at = t.at || r.createdAt;
          const ex = map.get(s.url);
          if (!ex || at < ex.at) map.set(s.url, { site: hostOf(s.url), title: s.title || s.url, url: s.url, at });
        }
      }
    }
    return [...map.values()].sort((a, b) => a.at - b.at);
  }
  const cell = s => String(s || '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();

  function exportMarkdown(recs, topic, draft) {
    const now = Date.now();
    const out = [`# ${draft ? draft.title : (topic || 'AI 검색 기록 모음')}`, '',
      `> 만든 날: ${ymdOf(now)} · 기록 ${recs.length}개 · AI 검색 기록 도서관에서 내보냄`, ''];
    if (draft) {
      out.push(draft.body, '');
    } else {
      recs.forEach((r, i) => {
        out.push(`## ${i + 1}. ${r.title}`, '', `*${TYPE_LABEL[r.type] || ''} · ${ymdOf(r.createdAt)}${r.callNo ? ' · ' + r.callNo : ''}*`, '');
        if (r.summary) out.push(`**요약** ${r.summary}`, '');
        for (const t of r.turns || []) {
          out.push(`### Q. ${String(t.q || '').replace(/\s+/g, ' ')}`, '', String(t.a || '').replace(/^(#{1,4}) /gm, '#$1 ').trim(), '');
        }
        if (r.memo) out.push(`**내 메모** ${r.memo}`, '');
      });
    }
    // 참고한 AI 대화 (초안의 [1] 번호와 같은 순서)
    out.push('## 참고한 AI 대화', '', ...recs.map((r, i) => `${i + 1}. ${TYPE_LABEL[r.type] || 'AI'}, "${r.title}", ${ymdOf(r.createdAt)}${r.url ? `, ${r.url}` : ''}`), '');
    const rows = sourceRows(recs);
    if (rows.length) {
      out.push('## 출처', '', '| 사이트 | 제목 | 주소 | 확인한 날짜 |', '| --- | --- | --- | --- |',
        ...rows.map(s => `| ${cell(s.site)} | ${cell(s.title)} | ${cell(s.url)} | ${ymdOf(s.at)} |`), '');
    }
    return out.join('\n');
  }

  function downloadText(name, text) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  // 인쇄용 페이지: 새 탭에서 Ctrl+P → PDF로 저장 (확장 프로그램 페이지라 자동 인쇄 스크립트는 못 넣음)
  function printView(md, title) {
    const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
      body { max-width: 760px; margin: 32px auto; padding: 0 24px; font: 15px/1.75 "Noto Serif KR", "Batang", serif; color: #111; background: #fff; }
      h1 { font-size: 26px; margin: 0 0 8px; } h2 { font-size: 20px; margin: 32px 0 8px; border-bottom: 1px solid #ccc; padding-bottom: 4px; }
      h3 { font-size: 16px; margin: 22px 0 6px; } h4 { font-size: 15px; }
      blockquote { margin: 0 0 16px; padding: 4px 12px; border-left: 3px solid #bbb; color: #555; }
      table { border-collapse: collapse; width: 100%; font: 12px/1.5 "Malgun Gothic", sans-serif; } th, td { border: 1px solid #bbb; padding: 4px 6px; text-align: left; vertical-align: top; word-break: break-all; }
      pre { white-space: pre-wrap; background: #f4f4f4; padding: 8px; font-size: 12px; } a { color: #114; }
      .noprint { padding: 10px 14px; background: #fff6d6; border-radius: 8px; font: 14px/1.5 "Malgun Gothic", sans-serif; }
      @media print { .noprint { display: none; } body { margin: 0; } h2 { break-after: avoid; } }
    </style></head><body><p class="noprint"><b>Ctrl+P</b>(인쇄)를 누르고 대상에서 <b>PDF로 저장</b>을 고르면 PDF 파일이 돼요.</p>${renderMd(md)}</body></html>`;
    window.open(URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' })), '_blank');
  }

  const fileStamp = () => ymdOf(Date.now());
  function selOutput() {
    const recs = selDraft ? selDraft.ids.map(id => state.all.find(s => s.id === id)).filter(Boolean) : selRecs();
    const topic = $('sel-topic').value.trim();
    return { recs, md: exportMarkdown(recs, topic, selDraft), title: selDraft ? selDraft.title : (topic || 'AI 검색 기록 모음') };
  }

  async function selMakeDraft() {
    const recs = selRecs();
    if (!recs.length || selBusy) return;
    if (recs.length > 40) { $('sel-msg').textContent = '한 번에 40개까지만 초안으로 만들 수 있어요. 조금 빼 주세요.'; return; }
    selBusy = true;
    renderSel();
    $('sel-msg').textContent = `Gemini가 기록 ${recs.length}개로 보고서 초안을 쓰는 중이에요 (30초~1분)…`;
    try {
      const d = await AILGemini.draftReport(recs, $('sel-topic').value.trim(), { apiKey: gm.apiKey, model: gm.model || AILGemini.DEFAULT_MODEL });
      selDraft = { ...d, ids: recs.map(r => r.id) };
      $('sel-msg').textContent = `초안 "${d.title}"을 만들었어요. 아래 버튼으로 마크다운 파일이나 인쇄용(PDF)으로 받으세요. 꼭 직접 읽고 고쳐 쓰세요!`;
    } catch (e) {
      $('sel-msg').textContent = '초안을 만들지 못했어요: ' + String(e && e.message || e);
    } finally {
      selBusy = false;
      renderSel();
    }
  }

  $('sel-toggle').addEventListener('click', () => setSelMode(!state.sel));
  $('sel-cancel').addEventListener('click', () => setSelMode(false));
  $('sel-all').addEventListener('click', () => { filtered().forEach(s => state.sel.add(s.id)); selDraft = null; renderSel(); });
  $('sel-none').addEventListener('click', () => { state.sel.clear(); selDraft = null; renderSel(); });
  $('sel-topic').addEventListener('input', () => { if (selDraft) { selDraft = null; renderSel(); } });
  $('sel-md').addEventListener('click', () => {
    const o = selOutput();
    downloadText(`${fileStamp()} ${AILObsidian.safeName(o.title, 50)}.md`, o.md);
    $('sel-msg').textContent = '다운로드 폴더에 마크다운 파일을 저장했어요.';
  });
  $('sel-print').addEventListener('click', () => { const o = selOutput(); printView(o.md, o.title); });
  $('sel-draft').addEventListener('click', selMakeDraft);

  // ───────── 주간 리포트 (0.3.13) ─────────
  const WEEK_MS = 7 * 86400000;
  function mondayOf(ts) {
    const d = new Date(ts);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d.getTime();
  }
  let rpOpen = null;
  let rpBusy = false;

  async function buildReport(weekStart, useGemini) {
    const weekEnd = mondayOf(weekStart + WEEK_MS + 3600000); // 다음 주 월요일 (서머타임 없는 곳이라도 안전하게)
    const inWeek = ts => ts >= weekStart && ts < weekEnd;
    const recs = state.all.filter(s => inWeek(s.createdAt)).sort((a, b) => a.createdAt - b.createdAt);
    const followed = state.all.filter(s => !inWeek(s.createdAt) && (s.turns || []).some(t => t.at && inWeek(t.at)));
    const qCount = recs.reduce((n, s) => n + (s.turns || []).length, 0) +
      followed.reduce((n, s) => n + s.turns.filter(t => t.at && inWeek(t.at)).length, 0);
    const end = new Date(weekEnd - 1);
    const title = `주간 리포트 · ${fmtDate(weekStart)} ~ ${end.getMonth() + 1}월 ${end.getDate()}일`;
    const L = [`# ${title}`, ''];
    const sites = {};
    recs.forEach(s => { const k = TYPE_LABEL[s.type] || 'AI'; sites[k] = (sites[k] || 0) + 1; });
    L.push(`새 기록 **${recs.length}개** · 질문 **${qCount}개**` + (followed.length ? ` · 예전 기록에 이어 물어본 것 ${followed.length}개` : '') +
      (Object.keys(sites).length ? `  \n어디서: ${Object.entries(sites).map(([k, v]) => `${k} ${v}`).join(', ')}` : ''), '');

    // 많이 궁금해한 주제
    const tc = new Map();
    [...recs, ...followed].forEach(s => { const t = topicOf(s).name || '미분류'; tc.set(t, (tc.get(t) || 0) + 1); });
    const topTopics = [...tc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
    if (topTopics.length) L.push('## 많이 궁금해한 주제', '', ...topTopics.map(([t, n], i) => `${i + 1}. ${t} · ${n}개`), '');
    L.push(...(KUI('reportLines', recs) || [])); // 이번 주 분류 요약 (0.4.0, lib-kinds.js)

    // 핵심 요약
    let model = null;
    if (recs.length) {
      L.push('## 핵심 요약', '');
      let done = false;
      if (useGemini && gm.apiKey) {
        try {
          const pool = recs.slice(-40);
          const ints = window.AILInterests ? await AILInterests.load() : null; // 0.4.20 같은 호출로 관심사 짐작
          const sm = await AILGemini.weeklySummary(pool, { apiKey: gm.apiKey, model: gm.model || AILGemini.DEFAULT_MODEL }, { interests: ints });
          if (ints && sm.interests && sm.interests.length) {
            const got = AILInterests.addGuesses(ints, sm.interests);
            await AILInterests.save(got.data);
            if (got.added) L.push(`🧠 이번 주 기록으로 짐작한 관심사: ${sm.interests.map(x => x.name).join(', ')} (설정 → 내 관심사에서 맞는지 알려 주세요)`, '');
          }
          const ref = s => s.replace(/\[(\d{1,2})\]/g, (m, n) => (pool[+n - 1] ? `[[id:${pool[+n - 1].id}|${n}]]` : ''));
          if (sm.overview) L.push(sm.overview, '');
          if (sm.points.length) L.push(...sm.points.map(p => `- ${ref(p)}`), '');
          if (sm.next.length) L.push('**다음에 더 알아보면 좋을 것**', '', ...sm.next.map(p => `- ${p}`), '');
          model = gm.model || AILGemini.DEFAULT_MODEL;
          done = true;
        } catch (e) {
          L.push(`*(Gemini 요약을 만들지 못했어요: ${String(e && e.message || e).slice(0, 80)})*`, '');
        }
      }
      if (!done) {
        // 키가 없으면: 질문 많이 한 기록 위주로 한 줄씩
        const top = recs.slice().sort((a, b) => b.turns.length - a.turns.length).slice(0, 6);
        L.push(...top.map(s => `- [[id:${s.id}]]: ${s.summary || plain((s.turns[0] || {}).a || '').slice(0, 90) + '…'}`), '');
      }
    }

    // 복습 현황
    const g = { good: 0, hard: 0, again: 0 };
    for (const s of state.all) for (const l of AILDB.reviewOf(s).log) if (inWeek(l.at) && g[l.g] !== undefined) g[l.g]++;
    const total = g.good + g.hard + g.again;
    L.push('## 복습 현황', '',
      total ? `- 복습 ${total}번: 기억났어요 ${g.good} · 가물가물 ${g.hard} · 까먹었어요 ${g.again}` : '- 이 주에는 복습을 안 했어요.',
      `- 지금 밀린 복습: ${dueList().length}개`, '');

    // 다시 볼 기록 3개: 까먹었어요·가물가물이 많은 것 → 오래 밀린 복습 → 이번 주 질문 많은 것
    const pick = [];
    const add = (s, why) => { if (s && pick.length < 3 && !pick.some(p => p.s.id === s.id)) pick.push({ s, why }); };
    const weak = state.all.map(s => {
      const log = AILDB.reviewOf(s).log.filter(l => l.at >= weekStart - 3 * WEEK_MS && l.at < weekEnd);
      return { s, w: log.reduce((n, l) => n + (l.g === 'again' ? 2 : l.g === 'hard' ? 1 : -1), 0) };
    }).filter(x => x.w > 0).sort((a, b) => b.w - a.w);
    weak.forEach(x => add(x.s, '복습 때 잘 기억나지 않았어요'));
    dueList().forEach(s => add(s, '복습이 밀려 있어요'));
    recs.slice().sort((a, b) => b.turns.length - a.turns.length).forEach(s => add(s, `이번 주에 질문을 ${s.turns.length}개 했어요`));
    if (pick.length) L.push('## 다시 볼 기록', '', ...pick.map(p => `- [[id:${p.s.id}]] · ${p.why}`), '');

    const id = ymdOf(weekStart);
    const old = state.reports.find(r => r.id === id);
    const rep = { id, weekStart, weekEnd, title, body: L.join('\n'), model,
      stats: { records: recs.length, questions: qCount, reviews: total }, createdAt: old ? old.createdAt : Date.now(), updatedAt: Date.now() };
    await AILDB.putReport(rep);
    state.reports = await AILDB.listReports();
    return rep;
  }

  // 화면용: [[id:...]] → 원본 기록 버튼, 복사용: 제목 글자로
  const titleOf = id => (state.all.find(s => s.id === id) || {}).title || '(지운 기록)';
  const reportHtml = md => renderMd(md).replace(/\[\[id:([^\]|]+)(?:\|([^\]]*))?\]\]/g, (m, id, alias) =>
    state.all.some(s => s.id === id)
      ? (alias ? `<button type="button" class="ref" data-open="${id}" title="${esc(titleOf(id))}">${alias}</button>`
        : `<button type="button" class="linkbtn" data-open="${id}">${esc(titleOf(id))}</button>`)
      : (alias ? `<sup>${alias}</sup>` : '(지운 기록)'));
  const reportMarkdown = md => md.replace(/\[\[id:([^\]|]+)(?:\|([^\]]*))?\]\]/g, (m, id, alias) => (alias ? `[${alias}]` : `"${titleOf(id)}"`));

  function renderReports() {
    $('reports-n').textContent = state.reports.length || '';
    if (state.view !== 'reports') return;
    const rp = rpOpen && state.reports.find(r => r.id === rpOpen);
    $('rp-home').hidden = !!rp;
    $('rp-view').hidden = !rp;
    $('set-weekly-gemini').checked = state.weeklyGemini !== false;
    if (rp) {
      $('rp-meta').textContent = `기록 ${rp.stats.records}개 · ${fmtTime(rp.updatedAt)}에 만듦${rp.model ? ' · Gemini 요약 포함' : ''}`;
      $('rp-body').innerHTML = reportHtml(rp.body);
      KUI('renderReportJunk', rp);
      return;
    }
    $('rp-none').hidden = state.reports.length > 0;
    $('rp-list').innerHTML = state.reports.map(r => `<li><button type="button" data-report="${esc(r.id)}">
      <span class="callno">${esc(r.id.slice(5))}</span><span class="t">${esc(r.title.replace(/^주간 리포트 · /, ''))}</span>
      <span class="m">기록 ${r.stats.records}개 · 질문 ${r.stats.questions}개</span></button></li>`).join('');
  }

  async function makeReport(weekStart, loud) {
    if (rpBusy) return;
    rpBusy = true;
    if (loud) $('rp-msg').textContent = '리포트를 만드는 중이에요…';
    try {
      const rep = await buildReport(weekStart, state.weeklyGemini !== false);
      if (loud) { $('rp-msg').textContent = ''; rpOpen = rep.id; }
      renderReports();
      return rep;
    } catch (e) {
      if (loud) $('rp-msg').textContent = '만들지 못했어요: ' + String(e && e.message || e);
    } finally {
      rpBusy = false;
    }
  }

  // 월요일 이후 처음 열 때 지난주 리포트 자동으로 (지난주 기록이 있을 때만, 페이지당 한 번)
  let weeklyChecked = false;
  async function autoWeekly() {
    if (weeklyChecked) return;
    weeklyChecked = true;
    const last = mondayOf(mondayOf(Date.now()) - 3600000);
    if (state.reports.some(r => r.id === ymdOf(last))) return;
    const thisMon = mondayOf(Date.now());
    if (!state.all.some(s => s.createdAt >= last && s.createdAt < thisMon)) return;
    const rep = await makeReport(last, false);
    if (rep) toast('지난주 주간 리포트를 만들었어요. 왼쪽 아래 "주간 리포트"에서 볼 수 있어요.');
  }

  $('rp-make').addEventListener('click', () => makeReport(mondayOf(mondayOf(Date.now()) - 3600000), true));
  $('rp-make-this').addEventListener('click', () => makeReport(mondayOf(Date.now()), true));
  $('rp-list').addEventListener('click', e => { const b = e.target.closest('[data-report]'); if (b) { rpOpen = b.dataset.report; renderReports(); } });
  $('rp-back').addEventListener('click', () => { rpOpen = null; renderReports(); });
  $('rp-view').addEventListener('click', e => { const b = e.target.closest('[data-open]'); if (b) openDetail(b.dataset.open); });
  $('rp-redo').addEventListener('click', () => { const r = state.reports.find(x => x.id === rpOpen); if (r) { $('rp-meta').textContent = '다시 만드는 중이에요…'; makeReport(r.weekStart, true); } });
  $('rp-copy').addEventListener('click', async () => {
    const r = state.reports.find(x => x.id === rpOpen);
    if (!r) return;
    try { await navigator.clipboard.writeText(reportMarkdown(r.body)); toast('리포트를 마크다운으로 복사했어요.'); } catch (e) { toast('복사하지 못했어요.'); }
  });
  $('rp-del').addEventListener('click', async () => {
    const r = state.reports.find(x => x.id === rpOpen);
    if (!r || !confirm(`"${r.title}"를 지울까요?`)) return;
    await AILDB.removeReport(r.id);
    state.reports = await AILDB.listReports();
    rpOpen = null;
    renderReports();
  });
  $('set-weekly-gemini').addEventListener('change', async e => {
    state.weeklyGemini = e.target.checked;
    const r = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...((r && r.settings) || {}), weeklyGemini: e.target.checked } });
  });

  // ───────── 다른 파일(lib-kinds.js 등)에서 쓰는 것 (0.4.0) ─────────
  // library.js가 너무 길어서 새 기능은 따로 파일로. 그 파일들은 이 객체로 도서관 안쪽 함수를 씀.
  Object.assign(window.AILLib, {
    state, $, esc, plain, fmtDate, fmtTime, ago, toast, wait, index, render, renderList, renderCounts, renderReview,
    dueList, daysText, hasCard, cardHtml, turnsHtml, renderMd, showQuizCard, reveal, checkAnswer, DAY, loadSettings, markSel, renderSel,
    openDetail, closeDetail, showView, topicOf, makeNote, openNote, noteId, getWordIdx, selectShelf, userFixed, startOfDay, mondayOf, load, obsSoon,
    chat, renderChat, chatSend, linkRefs,
    gm: () => gm, setGmFocus: () => { showView('settings'); if (window.AILSettings) AILSettings.open('gm-key'); $('gm-key').focus(); },
  });

  loadSettings().then(() => { loadBackup(); renderSyncInfo(); if (state.all.length) render(); });
  // 옵시디언: 열 때 권한이 있으면 밀린 것 반영
  renderObsInfo().then(o => { if (o.dir && o.perm === 'granted') obsSoon(); }).catch(() => {});
  loadGemini();
  if (location.hash === '#reloaded') {
    history.replaceState(null, '', location.pathname);
    $('reload-msg').textContent = `다시 불러왔어요 (버전 ${chrome.runtime.getManifest().version}).`;
    showView('settings');
  }
  // 주소의 # 뒤: '#<기록 id>' = 그 기록 열기, '#q=<검색어>' = 도서관 검색창에 넣기 (0.4.17 빠른 찾기·주소창·구글 검색 "내 기록"에서 옴)
  // 이미 열린 도서관 탭으로 보낼 땐 background가 주소의 # 뒤만 바꿔서 hashchange로 옴 (페이지를 새로 읽지 않음)
  function fromHash() {
    let h = '';
    try { h = decodeURIComponent(location.hash.slice(1)); } catch (e) { h = location.hash.slice(1); }
    if (!h || h === 'reloaded') return;
    if (h.startsWith('q=')) {
      const q = h.slice(2);
      history.replaceState(null, '', location.pathname);
      if (!$('drawer').hidden) closeDetail();
      showView('library');
      $('q').value = q;
      clearTimeout(searchT);
      state.q = q.trim();
      renderReview();
      renderList();
      $('q').focus();
      return;
    }
    if (state.all.some(s => s.id === h)) openDetail(h);
  }
  window.addEventListener('hashchange', fromHash);
  load().then(fromHash);
})();
