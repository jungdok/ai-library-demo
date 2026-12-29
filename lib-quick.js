// lib-quick.js — 설정 "어디서나 빠른 찾기" 칸 (0.4.17, lib-fresh.js 다음 로드)
// - 단축키 보여 주기 (chrome.commands, 사용자가 바꿀 수 있음) + 단축키 바꾸는 화면 열기
// - 지금 빠른 찾기 열기 ('ail:quick-open')
// - 설정 serpShelf: 구글에서 그냥 검색할 때도 "📚 내 기록" (기본 켜짐)
// - 설정 quickHint: 복습하는 기록은 답보다 단서 먼저 (기본 켜짐)
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  if (!$('panel-quick')) return;

  const hasExt = !!(window.chrome && chrome.runtime && chrome.runtime.id && chrome.runtime.id !== 'demo');

  async function getSettings() {
    try { return ((await chrome.storage.local.get('settings')).settings) || {}; } catch (e) { return {}; }
  }
  async function saveSetting(key, value) {
    const st = await getSettings();
    await chrome.storage.local.set({ settings: { ...st, [key]: value } });
  }
  function msg(text) {
    const el = $('qk-msg');
    if (el) el.textContent = text;
  }

  async function renderKey() {
    const el = $('qk-key');
    if (!el) return;
    if (!hasExt || !chrome.commands || !chrome.commands.getAll) { el.textContent = 'Alt+Shift+F'; return; }
    try {
      const cmds = await chrome.commands.getAll();
      const c = cmds.find(x => x.name === 'quick-find');
      const key = c && c.shortcut;
      el.textContent = key || '정해지지 않음';
      el.classList.toggle('none', !key);
      $('qk-key-warn').hidden = !!key;
    } catch (e) { el.textContent = 'Alt+Shift+F'; }
  }

  async function renderChecks() {
    const st = await getSettings();
    $('set-serp').checked = st.serpShelf !== false;
    $('set-qhint').checked = st.quickHint !== false;
  }

  $('set-serp').addEventListener('change', async e => {
    await saveSetting('serpShelf', e.target.checked);
    msg(e.target.checked ? '구글 검색 결과 오른쪽 위에 비슷한 내 기록을 보여 줄게요.' : '구글 검색 결과에는 이제 안 보여요.');
  });
  $('set-qhint').addEventListener('change', async e => {
    await saveSetting('quickHint', e.target.checked);
    msg(e.target.checked ? '복습하는 기록은 단서를 먼저 보여 줄게요.' : '빠른 찾기에서 답을 바로 보여 줄게요.');
  });

  $('qk-open').addEventListener('click', () => {
    if (!hasExt) { msg('확장 프로그램에서 쓰는 기능이에요.'); return; }
    chrome.runtime.sendMessage({ type: 'ail:quick-open' }).catch(() => msg('열지 못했어요. 확장 프로그램을 다시 불러와 주세요.'));
  });

  $('qk-keys').addEventListener('click', () => {
    if (!hasExt) return;
    // 크롬·웨일 모두 chrome:// 주소로 열림 (웨일은 whale://extensions/shortcuts 와 같은 화면)
    chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }).catch(() => msg('주소창에 whale://extensions/shortcuts 를 쳐서 열어 주세요.'));
  });

  // 단축키를 바꾸고 돌아오면 새로 보여 주기
  window.addEventListener('focus', renderKey);
  chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.settings) renderChecks(); });

  renderKey();
  renderChecks();
})();
