/*
 * 기록도서관: 옵시디언 연동 (0.3.12)
 * File System Access API로 사용자가 고른 폴더(옵시디언 보관함 안의 "검색도서관")에 md 파일을 씀.
 * 새 권한(manifest) 필요 없음. 옵시디언이 꺼져 있어도 됨.
 *
 *   검색도서관/
 *     index.md                 ← 전체 목차 (내 보관함에서 Claude가 맨 먼저 읽는 파일)
 *     <주제>/YYYY-MM-DD 제목.md ← 기록 하나에 파일 하나
 *     정리 노트/<제목>.md
 *     주간 리포트/YYYY-MM-DD 주간 리포트.md (8단계)
 *
 * - 폴더 핸들과 "어떤 기록을 어떤 파일에 어떤 내용으로 썼는지"(sigs)는 별도 작은 DB(ail-obsidian)에 둠. 기록 DB는 건드리지 않음.
 * - 바뀐 기록만 다시 씀. 주제·제목이 바뀌면 예전 파일은 지우고 새 이름으로. 도서관에서 지운(휴지통) 기록의 파일도 지움.
 *   (이 프로그램이 만든 파일만 지움. 사용자가 직접 만든 파일은 건드리지 않음)
 * - 도서관 페이지(library.js)와 보이지 않는 페이지(offscreen.js)가 함께 사용. db.js, topics.js, similar.js가 먼저 로드돼 있어야 함.
 */
