/*
 * AI 검색 기록 도서관: 저장소 (IndexedDB)
 * 백그라운드(background.js)와 도서관 페이지(library.js)가 함께 씁니다.
 *
 * 기록 하나(session) = 대화 하나
 * {
 *   id, type: 'text' | 'lens', title, url, callNo, source, threadId(구글 대화 번호 mtid, 0.2.2부터),
 *   createdAt, updatedAt,
 *   turns: [{ q, a, sources: [{ title, url }], rough, at, updatedAt }],
 *   thumbnail, favorite, memo, tags, category,
 *   summary, keyPoints, recallQs, cardAt, cardModel   ← Gemini 복습 카드 (0.2.3부터, 없으면 null)
 *   topic, topicBy('gemini' | 'user')   ← 주제 서가 (0.3.3부터, 없으면 null. DB 버전은 그대로 2)
 *   emb(Float32Array 768), embModel, embSig   ← Gemini 임베딩 (0.3.6부터, 없으면 없음. 백업 파일에는 안 넣음)
 *   review: { step, due, count, last, off, log }   ← 망각곡선 복습 일정 (log: { at, g: again|hard|good|seen|skip|off|on, m?: read|quiz }, 0.4.2)
 *   kind, kindBy, kindWhy, kindSure, purposes, purpose, buy, ask   ← 기록 유형·"확인할 것" (0.4.0, kinds.js 참고. DB 버전은 그대로 3)
 *   table   ← 결정·선택 비교표 (0.4.3, decide.js 참고)
 *   bundle, era ← 주제 묶음·시대 (0.4.5, context.js 참고)
 *   fresh ← 신선도 { cat, why, by, at, ok } (0.4.15, fresh.js 참고)
 *   followUp, outcome   ← 문맥에 맞는 후속 질문과 내 답 (0.4.1, kinds.js 참고. buy는 지우지 않고 outcome으로 옮겨 씀)
 * }
 *
 * DB 버전 2 (0.3.0): 휴지통 store 'trash'(기록 + deletedAt), sessions에 threadId 인덱스.
 *   업그레이드할 때 기존 store는 지우지 않고, 대화 번호가 없는 예전 기록은 url의 mtid로 채움.
 * DB 버전 3 (0.3.7): 정리 노트 store 'notes' 추가 (기존 store는 그대로).
 *   노트 = { id, kind: 'topic' | 'tag', key, title, body(마크다운, [1] 같은 번호는 sourceIds 순서), sourceIds, model, createdAt, updatedAt }
 */
