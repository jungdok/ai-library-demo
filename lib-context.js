/*
 * 기록도서관: 맥락 찾기 화면 (0.4.5, D단계)
 * library.js·lib-kinds.js·lib-decide.js 다음에 로드. 규칙은 context.js(AILContext).
 * - 상세 보기 "맥락" 칸 #d-context: 같은 묶음의 다른 기록, 시대, 그날 앞뒤로 찾은 것, 목적, 태그(수업·프로젝트)
 * - "주제 묶음" 화면 #view-bundles: 묶음 목록 → 묶음 하나 (요약 노트, 찾은 순/연표 순, 기록마다 질문 흐름)
 *   Gemini로 아직 안 묶은 기록은 낱말이 비슷한 것끼리 잠깐 묶어 보여 주고, "이 묶음으로 저장"하면 내가 정한 묶음이 됨
 */
(() => {
  'use strict';
  const L = window.AILLib;
  const C = window.AILContext;
  const K = window.AILKinds;
  const { $, esc } = L;
  const S = () => L.state;
  const byId = id => S().all.find(x => x.id === id);
  const hm = ts => { const d = new Date(ts); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

  // 낱말 묶음 기준값 (비슷한 기록 목록보다 훨씬 엄격하게. 실사용 보며 조절)
  const GROUP_WORD_MIN = 0.2;
  const GROUP_EMB_MIN = 0.78;

  // ───────── 묶음 목록 (저장된 것 + 낱말로 잠깐 묶은 것) ─────────
  let cache = { idx: null, n: -1, words: [] };
  function groups() {
    const all = S().all.filter(s => !C.NO_BUNDLE.has(s._kind && s._kind.kind));
    const saved = C.savedGroups(all).sort((a, b) => b.last - a.last);
    const idx = L.getWordIdx();
    if (cache.idx !== idx || cache.n !== all.length) {
      const near = a => {
        const r = AILSimilar.find(a, all, { n: 12, wordIndex: idx });
        const min = r.by === 'emb' ? GROUP_EMB_MIN : GROUP_WORD_MIN;
        return r.items.filter(x => x.score >= min).map(x => x.rec);
      };
      cache = { idx, n: all.length, words: C.wordGroups(all, near).sort((a, b) => b.last - a.last) };
    }
    return { saved, words: cache.words };
  }

  function renderCount() {
    const el = $('bundles-n');
    if (el) el.textContent = C.savedGroups(S().all).length || '';
  }

  // ───────── 상세 보기 "맥락" 칸 ─────────
  const editing = new Set(); // 묶음 이름 고치는 중인 기록 id

  function recBtn(r, sub) {
    return `<li><button type="button" class="cx-rec" data-cact="open" data-id="${esc(r.id)}"><span class="t">${esc(r.title)}</span>` +
      `<span class="m">${esc(sub)}</span></button></li>`;
  }

  function renderDetail(s) {
    const box = $('d-context');
    if (!box || !s) return;
    const name = C.bundleOf(s);
    const mates = name ? C.sameBundle(s, S().all).filter(r => r.id !== s.id) : [];
    // 가까운 때 찾은 것부터 5개
    const near = mates.slice().sort((a, b) => Math.abs(a.createdAt - s.createdAt) - Math.abs(b.createdAt - s.createdAt)).slice(0, 5)
      .sort((a, b) => a.createdAt - b.createdAt);
    const day = C.dayAround(s, S().all, 2);
    const purpose = K.purposeOf(s);
    const tags = s.tags || [];
    const rows = [];

    // 묶음
    if (editing.has(s.id)) {
      const names = C.namesOf(S().all);
      rows.push(`<div class="cx-row"><span class="cx-k">🧩 묶음</span><div class="cx-v">
        <form class="cx-edit" data-cform="bundle" data-id="${esc(s.id)}">
          <input type="text" name="name" list="cx-names" value="${esc(name)}" maxlength="20" placeholder="예: 와인 발효" aria-label="묶음 이름">
          <datalist id="cx-names">${names.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
          <button type="submit">저장</button>
          <button type="button" class="linkbtn" data-cact="edit-cancel" data-id="${esc(s.id)}">취소</button>
          ${name ? `<button type="button" class="linkbtn" data-cact="unbundle" data-id="${esc(s.id)}">묶음에서 빼기</button>` : ''}
        </form>
        <p class="hint">이미 있는 이름을 고르면 그 묶음에 들어가요.</p></div></div>`);
    } else if (name) {
      rows.push(`<div class="cx-row"><span class="cx-k">🧩 묶음</span><div class="cx-v">
        <button type="button" class="cx-bundle" data-cact="bundle" data-key="${esc(C.keyOf(name))}">${esc(name)}</button>
        <span class="cx-n">기록 ${mates.length + 1}개${s.bundle.by === 'user' ? ' · 내가 정함' : ''}</span>
        <button type="button" class="linkbtn" data-cact="edit" data-id="${esc(s.id)}">바꾸기</button>
        ${near.length ? `<ol class="cx-list">${near.map(r => recBtn(r, L.fmtDate(r.createdAt) + (r.era ? ' · ' + C.eraText(r.era) : ''))).join('')}</ol>` : '<p class="hint">아직 이 묶음에 다른 기록이 없어요.</p>'}
        ${mates.length > near.length ? `<button type="button" class="linkbtn" data-cact="bundle" data-key="${esc(C.keyOf(name))}">묶음 전체 보기 (${mates.length + 1}개)</button>` : ''}
      </div></div>`);
    } else {
      rows.push(`<div class="cx-row"><span class="cx-k">🧩 묶음</span><div class="cx-v"><span class="cx-none">${s.bundle ? 'Gemini가 묶지 않았어요' : '아직 안 묶었어요'}</span>
        <button type="button" class="linkbtn" data-cact="edit" data-id="${esc(s.id)}">묶음 정하기</button></div></div>`);
    }
    // 시대
    if (s.era) {
      rows.push(`<div class="cx-row"><span class="cx-k">🏛️ 시대</span><div class="cx-v">${esc(C.eraText(s.era))}` +
        (name && mates.some(r => r.era) ? ` <button type="button" class="linkbtn" data-cact="bundle" data-key="${esc(C.keyOf(name))}" data-order="era">이 묶음 연표로 보기</button>` : '') + '</div></div>');
    }
    // 그날 앞뒤로
    if (day.before.length || day.after.length) {
      rows.push(`<div class="cx-row"><span class="cx-k">🕒 그날 앞뒤로</span><div class="cx-v"><ol class="cx-list cx-day">
        ${day.before.map(r => recBtn(r, hm(r.createdAt) + ' · 먼저')).join('')}
        <li class="cx-me"><span class="t">${esc(s.title)}</span><span class="m">${hm(s.createdAt)} · 이 기록</span></li>
        ${day.after.map(r => recBtn(r, hm(r.createdAt) + ' · 다음')).join('')}
      </ol></div></div>`);
    }
    // 목적
    if (purpose) rows.push(`<div class="cx-row"><span class="cx-k">🎯 목적</span><div class="cx-v">${esc(purpose)}</div></div>`);
    // 태그 = 연결된 수업·프로젝트
    if (tags.length) {
      rows.push(`<div class="cx-row"><span class="cx-k">🏷️ 수업·프로젝트</span><div class="cx-v">${tags.map(t =>
        `<button type="button" class="chip" data-cact="tag" data-tag="${esc(t)}" title="이 태그로 찾기">#${esc(t)}</button>`).join(' ')}</div></div>`);
    }
    box.innerHTML = `<h3 id="d-ctx-h">맥락 <span class="hint">언제, 어떤 흐름에서 찾았는지</span></h3>${rows.join('')}`;
    box.hidden = false;
  }

  async function setBundle(ids, name) {
    const now = Date.now();
    const b = name ? { name: name.trim().slice(0, 20), by: 'user', at: now } : { name: '', by: 'user', at: now };
    for (const id of ids) {
      await AILDB.patch(id, { bundle: b });
      const s = byId(id);
      if (s) { s.bundle = b; L.index(s); }
    }
    L.obsSoon();
    refresh();
  }

  function refresh() {
    renderCount();
    if (S().view === 'bundles') render();
    const s = S().openId && byId(S().openId);
    if (s) renderDetail(s);
  }

  // ───────── 주제 묶음 화면 ─────────
  let openKey = null; // 보고 있는 묶음 key
  let order = 'time'; // time | era
  let renaming = false;

  function cardHtml(g) {
    const range = L.fmtDate(g.first) + (L.startOfDay(g.first) !== L.startOfDay(g.last) ? ' ~ ' + L.fmtDate(g.last) : '');
    const eras = g.recs.filter(r => r.era);
    const eraR = eras.length ? (() => {
      const from = Math.min(...eras.map(r => r.era.from));
      const to = Math.max(...eras.map(r => r.era.to));
      return C.eraText({ label: '', from, to });
    })() : '';
    return `<li><button type="button" class="bd-card" data-cact="bundle" data-key="${esc(g.key)}">
      <span class="bd-name">${g.by === 'words' ? '' : '🧩 '}${esc(g.name)}</span>
      <span class="bd-meta">기록 ${g.recs.length}개 · ${esc(range)}${eraR ? ' · 🏛️ ' + esc(eraR) : ''}</span>
      <span class="bd-ex">${g.recs.slice(-3).reverse().map(r => esc(r.title)).join(' · ')}</span>
    </button></li>`;
  }

  function render() {
    const box = $('bd-body');
    if (!box) return;
    renderCount();
    const { saved, words } = groups();
    const g = openKey && findGroup(openKey);
    if (openKey && !g) openKey = null;
    if (g) { box.innerHTML = groupHtml(g); return; }
    const hasKey = !!(L.gm().apiKey);
    const left = S().all.filter(s => !s.bundle && !C.NO_BUNDLE.has(s._kind.kind)).length;
    box.innerHTML = `<p class="hint">같은 것을 여러 번 찾아본 기록끼리 모았어요. 묶음을 열면 질문 흐름, 요약 노트, 연표(역사)를 볼 수 있어요.</p>` +
      (left ? `<p class="hint">아직 안 묶은 기록이 ${left}개 있어요. ${hasKey ? '<button type="button" class="linkbtn" data-cact="settings">설정 → 기록 유형 → 주제 묶음 만들기</button>로 묶을 수 있어요.' : 'Gemini 키를 넣으면 이름까지 붙여 묶어 줘요.'}</p>` : '') +
      (saved.length ? `<section class="dc-sec"><h3>주제 묶음 <span class="n">${saved.length}</span></h3><ol class="bd-grid">${saved.map(cardHtml).join('')}</ol></section>` : '') +
      (words.length ? `<section class="dc-sec"><h3>낱말이 비슷한 기록 <span class="n">${words.length}</span></h3>
        <p class="hint">아직 묶지 않은 기록 중 낱말이 많이 겹치는 것끼리 잠깐 모아 봤어요 (저장 안 됨). 열어서 "이 묶음으로 저장"을 누르면 묶음이 돼요.</p>
        <ol class="bd-grid">${words.map(cardHtml).join('')}</ol></section>` : '') +
      (!saved.length && !words.length ? `<div class="empty" data-ico="🧩"><h2>아직 묶음이 없어요</h2><p>같은 것을 두 번 이상 찾아보면 여기에 모여요.</p></div>` : '');
  }

  function groupHtml(g) {
    const note = g.by === 'saved' && (S().notes || []).find(n => n.id === L.noteId('bundle', g.name));
    const eraN = g.recs.filter(r => r.era).length;
    if (!eraN) order = 'time';
    const list = order === 'era' ? C.byEra(g.recs) : g.recs;
    const head = renaming && g.by === 'saved'
      ? `<form class="cx-edit" data-cform="rename" data-key="${esc(g.key)}"><input type="text" name="name" value="${esc(g.name)}" maxlength="20" aria-label="묶음 이름">
          <button type="submit">이름 저장</button><button type="button" class="linkbtn" data-cact="rename-cancel">취소</button></form>`
      : `<h3 class="bd-title">${g.by === 'words' ? '' : '🧩 '}${esc(g.name)}</h3>`;
    const save = g.by === 'words' ? `<form class="cx-edit bd-save" data-cform="save-group" data-key="${esc(g.key)}">
        <input type="text" name="name" value="" maxlength="20" placeholder="묶음 이름 (예: 와인 발효)" aria-label="묶음 이름" required>
        <button type="submit">이 묶음으로 저장</button></form>
        <p class="hint">낱말이 비슷해서 잠깐 모은 것이에요. 아닌 기록은 열어서 "맥락 → 묶음 정하기"로 따로 정할 수 있어요.</p>` : '';
    const summary = g.by !== 'saved' ? '' : note
      ? `<section class="bd-sum"><h4>묶음 요약 <span class="hint">정리 노트 · ${esc(L.fmtDate(note.updatedAt))}</span></h4>
          <p>${esc(L.plain(note.body).slice(0, 260))}…</p>
          <div class="row"><button type="button" data-cact="note-open" data-key="${esc(g.key)}">노트 열기</button>
          <button type="button" class="linkbtn" data-cact="note-make" data-key="${esc(g.key)}">다시 만들기</button></div></section>`
      : `<section class="bd-sum"><h4>묶음 요약</h4><p class="hint">이 묶음의 기록 ${g.recs.length}개를 Gemini가 정리 노트 한 장으로 만들어요 (호출 1번).</p>
          <div class="row"><button type="button" data-cact="note-make" data-key="${esc(g.key)}">요약 노트 만들기</button></div></section>`;
    const tabs = eraN ? `<div class="study-mode" role="group" aria-label="순서">
        <button type="button" data-cact="order" data-v="time" aria-pressed="${order === 'time'}">찾은 순</button>
        <button type="button" data-cact="order" data-v="era" aria-pressed="${order === 'era'}">🏛️ 연표 순 <span class="n">${eraN}</span></button></div>` : '';
    const flow = list.map((r, i) => {
      const qs = (r.turns || []).map(t => t.q).filter(Boolean).slice(0, 6);
      const when = order === 'era' && r.era ? C.eraText(r.era) : L.fmtTime(r.createdAt);
      return `<li class="bd-step${order === 'era' && !r.era ? ' noera' : ''}">
        <span class="bd-dot" aria-hidden="true">${i + 1}</span>
        <div><span class="bd-when">${esc(when)}${order === 'era' ? '' : (r.era ? ' · ' + esc(C.eraText(r.era)) : '')}</span>
          <button type="button" class="bd-rt" data-cact="open" data-id="${esc(r.id)}">${esc(r.title)}</button>
          ${r.summary ? `<p class="bd-line">${esc(r.summary)}</p>` : ''}
          ${qs.length > 1 || (qs[0] && qs[0] !== r.title) ? `<ol class="bd-qs">${qs.map(q => `<li>${esc(q)}</li>`).join('')}</ol>` : ''}
        </div></li>`;
    }).join('');
    return `<div class="row"><button type="button" class="link" data-cact="home">← 묶음 목록</button>
        ${g.by === 'saved' && !renaming ? '<button type="button" class="linkbtn" data-cact="rename">이름 바꾸기</button>' : ''}</div>
      ${head}
      <p class="hint">기록 ${g.recs.length}개 · ${esc(L.fmtDate(g.first))} ~ ${esc(L.fmtDate(g.last))}</p>
      ${save}${summary}
      <section class="dc-sec"><h3>질문 흐름 <span class="hint">${order === 'era' ? '시대 순 (시대가 없는 기록은 맨 뒤)' : '처음 찾은 것부터'}</span></h3>${tabs}
        <ol class="bd-flow">${flow}</ol></section>`;
  }

  // ───────── 클릭·입력 ─────────
  // 기록이 하나뿐인 묶음도 상세 보기에서 열 수 있게
  function findGroup(key) {
    const { saved, words } = groups();
    const g = saved.find(x => x.key === key) || words.find(x => x.key === key);
    if (g) return g;
    const recs = S().all.filter(r => C.keyOf(C.bundleOf(r)) === key).sort((a, b) => a.createdAt - b.createdAt);
    return recs.length ? { key, name: C.bundleOf(recs[recs.length - 1]), recs, by: 'saved', first: recs[0].createdAt, last: recs[recs.length - 1].createdAt } : null;
  }

  document.addEventListener('click', e => {
    const b = e.target.closest('[data-cact]');
    if (!b) return;
    const id = b.dataset.id;
    switch (b.dataset.cact) {
      case 'open': L.openDetail(id); return;
      case 'bundle':
        openKey = b.dataset.key; order = b.dataset.order || 'time'; renaming = false;
        L.closeDetail(); L.showView('bundles'); return;
      case 'home': openKey = null; renaming = false; render(); window.scrollTo(0, 0); return;
      case 'order': order = b.dataset.v; render(); return;
      case 'edit': editing.add(id); renderDetail(byId(id)); setTimeout(() => { const i = document.querySelector('#d-context input[name="name"]'); if (i) i.focus(); }, 0); return;
      case 'edit-cancel': editing.delete(id); renderDetail(byId(id)); return;
      case 'unbundle': editing.delete(id); setBundle([id], ''); L.toast('묶음에서 뺐어요.'); return;
      case 'rename': renaming = true; render(); return;
      case 'rename-cancel': renaming = false; render(); return;
      case 'tag': {
        const q = $('q');
        L.closeDetail(); L.showView('library');
        q.value = b.dataset.tag; q.dispatchEvent(new Event('input'));
        return;
      }
      case 'settings': L.showView('settings'); { const p = $('panel-kinds'); if (p) { if (window.AILSettings) AILSettings.open(p); p.scrollIntoView({ block: 'start' }); } } return;
      case 'note-open': case 'note-make': {
        const g = findGroup(b.dataset.key);
        if (!g) return;
        L.showView('notes');
        if (b.dataset.cact === 'note-open') L.openNote(L.noteId('bundle', g.name));
        else L.makeNote('bundle', g.name);
        return;
      }
      default:
    }
  });

  document.addEventListener('submit', async e => {
    const f = e.target.closest('[data-cform]');
    if (!f) return;
    e.preventDefault();
    const name = String(new FormData(f).get('name') || '').trim();
    switch (f.dataset.cform) {
      case 'bundle': {
        const id = f.dataset.id;
        editing.delete(id);
        // 이미 있는 이름과 띄어쓰기만 다르면 그 이름으로
        const same = C.namesOf(S().all).find(n => C.keyOf(n) === C.keyOf(name));
        await setBundle([id], same || name);
        L.toast(name ? `"${same || name}" 묶음에 넣었어요.` : '묶음에서 뺐어요.');
        return;
      }
      case 'rename': {
        const g = findGroup(f.dataset.key);
        renaming = false;
        if (!g || !name) { render(); return; }
        await setBundle(g.recs.map(r => r.id), name);
        openKey = C.keyOf(name);
        render();
        L.toast(`묶음 이름을 "${name}"(으)로 바꿨어요.`);
        return;
      }
      case 'save-group': {
        const g = findGroup(f.dataset.key);
        if (!g || !name) return;
        const same = C.namesOf(S().all).find(n => C.keyOf(n) === C.keyOf(name));
        await setBundle(g.recs.map(r => r.id), same || name);
        openKey = C.keyOf(same || name);
        cache.idx = null;
        render();
        L.toast(`기록 ${g.recs.length}개를 "${same || name}" 묶음으로 저장했어요.`);
        return;
      }
      default:
    }
  });

  window.AILContextUI = { render, renderDetail, renderCount };
})();
