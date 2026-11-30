// activity.js — 활동 로그 (0.4.12, `AILActivity`)
// 언제 무엇을 저장·정리·동기화·백업했는지, 무엇이 실패했는지 한 줄씩 남김. 캡처 실패도 여기에.
// - 저장소: storage.local 'activityLog' (오래된 것부터, 최대 MAX줄). 쓰는 건 background 하나만 (여러 곳이 동시에 쓰다 줄이 사라지지 않게).
//   다른 곳(도서관 페이지·offscreen·사이트 화면)은 `add()`가 'ail:log' 메시지로 background에 부탁함.
// - 줄: { at, type, level: 'ok'|'warn'|'error', msg, id?, site? }
//   type: save 저장 / fail 캡처 실패 / block 저장 막음 / sync 동기화 / card 자동 정리 / batch 일괄 작업 / backup 백업 / obsidian 옵시디언 / trash 휴지통
// - 'activitySeen': 도서관에서 마지막으로 로그를 본 때 → 그 뒤 문제(warn·error)가 있으면 도서관을 열 때 알려 줌
// - 막은 기록(block)은 제목을 남기지 않음 (개인정보)
(function (root) {
  'use strict';
  const KEY = 'activityLog';
  const SEEN = 'activitySeen';
  const MAX = 1000;
  const TYPES = {
    save: '💾 저장', fail: '⚠️ 캡처 실패', block: '🔒 저장 막음', sync: '🔄 동기화', card: '🤖 자동 정리',
    batch: '🗂️ 일괄 작업', backup: '💽 백업', obsidian: '📝 옵시디언', trash: '🗑️ 휴지통',
    archive: '📦 보관함', // 0.4.13 보관함 확인 (lib-archive.js)
  };
  const isWorker = typeof ServiceWorkerGlobalScope !== 'undefined' && root instanceof ServiceWorkerGlobalScope;

  function clean(e) {
    const level = ['ok', 'warn', 'error'].includes(e && e.level) ? e.level : 'ok';
    const out = { at: +e.at || Date.now(), type: TYPES[e.type] ? e.type : 'save', level, msg: String(e.msg || '').slice(0, 300) };
    if (e.id) out.id = String(e.id).slice(0, 200);
    if (e.site) out.site = String(e.site).slice(0, 20);
    return out;
  }

  // background 안에서만: 차례대로 씀
  let chain = Promise.resolve();
  function write(entry) {
    chain = chain.then(async () => {
      const r = await chrome.storage.local.get(KEY);
      const list = Array.isArray(r[KEY]) ? r[KEY] : [];
      list.push(clean(entry));
      await chrome.storage.local.set({ [KEY]: list.length > MAX ? list.slice(-MAX) : list });
    }).catch(() => {});
    return chain;
  }

  function add(entry) {
    if (isWorker) return write(entry);
    try { return chrome.runtime.sendMessage({ type: 'ail:log', entry }).catch(() => {}); } catch (e) { return Promise.resolve(); }
  }

  async function list() {
    const r = await chrome.storage.local.get(KEY);
    return Array.isArray(r[KEY]) ? r[KEY] : [];
  }
  function clear() {
    if (isWorker) { chain = chain.then(() => chrome.storage.local.set({ [KEY]: [] })); return chain; }
    return chrome.runtime.sendMessage({ type: 'ail:log-clear' }).catch(() => {});
  }

  const short = (t, n = 60) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

  root.AILActivity = { KEY, SEEN, TYPES, add, write, list, clear, short };

  // ───────── background: 메시지 받기 + 다른 "마지막 결과" 정보가 바뀌면 로그로 옮기기 ─────────
  if (isWorker) {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || msg.target === 'offscreen') return false;
      if (msg.type === 'ail:log' && msg.entry) {
        const e = { ...msg.entry };
        if (sender && sender.tab && sender.tab.incognito) return false;
        write(e).then(() => sendResponse({ ok: true }));
        return true;
      }
      if (msg.type === 'ail:log-clear') { clear().then(() => sendResponse({ ok: true })); return true; }
      return false;
    });

    // 동기화·백업·옵시디언은 이미 storage에 마지막 결과를 남기므로, 그게 바뀌는 걸 보고 한 줄씩 씀 (그 코드는 안 고쳐도 됨)
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area !== 'local') return;
      const diff = k => ch[k] ? [ch[k].oldValue || {}, ch[k].newValue || {}] : null;
      let d;
      if ((d = diff('syncInfo'))) {
        const [a, b] = d;
        if (b.at && b.at !== a.at) {
          const how = b.auto ? '자동 동기화' : '기록 동기화';
          const nums = `새로 ${b.saved || 0}개, 질문 추가 ${b.updated || 0}개` + (b.failed ? `, 실패 ${b.failed}개` : '');
          write({ type: 'sync', level: b.error ? 'error' : (b.failed ? 'warn' : 'ok'), msg: b.error ? `${how} 멈춤: ${b.error} (${nums})` : `${how} 끝: ${nums}` });
        }
      }
      if ((d = diff('backupInfo'))) {
        const [a, b] = d;
        if (b.at && b.at !== a.at) write({ type: 'backup', msg: `${b.auto ? '자동 ' : ''}백업 완료: 기록 ${b.count || 0}개 (${String(b.file || '기록도서관-백업').split(/[\\/]/).pop()})` });
        if (b.errorAt && b.errorAt !== a.errorAt && b.error) write({ type: 'backup', level: 'error', msg: '백업 실패: ' + b.error });
        if (b.warn && b.warn !== a.warn) write({ type: 'backup', level: 'warn', msg: b.warn });
      }
      if ((d = diff('obsidianInfo'))) {
        const [a, b] = d;
        if (b.at && b.at !== a.at && (b.written || b.removed)) write({ type: 'obsidian', msg: `옵시디언에 파일 ${b.written || 0}개 씀` + (b.removed ? `, ${b.removed}개 지움` : '') });
        if (b.errorAt && b.errorAt !== a.errorAt && b.error) write({ type: 'obsidian', level: 'error', msg: '옵시디언 쓰기 실패: ' + b.error });
        if (b.needPermission && !a.needPermission) write({ type: 'obsidian', level: 'warn', msg: '옵시디언 폴더 권한이 필요해요 (설정 → 옵시디언 → 폴더 권한 다시 주기)' });
      }
    });
    return;
  }

  // ───────── 도서관 페이지: 설정 화면 "활동 로그" 칸 + 문제 알림 ─────────
  if (typeof document === 'undefined') return;
  const $ = id => document.getElementById(id);
  const box = $('act-list');
  if (!box) return;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const FILTERS = {
    all: () => true,
    problem: e => e.level !== 'ok',
    save: e => e.type === 'save' || e.type === 'fail' || e.type === 'block',
    ai: e => e.type === 'card' || e.type === 'batch' || e.type === 'archive',
    keep: e => e.type === 'sync' || e.type === 'backup' || e.type === 'obsidian' || e.type === 'trash',
  };
  let shown = 100;
  const when = at => new Date(at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const line = e => `${when(e.at)} [${TYPES[e.type] || e.type}] ${e.msg}`;

  async function render() {
    const f = FILTERS[$('act-filter').value] || FILTERS.all;
    const all = (await list()).slice().reverse();
    const items = all.filter(f);
    $('act-sum').textContent = all.length
      ? `모두 ${all.length}줄 (최근 ${MAX}줄까지 보관), 문제 ${all.filter(FILTERS.problem).length}줄`
      : '아직 남은 활동이 없어요. 검색을 저장하면 여기에 한 줄씩 쌓여요.';
    box.innerHTML = items.slice(0, shown).map(e => `
      <li class="act-row ${e.level}">
        <time>${esc(when(e.at))}</time>
        <span class="act-type">${esc(TYPES[e.type] || e.type)}</span>
        <span class="act-msg">${esc(e.msg)}</span>
        ${e.id ? `<button type="button" class="act-open" data-id="${esc(e.id)}">열기</button>` : ''}
      </li>`).join('');
    $('act-more').hidden = items.length <= shown;
  }

  async function markSeen() {
    await chrome.storage.local.set({ [SEEN]: Date.now() });
  }

  // 도서관을 열 때: 마지막으로 본 뒤 생긴 문제가 있으면 알려 줌
  async function notifyProblems() {
    const seen = (await chrome.storage.local.get(SEEN))[SEEN] || 0;
    const bad = (await list()).filter(e => e.at > seen && e.level !== 'ok');
    if (!bad.length) return;
    const fails = bad.filter(e => e.type === 'fail').length;
    const el = $('act-alert');
    el.querySelector('span').textContent = fails
      ? `캡처 실패 ${fails}건을 포함해 문제가 ${bad.length}건 있었어요. 구글 화면이 바뀌었을 수 있어요.`
      : `지난번 이후 문제가 ${bad.length}건 있었어요.`;
    el.hidden = false;
  }

  function openLog() {
    const L = window.AILLib;
    if (L && L.showView) L.showView('settings');
    if (window.AILSettings) AILSettings.open('act-list');
    $('act-filter').value = 'problem';
    shown = 100;
    render();
    markSeen();
    $('act-alert').hidden = true;
    setTimeout(() => $('panel-activity').scrollIntoView({ block: 'start', behavior: 'smooth' }), 50);
  }

  $('act-filter').addEventListener('change', () => { shown = 100; render(); });
  $('act-more').addEventListener('click', () => { shown += 200; render(); });
  $('act-copy').addEventListener('click', async () => {
    const f = FILTERS[$('act-filter').value] || FILTERS.all;
    const text = '기록도서관 활동 로그 (버전 ' + chrome.runtime.getManifest().version + ')\n' +
      (await list()).filter(f).slice(-200).map(line).join('\n');
    try { await navigator.clipboard.writeText(text); $('act-msg').textContent = '복사했어요. Claude Code에 붙여넣으면 무엇이 문제인지 같이 볼 수 있어요.'; }
    catch (e) { $('act-msg').textContent = '복사하지 못했어요.'; }
  });
  $('act-clear').addEventListener('click', async () => {
    if (!confirm('활동 로그를 모두 지울까요? (기록은 그대로예요)')) return;
    await clear();
    $('act-msg').textContent = '로그를 지웠어요.';
    render();
  });
  box.addEventListener('click', e => {
    const b = e.target.closest('.act-open');
    if (!b) return;
    const L = window.AILLib;
    if (!L || !L.state.all.some(s => s.id === b.dataset.id)) { $('act-msg').textContent = '그 기록은 지금 도서관에 없어요 (휴지통에 있거나 지워졌어요).'; return; }
    L.showView('library');
    L.openDetail(b.dataset.id);
  });
  $('act-alert-open').addEventListener('click', openLog);
  $('act-alert-close').addEventListener('click', () => { $('act-alert').hidden = true; markSeen(); });
  // 로그 칸을 펼쳐서 보면 "본 것"으로 침
  $('p-activity').addEventListener('click', () => setTimeout(() => { if (!$('panel-activity').classList.contains('folded')) markSeen(); }, 0));
  chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch[KEY]) render(); });

  render();
  notifyProblems().catch(() => {});
  root.AILActivity.openLog = openLog;
})(typeof self !== 'undefined' ? self : this);