(function (root) {
  'use strict';

  const DB_NAME = 'ai-search-library';
  const DB_VERSION = 3;
  const DAY = 86400000;
  const TRASH_DAYS = 30;
  let dbPromise = null;

  function threadFromUrl(url) {
    try { return new URL(url).searchParams.get('mtid') || null; } catch (e) { return null; }
  }

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = e => {
        const db = req.result;
        const tx = req.transaction;
        let ss;
        if (!db.objectStoreNames.contains('sessions')) {
          ss = db.createObjectStore('sessions', { keyPath: 'id' });
          ss.createIndex('createdAt', 'createdAt');
          ss.createIndex('updatedAt', 'updatedAt');
        } else {
          ss = tx.objectStore('sessions');
        }
        if (!ss.indexNames.contains('threadId')) ss.createIndex('threadId', 'threadId');
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('trash')) {
          const t = db.createObjectStore('trash', { keyPath: 'id' });
          t.createIndex('deletedAt', 'deletedAt');
        }
        if (!db.objectStoreNames.contains('notes')) {
          db.createObjectStore('notes', { keyPath: 'id' });
        }
        // 버전 1 → 2: 대화 번호가 없는 예전 기록은 원래 주소(url)의 mtid로 채움 (다른 건 건드리지 않음)
        if (e.oldVersion >= 1 && e.oldVersion < 2) {
          ss.openCursor().onsuccess = ev => {
            const cur = ev.target.result;
            if (!cur) return;
            const rec = cur.value;
            if (!rec.threadId) {
              const tid = threadFromUrl(rec.url);
              if (tid) { rec.threadId = tid; cur.update(rec); }
            }
            cur.continue();
          };
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        // 새 버전 코드가 DB를 올리려 하면 이 연결은 비켜 줌 (업그레이드가 막히지 않게)
        db.onversionchange = () => { db.close(); dbPromise = null; };
        resolve(db);
      };
      req.onerror = () => { dbPromise = null; reject(req.error); };
    });
    return dbPromise;
  }

  const keyOf = s => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();

  function dayKey(ts) {
    const d = new Date(ts);
    return d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
  }

  function unionSources(a, b) {
    const out = [];
    const seen = new Set();
    for (const s of [...(a || []), ...(b || [])]) {
      if (!s || !s.url || seen.has(s.url)) continue;
      seen.add(s.url);
      out.push({ title: s.title || s.url, url: s.url });
    }
    return out.slice(0, 60);
  }

  // 같은 질문이면 답변을 업데이트하고, 새 질문이면 뒤에 붙임. 기존 질문은 지우지 않음.
  function mergeTurns(existing, incoming, now) {
    const turns = (existing || []).map(t => ({ ...t }));
    const newQs = [];
    let updated = 0;
    for (const it of incoming || []) {
      if (!it || !it.q) continue;
      const k = keyOf(it.q);
      const found = turns.find(t => keyOf(t.q) === k);
      const a = it.a || '';
      if (!found) {
        turns.push({
          q: it.q, a, sources: unionSources([], it.sources),
          rough: !!it.rough, at: it.at || now, updatedAt: now,
        });
        newQs.push(it.q);
        continue;
      }
      // 통째로 저장한 답변은 제대로 읽은 답변으로 교체, 반대로는 교체하지 않음
      const better = (found.rough && !it.rough) ||
        (!!found.rough === !!it.rough && a.length >= (found.a || '').length * 0.6);
      if (a && a !== found.a && better) {
        found.a = a;
        found.rough = !!it.rough;
        found.updatedAt = now;
        updated++;
      }
      found.sources = unionSources(found.sources, it.sources);
    }
    return { turns, newQs, updated };
  }

  function emptyRecord(inc, now) {
    return {
      id: inc.id,
      type: ['lens', 'claude', 'gemini'].includes(inc.type) ? inc.type : 'text',
      title: inc.pageTitle || inc.title || (inc.turns && inc.turns[0] && inc.turns[0].q) || '(제목 없음)',
      url: inc.url || '',
      callNo: inc.callNo || '',
      threadId: inc.threadId || threadFromUrl(inc.url) || null,
      source: inc.source || 'live',
      createdAt: inc.createdAt || now,
      updatedAt: inc.updatedAt || now,
      turns: [],
      thumbnail: inc.thumbnail || null,
      favorite: !!inc.favorite,
      memo: inc.memo || '',
      tags: Array.isArray(inc.tags) ? inc.tags.slice(0, 30) : [],
      category: inc.category || null,
      topic: inc.topic || null,
      topicBy: inc.topicBy || null,
      summary: inc.summary || null,
      keyPoints: inc.keyPoints || null,
      recallQs: inc.recallQs || null,
      cardAt: inc.cardAt || null,
      cardModel: inc.cardModel || null,
      review: inc.review || null,
      ...kindFields(inc),
    };
  }

  // 기록 유형 칸 (0.4.0). 백업에서 가져올 때도 그대로 옮김
  const KIND_KEYS = ['kind', 'kindBy', 'kindWhy', 'kindSure', 'purposes', 'purpose', 'buy', 'ask', 'followUp', 'outcome', 'table', 'bundle', 'era', 'fresh'];
  function kindFields(inc) {
    const o = {};
    for (const k of KIND_KEYS) if (inc[k] !== undefined && inc[k] !== null) o[k] = inc[k];
    return o;
  }

  function txDone(t) {
    return new Promise((resolve, reject) => {
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('transaction aborted'));
    });
  }

  function reqP(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function getAll() {
    const db = await open();
    const t = db.transaction('sessions', 'readonly');
    return reqP(t.objectStore('sessions').getAll());
  }

  async function get(id) {
    const db = await open();
    const t = db.transaction('sessions', 'readonly');
    return reqP(t.objectStore('sessions').get(id));
  }

  async function patch(id, fields) {
    const db = await open();
    const t = db.transaction('sessions', 'readwrite');
    const store = t.objectStore('sessions');
    const rec = await reqP(store.get(id));
    if (!rec) return null;
    Object.assign(rec, fields);
    store.put(rec);
    await txDone(t);
    return rec;
  }

  // 대화 번호(mtid)로 찾기 (인덱스 사용)
  async function getByThread(threadId) {
    if (!threadId) return null;
    const db = await open();
    const t = db.transaction('sessions', 'readonly');
    return reqP(t.objectStore('sessions').index('threadId').get(threadId));
  }

  // ───────── 휴지통 ─────────
  // 삭제하면 기록을 'trash' store로 옮김. 30일 뒤 자동으로 비움.
  async function remove(id) {
    const db = await open();
    const t = db.transaction(['sessions', 'trash'], 'readwrite');
    const ss = t.objectStore('sessions');
    const rec = await reqP(ss.get(id));
    if (rec) {
      rec.deletedAt = Date.now();
      t.objectStore('trash').put(rec);
      ss.delete(id);
    }
    await txDone(t);
    return !!rec;
  }

  async function listTrash() {
    const db = await open();
    const t = db.transaction('trash', 'readonly');
    return reqP(t.objectStore('trash').getAll());
  }

  async function restore(id) {
    const db = await open();
    const t = db.transaction(['sessions', 'trash'], 'readwrite');
    const ss = t.objectStore('sessions');
    const ts = t.objectStore('trash');
    const rec = await reqP(ts.get(id));
    if (!rec) { await txDone(t); return null; }
    delete rec.deletedAt;
    const ex = await reqP(ss.get(id));
    if (ex) {
      // 그사이 같은 기록이 새로 생겼으면 질문을 합침
      ex.turns = mergeTurns(rec.turns, ex.turns, Date.now()).turns;
      ss.put(ex);
    } else {
      ss.put(rec);
    }
    ts.delete(id);
    await txDone(t);
    return ex || rec;
  }

  // 휴지통에서 완전히 지움. ids가 없으면 휴지통 전체.
  // 지운 대화 번호는 기억해 둬서 기록 동기화가 다시 가져오지 않게 함.
  async function purge(ids) {
    const db = await open();
    const t = db.transaction(['trash', 'meta'], 'readwrite');
    const ts = t.objectStore('trash');
    const ms = t.objectStore('meta');
    const list = [];
    if (ids) {
      for (const id of ids) { const r = await reqP(ts.get(id)); if (r) list.push(r); }
    } else {
      list.push(...await reqP(ts.getAll()));
    }
    const gone = await reqP(ms.get('purgedThreads'));
    const threads = new Set((gone && gone.value) || []);
    for (const r of list) {
      if (r.threadId) threads.add(r.threadId);
      ts.delete(r.id);
    }
    ms.put({ key: 'purgedThreads', value: [...threads].slice(-3000) });
    await txDone(t);
    return list.length;
  }

  // 30일 지난 것만 비움
  async function purgeExpired(now) {
    now = now || Date.now();
    const old = (await listTrash()).filter(r => (r.deletedAt || 0) < now - TRASH_DAYS * DAY).map(r => r.id);
    return old.length ? purge(old) : 0;
  }

  async function purgedThreads() {
    const db = await open();
    const t = db.transaction('meta', 'readonly');
    const r = await reqP(t.objectStore('meta').get('purgedThreads'));
    return (r && r.value) || [];
  }

  // 자동 캡처에서 들어온 대화를 저장 (없으면 새로 만들고 청구기호 부여)
  async function upsertSession(inc) {
    if (!inc || !inc.id) throw new Error('id가 없는 기록');
    const db = await open();
    const t = db.transaction(['sessions', 'meta', 'trash'], 'readwrite');
    const ss = t.objectStore('sessions');
    const ms = t.objectStore('meta');
    const now = Date.now();
    let result = null;

    const existing = await reqP(ss.get(inc.id));
    const trashed = existing ? null : await reqP(t.objectStore('trash').get(inc.id));
    if (trashed) {
      // 휴지통에 있는 기록은 되살리지 않고 휴지통 안에서만 합침
      const merged = mergeTurns(trashed.turns, inc.turns, now);
      trashed.turns = merged.turns;
      if (inc.threadId && !trashed.threadId) trashed.threadId = inc.threadId;
      t.objectStore('trash').put(trashed);
      result = { created: false, trashed: true, id: trashed.id, newTurns: merged.newQs, updated: merged.updated };
    } else if (!existing) {
      const dk = dayKey(now);
      const seq = await reqP(ms.get('seq-' + dk));
      const n = ((seq && seq.value) || 0) + 1;
      ms.put({ key: 'seq-' + dk, value: n });
      const rec = emptyRecord(inc, now);
      rec.callNo = dk.slice(2) + '-' + String(n).padStart(2, '0');
      const merged = mergeTurns([], inc.turns, now);
      rec.turns = merged.turns;
      ss.put(rec);
      result = { created: true, id: rec.id, newTurns: merged.newQs, updated: 0 };
    } else {
      const merged = mergeTurns(existing.turns, inc.turns, now);
      existing.turns = merged.turns;
      if (inc.url) existing.url = inc.url;
      if (inc.threadId && !existing.threadId) existing.threadId = inc.threadId;
      if (inc.pageTitle) existing.title = inc.pageTitle;
      if (inc.thumbnail && !existing.thumbnail) existing.thumbnail = inc.thumbnail;
      if (merged.newQs.length || merged.updated) existing.updatedAt = now;
      ss.put(existing);
      result = { created: false, id: existing.id, newTurns: merged.newQs, updated: merged.updated };
    }
    await txDone(t);
    return result;
  }

  // 백업 파일 가져오기: 같은 기록은 합치고, 없는 기록은 추가
  async function importSessions(list, trashList) {
    const db = await open();
    const t = db.transaction(['sessions', 'trash'], 'readwrite');
    const ss = t.objectStore('sessions');
    const ts = t.objectStore('trash');
    const now = Date.now();
    let added = 0;
    let merged = 0;
    let trashed = 0;
    // 백업 속 휴지통 기록: 지금 어디에도 없을 때만 휴지통에 넣음
    for (const inc of trashList || []) {
      if (!inc || !inc.id || !Array.isArray(inc.turns)) continue;
      if (await reqP(ss.get(inc.id)) || await reqP(ts.get(inc.id))) continue;
      const rec = emptyRecord(inc, now);
      rec.turns = mergeTurns([], inc.turns, now).turns;
      rec.deletedAt = inc.deletedAt || now;
      ts.put(rec);
      trashed++;
    }
    for (const inc of list || []) {
      if (!inc || !inc.id || !Array.isArray(inc.turns)) continue;
      const ex = await reqP(ss.get(inc.id));
      if (!ex && await reqP(ts.get(inc.id))) continue; // 지금 휴지통에 있는 기록은 되살리지 않음
      if (!ex) {
        const rec = emptyRecord(inc, now);
        rec.turns = mergeTurns([], inc.turns, now).turns;
        ss.put(rec);
        added++;
      } else {
        ex.turns = mergeTurns(ex.turns, inc.turns, now).turns;
        ex.favorite = ex.favorite || !!inc.favorite;
        if (!ex.memo && inc.memo) ex.memo = inc.memo;
        ex.tags = [...new Set([...(ex.tags || []), ...(inc.tags || [])])].slice(0, 30);
        if (!ex.thumbnail && inc.thumbnail) ex.thumbnail = inc.thumbnail;
        if (!ex.review && inc.review) ex.review = inc.review;
        if (!ex.threadId && inc.threadId) ex.threadId = inc.threadId;
        if (inc.topic && (!ex.topic || (inc.topicBy === 'user' && ex.topicBy !== 'user'))) {
          ex.topic = inc.topic;
          ex.topicBy = inc.topicBy || null;
        }
        // 유형: 지금 없거나, 백업 쪽이 내가 고른 것이면 가져옴. 목적·구매 결과·묻기 상태는 없을 때만
        if (inc.kind && (!ex.kind || (inc.kindBy === 'user' && ex.kindBy !== 'user'))) {
          ex.kind = inc.kind; ex.kindBy = inc.kindBy || null; ex.kindWhy = inc.kindWhy || null; ex.kindSure = inc.kindSure;
          if (!ex.purposes && inc.purposes) ex.purposes = inc.purposes;
        }
        if (!ex.purpose && inc.purpose) ex.purpose = inc.purpose;
        if (!ex.buy && inc.buy) ex.buy = inc.buy;
        if (!ex.ask && inc.ask) ex.ask = inc.ask;
        if (!ex.followUp && inc.followUp) ex.followUp = inc.followUp;
        if (!ex.table && inc.table) ex.table = inc.table;
        if (inc.bundle && (!ex.bundle || (inc.bundle.by === 'user' && ex.bundle.by !== 'user'))) ex.bundle = inc.bundle;
        if (!ex.era && inc.era) ex.era = inc.era;
        // 신선도 (0.4.15): 없거나, 백업 쪽이 더 나중에 확인·결정한 것이면 가져옴
        if (inc.fresh && (!ex.fresh || Math.max(inc.fresh.ok || 0, inc.fresh.at || 0) > Math.max(ex.fresh.ok || 0, ex.fresh.at || 0))) ex.fresh = inc.fresh;
        if (inc.outcome && (!ex.outcome || (inc.outcome.at || 0) > (ex.outcome.at || 0))) ex.outcome = inc.outcome;
        if (!ex.summary && inc.summary) {
          ex.summary = inc.summary;
          ex.keyPoints = inc.keyPoints || null;
          ex.recallQs = inc.recallQs || null;
          ex.cardAt = inc.cardAt || null;
          ex.cardModel = inc.cardModel || null;
        }
        ss.put(ex);
        merged++;
      }
    }
    await txDone(t);
    return { added, merged, trashed };
  }

  // ───────── 정리 노트 (0.3.7) ─────────
  async function listNotes() {
    const db = await open();
    const t = db.transaction('notes', 'readonly');
    return reqP(t.objectStore('notes').getAll());
  }

  async function putNote(note) {
    const db = await open();
    const t = db.transaction('notes', 'readwrite');
    t.objectStore('notes').put(note);
    await txDone(t);
    return note;
  }

  async function removeNote(id) {
    const db = await open();
    const t = db.transaction('notes', 'readwrite');
    t.objectStore('notes').delete(id);
    await txDone(t);
  }

  // 백업 속 노트: 없거나 백업 쪽이 더 새것일 때만 넣음
  async function importNotes(list) {
    const db = await open();
    const t = db.transaction('notes', 'readwrite');
    const ns = t.objectStore('notes');
    let n = 0;
    for (const inc of list || []) {
      if (!inc || !inc.id || typeof inc.body !== 'string') continue;
      const ex = await reqP(ns.get(inc.id));
      if (ex && (ex.updatedAt || 0) >= (inc.updatedAt || 0)) continue;
      ns.put(inc);
      n++;
    }
    await txDone(t);
    return n;
  }

  // ───────── 주간 리포트 (0.3.13) ─────────
  // DB 버전은 그대로 두고 meta store에 { key: 'report-YYYY-MM-DD'(그 주 월요일), value: 리포트 } 로 저장
  // 리포트: { id, weekStart, weekEnd, title, body(마크다운), stats, model, createdAt, updatedAt }
  async function listReports() {
    const db = await open();
    const t = db.transaction('meta', 'readonly');
    const all = await reqP(t.objectStore('meta').getAll());
    return all.filter(m => m && typeof m.key === 'string' && m.key.startsWith('report-') && m.value)
      .map(m => m.value).sort((a, b) => b.weekStart - a.weekStart);
  }

  async function putReport(rep) {
    const db = await open();
    const t = db.transaction('meta', 'readwrite');
    t.objectStore('meta').put({ key: 'report-' + rep.id, value: rep });
    await txDone(t);
    return rep;
  }

  async function removeReport(id) {
    const db = await open();
    const t = db.transaction('meta', 'readwrite');
    t.objectStore('meta').delete('report-' + id);
    await txDone(t);
  }

  async function importReports(list) {
    const db = await open();
    const t = db.transaction('meta', 'readwrite');
    const ms = t.objectStore('meta');
    let n = 0;
    for (const inc of list || []) {
      if (!inc || !inc.id || typeof inc.body !== 'string') continue;
      const ex = await reqP(ms.get('report-' + inc.id));
      if (ex && ex.value && (ex.value.updatedAt || 0) >= (inc.updatedAt || 0)) continue;
      ms.put({ key: 'report-' + inc.id, value: inc });
      n++;
    }
    await txDone(t);
    return n;
  }

  // ───────── AI 비서 대화 (0.4.18) ─────────
  // DB 버전은 그대로 두고 meta store에 { key: 'chat-<id>', value: 대화 } 로 저장
  // (이름이 put/remove로 시작하지 않는 건 library.js가 옵시디언 동기화로 감싸지 않게)
  // 대화: { id, title, msgs: [{ role: 'me'|'ai', text, ids, refs, followups, hint, via, action, google, error, at }], createdAt, updatedAt, pinned }
  async function listChats() {
    const db = await open();
    const t = db.transaction('meta', 'readonly');
    const all = await reqP(t.objectStore('meta').getAll());
    return all.filter(m => m && typeof m.key === 'string' && m.key.startsWith('chat-') && m.value && Array.isArray(m.value.msgs))
      .map(m => m.value).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  async function saveChat(c) {
    const db = await open();
    const t = db.transaction('meta', 'readwrite');
    t.objectStore('meta').put({ key: 'chat-' + c.id, value: c });
    await txDone(t);
    return c;
  }

  async function dropChat(id) {
    const db = await open();
    const t = db.transaction('meta', 'readwrite');
    t.objectStore('meta').delete('chat-' + id);
    await txDone(t);
  }

  // 백업에서 가져오기: 없거나 더 새것일 때만
  async function importChats(list) {
    const db = await open();
    const t = db.transaction('meta', 'readwrite');
    const ms = t.objectStore('meta');
    let n = 0;
    for (const inc of list || []) {
      if (!inc || !inc.id || !Array.isArray(inc.msgs)) continue;
      const ex = await reqP(ms.get('chat-' + inc.id));
      if (ex && ex.value && (ex.value.updatedAt || 0) >= (inc.updatedAt || 0)) continue;
      ms.put({ key: 'chat-' + inc.id, value: inc });
      n++;
    }
    await txDone(t);
    return n;
  }

  // 백업 파일 내용 (휴지통 기록, 정리 노트도 포함, version 3. 0.3.13부터 reports도, 0.4.18부터 chats도)
  async function exportAll() {
    // 임베딩(emb)은 다시 만들 수 있고 파일만 커지니 백업에서 뺌
    const strip = r => { const { emb, embModel, embSig, ...rest } = r; return rest; };
    const sessions = (await getAll()).map(strip);
    const trash = (await listTrash()).map(strip);
    const notes = await listNotes();
    const reports = await listReports();
    const chats = await listChats();
    // 0.4.20 내 관심사 (chrome.storage.local 'interests')
    let interests = null;
    try { interests = (await chrome.storage.local.get('interests')).interests || null; } catch (e) { interests = null; }
    return {
      app: 'ai-search-library',
      version: 3,
      exportedAt: new Date().toISOString(),
      sessions,
      trash,
      notes,
      reports,
      chats,
      interests,
    };
  }

  // ───────── 망각곡선 복습 (간격 반복) ─────────
  // 기억났으면 다음 칸으로: 1일 → 3일 → 7일 → 14일 → 30일 → 60일 → 120일
  const INTERVALS = [1, 3, 7, 14, 30, 60, 120];

  function dayStart(ts) {
    const d = new Date(ts);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  function reviewOf(rec) {
    const r = (rec && rec.review) || {};
    return {
      step: Number.isInteger(r.step) ? r.step : 0,
      due: r.due || (dayStart(rec.createdAt || Date.now()) + INTERVALS[0] * DAY),
      count: r.count || 0,
      last: r.last || null,
      off: !!r.off,
      log: Array.isArray(r.log) ? r.log : [],
    };
  }

  function isDue(rec, now) {
    const r = reviewOf(rec);
    return !r.off && r.due < dayStart(now || Date.now()) + DAY;
  }

  // 각 버튼을 눌렀을 때의 다음 일정
  function plan(rec, now) {
    now = now || Date.now();
    const r = reviewOf(rec);
    const last = INTERVALS.length - 1;
    const at = (step, days) => {
      days = days || INTERVALS[step];
      return { step, days, due: dayStart(now) + days * DAY };
    };
    const hardStep = Math.min(r.step, last);
    return {
      again: at(0),
      hard: at(hardStep, hardStep === 0 ? 2 : INTERVALS[hardStep]),
      good: at(Math.min(r.count === 0 && r.step === 0 ? 1 : r.step + 1, last)),
    };
  }

  // 복습 처리 하나 (0.4.2: 모든 처리를 log에 남김 { at, g, m? })
  //   again / hard / good: 예전 3단계 채점 (퀴즈 모드, "전에 물어봤어요"의 기억나요)
  //   seen: 다시 읽고 확인했어요 = good과 같은 다음 간격
  //   skip: 이번엔 안 봄. 단계는 그대로, 다음 복습만 내일
  //   off / on: 복습에서 빼기 / 다시 넣기 (기록은 그대로)
  // mode: 'read' | 'quiz' (어느 화면에서 했는지, 없으면 안 적음)
  const ACTS = ['again', 'hard', 'good', 'seen', 'skip', 'off', 'on'];
  async function reviewAct(id, a, mode) {
    if (!ACTS.includes(a)) throw new Error('알 수 없는 복습 처리: ' + a);
    const db = await open();
    const t = db.transaction('sessions', 'readwrite');
    const store = t.objectStore('sessions');
    const rec = await reqP(store.get(id));
    if (!rec) return null;
    const now = Date.now();
    const r = reviewOf(rec);
    const log = [...r.log, mode ? { at: now, g: a, m: mode } : { at: now, g: a }].slice(-50);
    if (a === 'skip') {
      rec.review = { ...r, due: dayStart(now) + DAY, log };
    } else if (a === 'off' || a === 'on') {
      rec.review = { ...r, off: a === 'off', log };
      if (a === 'on' && rec.review.due < dayStart(now)) rec.review.due = dayStart(now);
    } else {
      const next = plan(rec, now)[a === 'seen' ? 'good' : a];
      rec.review = { step: next.step, due: next.due, count: r.count + 1, last: now, off: false, log };
    }
    store.put(rec);
    await txDone(t);
    return rec;
  }

  const grade = (id, g, mode) => reviewAct(id, g, mode);
  const setReviewOff = (id, off) => reviewAct(id, off ? 'off' : 'on');

  // 되돌리기: 처리 전 review를 그대로 다시 넣음 (null이면 복습 전 상태)
  async function setReview(id, review) {
    return patch(id, { review: review || null });
  }

  // filter(rec): 복습에 넣을 기록인지 (0.4.2 유형별 복습 대상). 없으면 전부
  async function countDue(filter) {
    const now = Date.now();
    return (await getAll()).filter(r => isDue(r, now) && (!filter || filter(r))).length;
  }

  root.AILDB = {
    INTERVALS, TRASH_DAYS, reviewOf, isDue, plan, grade, setReviewOff, reviewAct, setReview, countDue, open, getAll, get, getByThread, patch,
    remove, listTrash, restore, purge, purgeExpired, purgedThreads,
    upsertSession, importSessions, exportAll, keyOf, mergeTurns, threadFromUrl,
    listNotes, putNote, removeNote, importNotes, listReports, putReport, removeReport, importReports,
    listChats, saveChat, dropChat, importChats };
})(typeof globalThis !== 'undefined' ? globalThis : self);
