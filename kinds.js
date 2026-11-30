/*
 * 기록도서관: 기록 유형 (0.4.0, A단계)
 * 도서관 페이지(library.js, lib-kinds.js)와 background.js가 함께 씁니다. 화면(DOM)은 쓰지 않음.
 *
 * 기록에 저장되는 칸 (DB 버전은 그대로 3, 없으면 null → 제목 규칙으로 추측만 하고 저장 안 함)
 *   kind: 'know' | 'how' | 'buy' | 'once' | 'fun' | 'junk'
 *   kindBy: 'gemini' | 'user',  kindWhy: 이유 한 줄,  kindSure: Gemini가 확신하는지 (false면 "확인할 것"에)
 *   purposes: Gemini가 추측한 목적 선택지 2~3개 (일회성),  purpose: 내가 고른/쓴 목적
 *   buy: { status: 'bought' | 'skipped' | 'thinking', what, price, reason, at, askAt }   ← 0.4.0 결정·구매 결과 (지우지 않음, 0.4.1부터 outcome으로 옮겨 씀)
 *   ask: { skip: 이때까지 묻지 않기(ms), never: 다시 묻지 않기 }   ← "확인할 것" 상자
 * 0.4.1 (A-2, 문맥에 맞는 후속 질문)
 *   followUp: { mode, purpose, question, picks, other, reasons, by: 'gemini', at }   ← Gemini가 기록마다 정한 질문 (없으면 제목 규칙으로 만들어 쓰고 저장 안 함)
 *     mode: 'buy'(돈 주고 사기) | 'choose'(돈과 상관없이 고르기) | 'solve'(문제 해결) | 'purpose'(일회성 목적) | 'none'(안 물어봄)
 *     picks: choose일 때 답변에 나온 후보 이름. 선택지는 optionsOf(f)가 mode별 고정 선택지와 합쳐 만듦
 *   outcome: { mode, purpose, status, pick, price, reason, note, offList, at, askAt }   ← 내 답
 *     status: 'done'(샀음·정함·해결) | 'notyet'(아직·고민 중 → 2주 뒤 다시) | 'dropped'(안 삼·안 정함·포기)
 *     offList: 선택지에 없는 "다른 걸로 했어요"를 골랐으면 true (pick = 내가 쓴 것, reason = 왜 그걸로 했는지)
 */
