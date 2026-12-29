// lib-interests.js — 내 관심사 화면 (0.4.20, `window.AILInterestsUI`, lib-chats.js 다음 로드, 스타일 styles/interests.css)
// 설정 #panel-interests: 확인한 관심사(#int-on: 이름·낱말 고치기, 🔔/🔕 알림, 빼기+되돌리기),
//   도서관이 짐작한 것(#int-maybe: 묶음·태그 규칙 짐작 + Gemini 짐작, 맞아요/고쳐서 맞아요/아니에요),
//   Gemini로 짐작하기(#int-gemini, 1번 호출), 직접 넣기(#int-add), 아니라고 한 것(#int-no, 되살리기).
// 규칙·저장은 interests.js(AILInterests). 확인한 것은 Gemini 분류 지시문·알림·옵시디언 목차·AI 비서 추천 질문에 쓰임
(function () {
  'use strict';
  const L = window.AILLib;
  const I = window.AILInterests;
  if (!L || !I) return;
  const { $, esc } = L;
  const S = () => L.state;
  // 받침 따라 조사 고르기: jo('와인 양조', '을', '를') → '와인 양조를'
  const jo = (w, a, b) => {
    const c = String(w).replace(/["'\s)]+$/, '').slice(-1).charCodeAt(0) - 0xAC00;
    return w + (c >= 0 && c <= 11171 ? (c % 28 ? a : b) : `${a}(${b})`);
  };

  let data = I.clean(null);
  let editing = null; // 고치는 중인 항목 key ('on:<id>' | 'maybe:<key>')
  let busy = false;

  const reload = async () => { data = await I.load(); render(); };
  async function put(next, msg, undoData) {
    data = await I.save(next);
    render();
    if (msg) L.toast(msg, undoData ? async () => { data = await I.save(undoData); render(); } : undefined);
  }

  // 짐작 목록 = 저장된 Gemini 짐작(maybe) + 그때그때 계산한 규칙 짐작
  function maybes() {
    const all = S().all || [];
    const saved = data.list.filter(x => x.state === 'maybe').map(x => {
      const recs = I.recsOf(x, all);
      return { ...x, n: recs.length, ids: recs.slice(0, 5).map(r => r.id), stored: true };
    });
    const rule = I.derive(all, data).map(x => ({ ...x, stored: false }));
    return [...saved, ...rule];
  }

  const examples = ids => (ids || []).map(id => S().all.find(s => s.id === id)).filter(Boolean).slice(0, 3);
  const exHtml = ids => {
    const ex = examples(ids);
    return ex.length ? `<div class="int-ex">${ex.map(s => `<button type="button" class="int-rec" data-int-rec="${esc(s.id)}" title="도서관에서 열기">${esc(String(s.title).slice(0, 34))}</button>`).join('')}</div>` : '';
  };
  const byText = it => (it.by === 'gemini' ? '✦ Gemini 짐작' : it.by === 'rule' ? '도서관 짐작' : '내가 넣음');

  function editForm(key, it) {
    return `<form class="int-edit" data-int-form="${esc(key)}">
      <input name="name" value="${esc(it.name)}" maxlength="24" aria-label="관심사 이름" required>
      <input name="words" value="${esc((it.words || []).join(', '))}" placeholder="같이 찾을 낱말 (쉼표로)" aria-label="같이 찾을 낱말">
      <button type="submit" class="primary">${key.startsWith('maybe') ? '맞아요로 저장' : '저장'}</button>
      <button type="button" data-int="cancel">취소</button></form>`;
  }

  function onItem(it) {
    const recs = I.recsOf(it, S().all || []);
    const key = 'on:' + it.id;
    if (editing === key) return `<li class="int-item on">${editForm(key, it)}</li>`;
    return `<li class="int-item on${it.quiet ? ' quiet' : ''}" data-id="${esc(it.id)}">
      <div class="int-main">
        <p class="int-name">${esc(it.name)} <span class="int-n">기록 ${recs.length}개</span>${it.quiet ? ' <span class="int-tag">🔕 알림 안 받음</span>' : ''}</p>
        <p class="int-why">${esc(it.why || byText(it))}${it.words.length ? ` · 낱말: ${esc(it.words.join(', '))}` : ''}</p>
        ${exHtml(recs.slice(0, 3).map(r => r.id))}
      </div>
      <div class="int-acts">
        <button type="button" data-int="quiet" title="${it.quiet ? '이 관심사 기록도 다시 알림 받기' : '이 관심사 기록은 “전에 물어봤어요” 알림을 안 띄워요'}">${it.quiet ? '🔔 알림 다시 받기' : '🔕 알림 끄기'}</button>
        <button type="button" data-int="edit">✏️ 고치기</button>
        <button type="button" data-int="drop" title="관심사에서 빼요 (다시 짐작하지 않아요)">🗑 빼기</button>
      </div></li>`;
  }

  function maybeItem(it) {
    const key = 'maybe:' + I.keyOf(it.name);
    if (editing === key) return `<li class="int-item">${editForm(key, it)}</li>`;
    return `<li class="int-item" data-key="${esc(I.keyOf(it.name))}">
      <div class="int-main">
        <p class="int-name">${esc(it.name)} <span class="int-n">기록 ${it.n || 0}개</span> <span class="int-by">${esc(byText(it))}</span></p>
        <p class="int-why">${esc(it.why || '')}</p>
        ${exHtml(it.ids)}
      </div>
      <div class="int-acts">
        <button type="button" class="primary" data-int="yes">맞아요</button>
        <button type="button" data-int="edit">✏️ 고쳐서 맞아요</button>
        <button type="button" data-int="no">아니에요</button>
      </div></li>`;
  }

  function render() {
    const panel = $('panel-interests');
    if (!panel) return;
    const on = data.list.filter(x => x.state === 'on');
    const mb = maybes();
    const no = data.list.filter(x => x.state === 'no');
    $('int-on').innerHTML = on.map(onItem).join('');
    $('int-on-none').hidden = !!on.length;
    $('int-maybe').innerHTML = mb.map(maybeItem).join('');
    $('int-maybe-none').hidden = !!mb.length;
    $('int-maybe-none').textContent = (S().all || []).length
      ? '지금은 새로 짐작한 게 없어요. 같은 주제를 여러 번 찾아보면 여기에 나타나요.'
      : '기록이 쌓이면 여기에 짐작한 관심사가 나타나요.';
    $('int-no').innerHTML = no.map(x => `<li data-id="${esc(x.id)}"><span>${esc(x.name)}</span> <button type="button" data-int="revive">되살리기</button></li>`).join('');
    $('int-no-box').hidden = !no.length;
    $('int-no-n').textContent = no.length ? `${no.length}개` : '';
    const badge = $('int-badge');
    badge.hidden = !mb.length;
    badge.textContent = mb.length ? `확인할 것 ${mb.length}` : '';
    const g = $('int-gemini');
    const hasKey = !!(L.gm() && L.gm().apiKey);
    g.disabled = busy || !hasKey;
    g.title = hasKey ? '최근 기록 제목·질문을 보내 관심사를 짐작해요 (답변은 안 보내요)' : '설정에서 Gemini 키를 넣으면 쓸 수 있어요';
    if (!busy) $('int-gemini-at').textContent = data.geminiAt ? `마지막 짐작 ${L.ago ? L.ago(data.geminiAt) : ''}` : '';
  }

  // ───────── 누르기 ─────────
  function findMaybe(key) { return maybes().find(x => I.keyOf(x.name) === key); }

  async function act(b) {
    const li = b.closest('.int-item, #int-no li');
    const what = b.dataset.int;
    if (what === 'cancel') { editing = null; render(); return; }
    if (li && li.dataset.id) {
      const it = data.list.find(x => x.id === li.dataset.id);
      if (!it) return;
      const before = I.clean(data);
      if (what === 'quiet') {
        await put(I.upsert(data, { ...it, quiet: !it.quiet }), it.quiet ? `"${it.name}" 기록도 다시 알려 드릴게요.` : `"${it.name}" 기록은 "전에 물어봤어요" 알림을 안 띄워요.`);
      } else if (what === 'edit') {
        editing = 'on:' + it.id; render(); focusEdit();
      } else if (what === 'drop') {
        await put(I.upsert(data, { ...it, state: 'no', at: Date.now() }), `${jo(`"${it.name}"`, '을', '를')} 관심사에서 뺐어요.`, before);
      } else if (what === 'revive') {
        await put(I.upsert(data, { ...it, state: 'on', at: Date.now() }), `${jo(`"${it.name}"`, '을', '를')} 다시 관심사로 넣었어요.`);
      }
      return;
    }
    if (li && li.dataset.key) {
      const it = findMaybe(li.dataset.key);
      if (!it) return;
      const before = I.clean(data);
      if (what === 'yes') {
        await put(I.upsert(data, { name: it.name, why: it.why, words: it.words, by: it.by, state: 'on', at: Date.now() }), `${jo(`"${it.name}"`, '을', '를')} 관심사로 넣었어요.`, before);
      } else if (what === 'no') {
        await put(I.upsert(data, { name: it.name, why: it.why, words: it.words, by: it.by, state: 'no', at: Date.now() }), `${jo(`"${it.name}"`, '은', '는')} 다시 짐작하지 않을게요.`, before);
      } else if (what === 'edit') {
        editing = 'maybe:' + li.dataset.key; render(); focusEdit();
      }
    }
  }

  function focusEdit() {
    const f = $('panel-interests').querySelector('.int-edit input[name="name"]');
    if (f) { f.focus(); f.select(); }
  }

  async function submitEdit(form) {
    const key = form.dataset.intForm;
    const name = form.elements.name.value.trim();
    const words = form.elements.words.value;
    if (!name) return;
    const clash = I.find(data, name);
    const before = I.clean(data);
    if (key.startsWith('on:')) {
      const id = key.slice(3);
      const it = data.list.find(x => x.id === id);
      if (!it) return;
      if (clash && clash.id !== id) { L.toast(`${jo(`"${name}"`, '은', '는')} 이미 목록에 있어요.`); return; }
      editing = null;
      // 이름을 바꾸면 낱말도 새 이름으로 (적은 낱말은 더함)
      await put(I.upsert(data, { ...it, name, words: I.wordsOf(name, words), by: 'user', at: Date.now() }), '고쳤어요.', before);
    } else {
      const it = findMaybe(key.slice(6));
      if (clash && clash.state !== 'maybe') { L.toast(`${jo(`"${name}"`, '은', '는')} 이미 목록에 있어요.`); return; }
      editing = null;
      let next = data;
      // 짐작 이름을 고쳤으면: 원래 짐작은 지우고(Gemini 짐작) 또는 다시 안 짐작하게(규칙 짐작) 해 둠
      if (it && I.keyOf(it.name) !== I.keyOf(name)) {
        next = it.stored ? { ...next, list: next.list.filter(x => x.id !== it.id) } : I.upsert(next, { name: it.name, by: it.by, state: 'no', at: Date.now() });
      }
      // 짐작했던 이름의 낱말도 남겨서, 그 기록들이 계속 이 관심사로 잡히게
      const keep = it ? [...String(words).split(/[,\n]/), ...String(it.name).split(/\s+/), ...(it.words || [])] : words;
      await put(I.upsert(next, { name, words: I.wordsOf(name, keep), why: it ? it.why : '', by: 'user', state: 'on', at: Date.now() }), `${jo(`"${name}"`, '을', '를')} 관심사로 넣었어요.`, before);
    }
  }

  async function addOwn(e) {
    e.preventDefault();
    const name = $('int-add-name').value.trim();
    if (!name) { $('int-add-name').focus(); return; }
    const ex = I.find(data, name);
    if (ex && ex.state === 'on') { L.toast(`${jo(`"${name}"`, '은', '는')} 이미 관심사예요.`); return; }
    const before = I.clean(data);
    await put(I.upsert(data, { ...(ex || {}), name, words: I.wordsOf(name, $('int-add-words').value), why: '', by: 'user', state: 'on', at: Date.now() }), `${jo(`"${name}"`, '을', '를')} 관심사로 넣었어요.`, before);
    $('int-add-name').value = '';
    $('int-add-words').value = '';
  }

  async function guess() {
    const gm = L.gm();
    if (busy || !gm || !gm.apiKey) return;
    // 정리 대상(보관함) 빼고 최근 것부터 200개
    const recs = (S().all || []).filter(s => !(s._shelf === 'junk')).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 200);
    if (recs.length < 5) { $('int-msg').textContent = '기록이 5개는 있어야 짐작할 수 있어요.'; return; }
    busy = true;
    $('int-msg').textContent = 'Gemini가 최근 기록을 읽고 짐작하는 중이에요…';
    render();
    try {
      const got = await AILGemini.guessInterests(recs, data, { apiKey: gm.apiKey, model: gm.model || AILGemini.DEFAULT_MODEL });
      const r = I.addGuesses(data, got);
      data = await I.save(r.data);
      $('int-msg').textContent = r.added ? `새로 ${r.added}개를 짐작했어요. 맞는지 알려 주세요.` : '새로 짐작한 게 없어요 (이미 목록에 있는 것뿐이에요).';
    } catch (e) {
      $('int-msg').textContent = '짐작하지 못했어요: ' + (e && e.message || e);
    }
    busy = false;
    render();
  }

  // ───────── 연결 ─────────
  const panel = $('panel-interests');
  if (panel) {
    panel.addEventListener('click', e => {
      const r = e.target.closest('[data-int-rec]');
      if (r) { L.openDetail(r.dataset.intRec); return; }
      const b = e.target.closest('[data-int]');
      if (b) act(b);
    });
    panel.addEventListener('submit', e => {
      const f = e.target.closest('[data-int-form]');
      if (f) { e.preventDefault(); submitEdit(f); }
    });
    panel.addEventListener('keydown', e => {
      if (e.key === 'Escape' && editing) { e.preventDefault(); e.stopPropagation(); editing = null; render(); }
    });
    $('int-add').addEventListener('submit', addOwn);
    $('int-gemini').addEventListener('click', guess);
  }
  document.addEventListener('click', e => { if (e.target.closest('[data-view="settings"]')) setTimeout(render, 0); });
  chrome.runtime.onMessage.addListener(msg => { if (msg && msg.type === 'ail:changed') setTimeout(render, 1500); });
  chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.interests && !editing) { data = I.clean(ch.interests.newValue); render(); } });

  // AI 비서 추천 질문용: 기록이 있는 확인한 관심사 하나
  function pick() {
    const on = data.list.filter(x => x.state === 'on' && I.recsOf(x, S().all || []).length);
    return on.length ? on[Math.floor(Math.random() * on.length)].name : '';
  }

  reload();
  // 기록을 다 읽기 전에 그렸으면, 기록이 생기면 한 번 더 그림
  (function wait(n) {
    if ((S().all || []).length) { render(); return; }
    if (n < 30) setTimeout(() => wait(n + 1), 500);
  })(0);
  window.AILInterestsUI = { render, reload, pick, data: () => data };
})();
