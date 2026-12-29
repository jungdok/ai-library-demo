/*
 * 기록도서관 데모: 확장 프로그램 흉내 (demo/shim.js)
 * 데모 페이지(GitHub Pages)에서 library.html이 확장 프로그램 없이 열리게 chrome.* 를 대신 채움.
 * db.js보다 먼저 로드됨 (tools/build-demo.ps1이 끼워 넣음). 확장 프로그램 폴더에서는 쓰이지 않음.
 *
 * - 저장은 방문한 사람 브라우저 안에만: chrome.storage → localStorage, 기록 → IndexedDB(db.js 그대로).
 * - 바깥 서버로는 아무것도 보내지 않음: 다른 주소로 가는 fetch는 막음 (Gemini 포함).
 * - 처음 열면 demo/sample.json(가상의 예시 기록)을 넣음. 넣는 동안 AILDB·chrome.storage 호출은 기다림.
 *
 * sample.json 날짜 표기: "@-12d 14:20" = 오늘 0시 기준 12일 전 14시 20분, "@3d" = 3일 뒤 0시.
 *   데모를 연 날 기준으로 바꿔 넣어서 언제 열어도 "최근 기록"처럼 보임.
 * 기록의 dueIn: 복습까지 남은 날 (0이나 음수 = 오늘 복습). 지식·방법 기록에 없으면 며칠 뒤로 정함.
 */
