const DEMO_FEEDBACK_URL = ''; // ← 의견 보내기 링크(구글 폼 주소)를 여기 따옴표 안에 넣으세요. 비워 두면 버튼이 숨겨져요.
/*
 * 기록도서관 데모: 체험용 장치 (demo/demo.js)
 * library.html 맨 끝에 로드됨 (tools/build-demo.ps1이 끼워 넣음). 확장 프로그램 폴더에서는 쓰이지 않음.
 * - 위쪽 안내 띠 + 의견 보내기, 처음 방문 안내 3단계
 * - "검색 저장 체험": 구글에서 저장될 때처럼 알림 + 새 기록 + "전에 물어봤어요"
 * - AI 비서: Gemini 없이 예시 질문 4개는 미리 만든 답(힌트 단계 포함), 그 밖은 낱말 검색 결과
 * - 설정: 확장 프로그램에서만 되는 칸은 숨기고 "예시 기록 처음으로 되돌리기"
 * 방문 통계·추적 코드는 없음. 저장은 이 브라우저 안에만.
 */
(function () {
  'use strict';

  const D = window.AIL_DEMO || {};
  const L = () => window.AILLib || {};
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const LS = (D.LS || 'ail-demo:');
  const lsGet = k => { try { return localStorage.getItem(LS + k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(LS + k, v); } catch (e) {} };
  const toast = msg => { const t = L().toast; if (t) t(msg); };
  const wait = (ms, signal) => new Promise((res, rej) => {
    const t = setTimeout(res, ms);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(t); rej(Object.assign(new Error('멈췄어요.'), { aborted: true })); });
  });
  const NO_GEMINI = '데모 버전에서는 Gemini를 부르지 않아요. 예시 기록에는 미리 만들어 둔 요약·카드가 들어 있어요.';

  // ───────── AI 비서: 미리 만든 답 ─────────
  const CANNED = [
    {
      ask: '와인은 어떻게 알코올이 생기지?', re: /와인|발효|알코올|효모/, id: 'ai-demo01',
      clues: ['산소가 없을 때 어떤 작은 생물이 당을 먹어요', '포도당이 세 단계를 거쳐 두 가지 물질로 바뀌어요'],
      answer: '와인의 알코올은 **효모의 알코올 발효**로 생겨요 [1].\n\n1. 해당과정: 포도당 → 피루브산\n2. 탈탄산: 이산화탄소가 빠짐\n3. 환원: 아세트알데하이드 → **에탄올**\n\n식으로는 C6H12O6 → 2 C2H5OH + 2 CO2 예요. 화이트는 12~18℃, 레드는 20~30℃에서 발효해 향과 색이 달라져요 [1]. 같은 묶음의 탄닌·말로락틱 발효 기록도 함께 보면 좋아요.',
      followups: ['탄닌은 왜 떫다고 했지?', '말로락틱 발효가 뭐였지?'],
    },
    {
      ask: '엑셀에서 등수 매기는 함수 뭐였지?', re: /등수|순위|rank/i, id: 'ai-demo15',
      clues: ['RANK로 시작하는 함수예요', '범위에는 $를 붙여서 고정했어요'],
      answer: '**=RANK.EQ(점수, 점수 범위, 0)** 이었어요 [1].\n\n- 0(또는 생략)이면 큰 점수가 1등\n- 범위는 `$C$2:$C$31`처럼 **$로 고정**해야 아래로 채워도 안 밀려요\n- 동점이면 같은 등수, 다음 등수는 건너뛰어요 (1, 2, 2, 4)',
      followups: ['VLOOKUP 사용법도 알려 줘', '피벗 테이블 만드는 법은?'],
    },
    {
      ask: '충전기 뭐 사기로 했더라?', re: /충전기|65w|gan/i, id: 'ai-demo21',
      answer: '65W 충전기는 **아직 고민 중**으로 남아 있어요 [1].\n\n비교해 둔 후보는 **GaN 65W 2포트(약 3만 원)**, 3포트(약 4만 원), 일반 1포트(약 2만 원)예요. 노트북과 폰을 같이 충전하려면 2포트가 무난하다고 정리했어요. 두 개를 꽂으면 출력이 나뉘니 노트북에 필요한 W를 확인해 보세요 [1].',
      followups: ['알뜰폰 요금제는 뭘로 바꿨지?', '발표 폰트 뭘로 정했지?'],
    },
    {
      ask: '위화도 회군이 왜 중요했어?', re: /위화도|회군|이성계|4불가/, id: 'ai-demo04',
      clues: ['요동 정벌에 반대하며 네 가지 이유를 들었어요', '군대를 돌린 뒤 4년 만에 새 나라가 세워졌어요'],
      answer: '위화도 회군(1388)은 **조선 건국의 결정적인 발판**이었어요 [1].\n\n- 이성계가 **4불가론**(사대·여름·왜구·장마)을 내세워 요동 정벌에 반대하고 군대를 돌렸어요.\n- 개경으로 돌아와 최영을 몰아내고 정권을 잡았어요.\n- 이후 공양왕 옹립 → 과전법(1391) → **1392년 조선 건국**으로 이어져요.',
      followups: ['과전법은 왜 만들었지?', '정도전이랑 이방원은 왜 싸웠어?'],
    },
  ];
  // 이어 묻기 버튼에 쓰는 짧은 답 (기록 하나를 바로 가리킴)
  const FOLLOW = [
    { re: /탄닌|떫/, id: 'ai-demo02', answer: '탄닌이 침 속 **단백질과 달라붙어** 입안이 뻑뻑해지기 때문이에요 [1]. 껍질째 발효하는 레드 와인에 많고, 숙성하면 부드러워져요.' },
    { re: /말로락틱|mlf/i, id: 'ai-demo03', answer: '젖산균이 **사과산을 젖산으로** 바꿔 신맛을 부드럽게 하는 2차 발효예요 [1].' },
    { re: /vlookup/i, id: 'ai-demo14', answer: '**=VLOOKUP(찾을 값, 범위, 열 번호, FALSE)** 예요 [1]. 찾는 값이 범위 맨 왼쪽 열에 있어야 하고, #N/A면 공백·형식을 확인해요.' },
    { re: /피벗/, id: 'ai-demo16', answer: '삽입 → **피벗 테이블** → 행·열·값에 필드를 끌어다 놓고, 값 필드 설정에서 합계를 평균으로 바꿔요 [1].' },
    { re: /요금제|알뜰폰/, id: 'ai-demo20', answer: '**하늘모바일 15GB(월 9,900원)**로 바꿨어요. 통화 무제한이라서 골랐다고 적어 두었어요 [1]. 프로모션이 끝나면 요금이 오르는지 다시 확인해 보세요.' },
    { re: /폰트/, id: 'ai-demo22', answer: '**프리텐다드**로 정했어요. 숫자와 영문이 깔끔해서였어요 [1].' },
    { re: /과전법/, id: 'ai-demo05', answer: '권문세족의 땅 독점을 깨고 국가 재정과 신진 사대부의 기반을 마련하려고 만들었어요 (1391) [1]. 관리에게 땅이 아니라 **수조권**을 줬어요.' },
    { re: /정도전|이방원/, id: 'ai-demo06', answer: '**재상 중심 정치**를 꿈꾼 정도전과 **강한 왕권**을 원한 이방원이 세자 문제로 부딪혀 1398년 1차 왕자의 난이 일어났어요 [1].' },
  ];

  function putMain(recs, id) {
    const all = (L().state && L().state.all) || [];
    const rec = all.find(s => s.id === id);
    if (!rec) return 0;
    let i = recs.findIndex(r => r.id === id);
    if (i < 0) { recs.unshift(rec); i = 0; if (recs.length > 6) recs.splice(6); }
    else if (i > 0) { recs.splice(i, 1); recs.unshift(rec); i = 0; }
    return i + 1;
  }

  async function askRecords(q, recs, history, cfg, opts) {
    await wait(700 + Math.random() * 500, cfg && cfg.signal);
    const hint = !!(opts && opts.hint);
    const c = CANNED.find(x => x.re.test(q));
    if (c) {
      const main = putMain(recs, c.id);
      // 답 속 [1]은 recs의 첫 번째(= 주인공 기록)
      return { answer: c.answer, followups: c.followups, main: hint && c.clues ? main : (hint ? 0 : main), clues: c.clues || [] };
    }
    const f = FOLLOW.find(x => x.re.test(q));
    if (f) { putMain(recs, f.id); return { answer: f.answer, followups: [], main: 0, clues: [] }; }
    const top = recs.slice(0, 3);
    const answer = top.length
      ? '데모에서는 미리 준비한 **예시 질문에만** 답할 수 있어요 🙏\n\n대신 낱말로 찾아본 내 기록이에요: ' + top.map((r, i) => `${String(r.title).slice(0, 24)} [${i + 1}]`).join(', ') +
        '.\n\n실제 확장 프로그램에서는 Gemini가 이 기록들을 읽고 직접 정리해서 답해요.'
      : '데모에서는 미리 준비한 **예시 질문에만** 답할 수 있어요 🙏 낱말로 찾아봐도 비슷한 기록이 없었어요. 아래 예시 질문을 눌러 보세요.';
    recs.splice(3);
    return { answer, followups: CANNED.map(x => x.ask).slice(0, 3), main: 0, clues: [] };
  }

  // 퀴즈 채점: 핵심 포인트와 낱말이 얼마나 겹치는지 (Gemini 대신)
  const grams = s => { const t = String(s || '').toLowerCase().replace(/[^0-9a-z가-힣]+/g, ' '); const out = new Set(); for (const w of t.split(' ')) { if (w.length < 2) continue; for (let i = 0; i < w.length - 1; i++) out.add(w.slice(i, i + 2)); } return out; };
  async function gradeAnswer(s, qs, answer) {
    await wait(500);
    const kp = (s.keyPoints || []).filter(Boolean);
    const a = grams(answer);
    const hits = kp.map(p => { const g = grams(p); let n = 0; g.forEach(x => { if (a.has(x)) n++; }); return g.size ? n / g.size : 0; });
    const avg = hits.length ? hits.reduce((x, y) => x + y, 0) / hits.length : 0;
    const verdict = avg >= 0.4 ? 'correct' : avg >= 0.15 ? 'partial' : 'wrong';
    const best = kp[hits.indexOf(Math.max(...hits))];
    const miss = kp.filter((p, i) => hits[i] < 0.3);
    return {
      verdict,
      good: verdict !== 'wrong' && best ? `「${best.slice(0, 40)}」 부분을 잘 떠올렸어요.` : '',
      missing: miss.length ? '빠진 내용: ' + miss.slice(0, 2).join(' / ') : '',
    };
  }

  function stubGemini() {
    const G = window.AILGemini;
    if (!G) return;
    const no = () => Promise.reject(new Error(NO_GEMINI));
    for (const k of ['makeCard', 'makeTables', 'makeBundles', 'classify', 'classifyKinds', 'followUps', 'makeNote', 'draftReport', 'weeklySummary', 'embed', 'guessInterests']) G[k] = no;
    G.askRecords = askRecords;
    G.gradeAnswer = gradeAnswer;
    G.check = async () => [];
    G.lastModel = () => null;
  }
  stubGemini();

  // Gemini 키 넣는 곳으로 보내던 버튼
  const lib = L();
  lib.setGmFocus = () => toast('데모에서는 Gemini를 연결할 수 없어요. 확장 프로그램에서 쓰는 기능이에요.');

  // ───────── 위쪽 안내 띠 ─────────
  function banner() {
    const bar = document.createElement('div');
    bar.className = 'demo-bar';
    bar.setAttribute('role', 'note');
    bar.innerHTML = `<p><b>데모 버전이에요.</b> 예시 기록으로 마음껏 눌러 보세요. <span class="demo-bar-more">실제로는 구글 AI 모드에서 검색할 때마다 자동으로 쌓여요.</span></p>
      <div class="demo-bar-btns">
        <button type="button" class="demo-bar-tour" data-demo="tour">안내 다시 보기</button>
        ${DEMO_FEEDBACK_URL ? `<a class="demo-bar-fb" href="${esc(DEMO_FEEDBACK_URL)}" target="_blank" rel="noopener">💬 의견 보내기</a>` : ''}
      </div>`;
    document.body.prepend(bar);
    if (D.seedError) {
      const p = document.createElement('p');
      p.className = 'demo-bar-err';
      p.textContent = '예시 기록을 불러오지 못했어요: ' + D.seedError + ' (새로고침해 보세요)';
      bar.appendChild(p);
    }
  }

  // ───────── 처음 방문 안내 3단계 ─────────
  const STEPS = [
    { ico: '📚', h: '기록도서관이 뭐예요?',
      p: '구글 AI 모드·렌즈에서 물어본 질문과 답을 <b>저절로 모아 두는</b> 크롬·웨일 확장 프로그램이에요. 모인 기록은 유형별로 정리되고, 까먹을 때쯤 다시 보여 줘요.<br><span class="demo-sub">여기 있는 기록 42개는 모두 가상의 예시예요.</span>' },
    { ico: '🔍', h: '검색해 보기',
      p: '오른쪽 아래 <b>검색 저장 체험</b>을 누르고 예시 질문을 고르면, 구글에서 물어봤을 때처럼 기록이 저장돼요. 전에 비슷한 걸 물어봤다면 <b>“전에 물어봤어요”</b> 알림도 떠요.',
      act: { label: '지금 체험해 보기', run: () => openSheet() } },
    { ico: '🔁', h: '복습해 보기',
      p: '첫 화면 <b>오늘의 복습</b>에서 카드를 넘겨 보세요. 읽고 “확인했어요”를 누르면 다음 복습이 뒤로 미뤄져요.<br><b>AI 비서</b>에게 “와인은 어떻게 알코올이 생기지?”처럼 물으면 바로 답하지 않고 힌트부터 줘요.',
      act: { label: '복습 시작', run: () => { const b = $('rv-start'); if (b && !$('review').hidden) b.click(); else toast('오늘 복습할 기록이 없어요.'); } } },
  ];
  let tourEl = null;
  function tour(step) {
    step = step || 0;
    if (!tourEl) {
      tourEl = document.createElement('div');
      tourEl.className = 'demo-tour';
      tourEl.innerHTML = '<div class="demo-tour-card" role="dialog" aria-modal="true" aria-labelledby="demo-tour-h"></div>';
      document.body.appendChild(tourEl);
      tourEl.addEventListener('click', e => {
        if (e.target === tourEl) closeTour();
        const b = e.target.closest('[data-tour]');
        if (!b) return;
        const a = b.dataset.tour;
        const cur = +tourEl.dataset.step;
        if (a === 'skip' || a === 'done') closeTour();
        else if (a === 'next') tour(cur + 1);
        else if (a === 'prev') tour(cur - 1);
        else if (a === 'act') { closeTour(); STEPS[cur].act.run(); }
      });
      document.addEventListener('keydown', e => { if (e.key === 'Escape' && tourEl && !tourEl.hidden) { e.stopPropagation(); closeTour(); } }, true);
    }
    const s = STEPS[step];
    const last = step === STEPS.length - 1;
    tourEl.dataset.step = step;
    tourEl.querySelector('.demo-tour-card').innerHTML = `
      <div class="demo-tour-top"><span class="demo-dots">${STEPS.map((_, i) => `<i class="${i === step ? 'on' : ''}"></i>`).join('')}</span>
        <button type="button" class="demo-link" data-tour="skip">건너뛰기</button></div>
      <div class="demo-tour-ico" aria-hidden="true">${s.ico}</div>
      <h2 id="demo-tour-h">${s.h}</h2>
      <p>${s.p}</p>
      <div class="demo-tour-btns">
        ${step ? '<button type="button" data-tour="prev">이전</button>' : '<span></span>'}
        <span class="demo-tour-right">
          ${s.act ? `<button type="button" data-tour="act">${s.act.label}</button>` : ''}
          <button type="button" class="primary" data-tour="${last ? 'done' : 'next'}">${last ? '시작하기' : '다음'}</button>
        </span>
      </div>`;
    tourEl.hidden = false;
    document.body.classList.add('demo-modal-open');
    const btn = tourEl.querySelector('.primary');
    if (btn) btn.focus();
  }
  function closeTour() {
    if (!tourEl) return;
    tourEl.hidden = true;
    document.body.classList.remove('demo-modal-open');
    lsSet('toured', '1');
  }

  // ───────── 검색 저장 체험 ─────────
  const PRESETS = [
    {
      id: 'ai-demo-try1', q: '보졸레 누보는 왜 빨리 마셔야 해?', recall: 'ai-demo01',
      a: '**보졸레 누보**는 그해 수확한 가메 포도로 몇 주 만에 만드는 햇와인이에요.\n\n- **탄산 침용**이라는 방법으로 빠르게 발효해서 과일 향이 진하고 탄닌이 적어요.\n- 오래 두면 신선한 과일 향이 빨리 사라져서 **몇 달 안에** 마시는 게 좋아요.\n- 매년 11월 셋째 목요일에 출시돼요.',
      card: { topic: '수업·공부', kind: 'know', kindWhy: '와인 수업과 이어지는 지식', bundle: '와인 양조',
        summary: '탄산 침용으로 몇 주 만에 만든 햇와인이라 과일 향이 진하고 탄닌이 적어, 몇 달 안에 마시는 게 좋다.',
        keyPoints: ['탄산 침용으로 빠르게 발효한다', '과일 향이 진하고 탄닌이 적다', '11월 셋째 목요일 출시, 몇 달 안에 마시기'],
        recallQs: ['보졸레 누보를 빨리 마셔야 하는 이유는?'] },
    },
    {
      id: 'ai-demo-try2', q: '엑셀 COUNTIF 사용법', recall: 'ai-demo14',
      a: '**=COUNTIF(범위, 조건)** — 조건에 맞는 칸이 몇 개인지 세요.\n\n- `=COUNTIF(B2:B31, "출석")`: ‘출석’인 칸 개수\n- `=COUNTIF(C2:C31, ">=80")`: 80점 이상인 사람 수\n- 조건이 여러 개면 **COUNTIFS**를 써요.',
      card: { topic: 'AI·프로그램', kind: 'how', kindWhy: '함수 사용법', bundle: '엑셀 함수',
        summary: '=COUNTIF(범위, 조건)으로 조건에 맞는 칸 수를 센다. 조건이 여러 개면 COUNTIFS.',
        keyPoints: ['=COUNTIF(범위, 조건)', '비교 조건은 ">=80"처럼 따옴표 안에', '조건 여러 개는 COUNTIFS'],
        recallQs: ['80점 이상 인원을 세는 식은?'] },
    },
    {
      id: 'ai-demo-try3', q: '조선 태종이 한 일 정리', recall: 'ai-demo06',
      a: '**태종(이방원, 재위 1400~1418)**은 왕권을 튼튼하게 만든 왕이에요.\n\n- **사병 혁파**: 왕족·공신의 사병을 없앰\n- **6조 직계제**: 6조가 왕에게 바로 보고\n- **호패법**: 16세 이상 남자에게 신분증\n- **신문고** 설치',
      card: { topic: '역사·문화', kind: 'know', kindWhy: '시험 범위 역사 인물', bundle: '조선 건국 과정', era: { label: '조선 초', from: 1400, to: 1418 },
        summary: '태종은 사병 혁파, 6조 직계제, 호패법, 신문고로 왕권을 강화했다.',
        keyPoints: ['사병 혁파', '6조 직계제로 왕에게 바로 보고', '호패법·신문고'],
        recallQs: ['태종이 왕권을 강화한 방법 세 가지는?'] },
    },
    {
      id: 'ai-demo-try4', q: '필기용으로 태블릿 살까 노트북 살까', recall: null,
      a: '| 기준 | 태블릿 + 펜 | 노트북 |\n|---|---|---|\n| 손필기 | **아주 좋음** | 어려움 |\n| 과제·코딩 | 불편 | **좋음** |\n| 무게 | 가벼움 | 보통 |\n\n수업 필기와 PDF 메모가 중심이면 태블릿, 레포트·프로그램 작업이 많으면 노트북이 나아요.',
      card: { topic: 'IT 기기', kind: 'buy', kindWhy: '살 물건을 비교한 기록',
        summary: '필기·PDF 메모 중심이면 태블릿, 과제·프로그램 작업이 많으면 노트북.',
        followUp: { mode: 'buy', purpose: '수업 필기용 기기', question: '필기용 기기 샀어요?', picks: [], other: '다른 걸 샀어요', reasons: ['비싸서', '지금 걸로 충분해서', '더 기다리기로 해서'] },
        fresh: { cat: 'price', why: '기기 가격은 새 모델이 나오면 바뀌어요' } },
    },
    {
      id: 'ai-demo-try5', q: '한강 자전거 대여 몇 시까지 해?', recall: null,
      a: '한강공원 자전거 대여는 곳마다 다르지만 보통 **오전 9시쯤 열고 저녁에 닫아요** (여름엔 더 늦게까지).\n\n- 공공자전거는 **24시간** 앱으로 빌릴 수 있어요.\n- 주말 오후엔 줄이 길어요.',
      card: { topic: '관광·여행', kind: 'once', kindWhy: '그때 필요해서 찾아본 정보', purposes: ['주말 한강 나들이', '동아리 MT 일정 짜기'],
        summary: '보통 오전 9시쯤 열고 저녁에 닫으며, 공공자전거는 24시간 대여 가능.',
        followUp: { mode: 'purpose', purpose: '주말 한강 나들이', question: '왜 찾아봤어요?', picks: [], other: '다른 이유였어요', reasons: [] },
        fresh: { cat: 'place', why: '대여 시간은 계절마다 바뀌어요' } },
    },
  ];

  let sheet = null;
  function openSheet() {
    if (!sheet) {
      sheet = document.createElement('div');
      sheet.className = 'demo-sheet-wrap';
      sheet.innerHTML = `<div class="demo-sheet" role="dialog" aria-modal="true" aria-labelledby="demo-sheet-h">
          <div class="demo-sheet-top"><h2 id="demo-sheet-h">🔍 검색 저장 체험</h2><button type="button" class="demo-x" data-sheet="close" aria-label="닫기">✕</button></div>
          <p class="demo-sub">구글 AI 모드에서 이렇게 물어봤다고 해 볼게요. 하나를 고르면 저장되는 모습을 보여 드려요.</p>
          <ul class="demo-presets">${PRESETS.map((p, i) => `<li><button type="button" data-preset="${i}"><span class="demo-g">G</span><span>${esc(p.q)}</span>${p.recall ? '<span class="demo-tag">전에 비슷한 질문 있음</span>' : ''}</button></li>`).join('')}</ul>
        </div>`;
      document.body.appendChild(sheet);
      sheet.addEventListener('click', e => {
        if (e.target === sheet || e.target.closest('[data-sheet="close"]')) closeSheet();
        const b = e.target.closest('[data-preset]');
        if (b) { closeSheet(); runPreset(PRESETS[+b.dataset.preset]); }
      });
      document.addEventListener('keydown', e => { if (e.key === 'Escape' && sheet && !sheet.hidden) { e.stopPropagation(); closeSheet(); } }, true);
    }
    sheet.hidden = false;
    document.body.classList.add('demo-modal-open');
    const first = sheet.querySelector('[data-preset]');
    if (first) first.focus();
  }
  function closeSheet() { if (sheet) sheet.hidden = true; document.body.classList.remove('demo-modal-open'); }

  // 구글 화면처럼 보이는 작은 창 → 저장 알림 → 새 기록 → "전에 물어봤어요"
  let running = false;
  async function runPreset(p) {
    if (running) return;
    running = true;
    const g = document.createElement('div');
    g.className = 'demo-google';
    g.innerHTML = `<div class="demo-google-card" aria-live="polite">
        <div class="demo-google-bar"><span class="demo-g big">G</span><span class="demo-google-q">${esc(p.q)}</span></div>
        <p class="demo-google-mode">✦ AI 모드</p>
        <div class="demo-google-a"><span></span><span></span><span></span></div>
      </div>`;
    document.body.appendChild(g);
    await wait(1600);
    g.querySelector('.demo-google-a').innerHTML = `<p>${esc(p.a.replace(/[*`|#-]/g, ' ').replace(/\s+/g, ' ').slice(0, 110))}…</p>`;
    await wait(1100);
    let created = true;
    try {
      const r = await AILDB.upsertSession({ id: p.id, type: 'text', title: p.q, url: 'https://www.google.com/search?udm=50&q=' + encodeURIComponent(p.q),
        turns: [{ q: p.q, a: p.a, sources: [] }] });
      created = r.created;
      const now = Date.now();
      const c = Object.assign({}, p.card);
      const fields = { topic: c.topic, topicBy: 'gemini', kind: c.kind, kindBy: 'gemini', kindWhy: c.kindWhy, kindSure: true,
        summary: c.summary || null, keyPoints: c.keyPoints || null, recallQs: c.recallQs || null, cardAt: now, cardModel: 'gemini-flash-latest' };
      if (c.bundle) fields.bundle = { name: c.bundle, by: 'gemini', at: now };
      if (c.era) fields.era = c.era;
      if (c.followUp) fields.followUp = Object.assign({ by: 'gemini', at: now }, c.followUp);
      if (c.fresh) fields.fresh = Object.assign({ by: 'gemini', at: now }, c.fresh);
      if (c.purposes) fields.purposes = c.purposes;
      await AILDB.patch(p.id, fields);
    } catch (e) {
      console.error(e);
    }
    g.classList.add('out');
    setTimeout(() => g.remove(), 300);
    saveToast(created ? '도서관에 저장했어요' : '저장된 기록을 업데이트했어요', p.q, p.id);
    if (D.dispatch) D.dispatch({ type: 'ail:changed' });
    if (p.recall && window.AILRecall) {
      D.recallFor = D.recallFor || {};
      D.recallFor[p.q] = p.recall;
      setTimeout(() => window.AILRecall.check({ q: p.q, id: p.id }), 1200);
    }
    running = false;
  }

  // content.js의 저장 알림처럼 (오른쪽 아래 작은 카드)
  let toastT = null;
  function saveToast(title, detail, id) {
    let el = document.querySelector('.demo-save');
    if (!el) { el = document.createElement('div'); el.className = 'demo-save'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
    el.innerHTML = `<span class="demo-save-ico" aria-hidden="true">📚</span><span class="demo-save-t"><b>${esc(title)}</b><span>${esc(detail)}</span></span>
      <button type="button" data-open-new="${esc(id)}">열어 보기</button>`;
    el.hidden = false;
    el.classList.remove('out');
    clearTimeout(toastT);
    toastT = setTimeout(() => { el.classList.add('out'); setTimeout(() => { el.hidden = true; }, 300); }, 6000);
  }
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-open-new]');
    if (b) {
      const id = b.dataset.openNew;
      const el = document.querySelector('.demo-save');
      if (el) el.hidden = true;
      const L2 = L();
      if (L2.showView) L2.showView('library');
      setTimeout(() => { if (L2.openDetail) L2.openDetail(id); }, 50);
    }
    if (e.target.closest('[data-demo="tour"]')) tour(0);
    if (e.target.closest('[data-demo="try"]')) openSheet();
    if (e.target.closest('[data-demo="reset"]')) {
      if (confirm('예시 기록을 처음 상태로 되돌릴까요? 이 브라우저에서 바꾼 것(복습, 메모, 새로 저장한 기록)이 모두 지워져요.')) D.reset && D.reset();
    }
    const ex = e.target.closest('[data-demo-ask]');
    if (ex) {
      const inp = $('ch-in');
      const form = $('ch-form');
      if (inp && form) { inp.value = ex.dataset.demoAsk; if (form.requestSubmit) form.requestSubmit(); else form.dispatchEvent(new Event('submit', { cancelable: true })); }
    }
  });

  function fab() {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'demo-fab';
    b.dataset.demo = 'try';
    b.innerHTML = '<span aria-hidden="true">🔍</span> 검색 저장 체험';
    document.body.appendChild(b);
  }

  // ───────── AI 비서 예시 질문 ─────────
  function chatExamples() {
    const dock = document.querySelector('.chat-dock');
    const form = $('ch-form');
    if (!dock || !form) return;
    const box = document.createElement('div');
    box.className = 'demo-chat-ex';
    box.innerHTML = `<span class="demo-chat-lbl">데모 예시 질문</span>${CANNED.map(c => `<button type="button" data-demo-ask="${esc(c.ask)}">${esc(c.ask)}</button>`).join('')}`;
    dock.insertBefore(box, form);
    const foot = $('ch-foot');
    if (foot) {
      const note = document.createElement('p');
      note.className = 'chat-foot demo-chat-foot';
      note.textContent = '데모: 예시 질문은 미리 만든 답으로, 그 밖의 질문은 내 기록 낱말 검색으로 답해요. 실제로는 Gemini가 기록을 읽고 답해요.';
      foot.after(note);
    }
  }

  // ───────── 설정: 확장 프로그램 전용 칸 숨기기 + 데모 칸 ─────────
  function settings() {
    const hide = el => el && el.classList.add('demo-hide');
    ['p-save', 'p-recall', 'p-privacy', 'p-activity', 'p-kinds', 'p-sim', 'p-obs', 'p-autosync', 'p-backup', 'p-gemini', 'p-reload', 'p-quick']
      .forEach(id => hide(document.querySelector(`section[aria-labelledby="${id}"]`)));
    hide(document.querySelector('.rail .sync'));
    hide($('act-alert'));
    // 내 관심사는 규칙 짐작만 (Gemini 짐작 버튼과 그 설명은 숨김)
    const gem = document.querySelector('#panel-interests .int-gem');
    if (gem) { hide(gem); if (gem.nextElementSibling && gem.nextElementSibling.matches('p.hint')) hide(gem.nextElementSibling); }
    // 주제 서가: Gemini 일괄 정리 부분만 숨김
    const tp = $('panel-topics');
    if (tp) { let on = false; for (const el of [...tp.children]) { if (el.tagName === 'H4') on = true; if (on) hide(el); } }
    const head = document.querySelector('#view-settings .viewhead');
    if (!head) return;
    const p = document.createElement('section');
    p.className = 'panel demo-panel';
    p.setAttribute('aria-labelledby', 'p-demo');
    p.innerHTML = `<h3 id="p-demo"><span class="ico" aria-hidden="true">🧪</span>데모 버전</h3>
      <p class="hint">이 페이지는 체험용이에요. 기록은 모두 가상의 예시이고, 바꾼 내용은 <b>이 브라우저 안에만</b> 저장돼요. 서버로는 아무것도 보내지 않아요.</p>
      <div class="row">
        <button type="button" data-demo="reset" class="danger">예시 기록 처음으로 되돌리기</button>
        <button type="button" data-demo="tour">처음 안내 다시 보기</button>
      </div>
      <h4>확장 프로그램에서 쓰는 기능이에요</h4>
      <p class="hint">아래 기능은 데모에서는 숨겨 두었어요: 구글·클로드·제미나이 자동 저장, 어디서나 빠른 찾기(단축키·주소창), “전에 물어봤어요” 알림 설정, 기록 동기화, 옵시디언 연동, 자동 백업, Gemini 키 설정과 자동 정리, 확장 프로그램 다시 불러오기.</p>`;
    head.after(p);
  }

  // ───────── 시작 ─────────
  banner();
  fab();
  chatExamples();
  settings();
  // 예시 기록이 다 들어간 뒤 첫 방문 안내
  Promise.resolve(D.ready).then(() => {
    if (!lsGet('toured')) setTimeout(() => tour(0), 700);
  });
})();
