/*
 * 기록도서관: "전에 물어봤어요" 알림 카드 (0.3.9)
 * 사이트와 상관없이 쓰는 화면 조각. content 스크립트(구글, 나중엔 클로드·제미나이)에서
 *   AILRecall.check({ q, id, threadId })  를 부르면 background에 물어보고, 비슷한 예전 기록이 있으면 오른쪽 위에 카드를 띄움.
 * 한 대화(id)에 한 번만 띄움. 버튼: 기억나요(복습 '기억났어요'와 같음) / 다시 볼래요(도서관에서 열기) / 관련 없어요 / ×.
 * 0.4.21: 반응을 'ail:recall-fb'로 보내서 background가 기준값을 조금씩 맞춤. 관련 없어요 뒤 "이 기록은 다시 안 띄우기".
 *   카드 위치는 res.pos (tr 오른쪽 위 / br 오른쪽 아래 / tl 왼쪽 위 / bl 왼쪽 아래).
 */
(() => {
  'use strict';
  if (window.AILRecall) return;

  const shownFor = new Set(); // 이미 카드를 띄운 대화 id (이 페이지가 열려 있는 동안)
  const asked = new Set();    // 이미 물어본 질문
  let host = null;
  let shadow = null;
  let hideT = null;
  let cur = null;     // 지금 카드 { id, score, by, acted }

  function bg(msg) {
    return new Promise(resolve => {
      try {
        chrome.runtime.sendMessage(msg, res => resolve(chrome.runtime.lastError ? null : res));
      } catch (e) { resolve(null); } // 확장 프로그램이 다시 로드된 경우
    });
  }

  function fmtDate(ts) {
    const d = new Date(ts);
    const now = new Date();
    const days = Math.floor((new Date(now.toDateString()) - new Date(d.toDateString())) / 86400000);
    const md = `${d.getMonth() + 1}월 ${d.getDate()}일`;
    if (days <= 0) return '오늘';
    if (days === 1) return '어제';
    if (days < 7) return `${days}일 전`;
    return d.getFullYear() === now.getFullYear() ? md : `${d.getFullYear()}년 ${md}`;
  }

  function ensure() {
    if (host && host.isConnected) return;
    host = document.createElement('div');
    host.id = 'ail-recall-host';
    host.style.cssText = 'all:initial;position:fixed;z-index:2147483646;right:18px;top:76px;'; // 아래쪽은 저장 알림·버튼 자리라 위쪽에
    shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        .card { width: 300px; padding: 12px 14px 10px; border-radius: 10px; background: #1B2130; color: #F2F4F8;
          box-shadow: 0 8px 24px rgba(15, 20, 30, .32); border-left: 3px solid #8C80FF;
          font: 13px/1.5 "IBM Plex Sans KR", "Malgun Gothic", "Apple SD Gothic Neo", sans-serif; animation: in .2s ease-out; }
        .top { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; color: #A79CFF; font-size: 12px; font-weight: 600; }
        .x { all: unset; cursor: pointer; color: #9AA3B3; padding: 0 4px; font-size: 15px; line-height: 1; }
        .x:hover { color: #F2F4F8; }
        .title { display: block; margin-top: 4px; font-weight: 600; font-size: 14px; }
        .line { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; margin-top: 3px; color: #B9C0CE; }
        .bundle { display: inline-block; margin-top: 6px; padding: 1px 8px; border-radius: 999px; background: rgba(140, 128, 255, .18); color: #CFC8FF; font-size: 12px; font-weight: 600; }
        .more { margin-top: 4px; color: #9AA3B3; font-size: 12px; }
        .btns { display: flex; gap: 6px; margin-top: 10px; }
        .btns button { all: unset; cursor: pointer; padding: 5px 10px; border-radius: 6px; background: rgba(255, 255, 255, .08); color: #F2F4F8; font-size: 12.5px; }
        .btns button:hover { background: rgba(255, 255, 255, .16); }
        .btns .good { background: #8C80FF; color: #14112E; font-weight: 600; }
        .btns .good:hover { background: #A79CFF; }
        .btns .wrong { margin-left: auto; color: #B9C0CE; }
        .done button { all: unset; cursor: pointer; margin-left: 6px; padding: 3px 8px; border-radius: 6px; background: rgba(255, 255, 255, .08); color: #F2F4F8; font-size: 12px; }
        .done button:hover { background: rgba(255, 255, 255, .16); }
        button:focus-visible { outline: 2px solid #A79CFF; outline-offset: 1px; }
        .fresh { display: block; margin-top: 6px; color: #FFC266; font-size: 12.5px; font-weight: 600; }
        .fresh[hidden], .bundle[hidden], .btns[hidden], .more[hidden], .done[hidden] { display: none; }
        .done { margin-top: 8px; color: #B9C0CE; font-size: 12.5px; }
        @keyframes in { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }
        @media (prefers-reduced-motion: reduce) { .card { animation: none; } }
      </style>
      <div class="card" role="dialog" aria-label="전에 물어봤어요" hidden>
        <div class="top"><span class="when"></span><button class="x" type="button" aria-label="닫기">×</button></div>
        <span class="title"></span>
        <span class="line"></span>
        <span class="bundle" hidden></span>
        <span class="fresh" hidden></span>
        <div class="more" hidden></div>
        <div class="btns">
          <button class="good" type="button">기억나요</button>
          <button class="open" type="button">다시 볼래요</button>
          <button class="wrong" type="button" title="이 알림이 지금 질문과 관련 없으면 눌러 주세요. 비슷한 알림을 조금 덜 띄워요">관련 없어요</button>
        </div>
        <div class="done" hidden></div>
      </div>`;
    (document.documentElement || document.body).appendChild(host);
    const card = shadow.querySelector('.card');
    shadow.querySelector('.x').addEventListener('click', () => { react('close'); hideCard(); });
    // 마우스를 올려 두면 저절로 사라지지 않게
    card.addEventListener('mouseenter', () => clearTimeout(hideT));
    card.addEventListener('mouseleave', () => { clearTimeout(hideT); hideT = setTimeout(autoHide, 8000); });
  }

  function hideCard() {
    clearTimeout(hideT);
    if (shadow) shadow.querySelector('.card').hidden = true;
  }
  // 아무것도 안 누르고 사라지면 'timeout' (기준값은 안 바꿈, 통계에만)
  function autoHide() { react('timeout'); hideCard(); }
  // 반응은 카드마다 한 번만 (다시 안 띄우기는 관련 없어요 뒤에 한 번 더)
  function react(a) {
    if (!cur || (cur.acted && a !== 'mute')) return;
    cur.acted = true;
    bg({ type: 'ail:recall-fb', a, id: cur.id, score: cur.score, by: cur.by });
  }

  const POS = {
    tr: 'right:18px;top:76px;', br: 'right:18px;bottom:96px;', // 아래쪽은 저장 알림·버튼 자리라 조금 띄움
    tl: 'left:18px;top:76px;', bl: 'left:18px;bottom:96px;',
  };

  function show(res) {
    ensure();
    const it = res.item;
    const card = shadow.querySelector('.card');
    host.style.cssText = 'all:initial;position:fixed;z-index:2147483646;' + (POS[res.pos] || POS.tr);
    cur = { id: it.id, score: it.score, by: res.by, acted: false };
    shadow.querySelector('.when').textContent = `전에 물어봤어요 · ${fmtDate(it.createdAt)}`;
    shadow.querySelector('.title').textContent = it.title || '';
    shadow.querySelector('.line').textContent = it.line || '';
    // 0.4.5 주제 묶음: "🧩 와인 발효 묶음 · 기록 4개"
    const bun = shadow.querySelector('.bundle');
    bun.hidden = !it.bundle;
    bun.textContent = it.bundle ? `🧩 ${it.bundle} 묶음${it.bundleN > 1 ? ` · 기록 ${it.bundleN}개` : ''}` : '';
    // 0.4.15 신선도: 바뀌었을 수 있는 정보면 "🕒 3월 2일 기준 · 다시 확인"
    const fr = shadow.querySelector('.fresh');
    fr.hidden = !it.fresh;
    fr.textContent = it.fresh ? `🕒 ${it.fresh} · 지금은 바뀌었을 수 있어요` : '';
    const more = shadow.querySelector('.more');
    more.hidden = !res.more;
    more.textContent = res.more ? `비슷한 기록이 ${res.more}개 더 있어요` : '';
    const done = shadow.querySelector('.done');
    done.hidden = true;
    shadow.querySelector('.btns').hidden = false;
    // 버튼은 매번 새로 연결 (이전 카드의 기록 id가 남지 않게)
    const good = shadow.querySelector('.good');
    const open = shadow.querySelector('.open');
    const wrong = shadow.querySelector('.wrong');
    good.onclick = async () => {
      good.disabled = true;
      react('good');
      const r = await bg({ type: 'ail:recall-good', id: it.id });
      shadow.querySelector('.btns').hidden = true;
      done.hidden = false;
      const when = r && r.due ? fmtFuture(r.due) : '나중';
      done.textContent = r && r.ok
        ? `좋아요! 다음 복습은 ${when}${/뒤$/.test(when) ? '예요' : '이에요'}.`
        : '기록을 찾지 못했어요.';
      clearTimeout(hideT);
      hideT = setTimeout(hideCard, 3000);
    };
    open.onclick = () => {
      react('open');
      bg({ type: 'ail:open-record', id: it.id });
      hideCard();
    };
    // 0.4.21 관련 없어요 → 고마워요 + "이 기록은 다시 안 띄우기"
    wrong.onclick = () => {
      react('wrong');
      shadow.querySelector('.btns').hidden = true;
      done.hidden = false;
      done.textContent = '알려 줘서 고마워요. 비슷한 알림을 조금 덜 띄울게요.';
      const mute = document.createElement('button');
      mute.type = 'button';
      mute.textContent = '이 기록은 다시 안 띄우기';
      mute.onclick = () => {
        react('mute');
        done.textContent = '이 기록은 다시 안 띄울게요. (도서관 설정에서 되돌릴 수 있어요)';
        clearTimeout(hideT);
        hideT = setTimeout(hideCard, 3000);
      };
      done.appendChild(document.createElement('br'));
      done.appendChild(mute);
      clearTimeout(hideT);
      hideT = setTimeout(hideCard, 8000);
    };
    good.disabled = false;
    card.hidden = false;
    clearTimeout(hideT);
    hideT = setTimeout(autoHide, 25000);
  }

  function fmtFuture(ts) {
    const days = Math.round((new Date(new Date(ts).toDateString()) - new Date(new Date().toDateString())) / 86400000);
    if (days <= 1) return '내일';
    if (days < 30) return `${days}일 뒤`;
    return `${Math.round(days / 30)}달 뒤`;
  }

  // q: 지금 질문, id: 지금 대화의 기록 id(같은 대화 제외), threadId: 사이트의 대화 번호
  async function check({ q, id, threadId }) {
    q = String(q || '').replace(/\s+/g, ' ').trim();
    if (!q || q.length < 4) return;
    const convo = id || threadId || location.href;
    if (shownFor.has(convo) || asked.has(q.toLowerCase())) return;
    asked.add(q.toLowerCase());
    const res = await bg({ type: 'ail:recall', q, id, threadId });
    if (!res || !res.ok || !res.item || shownFor.has(convo)) return;
    shownFor.add(convo);
    show(res);
  }

  window.AILRecall = { check };
})();
