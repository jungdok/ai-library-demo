/*
 * 기록도서관: 결정·선택 비교표 (0.4.3, C단계)
 * 도서관 페이지(lib-decide.js, lib-kinds.js), background.js, offscreen(옵시디언)이 함께 씀. 화면(DOM)은 쓰지 않음.
 *
 * 기록에 저장되는 칸 (DB 버전 그대로 3)
 *   table: { subject, cols: [기준...], rows: [{ item, cells: [...] }], note, by: 'gemini', at }
 *     subject: 비교 대상 이름 (예: "힉스필드 요금제"). 같은 subject끼리 합친 표를 만듦
 *     cols: 기준 (구매면 가격·특징·장단점, 고르기면 분위기·가독성처럼 그 선택에 맞는 기준)
 * Gemini 표가 없으면 답변 속 마크다운 표를 읽어서 보여 줌 (저장 안 함, by: 'answer')
 */
(function (root) {
  'use strict';

  const cut = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
  const MAX_ROWS = 10;
  const MAX_COLS = 6;

  // 이름 비교용: 띄어쓰기·기호 빼고 소문자
  const keyOf = s => String(s || '').toLowerCase().replace(/[\s·.,\-_/()[\]'"]+/g, '');

  // Gemini가 준 표 다듬기. 행 2개, 기준 1개가 안 되면 null
  function normTable(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const cols = (Array.isArray(raw.cols) ? raw.cols : []).map(c => cut(c, 20)).filter(Boolean).slice(0, MAX_COLS);
    if (!cols.length) return null;
    const seen = new Set();
    const rows = [];
    for (const r of Array.isArray(raw.rows) ? raw.rows : []) {
      const item = cut(r && r.item, 40);
      if (!item || seen.has(keyOf(item))) continue;
      seen.add(keyOf(item));
      const cells = cols.map((_, i) => cut(((r && r.cells) || [])[i], 80));
      rows.push({ item, cells });
      if (rows.length >= MAX_ROWS) break;
    }
    if (rows.length < 2) return null;
    return { subject: cut(raw.subject, 30), cols, rows, note: cut(raw.note, 120), by: 'gemini', at: Date.now() };
  }

  // 답변 속 마크다운 표 (| a | b |) 하나 읽기 → 첫 열 = 항목, 나머지 = 기준
  function tableFromAnswer(rec) {
    for (const t of (rec && rec.turns) || []) {
      const lines = String(t.a || '').split('\n');
      for (let i = 0; i + 2 < lines.length; i++) {
        if (!/^\s*\|.*\|\s*$/.test(lines[i]) || !/^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) continue;
        const split = l => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => cut(c.replace(/\*\*|__|`/g, ''), 80));
        const head = split(lines[i]);
        const rows = [];
        for (let j = i + 2; j < lines.length && /^\s*\|.*\|\s*$/.test(lines[j]); j++) {
          const c = split(lines[j]);
          if (c[0]) rows.push({ item: cut(c[0], 40), cells: head.slice(1).map((_, k) => c[k + 1] || '') });
        }
        if (head.length >= 2 && rows.length >= 2) {
          return { subject: '', cols: head.slice(1).slice(0, MAX_COLS).map(c => cut(c, 20) || '-'), rows: rows.slice(0, MAX_ROWS).map(r => ({ ...r, cells: r.cells.slice(0, MAX_COLS) })), note: '', by: 'answer', at: null };
        }
      }
    }
    return null;
  }

  // 보여 줄 표: Gemini가 만든 것 > 답변 속 표
  const tableOf = rec => (rec && rec.table && rec.table.rows && rec.table.rows.length ? rec.table : tableFromAnswer(rec));

  // 같은 subject 기록들의 표를 하나로: 항목은 합치고, 같은 항목은 가장 최근 기록 기준. 행마다 "기준" 날짜
  // recs: table이 있는 기록들 → { subject, cols, rows: [{ item, cells, at, id }], from: [id...] }
  function mergeTables(recs) {
    const list = recs.filter(r => r.table && r.table.rows).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    if (!list.length) return null;
    const cols = [];
    const colKey = new Map();
    for (const r of list) for (const c of r.table.cols) if (!colKey.has(keyOf(c)) && cols.length < 8) { colKey.set(keyOf(c), cols.length); cols.push(c); }
    const rows = new Map();
    for (const r of list) {
      for (const row of r.table.rows) {
        const k = keyOf(row.item);
        const old = rows.get(k); // 더 최근 기록에 이미 있으면 빈 칸만 이 (더 예전) 기록 값으로 채움
        const cells = old ? old.cells : cols.map(() => '');
        r.table.cols.forEach((c, i) => {
          const j = colKey.get(keyOf(c));
          const v = row.cells[i] || '';
          if (j != null && (!cells[j] || cells[j] === '-') && v) cells[j] = v;
        });
        if (!old) rows.set(k, { item: row.item, cells, at: r.createdAt, id: r.id });
      }
    }
    return { subject: list[0].table.subject, cols, rows: [...rows.values()].slice(0, 30), from: list.map(r => r.id) };
  }

  // 같은 비교 대상(subject)인 결정·선택 기록들
  function sameSubject(rec, all) {
    const k = keyOf(rec && rec.table && rec.table.subject);
    if (!k) return [];
    return (all || []).filter(r => r.table && keyOf(r.table.subject) === k);
  }

  // 이미 있는 비교 대상 이름 (Gemini가 같은 이름을 다시 쓰게)
  function subjectsOf(all) {
    const m = new Map();
    for (const r of all || []) if (r.table && r.table.subject) m.set(keyOf(r.table.subject), r.table.subject);
    return [...m.values()].slice(0, 40);
  }

  // ───────── 내보내기 ─────────
  const ymd = ts => { const d = new Date(ts || Date.now()); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  // grid: 머리줄 + 행 (merged면 "기준 날짜" 열 추가)
  function grid(t) {
    const merged = t.rows.some(r => r.at);
    const head = ['항목', ...t.cols, ...(merged ? ['기준 날짜'] : [])];
    return [head, ...t.rows.map(r => [r.item, ...r.cells, ...(merged ? [r.at ? ymd(r.at) : ''] : [])])];
  }
  const toTSV = t => grid(t).map(r => r.map(c => String(c).replace(/[\t\n]/g, ' ')).join('\t')).join('\n');
  const csvCell = c => /[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : String(c);
  const toCSV = t => '﻿' + grid(t).map(r => r.map(csvCell).join(',')).join('\r\n'); // BOM: 엑셀에서 한글 안 깨지게
  const mdCell = c => String(c || '').replace(/\|/g, '\\|');
  const toMarkdown = t => { const g = grid(t); return [g[0], g[0].map(() => '---'), ...g.slice(1)].map(r => '| ' + r.map(mdCell).join(' | ') + ' |').join('\n'); };

  // ───────── Gemini에 보낼 설명 (gemini.js) ─────────
  function tablePrompt(subjects, sure) {
    const sl = (subjects || []).slice(0, 30);
    return `table: ${sure ? '이 기록은 결정·선택이야. 비교표를 만들어 줘.' : 'kind가 buy(결정·선택)일 때만 비교표를 만들어 줘. 아니면 cols와 rows를 빈 배열로.'}
  - subject: 비교 대상 이름 15자 안팎 (예: "힉스필드 요금제", "홈페이지 메뉴 폰트").${sl.length ? ` 아래 이미 있는 이름과 같은 대상이면 그 이름을 그대로 써: ${sl.join(', ')}` : ''}
  - cols: 비교 기준 2~5개. 사는 것이면 가격·특징·장점·단점 같은 것, 돈과 상관없는 선택이면 그 선택에 맞는 기준 (폰트면 분위기·가독성·무료 여부).
  - rows: 답변에 나온 후보 2~8개. 각 행은 item(후보 이름)과 cells(cols 순서대로 짧게, 각 25자 이내). 답변에 표가 있으면 그걸 바탕으로. 답변에 없는 값은 지어내지 말고 "-".
  - note: 표 아래 한 줄 메모 (예: "가격은 대화한 날 기준"), 없으면 "".`;
  }
  const TABLE_SCHEMA = {
    type: 'OBJECT',
    properties: {
      subject: { type: 'STRING' },
      cols: { type: 'ARRAY', items: { type: 'STRING' } },
      rows: { type: 'ARRAY', items: { type: 'OBJECT', properties: { item: { type: 'STRING' }, cells: { type: 'ARRAY', items: { type: 'STRING' } } }, required: ['item', 'cells'] } },
      note: { type: 'STRING' },
    },
    required: ['cols', 'rows'],
  };

  root.AILDecide = { normTable, tableFromAnswer, tableOf, mergeTables, sameSubject, subjectsOf, keyOf, toTSV, toCSV, toMarkdown, tablePrompt, TABLE_SCHEMA, ymd };
})(typeof globalThis !== 'undefined' ? globalThis : self);