(function (root) {
  'use strict';

  const KINDS = [
    { id: 'know', label: '지식·개념', short: '지식', ico: '💡', shelf: 'mem',
      desc: '원리, 역사, 의미, 차이처럼 오래 기억할 지식 (예: 효모의 알코올 발효 원리, 이방원과 정도전)' },
    { id: 'how', label: '방법·사용법', short: '방법', ico: '🛠️', shelf: 'mem',
      desc: '도구 사용법, 설정, 단축키, 만드는 법. 배우는 중이라 자주 까먹는 것 (예: 프리미어 잔물결 편집, 한셀 등수 구하기)' },
    { id: 'buy', label: '결정·선택', short: '결정', ico: '⚖️', shelf: 'buy',
      desc: '살 것·고를 것 비교. 요금제·제품 구매도, 폰트·도구·여행지 고르기도. 시간이 지나면 바뀌는 정보 (예: 힉스필드 요금제, 유그린 충전기, 메뉴 폰트 추천, 렌즈로 찾은 옷)' },
    { id: 'once', label: '일회성 조회', short: '일회성', ico: '📌', shelf: 'once',
      desc: '그때 그 목적 때문에 찾은 것 (예: 아이맥스 예매 오픈 시간, 고속버스 환불, 가게 위치·영업시간)' },
    { id: 'fun', label: '가벼운 호기심', short: '호기심', ico: '🎈', shelf: 'fun',
      desc: '재미로 본 것 (노래 해석, 선수 비교, 연예·드라마 이야기)' },
    { id: 'junk', label: '보관함', short: '보관', ico: '📦', shelf: 'junk',
      desc: '다시 볼 일 없어 보여서 지우지 않고 내려 둔 것 (기준은 설정 → 보관함, 0.4.13에 "정리 대상"에서 이름 바꿈. id는 그대로 junk)' },
  ];
  const IDS = KINDS.map(k => k.id);
  const BY_ID = Object.fromEntries(KINDS.map(k => [k.id, k]));

  const SHELVES = [
    { id: 'mem', label: '기억', ico: '🧠', kinds: ['know', 'how'], hint: '지식·개념 + 방법·사용법' },
    { id: 'buy', label: '결정·선택', ico: '⚖️', kinds: ['buy'], hint: '살 것(구매)과 고를 것(폰트·도구·여행지 등)' },
    { id: 'once', label: '일회성', ico: '📌', kinds: ['once'] },
    { id: 'fun', label: '호기심', ico: '🎈', kinds: ['fun'] },
    { id: 'junk', label: '보관함', ico: '📦', kinds: ['junk'], hint: '지우지 않고 내려 둔 기록. 일주일에 한 번 맞는지 물어봐요' },
  ];

  // ───────── 보관함 기준 (0.4.13) ─────────
  // Gemini가 junk(보관함)로 내릴지 정할 때 쓰는 기준. 설정 → 보관함에서 고칠 수 있음 (settings.archiveRules, 비어 있으면 이 초안)
  const ARCHIVE_RULES = [
    '보관함에 넣을 것 (다시 꺼내 볼 일이 거의 없는 것):',
    '- 제목이 "구글 검색", "AI 모드", "이거 뭐야"처럼 뜻이 없는 것',
    '- 답변이 거의 없거나, 오류·빈 화면만 저장된 것',
    '- 잘못 누른 검색, 오타 검색, 바로 다시 고쳐서 물어본 질문의 앞부분',
    '- 결과만 보고 끝나는 계산·변환 (단위 환산, 글자 수 세기, 맞춤법 하나 확인)',
    '- 그때만 의미 있는 것 (지금 날씨, 지금 몇 시, 오늘 경기 점수)',
    '보관함에 넣지 말 것:',
    '- 목적이 있는 일회성 조회(예매·환불·위치)는 일회성(once)으로',
    '- 짧아도 새로 알게 된 게 있으면 지식(know)이나 방법(how)으로',
    '- 애매하면 보관함 말고 다른 유형으로 (보관함은 확실할 때만)',
  ].join('\n');
  const archiveRules = text => String(text || '').trim() || ARCHIVE_RULES;

  // ───────── 키가 없을 때: 제목 규칙 ─────────
  // 위에서부터 먼저 맞는 것. 아무것도 안 맞으면 지식·개념(추측)으로 둠.
  const JUNK_EXACT = /^(구글 검색|google 검색|ai 검색|ai 모드|ai mode|검색|google|구글|제목 없음|\(제목 없음\)|이거 뭔지 알아|이거 뭐야|뭐야|이게 뭐야|숫자 합산 결과)$/i;
  const RULES = [
    ['once', /예매|환불|영업\s?시간|운영\s?시간|오픈\s?시간|위치|가는\s?(법|길)|교통비|주차|몇\s?시|시간표|발급|접수|마감|예약/],
    ['how', /방법|하는\s?법|사용법|조리법|연주법|읽는\s?법|만드는\s?법|설정|단축키|적용법|변경법|세척|설치|하기$|법$|사용$|활용/],
    ['know', /원리|이유|의미|역사|차이|개념|뜻|정의|특징|고증|기록|유래|어원|이란|란\?|왜/],
    ['buy', /가격|요금|비교|추천|가성비|구매|최저가|할인|혜택|결제|구독|\bvs\b|제품|모델|쿠팡|뭐가\s?(나아|좋)/i],
  ];

  // rec → { kind, why, hit }  hit=false면 아무 규칙도 안 맞아서 기본값
  function guess(rec) {
    const title = String((rec && rec.title) || '').replace(/\s+/g, ' ').trim();
    const turns = (rec && rec.turns) || [];
    const q0 = String((turns[0] && turns[0].q) || '').trim();
    const ans = turns.reduce((n, t) => n + String(t.a || '').length, 0);
    if (!title || JUNK_EXACT.test(title) || (title.replace(/\s/g, '').length <= 2 && ans < 200)) {
      return { kind: 'junk', why: '제목이 너무 짧거나 의미가 없어요', hit: true };
    }
    const hay = title + ' ' + q0.slice(0, 80);
    for (const [kind, re] of RULES) {
      const m = hay.match(re);
      if (m) return { kind, why: `"${m[0]}"이(가) 들어 있어요`, hit: true };
    }
    if (rec && rec.type === 'lens') return { kind: 'fun', why: '렌즈로 찾아본 것', hit: false };
    return { kind: 'know', why: '맞는 규칙이 없어서 지식으로 두었어요', hit: false };
  }

  // 보여 줄 유형: 내가 고른 것 > Gemini > 제목 규칙(저장 안 함)
  function kindOf(rec) {
    if (rec && IDS.includes(rec.kind) && (rec.kindBy === 'user' || rec.kindBy === 'gemini')) {
      return { kind: rec.kind, by: rec.kindBy, why: rec.kindWhy || '', sure: rec.kindBy === 'user' || rec.kindSure !== false };
    }
    const g = guess(rec);
    return { kind: g.kind, by: 'rule', why: g.why, sure: g.hit };
  }

  const shelfOfKind = kind => (BY_ID[kind] || BY_ID.know).shelf;
  const shelfOf = rec => shelfOfKind(kindOf(rec).kind);
  const isMemory = rec => shelfOf(rec) === 'mem';
  const label = kind => (BY_ID[kind] || {}).label || '';
  const icon = kind => (BY_ID[kind] || {}).ico || '';

  // 복습 대상 (0.4.2): 기본은 지식·개념 + 방법·사용법. settings.reviewKinds로 바꿈
  const REVIEW_KINDS = ['know', 'how'];
  function inReview(rec, kinds) {
    const list = Array.isArray(kinds) && kinds.length ? kinds : REVIEW_KINDS;
    return list.includes(kindOf(rec).kind);
  }

  // "○월 기준" (결정·구매는 바뀌는 정보)
  function asOf(rec) {
    const d = new Date((rec && rec.createdAt) || Date.now());
    const now = new Date();
    return (d.getFullYear() === now.getFullYear() ? '' : d.getFullYear() + '년 ') + (d.getMonth() + 1) + '월 기준';
  }

  // ───────── "확인할 것" 상자 ─────────
  const DAY = 86400000;
  const THINK_DAYS = 14; // 고민 중이면 2주 뒤에 다시
  const SKIP_DAYS = 7; // 넘기기: 일주일 뒤에 다시

  const SKIP_REASONS = ['비싸서', '가성비 더 좋은 게 있어서', '안 끌려서'];

  // ───────── 후속 질문 (0.4.1, A-2) ─────────
  const MODES = ['buy', 'choose', 'solve', 'purpose', 'none'];
  const STATUSES = ['done', 'notyet', 'dropped'];
  // mode별 고정 선택지·문구 (Gemini가 안 줬거나 키가 없을 때도 이걸로)
  const MODE = {
    buy: { label: '구매', ico: '🛒', ask: t => `'${t}' 샀어요?`, other: '다른 걸 샀어요', otherQ: '무엇을 샀어요?',
      done: ['샀어요'], notyet: '아직 고민 중', dropped: '안 샀어요', reasons: SKIP_REASONS },
    choose: { label: '선택', ico: '🎯', ask: t => `'${t}' 정했어요?`, other: '다른 걸로 정했어요', otherQ: '무엇으로 정했어요?',
      done: ['정했어요'], notyet: '아직 못 정함', dropped: '안 하기로 했어요', reasons: ['마음에 드는 게 없어서', '상황이 바뀌어서', '나중에 하기로 해서'] },
    solve: { label: '해결', ico: '🔧', ask: t => `'${t}' 해결됐어요?`, other: '다른 방법으로 해결했어요', otherQ: '어떻게 해결했어요?',
      done: ['해결됐어요'], notyet: '아직이에요', dropped: '포기했어요', reasons: ['방법이 안 통해서', '너무 복잡해서', '필요 없어져서'] },
    purpose: { label: '목적', ico: '📌', ask: () => '왜 찾아봤어요?', other: '다른 이유였어요', otherQ: '어떤 이유였어요?',
      done: [], notyet: '', dropped: '', reasons: [] },
    none: { label: '', ico: '', ask: () => '', other: '', otherQ: '', done: [], notyet: '', dropped: '', reasons: [] },
  };

  // 키가 없을 때 mode 규칙 (유형과 제목 낱말로)
  const RE_BUY = /가격|구매|결제|할인|쿠팡|최저가|요금|구독|얼마|사야|살까|직구/;
  // 추천·비교·뭐가 나아(가격 낱말 없음)는 결정·선택 유형에서 choose (유형 규칙이 이미 그 낱말로 buy를 고름)
  const RE_SOLVE = /오류|에러|error|안\s?(됨|돼|되|나와|열려|켜져)|해결|고장|먹통|튕겨|작동\s?안/i;
  function ruleMode(rec, kind) {
    const t = String((rec && rec.title) || '') + ' ' + String((((rec && rec.turns) || [])[0] || {}).q || '').slice(0, 80);
    if (kind === 'junk') return 'none';
    if (kind === 'once') return 'purpose';
    if (kind === 'buy') return RE_BUY.test(t) ? 'buy' : 'choose';
    if ((kind === 'how' || kind === 'know') && RE_SOLVE.test(t)) return 'solve'; // 지식은 규칙 기본값일 때가 많아서 같이 봄
    return 'none';
  }

  const shortTitle = rec => {
    const t = String((rec && rec.title) || '').replace(/\s+/g, ' ').trim();
    return t.length > 22 ? t.slice(0, 21) + '…' : t;
  };
  const cut = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);

  // Gemini가 준 followUp 다듬기 (gemini.js가 부름). 이상한 값은 버리고 빈 칸은 mode 기본값으로
  function normFollow(raw, rec) {
    if (!raw || typeof raw !== 'object') return null;
    const mode = MODES.includes(raw.mode) ? raw.mode : null;
    if (!mode) return null;
    const m = MODE[mode];
    const list = (a, n, len) => [...new Set((Array.isArray(a) ? a : []).map(x => cut(x, len)).filter(Boolean))].slice(0, n);
    return {
      mode,
      purpose: mode === 'none' ? '' : cut(raw.purpose, 40),
      question: mode === 'none' ? '' : (cut(raw.question, 60) || m.ask(shortTitle(rec))),
      picks: mode === 'choose' ? list(raw.options || raw.picks, 3, 24) : [],
      other: mode === 'none' ? '' : (cut(raw.other, 20) || m.other),
      reasons: ['buy', 'choose', 'solve'].includes(mode) ? (list(raw.reasons, 3, 20).length ? list(raw.reasons, 3, 20) : m.reasons.slice()) : [],
      by: 'gemini',
      at: Date.now(),
    };
  }

  // 보여 줄 후속 질문: 저장된 것(Gemini) > 규칙 (규칙은 저장 안 함)
  function followOf(rec) {
    if (rec && rec.followUp && MODES.includes(rec.followUp.mode)) return rec.followUp;
    const kind = kindOf(rec).kind;
    const mode = ruleMode(rec, kind);
    const m = MODE[mode];
    return { mode, purpose: '', question: m.ask(shortTitle(rec)), picks: [], other: m.other, reasons: m.reasons.slice(), by: 'rule' };
  }

  // 답 선택지 [{label, status, pick}] (마지막 "다른 걸로" 칩은 화면에서 따로)
  function optionsOf(f, rec) {
    const m = MODE[f.mode] || MODE.none;
    if (f.mode === 'purpose') {
      const ps = [...new Set([...((rec && rec.purposes) || []), f.purpose].map(x => cut(x, 40)).filter(Boolean))].slice(0, 4);
      return ps.map(p => ({ label: p, status: 'done', pick: p }));
    }
    if (f.mode === 'none') return [];
    const out = [];
    if (f.mode === 'choose' && (f.picks || []).length) f.picks.forEach(p => out.push({ label: p, status: 'done', pick: p }));
    else m.done.forEach(l => out.push({ label: l, status: 'done', pick: '' }));
    if (m.notyet) out.push({ label: m.notyet, status: 'notyet', pick: '' });
    if (m.dropped) out.push({ label: m.dropped, status: 'dropped', pick: '' });
    return out;
  }

  // 0.4.0 buy → outcome (읽을 때 바꿔 보여 주고, 도서관이 열릴 때 outcome 칸에도 적어 둠. buy는 그대로 둠)
  function outcomeFromBuy(b) {
    if (!b || !b.status) return null;
    const status = { bought: 'done', skipped: 'dropped', thinking: 'notyet' }[b.status];
    if (!status) return null;
    return { mode: 'buy', purpose: '', status, pick: b.what || '', price: b.price || '', reason: b.reason || '', note: '', offList: false, at: b.at || null, askAt: b.askAt || null };
  }
  function outcomeOf(rec) {
    if (rec && rec.outcome && STATUSES.includes(rec.outcome.status)) return rec.outcome;
    return outcomeFromBuy(rec && rec.buy);
  }

  // 받침 있으면 '으로', 없거나 ㄹ이면 '로'
  function ro(word) {
    const c = String(word || '').trim().slice(-1).charCodeAt(0);
    if (c >= 0xac00 && c <= 0xd7a3) { const j = (c - 0xac00) % 28; return j === 0 || j === 8 ? '로' : '으로'; }
    return '(으)로';
  }

  // 결과 한 줄 (예: "프리텐다드로 정했어요"), 목적 포함 줄은 purposeLine
  function outcomeText(o, fmtDate) {
    if (!o || !o.status) return '';
    const p = o.pick ? cut(o.pick, 30) : '';
    let t = '';
    if (o.status === 'done') {
      t = o.mode === 'buy' ? (p ? `${p} 샀어요` : '샀어요') + (o.price ? ` (${o.price})` : '')
        : o.mode === 'choose' ? (p ? `${p}${ro(p)} 정했어요` : '정했어요')
          : o.mode === 'solve' ? (p ? `${p}${ro(p)} 해결했어요` : '해결했어요')
            : o.mode === 'purpose' ? '' : (p || '했어요');
      if (o.offList) t += ' (추천 대신 고름)';
      if (o.reason) t += ` · ${o.reason}`;
    } else if (o.status === 'notyet') {
      t = { buy: '아직 고민 중', choose: '아직 못 정함', solve: '아직 해결 안 됨' }[o.mode] || '아직';
      if (o.askAt && fmtDate) t += ` · ${fmtDate(o.askAt)}에 다시 물어볼게요`;
    } else {
      t = { buy: '안 샀어요', choose: '안 정하기로 했어요', solve: '포기했어요' }[o.mode] || '안 했어요';
      if (o.reason) t += `: ${o.reason}`;
    }
    return t;
  }
  function purposeOf(rec) {
    const o = outcomeOf(rec);
    return cut((rec && rec.purpose) || (o && o.purpose) || '', 40);
  }

  // 이 기록에 지금 물어볼 것: 'follow' | 'kind' | null
  function askOf(rec, now) {
    now = now || Date.now();
    const a = (rec && rec.ask) || {};
    if (a.never || (a.skip && a.skip > now)) return null;
    const k = kindOf(rec);
    if (k.kind !== 'junk') {
      const f = followOf(rec);
      if (f.mode === 'purpose') {
        if (!String(rec.purpose || '').trim()) return 'follow';
      } else if (f.mode !== 'none') {
        const o = outcomeOf(rec);
        if (!o) return 'follow';
        if (o.status === 'notyet' && (o.askAt || 0) <= now) return 'follow';
      }
    }
    if (k.by === 'gemini' && !k.sure) return 'kind';
    return null;
  }

  // Gemini에 보낼 후속 질문 설명 (gemini.js의 makeCard·followUps가 씀)
  function followPrompt() {
    return `followUp: 나중에 나한테 물어볼 후속 질문. 유형(kind)과는 따로 정해.
  - mode (하나): buy = 실제로 돈 주고 사는 물건·서비스 (단백질 통, 충전기, 옷, 요금제 결제)
                choose = 여러 후보 중 고르기, 돈과 상관없는 선택 (폰트, 색 조합, 디자인 방향, 쓸 도구, 여행지)
                solve = 오류나 설정이 안 돼서 해결 방법을 찾는 중
                purpose = 그때 그 목적 때문에 찾은 일회성 조회 (예매 시간, 환불, 위치)
                none = 물어볼 필요 없음 (지식·개념, 그냥 배우는 사용법, 가벼운 호기심 대부분)
    유형이 buy(결정·선택)라도 돈을 안 쓰면 choose. 방법·사용법은 문제를 해결하는 중일 때만 solve, 그냥 배우는 거면 none.
  - purpose: 내가 이걸 왜 찾았을지 한 줄 추측 (20자 안팎, 예: "동네 카페 홈페이지 메뉴 폰트 정하기"). 같은 날 앞뒤 검색을 참고. none이면 "".
  - question: 문맥에 맞는 짧은 질문 (예: "메뉴 폰트 정했어요?", "단백질 통 샀어요?", "프리미어 일렁임 효과 해결됐어요?"). none이면 "".
  - options: choose일 때만, 답변에 나온 실제 후보 이름 2~3개 (각 15자 이내, 예: "프리텐다드", "나눔스퀘어 네오"). 다른 mode는 [].
  - other: 목록에 없는 다른 걸로 했을 때 칩 문구 (buy "다른 걸 샀어요", choose "다른 걸로 정했어요", solve "다른 방법으로 해결했어요", purpose "다른 이유였어요"). none이면 "".
  - reasons: buy·choose·solve일 때 "안 했어요"라고 답하면 고를 사유 2~3개, 이 기록 문맥에 맞게 (각 12자 안팎. buy 예: "비싸서", "가성비 더 좋은 게 있어서" / choose 예: "분위기가 안 맞아서", "가독성 때문에"). 아니면 [].`;
  }
  // Gemini responseSchema의 followUp 칸
  const FOLLOW_SCHEMA = {
    type: 'OBJECT',
    properties: {
      mode: { type: 'STRING', enum: MODES },
      purpose: { type: 'STRING' },
      question: { type: 'STRING' },
      options: { type: 'ARRAY', items: { type: 'STRING' } },
      other: { type: 'STRING' },
      reasons: { type: 'ARRAY', items: { type: 'STRING' } },
    },
    required: ['mode', 'purpose', 'question'],
  };

  // ───────── Gemini에 보낼 설명 (gemini.js에서 씀) ─────────
  // rules: settings.archiveRules (없으면 초안). junk 줄은 보관함 기준으로 바꿔 보냄
  function promptLines(rules) {
    return KINDS.map(k => k.id === 'junk'
      ? `  junk = 보관함 (지우지 않고 내려 두는 곳). 아래 기준을 따라:\n${archiveRules(rules).split('\n').map(l => '    ' + l).join('\n')}`
      : `  ${k.id} = ${k.label}: ${k.desc}`).join('\n');
  }

  // 내 기준 예시 (유형을 직접 바꾼 기록, chrome.storage.local 'kindExamples')
  const EX_KEY = 'kindExamples';
  const EX_MAX = 50;
  const EX_SEND = 20;
  function exampleLines(list) {
    return (list || []).slice(-EX_SEND).map(e => `  "${String(e.title || '').slice(0, 60)}" → ${e.kind}`).join('\n');
  }

  root.AILKinds = {
    KINDS, IDS, SHELVES, BY_ID, guess, kindOf, shelfOf, shelfOfKind, isMemory, label, icon, asOf,
    askOf, THINK_DAYS, SKIP_DAYS, DAY, SKIP_REASONS, promptLines, ARCHIVE_RULES, archiveRules, EX_KEY, EX_MAX, EX_SEND, exampleLines,
    MODES, STATUSES, MODE, ruleMode, normFollow, followOf, optionsOf, outcomeFromBuy, outcomeOf, outcomeText, purposeOf, ro,
    followPrompt, FOLLOW_SCHEMA, REVIEW_KINDS, inReview,
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