(function (root) {
  'use strict';
  const ROOT_NAME = '검색도서관';
  const NOTE_DIR = '정리 노트';
  const REPORT_DIR = '주간 리포트';
  const INFO_KEY = 'obsidianInfo';
  const IMG_DIR = '첨부';
  const FORMAT = 3; // 파일 모양을 바꾸면 올림 → 전부 다시 씀 (2: 날짜를 이름 뒤로, 요약 상자, 렌즈 이미지 / 3: 신선도 fresh·as_of·recheck)

  // ───────── 작은 DB (폴더 핸들, 쓴 기록 목록) ─────────
  let dbP = null;
  function kv() {
    if (!dbP) {
      dbP = new Promise((resolve, reject) => {
        const r = indexedDB.open('ail-obsidian', 1);
        r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('kv')) r.result.createObjectStore('kv'); };
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    }
    return dbP;
  }
  async function kvGet(k) {
    const db = await kv();
    return new Promise((res, rej) => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  }
  async function kvSet(k, v) {
    const db = await kv();
    return new Promise((res, rej) => {
      const t = db.transaction('kv', 'readwrite');
      if (v === undefined) t.objectStore('kv').delete(k); else t.objectStore('kv').put(v, k);
      t.oncomplete = () => res();
      t.onerror = () => rej(t.error);
    });
  }

  async function setInfo(patch) {
    const r = await chrome.storage.local.get(INFO_KEY);
    const info = { ...((r && r[INFO_KEY]) || {}), ...patch };
    await chrome.storage.local.set({ [INFO_KEY]: info });
    return info;
  }

  // ───────── 폴더 ─────────
  async function getDir() {
    const d = await kvGet('dir');
    return d && d.handle ? d : null;
  }

  // 버튼을 눌렀을 때만 부를 것 (브라우저가 사용자 동작을 요구함)
  async function pick() {
    if (!root.showDirectoryPicker) throw new Error('이 브라우저는 폴더 고르기를 지원하지 않아요.');
    const h = await root.showDirectoryPicker({ id: 'ail-obsidian', mode: 'readwrite', startIn: 'documents' });
    // "검색도서관" 폴더가 아니라 보관함(내 보관함)을 골랐으면 그 안에 "검색도서관"을 만들어 씀
    const dir = h.name === ROOT_NAME ? h : await h.getDirectoryHandle(ROOT_NAME, { create: true });
    const label = h.name === ROOT_NAME ? ROOT_NAME : `${h.name}\\${ROOT_NAME}`;
    const old = await getDir();
    const same = old && old.handle && await old.handle.isSameEntry(dir).catch(() => false);
    await kvSet('dir', { handle: dir, label });
    if (!same) await kvSet('sigs', {}); // 다른 폴더면 처음부터 다시 씀
    await setInfo({ folder: label, needPermission: false, error: '' });
    return { label };
  }

  async function forget() {
    await kvSet('dir', undefined);
    await kvSet('sigs', undefined);
    await chrome.storage.local.remove(INFO_KEY);
  }

  // ask: true면 권한을 물어봄 (버튼 클릭 안에서만 가능)
  async function permission(ask) {
    const d = await getDir();
    if (!d) return 'none';
    const opt = { mode: 'readwrite' };
    let p = await d.handle.queryPermission(opt);
    if (p !== 'granted' && ask) p = await d.handle.requestPermission(opt);
    return p;
  }

  // ───────── 마크다운 만들기 ─────────
  const pad = n => String(n).padStart(2, '0');
  const ymd = ts => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  function safeName(s, max) {
    const t = String(s || '').replace(/[\\/:*?"<>|#^[\]\r\n\t]+/g, ' ').replace(/\s+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '').trim();
    return (t || '제목 없음').slice(0, max || 60).trim();
  }
  const yamlStr = s => JSON.stringify(String(s == null ? '' : s)); // 큰따옴표 문자열 (YAML에서도 그대로 읽힘)
  const SITE = { text: '구글 AI 모드', lens: '구글 렌즈', claude: '클로드', gemini: '제미나이' };

  // 옵시디언 파일 목록에서 제목이 먼저 보이게 날짜는 뒤로
  function fileBase(rec) { return `${safeName(rec.title, 60)} (${ymd(rec.createdAt)})`; }
  // 렌즈 사진: data: 주소면 첨부 폴더에 파일로, http 주소면 그대로 링크
  const imgName = rec => `${rec.id.replace(/[^\w-]/g, '_')}.jpg`;
  const hasDataImg = rec => /^data:image\//.test(rec.thumbnail || '');
  function topicDir(rec, topics) {
    const t = root.AILTopics ? root.AILTopics.topicOf(rec, topics).name : rec.topic;
    return safeName(t || '미분류', 30);
  }

  // 바뀌는 정보면 "언제 기준"과 "언제 다시 확인할지" (날짜만 써서 시간이 흘러도 파일을 다시 쓰지 않게)
  function freshLines(rec) {
    const F = root.AILFresh;
    if (!F) return [];
    const f = F.of(rec);
    if (f.cat === 'none') return [];
    return [`fresh: ${yamlStr(f.label)}`, `as_of: ${ymd(f.since)}`, `recheck: ${ymd(f.due)}`];
  }

  function recordMd(rec, topicName, similarLinks) {
    const fm = [
      '---',
      `date: ${ymd(rec.createdAt)}`,
      `topic: ${yamlStr(topicName)}`,
      `tags: [${['검색도서관', ...(rec.tags || [])].map(t => yamlStr(String(t).replace(/^#/, ''))).join(', ')}]`,
      `type: ${yamlStr(SITE[rec.type] || rec.type || '')}`,
      `source_url: ${yamlStr(rec.url || '')}`,
      root.AILKinds ? `kind: ${yamlStr(root.AILKinds.label(root.AILKinds.kindOf(rec).kind))}` : null, // 기록 유형 (0.4.0)
      root.AILKinds && root.AILKinds.purposeOf(rec) ? `purpose: ${yamlStr(root.AILKinds.purposeOf(rec))}` : null,
      root.AILContext && root.AILContext.bundleOf(rec) ? `bundle: ${yamlStr(root.AILContext.bundleOf(rec))}` : null, // 주제 묶음 (0.4.5)
      root.AILContext && rec.era ? `era: ${yamlStr(root.AILContext.eraText(rec.era))}` : null,
      root.AILKinds && root.AILKinds.outcomeOf(rec) ? `result: ${yamlStr(root.AILKinds.outcomeText(root.AILKinds.outcomeOf(rec)))}` : null, // 결과 (0.4.1)
      rec.favorite ? 'favorite: true' : null,
      ...freshLines(rec), // 신선도 (0.4.15)
      '---',
    ].filter(x => x !== null);
    const quote = s => String(s).split('\n').map(l => '> ' + l).join('\n');
    const out = [fm.join('\n'), ''];
    // 제목은 옵시디언이 파일 이름으로 맨 위에 보여 주므로 본문에는 안 씀
    if (hasDataImg(rec)) out.push(`![[${IMG_DIR}/${imgName(rec)}|320]]`, '');
    else if (/^https?:/.test(rec.thumbnail || '')) out.push(`![검색한 사진|320](${rec.thumbnail})`, '');
    if (rec.memo) out.push('> [!note] 내 메모', quote(rec.memo), '');
    if (rec.summary || (rec.keyPoints || []).length) {
      out.push('> [!summary] 한눈에 보기');
      if (rec.summary) out.push(quote(rec.summary));
      if (rec.summary && (rec.keyPoints || []).length) out.push('>');
      for (const k of rec.keyPoints || []) out.push(`> - ${k}`);
      out.push('');
    }
    // 결정·선택 비교표 (0.4.3, decide.js)
    if (root.AILDecide && rec.table && (rec.table.rows || []).length) {
      const d = new Date(rec.createdAt || Date.now());
      out.push(`### 비교표${rec.table.subject ? ': ' + rec.table.subject : ''} (${d.getFullYear()}년 ${d.getMonth() + 1}월 기준)`, '', root.AILDecide.toMarkdown(rec.table), '');
      if (rec.table.note) out.push(`<small>${rec.table.note}</small>`, '');
    }
    if ((rec.recallQs || []).length) out.push('> [!question]- 떠올리기 질문 (눌러서 펼치기)', ...rec.recallQs.map(k => `> - ${k}`), '');
    const turns = rec.turns || [];
    turns.forEach((t, i) => {
      const q = String(t.q || '').replace(/\s+/g, ' ').slice(0, 300);
      out.push(turns.length > 1 ? `## Q${i + 1}. ${q}` : `## Q. ${q}`, '');
      // 답변 안의 제목이 질문 제목보다 크지 않게 두 단계 낮춤
      out.push(String(t.a || '(답변 없음)').replace(/^(#{1,4}) /gm, '##$1 ').trim(), '', '---', '');
    });
    const srcs = [];
    const seen = new Set();
    for (const t of turns) for (const s of t.sources || []) if (s.url && !seen.has(s.url)) { seen.add(s.url); srcs.push(s); }
    const meta = `${SITE[rec.type] || ''}${rec.callNo ? ' · 청구기호 ' + rec.callNo : ''}${rec.url ? ` · [원래 대화 열기](${rec.url})` : ''}`;
    if (srcs.length) out.push(`> [!info]- 출처 ${srcs.length}개 (눌러서 펼치기)`, ...srcs.map(s => `> - [${String(s.title || s.url).replace(/[[\]]/g, '')}](${s.url})`), '');
    if (similarLinks.length) out.push('## 비슷한 기록', '', ...similarLinks.map(l => `- [[${l}]]`), '');
    if (meta) out.push(`<small>${meta}</small>`, '');
    return out.join('\n');
  }

  function noteMd(note, linkOf) {
    // 본문의 [1] 번호를 원본 기록 링크로
    const body = String(note.body || '').replace(/\[(\d{1,3})\](?!\()/g, (m, n) => {
      const id = (note.sourceIds || [])[+n - 1];
      const l = id && linkOf(id);
      return l ? `([[${l}|${n}]])` : m;
    });
    const fm = ['---', `date: ${ymd(note.updatedAt || note.createdAt || Date.now())}`, `type: ${yamlStr('정리 노트')}`,
      `${note.kind === 'tag' ? 'tag' : 'topic'}: ${yamlStr(note.key || '')}`, 'tags: ["검색도서관", "정리노트"]', '---'];
    const src = (note.sourceIds || []).map((id, i) => { const l = linkOf(id); return l ? `${i + 1}. [[${l}]]` : null; }).filter(Boolean);
    return [fm.join('\n'), '', `# ${note.title}`, '', body.trim(), '', src.length ? '## 원본 기록\n\n' + src.join('\n') : '', ''].join('\n');
  }

  // ints: 0.4.20 내가 확인한 관심사 [{ name, why, n }]
  function indexMd(recs, paths, topics, notes, reports, ints) {
    const now = Date.now();
    const byTopic = new Map();
    for (const r of recs) {
      const t = paths[r.id] && paths[r.id].dir;
      if (!t) continue;
      if (!byTopic.has(t)) byTopic.set(t, []);
      byTopic.get(t).push(r);
    }
    const order = [...topics.map(t => safeName(t, 30)), '미분류'];
    const keys = [...byTopic.keys()].sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99));
    const link = r => `[[${paths[r.id].base}]]`;
    const out = [
      '---', `updated: ${ymd(now)}`, 'tags: ["검색도서관"]', '---', '',
      '# 검색도서관 목차', '',
      '> 구글 AI 모드·렌즈·클로드·제미나이에서 물어본 것을 "AI 검색 기록 도서관" 확장 프로그램이 자동으로 모아 둔 곳이에요.',
      '> 이 파일은 자동으로 다시 만들어지니 직접 고치지 마세요. 기록 파일의 "내 메모"도 도서관에서 고쳐야 남아요.',
      '> (AI에게) 주제별 폴더에 기록 하나당 파일 하나("제목 (날짜).md")가 있어요. frontmatter: date, topic, tags, type(어디서 물어봤는지), source_url. 렌즈 사진은 첨부 폴더에.',
      '',
      `기록 ${recs.length}개 · 정리 노트 ${notes.length}개 · 마지막 갱신 ${new Date(now).toLocaleString('ko-KR')}`, '',
      ...(ints && ints.length ? ['## 내 관심사', '', '> 도서관에서 내가 "맞아요"라고 확인한 관심사예요.', '', ...ints.map(x => `- **${x.name}**${x.why ? ' — ' + x.why : ''} (기록 ${x.n}개)`), ''] : []),
      '## 최근 기록', '',
      ...recs.slice().sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt)).slice(0, 20)
        .filter(r => paths[r.id]).map(r => `- ${link(r)} · ${paths[r.id].dir} · ${SITE[r.type] || ''}`),
      '',
      '## 주제별', '',
    ];
    for (const k of keys) {
      const list = byTopic.get(k).sort((a, b) => b.createdAt - a.createdAt);
      out.push(`### ${k} (${list.length})`, '', ...list.slice(0, 15).map(r => `- ${link(r)}`));
      if (list.length > 15) out.push(`- …그 밖에 ${list.length - 15}개는 \`${k}\` 폴더에`);
      out.push('');
    }
    if (notes.length) out.push('## 정리 노트', '', ...notes.map(n => `- [[${n}]]`), '');
    if (reports.length) out.push('## 주간 리포트', '', ...reports.slice(0, 8).map(n => `- [[${n}]]`), '');
    return out.join('\n');
  }

  function sigOf(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36) + ':' + s.length;
  }

  // ───────── 파일 쓰기 ─────────
  async function subdir(dir, name) { return dir.getDirectoryHandle(name, { create: true }); }
  async function writeFile(dir, name, text) {
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    await w.write(text);
    await w.close();
  }
  async function removeFile(dir, sub, name) {
    try {
      const d = sub ? await dir.getDirectoryHandle(sub) : dir;
      await d.removeEntry(name);
    } catch (e) { /* 이미 없음 */ }
  }

  // 같은 이름 파일이 겹치면 청구기호를 붙여 구분
  function assignPaths(recs, topics) {
    const paths = {};
    const used = new Set();
    for (const r of recs.slice().sort((a, b) => a.createdAt - b.createdAt)) {
      const dir = topicDir(r, topics);
      let base = fileBase(r);
      if (used.has(base.toLowerCase())) base = `${base} (${r.callNo || r.id.slice(-6)})`;
      used.add(base.toLowerCase());
      paths[r.id] = { dir, base };
    }
    return paths;
  }

  // ───────── 동기화 ─────────
  // 여러 페이지에서 동시에 돌지 않게 navigator.locks 사용
  async function sync(opts) {
    opts = opts || {};
    const run = () => syncNow(opts);
    if (navigator.locks) return navigator.locks.request('ail-obsidian-sync', run);
    return run();
  }

  async function syncNow(opts) {
    const d = await getDir();
    if (!d) return { ok: false, error: '폴더를 아직 안 골랐어요' };
    const perm = await permission(!!opts.ask);
    if (perm !== 'granted') {
      await setInfo({ needPermission: true });
      return { ok: false, needPermission: true, error: '폴더 권한이 필요해요' };
    }
    const dir = d.handle;
    try {
      const st = (await chrome.storage.local.get('settings')).settings || {};
      const topics = root.AILTopics ? root.AILTopics.normalize(st.topics) : [];
      const [recs, notes] = await Promise.all([AILDB.getAll(), AILDB.listNotes()]);
      const reports = AILDB.listReports ? await AILDB.listReports().catch(() => []) : [];
      const old = (opts.full ? {} : await kvGet('sigs')) || {};
      const sigs = {};
      const paths = assignPaths(recs, topics);
      const linkOf = id => paths[id] && paths[id].base;
      let wordIndex = null;
      let written = 0;
      let removed = 0;
      const dirs = new Map();
      const dirOf = async name => { if (!dirs.has(name)) dirs.set(name, await subdir(dir, name)); return dirs.get(name); };

      // 1) 기록
      for (const r of recs) {
        const p = paths[r.id];
        const key = 'r:' + r.id;
        // 내용 표시: 파일에 들어가는 것만 (복습 일정은 빼서 복습할 때마다 다시 쓰지 않게)
        const sig = sigOf(JSON.stringify([FORMAT, p.dir, p.base, r.title, r.tags, r.memo, r.kind, r.purpose, r.outcome, r.buy, r.table, r.bundle, r.era, r.fresh, r.summary, r.keyPoints, r.recallQs, r.favorite, r.url,
          r.callNo, (r.thumbnail || '').length, (r.turns || []).map(t => [t.q, (t.a || '').length, (t.sources || []).length])]));
        const prev = old[key];
        if (prev && prev.sig === sig) { sigs[key] = prev; continue; }
        let img = null;
        if (hasDataImg(r)) {
          img = imgName(r);
          if (!prev || prev.img !== img) {
            try {
              const blob = await (await fetch(r.thumbnail)).blob();
              await writeFile(await dirOf(IMG_DIR), img, blob);
            } catch (e) { img = null; }
          }
        }
        if (!wordIndex && root.AILSimilar) wordIndex = root.AILSimilar.buildWordIndex(recs);
        const sim = root.AILSimilar ? root.AILSimilar.find(r, recs, { n: 3, wordIndex }).items.map(x => linkOf(x.rec.id)).filter(Boolean) : [];
        await writeFile(await dirOf(p.dir), p.base + '.md', recordMd(r, p.dir === '미분류' ? '' : p.dir, sim));
        written++;
        if (prev && (prev.dir !== p.dir || prev.base !== p.base)) { await removeFile(dir, prev.dir, prev.base + '.md'); removed++; }
        sigs[key] = img ? { sig, dir: p.dir, base: p.base, img } : { sig, dir: p.dir, base: p.base };
      }

      // 2) 정리 노트
      const noteNames = [];
      const usedNotes = new Set();
      for (const n of notes) {
        let base = safeName(n.title || n.key, 60);
        if (usedNotes.has(base)) base += ` (${safeName(n.key, 20)})`;
        usedNotes.add(base);
        noteNames.push(base);
        const key = 'n:' + n.id;
        const sig = sigOf(JSON.stringify([FORMAT, base, n.updatedAt, (n.sourceIds || []).map(linkOf)]));
        const prev = old[key];
        if (prev && prev.sig === sig) { sigs[key] = prev; continue; }
        await writeFile(await dirOf(NOTE_DIR), base + '.md', noteMd(n, linkOf));
        written++;
        if (prev && prev.base !== base) { await removeFile(dir, NOTE_DIR, prev.base + '.md'); removed++; }
        sigs[key] = { sig, dir: NOTE_DIR, base };
      }

      // 3) 주간 리포트 (8단계)
      const reportNames = [];
      for (const rp of reports.slice().sort((a, b) => b.weekStart - a.weekStart)) {
        const base = `${ymd(rp.weekStart)} 주간 리포트`;
        reportNames.push(base);
        const key = 'w:' + rp.id;
        const sig = sigOf(JSON.stringify([FORMAT, rp.updatedAt]));
        const prev = old[key];
        if (prev && prev.sig === sig) { sigs[key] = prev; continue; }
        const body = String(rp.body || '').replace(/\[\[id:([^\]|]+)(\|[^\]]*)?\]\]/g, (m, id, alias) =>
          (linkOf(id) ? `[[${linkOf(id)}${alias || ''}]]` : (alias ? alias.slice(1) : '(지운 기록)')));
        await writeFile(await dirOf(REPORT_DIR), base + '.md',
          ['---', `date: ${ymd(rp.weekStart)}`, `type: ${yamlStr('주간 리포트')}`, 'tags: ["검색도서관", "주간리포트"]', '---', '', body.trim(), ''].join('\n'));
        written++;
        sigs[key] = { sig, dir: REPORT_DIR, base };
      }

      // 4) 도서관에서 사라진 것(휴지통·완전 삭제)의 파일 지우기 (이 프로그램이 쓴 것만)
      for (const [key, prev] of Object.entries(old)) {
        if (sigs[key] || !prev || !prev.base) continue;
        await removeFile(dir, prev.dir, prev.base + '.md');
        if (prev.img) await removeFile(dir, IMG_DIR, prev.img);
        removed++;
      }

      // 5) 목차
      // 0.4.20 관심사가 바뀌어도 목차를 다시 씀
      let ints = [];
      if (root.AILInterests) {
        const idata = await root.AILInterests.load().catch(() => null);
        ints = root.AILInterests.onList(idata).map(x => ({ name: x.name, why: x.why, n: root.AILInterests.recsOf(x, recs).length }));
      }
      const indexKey = 'i:' + ints.map(x => x.name + '/' + x.n).join('|');
      if (written || removed || opts.full || old.__index !== indexKey) {
        await writeFile(dir, 'index.md', indexMd(recs, paths, topics, noteNames, reportNames, ints));
      }
      sigs.__index = indexKey;
      await kvSet('sigs', sigs);
      const info = await setInfo({ at: Date.now(), written, removed, total: recs.length, needPermission: false, error: '' });
      return { ok: true, written, removed, total: recs.length, info };
    } catch (e) {
      const msg = String(e && e.message || e);
      // 폴더가 지워지거나 옮겨진 경우
      const gone = /NotFound|could not be found|찾을 수/i.test(msg) || (e && e.name === 'NotFoundError');
      await setInfo({ error: gone ? '폴더를 찾을 수 없어요. 폴더를 다시 골라 주세요.' : msg, errorAt: Date.now() });
      return { ok: false, error: msg };
    }
  }

  root.AILObsidian = { ROOT_NAME, INFO_KEY, getDir, pick, forget, permission, sync, ymd, safeName };
})(typeof globalThis !== 'undefined' ? globalThis : self);
