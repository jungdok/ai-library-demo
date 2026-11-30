/* 신선도 (0.4.15, window.AILFresh): 가격·일정·버전처럼 바뀌는 정보가 들어 있는 기록에 "다시 확인" 표시.
 * library·background·offscreen 공용 (document를 쓰지 않음).
 *
 * 기록 칸 fresh (없으면 규칙으로 추측, 추측은 저장 안 함):
 *   { cat: 'price'|'date'|'place'|'version'|'rule'|'change'|'none', why, by: 'gemini'|'user'|'rule', at, ok }
 *   ok = "확인했어요"를 누른 때 → 그때부터 다시 셈.
 * 기준 날짜 = 마지막으로 물어본 때(질문들의 at 중 가장 늦은 것), 없으면 createdAt.
 */
(function (root) {
  const DAY = 86400000;

  // days: 이만큼 지나면 "다시 확인". words: 제목·질문에 이 낱말이 있으면 그 종류로 추측 (위에 있는 것부터)
  const CATS = [
    { id: 'date', label: '일정·마감', icon: '📅', days: 14, why: '일정·마감은 금방 지나가요',
      words: ['마감', '일정', '접수', '기한', '언제까지', '개강', '시간표', '행사', '공연', '예매', '티켓팅', '모집', '신청 기간', '날짜'] },
    { id: 'price', label: '가격·요금', icon: '💰', days: 30, why: '가격·요금은 한 달쯤 지나면 바뀔 수 있어요',
      words: ['가격', '요금', '비용', '할인', '환율', '시세', '얼마', '최저가', '가성비', '세일', '구독료', '수수료', '원짜리'] },
    { id: 'place', label: '가게·장소', icon: '📍', days: 90, why: '영업시간·메뉴·휴무는 바뀌곤 해요',
      words: ['영업시간', '운영시간', '운영 시간', '휴무', '맛집', '메뉴', '예약', '주차', '입장료', '매장'] },
    { id: 'version', label: '최신 정보', icon: '🆕', days: 90, why: '버전·제품·서비스는 자주 새로 나와요',
      words: ['버전', '업데이트', '최신', '출시', '신제품', '요금제', '패치', '스펙', '사양', '신형', '추천 모델'] },
    { id: 'rule', label: '제도·규정', icon: '📜', days: 180, why: '제도·규정은 해마다 바뀌곤 해요',
      words: ['법률', '법안', '법령', '제도', '정책', '규정', '세금', '연말정산', '지원금', '보조금', '자격 요건', '개정', '시행', '학칙'] },
    { id: 'change', label: '바뀌는 정보', icon: '🕒', days: 60, why: '결정·일회성 정보는 시간이 지나면 달라질 수 있어요', words: [] },
  ];
  const BY = {};
  CATS.forEach(c => { BY[c.id] = c; });
  const IDS = CATS.map(c => c.id).concat('none');
  const CHANGING_KINDS = ['buy', 'once']; // 낱말이 없어도 바뀌는 정보로 봄

  const norm = s => String(s || '').toLowerCase().replace(/\s+/g, '');

  function kindId(rec) {
    const K = root.AILKinds;
    if (rec && rec._kind) return rec._kind.kind;
    return K ? K.kindOf(rec).kind : rec && rec.kind;
  }

  // 낱말·유형으로 추측 (저장 안 함)
  function guess(rec) {
    if (!rec) return 'none';
    const kind = kindId(rec);
    if (kind === 'junk' || kind === 'fun') return 'none';
    const text = norm([rec.title].concat((rec.turns || []).map(t => t.q)).join(' '));
    for (const c of CATS) if (c.words.some(w => text.includes(norm(w)))) return c.id;
    return CHANGING_KINDS.includes(kind) ? 'change' : 'none';
  }

  // 마지막으로 물어본 때
  function baseAt(rec) {
    const ts = (rec && rec.turns || []).map(t => t.at || 0).filter(Boolean);
    return ts.length ? Math.max(...ts) : (rec && rec.createdAt) || 0;
  }

  // { cat, label, icon, days, why, by, since(기준 시각), due(다시 확인할 때), stale, ok }
  function of(rec, now) {
    now = now || Date.now();
    const f = rec && rec.fresh;
    let cat, by;
    if (f && IDS.includes(f.cat) && (f.by === 'user' || f.by === 'gemini')) { cat = f.cat; by = f.by; }
    else { cat = (f && IDS.includes(f.cat)) ? f.cat : guess(rec); by = 'rule'; }
    const c = BY[cat];
    if (!c) return { cat: 'none', by, stale: false };
    const asked = baseAt(rec);
    const ok = (f && f.ok) || 0;
    const since = Math.max(asked, ok);
    const due = since + c.days * DAY;
    return { cat, label: c.label, icon: c.icon, days: c.days, why: (f && f.why) || c.why, by, asked, ok, since, due, stale: now >= due };
  }

  const isStale = (rec, now) => of(rec, now).stale;

  // "2026년 3월 기준" (올해면 연도 빼기)
  function asOf(rec, now) {
    const d = new Date(baseAt(rec) || Date.now());
    const y = new Date(now || Date.now()).getFullYear();
    return (d.getFullYear() === y ? '' : d.getFullYear() + '년 ') + (d.getMonth() + 1) + '월 ' + d.getDate() + '일 기준';
  }

  // "3달 전" 같은 말
  function ago(t, now) {
    const d = Math.floor(((now || Date.now()) - t) / DAY);
    if (d < 1) return '오늘';
    if (d < 30) return d + '일 전';
    if (d < 365) return Math.floor(d / 30) + '달 전';
    return Math.floor(d / 365) + '년 전';
  }

  // 구글 AI 모드에서 다시 찾기 (사용자가 누를 때만 열림)
  function searchUrl(rec) {
    const q = (rec && (rec.title || (rec.turns && rec.turns[0] && rec.turns[0].q))) || '';
    return 'https://www.google.com/search?udm=50&q=' + encodeURIComponent(q.slice(0, 200));
  }

  // ───────── Gemini (복습 카드와 같은 호출, 칸 두 개만 더) ─────────
  const SCHEMA = { type: 'STRING', enum: IDS };
  function prompt() {
    return 'fresh: 이 답에 시간이 지나면 바뀌는 정보가 핵심이면 그 종류 하나 — ' +
      CATS.filter(c => c.id !== 'change').map(c => `${c.id}(${c.label})`).join(', ') +
      ', change(그 밖에 바뀌기 쉬운 정보), none(역사·개념·원리처럼 잘 안 바뀌는 정보). 답에 숫자가 조금 나오는 정도면 none. ' +
      'freshWhy: fresh가 none이 아니면 무엇이 바뀔 수 있는지 20자 안쪽 한 줄 (예: "요금제 가격")';
  }
  function fromGemini(cat, why) {
    if (!IDS.includes(cat)) return null;
    return { cat, why: cat === 'none' ? '' : String(why || '').trim().slice(0, 40), by: 'gemini', at: Date.now() };
  }

  root.AILFresh = { DAY, CATS, BY, IDS, guess, baseAt, of, isStale, asOf, ago, searchUrl, SCHEMA, prompt, fromGemini };
})(typeof self !== 'undefined' ? self : this);
