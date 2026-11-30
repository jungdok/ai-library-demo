// privacy.js — 개인정보 보호 (0.4.11, `AILPrivacy`)
// - 시크릿 창은 저장하지 않음 (manifest "incognito": "not_allowed" + background가 시크릿 탭에서 온 저장을 한 번 더 거절)
// - 제외 키워드: settings.privacyWords(배열). 질문·제목에 들어 있으면 저장 안 함 (settings.privacyInAnswer면 답변까지 봄)
//   띄어쓰기·대소문자는 무시하고 비교. 한 글자 낱말은 너무 많이 걸려서 무시.
// - 막은 횟수는 storage.local.privacyInfo { n, at, word } (기록 내용은 남기지 않음)
// background(importScripts)와 library 페이지가 같이 씀. library에서는 설정 화면 #panel-privacy도 그림.
(function (root) {
  'use strict';
  const INFO_KEY = 'privacyInfo';
  const norm = s => String(s == null ? '' : s).toLowerCase().replace(/\s+/g, '');

  // 줄바꿈·쉼표로 나눈 낱말 목록 (중복·한 글자 빼기, 최대 200개)
  function parseWords(text) {
    const seen = new Set();
    const out = [];
    for (const raw of String(text || '').split(/[\n,]/)) {
      const w = raw.trim();
      if (norm(w).length < 2 || seen.has(norm(w))) continue;
      seen.add(norm(w));
      out.push(w.slice(0, 60));
      if (out.length >= 200) break;
    }
    return out;
  }

  // 글에 걸리는 첫 낱말 (없으면 null)
  function hit(text, words) {
    const t = norm(text);
    if (!t || !Array.isArray(words)) return null;
    for (const w of words) {
      const k = norm(w);
      if (k.length >= 2 && t.includes(k)) return w;
    }
    return null;
  }

  // 저장하려는 기록(session)에서 걸리는 낱말
  function sessionHit(session, settings) {
    const words = settings && settings.privacyWords;
    if (!session || !Array.isArray(words) || !words.length) return null;
    const parts = [session.title, session.pageTitle];
    for (const t of session.turns || []) {
      parts.push(t && t.q);
      if (settings.privacyInAnswer) parts.push(t && t.a);
    }
    for (const p of parts) {
      const w = hit(p, words);
      if (w) return w;
    }
    return null;
  }

  async function noteBlock(word) {
    try {
      const r = await chrome.storage.local.get(INFO_KEY);
      const info = r[INFO_KEY] || { n: 0 };
      await chrome.storage.local.set({ [INFO_KEY]: { n: (info.n || 0) + 1, at: Date.now(), word: word || null } });
    } catch (e) { /* 무시 */ }
  }

  root.AILPrivacy = { INFO_KEY, parseWords, hit, sessionHit, noteBlock };

  // ───────── 설정 화면 (library 페이지에만 있음) ─────────
  if (typeof document === 'undefined') return;
  const $ = id => document.getElementById(id);

  async function getSettings() {
    return (await chrome.storage.local.get('settings')).settings || {};
  }
  async function patchSettings(patch) {
    const st = await getSettings();
    await chrome.storage.local.set({ settings: { ...st, ...patch } });
  }

  async function renderInfo() {
    const box = $('pv-info');
    if (!box) return;
    const info = (await chrome.storage.local.get(INFO_KEY))[INFO_KEY];
    box.textContent = info && info.n
      ? `지금까지 ${info.n}번 저장을 막았어요 (마지막: ${new Date(info.at).toLocaleString('ko-KR')}${info.word ? `, 낱말 "${info.word}"` : ''})`
      : '아직 막은 기록이 없어요.';
  }

  async function init() {
    const ta = $('set-privacy-words');
    if (!ta) return;
    const st = await getSettings();
    ta.value = (Array.isArray(st.privacyWords) ? st.privacyWords : []).join('\n');
    $('set-privacy-answer').checked = !!st.privacyInAnswer;
    renderInfo();

    let t = null;
    const msg = $('pv-msg');
    async function save() {
      const words = parseWords(ta.value);
      await patchSettings({ privacyWords: words });
      const dropped = String(ta.value).split(/[\n,]/).map(s => s.trim()).filter(s => s && norm(s).length < 2);
      msg.textContent = `낱말 ${words.length}개를 저장했어요.` + (dropped.length ? ` 한 글자 낱말(${dropped.join(', ')})은 너무 많이 걸려서 뺐어요.` : '');
    }
    ta.addEventListener('input', () => { clearTimeout(t); msg.textContent = '저장 중…'; t = setTimeout(save, 700); });
    ta.addEventListener('blur', () => { if (t) { clearTimeout(t); t = null; save(); } });
    $('set-privacy-answer').addEventListener('change', e => patchSettings({ privacyInAnswer: e.target.checked }));
    chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch[INFO_KEY]) renderInfo(); });
  }
  init().catch(e => console.warn('[기록도서관] 개인정보 설정', e));
})(typeof self !== 'undefined' ? self : this);