(function () {
  'use strict';

  const SEED_VERSION = '1';                 // sample.json 구조를 바꾸면 올리기 (방문자 예시 기록을 새로 넣음)
  const LS = 'ail-demo:';                   // localStorage 이름 앞머리
  const SK = LS + 's:';                     // chrome.storage.local 칸
  const DB_NAME = 'ai-search-library';
  const DAY = 86400000;
  const DEMO_MSG = '데모 버전에서는 이 기능을 쓸 수 없어요. 확장 프로그램에서 쓰는 기능이에요.';

  window.AIL_DEMO = { SEED_VERSION, LS, DEMO_MSG };

  // ───────── 바깥으로 나가는 요청 막기 ─────────
  const realFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    try {
      const url = new URL(typeof input === 'string' ? input : input.url, location.href);
      if (url.origin !== location.origin) return Promise.reject(new Error('데모에서는 바깥 서버로 아무것도 보내지 않아요.'));
    } catch (e) { return Promise.reject(e); }
    return realFetch(input, init);
  };

  // ───────── 예시 기록을 다 넣을 때까지 기다리는 약속 ─────────
  let markReady;
  const ready = new Promise(res => { markReady = res; });
  window.AIL_DEMO.ready = ready;

  // ───────── chrome.storage (localStorage) ─────────
  const rawGet = k => { try { const v = localStorage.getItem(SK + k); return v == null ? undefined : JSON.parse(v); } catch (e) { return undefined; } };
  const rawSet = (k, v) => { try { localStorage.setItem(SK + k, JSON.stringify(v)); } catch (e) { /* 저장 공간이 없으면 이번 방문 동안만 */ } };
  const rawDel = k => { try { localStorage.removeItem(SK + k); } catch (e) {} };
  const allKeys = () => { const out = []; try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith(SK)) out.push(k.slice(SK.length)); } } catch (e) {} return out; };

  const changeListeners = [];
  function fireChanges(changes) {
    if (!Object.keys(changes).length) return;
    setTimeout(() => changeListeners.forEach(fn => { try { fn(changes, 'local'); } catch (e) { console.error(e); } }), 0);
  }

  const local = {
    async get(keys) {
      await ready;
      const out = {};
      if (keys == null) { for (const k of allKeys()) out[k] = rawGet(k); return out; }
      if (typeof keys === 'string') keys = [keys];
      if (Array.isArray(keys)) { for (const k of keys) { const v = rawGet(k); if (v !== undefined) out[k] = v; } return out; }
      for (const [k, def] of Object.entries(keys)) { const v = rawGet(k); out[k] = v === undefined ? def : v; }
      return out;
    },
    async set(obj) {
      await ready;
      const ch = {};
      for (const [k, v] of Object.entries(obj || {})) { ch[k] = { oldValue: rawGet(k), newValue: v }; rawSet(k, v); }
      fireChanges(ch);
    },
    async remove(keys) {
      await ready;
      const ch = {};
      for (const k of [].concat(keys)) { const old = rawGet(k); if (old !== undefined) { ch[k] = { oldValue: old }; rawDel(k); } }
      fireChanges(ch);
    },
    async clear() { await ready; const ch = {}; for (const k of allKeys()) { ch[k] = { oldValue: rawGet(k) }; rawDel(k); } fireChanges(ch); },
  };

  // ───────── chrome.runtime ─────────
  const msgListeners = [];
  // library.js 등이 듣는 메시지를 데모 쪽에서 보낼 때 (예: 새 기록 저장 → 'ail:changed')
  function dispatch(msg) {
    msgListeners.forEach(fn => { try { fn(msg, { id: 'demo' }, () => {}); } catch (e) { console.error(e); } });
  }
  window.AIL_DEMO.dispatch = dispatch;

  function lineOf(s) {
    const a = (s.turns && s.turns[0] && s.turns[0].a) || '';
    return s.summary || String(a).replace(/[#*`>|_-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90);
  }

  async function recall(msg) {
    const all = await window.AILDB.getAll();
    let rec = null;
    const pick = window.AIL_DEMO.recallFor && window.AIL_DEMO.recallFor[msg.q];
    if (pick) rec = all.find(s => s.id === pick);
    if (!rec && window.AILSimilar) {
      const pool = all.filter(s => s.id !== msg.id && s.kind !== 'junk');
      const r = window.AILSimilar.search(msg.q, pool, { n: 3, wordIndex: window.AILSimilar.buildWordIndex(pool) });
      rec = r.items[0] && r.items[0].rec;
    }
    // "이 기록은 다시 안 띄우기"(0.4.21), 관심사 알림 끄기(0.4.20)
    if (rec && ((rawGet('recallFb') || {}).mute || []).includes(rec.id)) rec = null;
    if (rec && window.AILInterests && window.AILInterests.isQuiet(rec, await window.AILInterests.load())) rec = null;
    if (!rec) return { ok: true, item: null };
    const bundle = rec.bundle && rec.bundle.name;
    const item = { id: rec.id, title: rec.title, callNo: rec.callNo, createdAt: rec.createdAt, line: lineOf(rec), score: 1 };
    if (bundle) { item.bundle = bundle; item.bundleN = all.filter(s => s.bundle && s.bundle.name === bundle).length; }
    if (window.AILFresh) { const f = window.AILFresh.of(rec); if (f.cat !== 'none' && f.stale) item.fresh = window.AILFresh.asOf(rec); }
    return { ok: true, item, more: 0 };
  }

  async function handle(msg) {
    const t = msg && msg.type;
    switch (t) {
      case 'ail:recount': return { ok: true };
      case 'ail:log': {
        const log = rawGet('activityLog') || [];
        log.push(Object.assign({ at: Date.now() }, msg.entry || {}));
        await local.set({ activityLog: log.slice(-1000) });
        return { ok: true };
      }
      case 'ail:log-clear': await local.set({ activityLog: [] }); return { ok: true };
      case 'ail:recall': return recall(msg);
      case 'ail:recall-good': {
        const rec = await window.AILDB.grade(msg.id, 'good');
        dispatch({ type: 'ail:changed' });
        return { ok: !!rec, due: rec && rec.review && rec.review.due };
      }
      case 'ail:recall-fb': { // 데모에서는 "다시 안 띄우기"만 기억 (기준값은 안 바꿈)
        const fb = rawGet('recallFb') || {};
        const mute = fb.mute || [];
        if (msg.a === 'mute' && msg.id && !mute.includes(msg.id)) await local.set({ recallFb: Object.assign({}, fb, { mute: mute.concat(msg.id) }) });
        return { ok: true };
      }
      case 'ail:open-record':
        if (window.AILLib && window.AILLib.openDetail) window.AILLib.openDetail(msg.id);
        return { ok: true };
      default:
        // 동기화·백업·다시 불러오기 등 확장 프로그램에서만 되는 것
        return { ok: false, error: DEMO_MSG };
    }
  }

  const runtime = {
    id: 'demo',
    lastError: undefined,
    getManifest: () => ({ name: 'AI 검색 기록 도서관 (데모)', version: '데모' }),
    getURL: p => new URL(p, location.href).href,
    sendMessage(msg, cb) {
      const p = Promise.resolve().then(() => handle(msg)).catch(e => ({ ok: false, error: String(e && e.message || e) }));
      if (typeof cb === 'function') { p.then(r => cb(r)); return undefined; }
      return p;
    },
    onMessage: { addListener: fn => msgListeners.push(fn), removeListener: fn => { const i = msgListeners.indexOf(fn); if (i >= 0) msgListeners.splice(i, 1); } },
  };

  window.chrome = window.chrome || {};
  window.chrome.storage = {
    local, sync: local, session: local,
    onChanged: { addListener: fn => changeListeners.push(fn), removeListener: fn => { const i = changeListeners.indexOf(fn); if (i >= 0) changeListeners.splice(i, 1); } },
  };
  window.chrome.runtime = runtime;
  window.chrome.tabs = { create: o => { window.open(o && o.url, '_blank', 'noopener'); return Promise.resolve({}); } };
  window.chrome.extension = { inIncognitoContext: false };

  // ───────── 예시 기록 넣기 ─────────
  const today0 = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const RE_AT = /^@(-?\d+(?:\.\d+)?)d(?:\s+(\d{1,2}):(\d{2}))?$/;
  function relTime(s) {
    const m = RE_AT.exec(s);
    if (!m) return s;
    let t = today0() + Number(m[1]) * DAY;
    if (m[2]) t += (+m[2]) * 3600000 + (+m[3]) * 60000;
    return t;
  }
  // "@..." 문자열을 모두 시각(ms)으로
  function walk(v) {
    if (typeof v === 'string') return RE_AT.test(v) ? relTime(v) : v;
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = walk(x); return o; }
    return v;
  }
  const hash = s => { let h = 7; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
  const ymd = ts => { const d = new Date(ts); return String(d.getFullYear()).slice(2) + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0'); };

  function prepSessions(list) {
    const now = Date.now();
    const out = list.map((raw, i) => {
      const s = walk(raw);
      // 미래 시각이 되지 않게 (오늘 늦은 시각을 적어 둔 경우)
      if (!s.createdAt || s.createdAt > now - 5 * 60000) s.createdAt = Math.min(s.createdAt || now, now - (i + 1) * 7 * 60000);
      s.turns = (s.turns || []).map((t, k) => Object.assign({ sources: [] }, t, { at: Math.min(t.at || s.createdAt + k * 3 * 60000, now - 60000) }));
      s.updatedAt = Math.max(s.createdAt, ...s.turns.map(t => t.at));
      s.type = s.type || 'text';
      if (!s.url) s.url = s.type === 'lens' ? 'https://lens.google.com/' : 'https://www.google.com/search?udm=50&q=' + encodeURIComponent((s.turns[0] && s.turns[0].q) || s.title);
      s.source = 'live';
      if (s.summary) { s.cardAt = s.cardAt || s.createdAt + 120000; s.cardModel = s.cardModel || 'gemini-flash-latest'; }
      if (s.topic) s.topicBy = s.topicBy || 'gemini';
      if (s.kind) { s.kindBy = s.kindBy || 'gemini'; if (s.kindSure === undefined) s.kindSure = true; }
      if (typeof s.bundle === 'string') s.bundle = { name: s.bundle, by: 'gemini', at: s.createdAt + 120000 };
      if (s.table) s.table = Object.assign({ note: '', by: 'gemini', at: s.createdAt + 120000 }, s.table);
      if (s.fresh) s.fresh = Object.assign({ why: '', by: 'gemini', at: s.createdAt + 120000 }, s.fresh);
      if (s.followUp) s.followUp = Object.assign({ purpose: '', question: '', picks: [], other: '', reasons: [], by: 'gemini', at: s.createdAt + 120000 }, s.followUp);
      if (s.outcome) s.outcome = Object.assign({ purpose: '', pick: '', price: '', reason: '', note: '', offList: false, at: s.createdAt + DAY, askAt: null }, s.outcome);
      // 복습 일정
      const mem = s.kind === 'know' || s.kind === 'how';
      if (s.dueIn === undefined && mem) s.dueIn = 2 + (hash(s.id) % 16);
      if (s.dueIn !== undefined) {
        const n = s.dueIn;
        const count = 1 + (hash(s.id + 'c') % 3);
        const last = Math.min(s.createdAt + DAY * (1 + (hash(s.id) % 3)), now - 3600000);
        s.review = { step: n <= 0 ? Math.min(count, 2) : Math.min(count + 1, 4), due: today0() + n * DAY, count, last: last > s.createdAt ? last : null, off: false,
          log: last > s.createdAt ? [{ at: last, g: 'seen', m: 'read' }] : [] };
        if (!s.review.last) { s.review.count = 0; s.review.step = 0; }
        delete s.dueIn;
      }
      return s;
    });
    // 청구기호 (날짜별 순번)
    const seq = {};
    out.slice().sort((a, b) => a.createdAt - b.createdAt).forEach(s => {
      const dk = ymd(s.createdAt);
      seq[dk] = (seq[dk] || 0) + 1;
      if (!s.callNo) s.callNo = dk + '-' + String(seq[dk]).padStart(2, '0');
    });
    return out;
  }

  async function seed(db) {
    let flag = null;
    try { flag = localStorage.getItem(LS + 'seed'); } catch (e) {}
    if (flag === SEED_VERSION) return;
    if (flag) {
      // 예전 버전 예시 기록이 있으면 비우고 새로 넣음 (SEED_VERSION을 올렸을 때)
      const idb = await db.open();
      const t = idb.transaction(['sessions', 'trash', 'notes', 'meta'], 'readwrite');
      ['sessions', 'trash', 'notes', 'meta'].forEach(n => t.objectStore(n).clear());
      await new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); });
      for (const k of allKeys()) rawDel(k);
    }
    const res = await realFetch('demo/sample.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error('예시 기록을 불러오지 못했어요 (' + res.status + ')');
    const data = await res.json();
    const sessions = prepSessions(data.sessions || []);
    await db.importSessions(sessions, prepSessions(data.trash || []).map(s => Object.assign(s, { deletedAt: s.deletedAt || Date.now() - 2 * DAY })));
    await db.importNotes(walk(data.notes || []));
    if (data.reports && data.reports.length) await db.importReports(walk(data.reports));
    for (const [k, v] of Object.entries(walk(data.storage || {}))) rawSet(k, v);
    rawSet('activitySeen', Date.now());
    try { localStorage.setItem(LS + 'seed', SEED_VERSION); localStorage.setItem(LS + 'seededAt', String(Date.now())); } catch (e) {}
    window.AIL_DEMO.firstVisit = true;
  }

  // "예시 기록 처음으로 되돌리기": DB와 데모 저장 칸을 비우고 새로고침
  window.AIL_DEMO.reset = function () {
    return new Promise(resolve => {
      try {
        const kill = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && (k.startsWith(SK) || k === LS + 'seed' || k === 'ail-study-tally')) kill.push(k);
        }
        kill.forEach(k => localStorage.removeItem(k));
      } catch (e) {}
      const req = indexedDB.deleteDatabase(DB_NAME);
      const done = () => { resolve(); location.reload(); };
      req.onsuccess = done; req.onerror = done; req.onblocked = () => setTimeout(done, 800);
    });
  };

  // ───────── db.js가 만든 AILDB를 감싸기: 예시 기록을 다 넣은 뒤에 실행되게 ─────────
  const ASYNC = ['open', 'getAll', 'get', 'getByThread', 'patch', 'remove', 'listTrash', 'restore', 'purge', 'purgeExpired', 'purgedThreads',
    'upsertSession', 'importSessions', 'exportAll', 'listNotes', 'putNote', 'removeNote', 'importNotes', 'listReports', 'putReport', 'removeReport',
    'importReports', 'listChats', 'saveChat', 'dropChat', 'importChats', 'grade', 'setReviewOff', 'reviewAct', 'setReview', 'countDue'];
  let wrapped = null;
  Object.defineProperty(window, 'AILDB', {
    configurable: true,
    get: () => wrapped,
    set(raw) {
      const w = Object.assign({}, raw);
      for (const name of ASYNC) if (typeof raw[name] === 'function') w[name] = (...a) => ready.then(() => raw[name](...a));
      wrapped = w;
      window.AIL_DEMO.rawDB = raw;
      seed(raw).catch(e => {
        console.error('[데모] 예시 기록 넣기 실패', e);
        window.AIL_DEMO.seedError = String(e && e.message || e);
      }).then(() => markReady());
    },
  });
})();
