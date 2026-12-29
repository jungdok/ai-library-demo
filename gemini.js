/*
 * 기록도서관: Gemini API로 복습 카드 만들기
 * 도서관 페이지(library.js)에서만 씁니다. API 키는 chrome.storage.local의 'gemini'에 있음.
 * 카드 = { summary: 한 줄 요약, keyPoints: 핵심 포인트 3개, recallQs: 떠올리기 질문 }
 */
(function (root) {
  'use strict';

  const DEFAULT_MODEL = 'gemini-flash-latest';
  const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models/';
  const MAX_INPUT = 30000; // 너무 긴 대화는 앞부분만 보냄

  async function getConfig() {
    const r = await chrome.storage.local.get('gemini');
    const g = (r && r.gemini) || {};
    return { apiKey: (g.apiKey || '').trim(), model: (g.model || '').trim() || DEFAULT_MODEL };
  }

  async function setConfig(cfg) {
    await chrome.storage.local.set({ gemini: { apiKey: (cfg.apiKey || '').trim(), model: (cfg.model || '').trim() } });
  }

  function conversationText(rec) {
    const parts = [`제목: ${rec.title || ''}`];
    (rec.turns || []).forEach((t, i) => {
      parts.push(`\n[질문 ${i + 1}] ${t.q || ''}\n[답변 ${i + 1}]\n${t.a || '(답변 없음)'}`);
    });
    const text = parts.join('\n');
    return text.length > MAX_INPUT ? text.slice(0, MAX_INPUT) + '\n…(뒷부분 생략)' : text;
  }

  const PROMPT = `아래는 내가 AI(구글 AI 모드·클로드·제미나이)에 물어본 질문과 답변이야. 나중에 망각곡선 복습에 쓸 카드를 한국어로 만들어 줘.
- summary: 이 대화가 알려 준 내용을 한 문장(60자 안팎)으로 요약
- keyPoints: 꼭 기억할 핵심 포인트 정확히 3개. 각각 한 문장, 구체적인 사실·숫자·이유 위주
- recallQs: 답을 보기 전에 스스로 떠올려 볼 질문 2~3개. 답변 내용만으로 답할 수 있고, 예/아니오로 끝나지 않는 질문
쉬운 말로 쓰고, 마크다운 기호는 쓰지 마.`;

  function schemaFor(topics) {
    const sc = {
      type: 'OBJECT',
      properties: {
        summary: { type: 'STRING' },
        keyPoints: { type: 'ARRAY', items: { type: 'STRING' } },
        recallQs: { type: 'ARRAY', items: { type: 'STRING' } },
      },
      required: ['summary', 'keyPoints', 'recallQs'],
    };
    if (topics && topics.length) {
      sc.properties.topic = { type: 'STRING', enum: topics };
      sc.required.push('topic');
    }
    return sc;
  }

  const topicLine = topics => `- topic: 이 대화의 주제. 반드시 다음 중 하나 그대로: ${topics.join(', ')}. 딱 맞는 게 없으면 '${topics[topics.length - 1]}'`;

  // Gemini 호출 한 번 (JSON 응답)
  // 0.4.7: cfg.signal로 멈출 수 있음, 시간 제한(cfg.timeout, 기본 90초), 서버가 바쁘면(5xx) 잠깐 쉬고 다시
  // 0.4.8: 그래도 바쁘거나 시간이 넘으면 가벼운 모델(FALLBACKS)로 바꿔 시도. 된 모델은 10분 동안 먼저 씀.
  //        cfg.onStatus(글)로 진행 상황을 알려 줌
  const TIMEOUT_MS = 90000;
  const RETRY_WAIT = [2000, 5000];
  const FALLBACKS = ['gemini-flash-lite-latest', 'gemini-2.5-flash'];
  const sticky = { from: '', to: '', until: 0 };
  let lastModel = '';
  function abortedError() { const e = new Error('멈췄어요.'); e.aborted = true; return e; }
  function sleepFor(ms, signal) {
    return new Promise((ok, no) => {
      if (signal && signal.aborted) return no(abortedError());
      const t = setTimeout(ok, ms);
      if (signal) signal.addEventListener('abort', () => { clearTimeout(t); no(abortedError()); }, { once: true });
    });
  }
  // fetch + 시간 제한 + 사용자 멈춤
  async function fetchTimed(url, init, signal, timeout) {
    const ms = timeout || TIMEOUT_MS;
    const ctrl = new AbortController();
    let timedOut = false;
    const t = setTimeout(() => { timedOut = true; ctrl.abort(); }, ms);
    const stop = () => ctrl.abort();
    if (signal) { if (signal.aborted) ctrl.abort(); else signal.addEventListener('abort', stop, { once: true }); }
    try {
      return await fetch(url, { ...init, signal: ctrl.signal });
    } catch (e) {
      if (signal && signal.aborted) throw abortedError();
      if (timedOut) throw Object.assign(new Error(`Gemini가 ${Math.round(ms / 1000)}초 넘게 답이 없어요. 서버가 바쁜 것 같아요. 조금 뒤에 다시 보내 주세요.`), { timeout: true });
      throw new Error('Gemini에 연결하지 못했어요. 인터넷 연결을 확인해 주세요. (' + (e && e.message || e) + ')');
    } finally {
      clearTimeout(t);
      if (signal) signal.removeEventListener('abort', stop);
    }
  }

  // 모델 하나로 한 번 (바쁘면 RETRY_WAIT만큼 쉬고 다시). → { res, data } 또는 시간 초과 오류
  async function tryModel(cfg, model, body, say) {
    let res, data;
    for (let k = 0; ; k++) {
      res = await fetchTimed(ENDPOINT + encodeURIComponent(model) + ':generateContent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cfg.apiKey },
        body,
      }, cfg.signal, cfg.timeout);
      data = await res.json().catch(() => null);
      noteUse(cfg.what, model, res.status, quotaText(data));
      if (res.status >= 500 && k < RETRY_WAIT.length) {
        say(`Gemini 서버가 바빠서 다시 시도하는 중… (${k + 2}/${RETRY_WAIT.length + 1})`);
        await sleepFor(RETRY_WAIT[k], cfg.signal);
        continue;
      }
      return { res, data };
    }
  }

  // 0.4.9: 오늘 Gemini를 몇 번, 무엇 때문에 불렀는지 (storage.local 'geminiUsage', 설정 화면에 보여 줌)
  // 0.4.14: "오늘"은 한도와 같은 기준 = 미국 태평양 시간 날짜 (한국 오후 4시(여름)·5시(겨울)에 바뀜, 공식 문서: RPD는 태평양 자정에 초기화)
  //   u.limits[모델] = 429(하루 한도) 오류 글에서 알아낸 하루 한도. 날이 바뀌어도 지우지 않음
  const USE_KEY = 'geminiUsage';
  const QUOTA_TZ = 'America/Los_Angeles';
  // 태평양 시간 날짜 'YYYY-MM-DD'
  function quotaDay(t) {
    try { return new Intl.DateTimeFormat('en-CA', { timeZone: QUOTA_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t || Date.now())); }
    catch (e) { const d = new Date(t || Date.now()); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; }
  }
  // 다음 태평양 자정 (ms). 한 시간씩 앞으로 가며 날짜가 바뀌는 때를 찾고, 그 시간 안에서 분 단위로 맞춤
  function nextReset(t) {
    const now = t || Date.now();
    const d0 = quotaDay(now);
    let h = Math.floor(now / 3600000) * 3600000;
    for (let i = 0; i < 30; i++) { h += 3600000; if (quotaDay(h) !== d0) break; }
    let lo = h - 3600000, hi = h;
    while (hi - lo > 60000) { const mid = Math.floor((lo + hi) / 2 / 60000) * 60000; if (quotaDay(mid) !== d0) hi = mid; else lo = mid; }
    return hi;
  }
  // 하루 한도: 설정에 직접 넣은 값(settings.geminiLimit, 설정의 기본 모델 main에만) > 오류 글에서 알아낸 값 > 모름(0)
  function limitFor(u, st, model, main) {
    const mine = st && +st.geminiLimit > 0 && model === (main || DEFAULT_MODEL) ? +st.geminiLimit : 0;
    return mine || (u && u.limits && +u.limits[model]) || 0;
  }
  // 오늘 이 모델을 몇 번 썼는지 (날이 바뀌었으면 0)
  function usedToday(u, model) {
    return u && u.day === quotaDay() ? ((u.models || {})[model] || 0) : 0;
  }
  let useChain = Promise.resolve();
  function noteUse(what, model, status, msg) {
    if (!(root.chrome && chrome.storage && chrome.storage.local)) return;
    useChain = useChain.then(async () => {
      const day = quotaDay();
      const r = await chrome.storage.local.get(USE_KEY);
      let u = r[USE_KEY];
      if (!u || u.day !== day) u = { day, total: 0, by: {}, models: {}, over: 0, limits: (u && u.limits) || {} };
      u.limits = u.limits || {};
      u.total++;
      const w = what || '기타';
      u.by[w] = (u.by[w] || 0) + 1;
      u.models[model] = (u.models[model] || 0) + 1;
      if (status === 429) {
        u.over++;
        u.lastOver = { at: Date.now(), model, what: w, msg: String(msg || '').slice(0, 300) };
        // 하루 한도 오류면 그 숫자를 기억 (예: "...PerDay... limit: 20")
        const lim = +((String(msg || '').match(/limit:\s*(\d+)/) || [])[1] || 0);
        if (/PerDay/i.test(msg) && lim > 0) u.limits[model] = lim;
      }
      await chrome.storage.local.set({ [USE_KEY]: u });
    }).catch(() => {});
  }

  function modelsFor(cfg) {
    const first = cfg.model || DEFAULT_MODEL;
    const list = cfg.noFallback ? [first] : [first, ...FALLBACKS];
    if (!cfg.noFallback && sticky.from === first && sticky.until > Date.now()) list.unshift(sticky.to);
    return [...new Set(list)];
  }

  async function callJson(cfg, prompt, schema) {
    if (!cfg.apiKey) throw new Error('설정에서 Gemini API 키를 먼저 넣어 주세요.');
    const say = t => { try { cfg.onStatus && cfg.onStatus(t); } catch (e) { /* 무시 */ } };
    const body = JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: 'application/json', responseSchema: schema, temperature: 0.3 },
    });
    const models = modelsFor(cfg);
    let res, data, lastErr;
    for (let i = 0; i < models.length; i++) {
      const model = models[i];
      if (i > 0) say(`가벼운 모델(${model})로 바꿔서 시도하는 중…`);
      try {
        ({ res, data } = await tryModel(cfg, model, body, say));
      } catch (e) {
        if (e && e.timeout && i < models.length - 1) { lastErr = e; continue; }
        throw e;
      }
      // 서버가 계속 바쁨(5xx), 이 키로 못 쓰는 모델(404), 이 모델 무료 한도 넘음(429, 모델마다 한도가 따로)이면 다음 모델로
      if ((res.status >= 500 || res.status === 404 || res.status === 429) && i < models.length - 1) {
        if (res.status === 429) say(`${model} 무료 한도를 넘어서 다른 모델로 바꾸는 중…`);
        lastErr = null;
        continue;
      }
      if (res.ok) {
        lastModel = model;
        const first = cfg.model || DEFAULT_MODEL;
        if (model !== first) Object.assign(sticky, { from: first, to: model, until: Date.now() + 10 * 60000 });
        else if (sticky.from === first) sticky.until = 0;
      }
      break;
    }
    if (!res) throw lastErr || new Error('Gemini에 연결하지 못했어요.');
    if (!res.ok) throw friendlyError(res.status, quotaText(data) || res.statusText);
    const cand = data && data.candidates && data.candidates[0];
    const text = cand && cand.content && (cand.content.parts || []).map(p => p.text || '').join('');
    if (!text) {
      const why = (data && data.promptFeedback && data.promptFeedback.blockReason) || (cand && cand.finishReason) || '빈 응답';
      throw new Error('Gemini가 답하지 않았어요 (' + why + ').');
    }
    try { return JSON.parse(text); } catch (e) { throw new Error('Gemini 응답을 읽지 못했어요. 다시 해 보세요.'); }
  }

  // 오류 응답의 글 + 한도 종류(quotaId: ...PerDay... / ...PerMinute...)를 한 줄로
  function quotaText(data) {
    const err = data && data.error;
    if (!err) return '';
    const ids = [];
    for (const d of err.details || []) for (const v of (d && d.violations) || []) if (v.quotaId) ids.push(v.quotaId + (v.quotaValue ? ` (${v.quotaValue})` : ''));
    return String(err.message || '') + (ids.length ? '\nquotaId: ' + ids.join(', ') : '');
  }
  // 429 글을 읽어서 어떤 한도인지 쉬운 말로
  function quotaWhy(msg) {
    const s = String(msg || '');
    const lim = (s.match(/limit:\s*(\d+)/) || [])[1];
    const model = (s.match(/model:\s*([\w.-]+)/) || [])[1];
    const wait = (s.match(/retry in\s*([\d.]+)\s*s/i) || [])[1];
    if (lim === '0') return `이 키로는 ${model || '이 모델'}을 무료로 쓸 수 없어요 (무료 한도 0).`;
    if (/PerDay/i.test(s)) return `하루 무료 한도${lim ? `(${lim}번)` : ''}를 다 썼어요${model ? ` (${model})` : ''}. 한국 시간 오후 4~5시쯤 다시 채워져요.`;
    if (/PerMinute/i.test(s)) return `1분 한도${lim ? `(${lim}번)` : ''}를 넘었어요.${wait ? ` ${Math.ceil(+wait)}초 뒤에 다시 돼요.` : ' 1분쯤 뒤에 다시 돼요.'}`;
    return `무료 한도를 넘었어요${lim ? ` (한도 ${lim}번${model ? `, ${model}` : ''})` : ''}.${wait ? ` ${Math.ceil(+wait)}초 뒤에 다시 해 보세요.` : ''}`;
  }

  // 사람이 알아들을 수 있는 오류 메시지로 바꿈
  function friendlyError(status, msg) {
    const e = new Error(msg);
    e.status = status;
    if (status === 400 && /API key/i.test(msg)) e.message = 'API 키가 올바르지 않아요. 설정에서 키를 다시 확인해 주세요.';
    else if (status === 403) e.message = 'API 키에 권한이 없어요. 키를 새로 만들어 넣어 보세요. (' + msg + ')';
    else if (status === 404) e.message = `모델 이름을 찾을 수 없어요. 설정의 모델 칸을 비우거나 다른 모델로 바꿔 보세요. (${msg})`;
    else if (status === 429) e.message = quotaWhy(msg) + ' 설정 → Gemini에서 오늘 어디에 썼는지 볼 수 있어요.';
    else if (status >= 500) e.message = 'Gemini 서버가 잠깐 바빠요 (세 번 시도했어요). 조금 뒤에 다시 해 보세요.';
    return e;
  }

  // ───────── 기록 유형 (0.4.0, kinds.js) ─────────
  const K = () => root.AILKinds;
  // 0.4.13: archiveRules = settings.archiveRules (보관함 기준, 없으면 kinds.js 초안)
  // 0.4.20: interests = AILInterests.promptLine (내가 확인한 관심사·아니라고 한 것, 없으면 '')
  function kindRules(examples, archiveRules, interests) {
    const ex = K().exampleLines(examples);
    return `유형(kind)은 다음 중 하나의 영어 id:
${K().promptLines(archiveRules)}
- 지식과 방법은 "나중에 다시 꺼내 쓸 것"이야. 단순히 그날 필요했던 정보(시간, 위치, 예매, 환불)는 once, 가격·제품 비교나 폰트·도구·여행지 고르기는 buy(결정·선택).
- 노래 가사·연예인·선수 이야기처럼 재미로 본 건 fun. junk(보관함)는 위 보관함 기준에 맞을 때만.` +
      (ex ? `\n아래는 내가 직접 고친 예시야. 비슷한 기록은 내 기준을 따라 줘:\n${ex}` : '') + (interests || '');
  }

  // opts.kinds: true면 유형·이유·확신·목적 추측도 같은 호출로. opts.examples: 내 기준 예시, opts.neighbors: 같은 날 앞뒤 검색 제목
  function kindLines(opts) {
    const nb = (opts.neighbors || []).filter(Boolean).slice(0, 12);
    return '\n' + kindRules(opts.examples, opts.archiveRules, opts.interests) + `
- kind: 위 유형 id 하나
- kindWhy: 그렇게 고른 이유 한 줄 (25자 안팎, "~라서" 말투)
- kindSure: 확실하면 true, 두 유형 사이에서 애매하면 false
- purposes: kind가 once이거나 followUp.mode가 purpose일 때만, 내가 "왜" 이걸 찾아봤을지 추측한 목적 2~3개 (각 15자 안팎, 예: "어벤져스 둠스데이 예매"). 아래 같은 날 검색을 참고해. 아니면 빈 배열.` +
      (nb.length ? `\n[같은 날 앞뒤로 찾은 것] ${nb.join(' / ')}` : '');
  }

  // 복습 카드 (+ topics를 주면 주제 분류, opts.kinds면 유형도, opts.follow면 후속 질문(0.4.1)도 같은 호출로)
  async function makeCard(rec, cfg, topics, opts) {
    cfg = cfg || await getConfig();
    opts = opts || {};
    const tl = Array.isArray(topics) && topics.length ? topics : null;
    const wantKind = !!(opts.kinds && K());
    const wantFollow = !!(opts.follow && K() && K().followPrompt);
    // 0.4.3 비교표: opts.table이면 (유형도 정하는 중이면 buy일 때만, opts.tableSure면 무조건)
    const D = root.AILDecide;
    const wantTable = !!(opts.table && D);
    // 0.4.5 주제 묶음·시대: opts.bundle이면 (opts.names = 이미 있는 묶음 이름)
    const C = root.AILContext;
    const wantBundle = !!(opts.bundle && C);
    // 0.4.15 신선도: opts.fresh면 바뀌는 정보 종류도 같은 호출로
    const F = root.AILFresh;
    const wantFresh = !!(opts.fresh && F);
    const nb = (opts.neighbors || []).filter(Boolean).slice(0, 12);
    const prompt = PROMPT + (tl ? '\n' + topicLine(tl) : '') + (wantKind ? kindLines(opts) : '') +
      (wantFollow ? '\n- ' + K().followPrompt() + (!wantKind && nb.length ? `\n[같은 날 앞뒤로 찾은 것] ${nb.join(' / ')}` : '') : '') +
      (wantTable ? '\n- ' + D.tablePrompt(opts.subjects, opts.tableSure) : '') +
      (wantBundle ? '\n- ' + C.bundlePrompt(opts.names) + (!wantKind && opts.interests ? opts.interests : '') : '') +
      (wantFresh ? '\n- ' + F.prompt() : '') +
      '\n\n---\n' + conversationText(rec);
    const schema = schemaFor(tl);
    if (wantFollow) { schema.properties.followUp = K().FOLLOW_SCHEMA; schema.required.push('followUp'); }
    if (wantTable) schema.properties.table = D.TABLE_SCHEMA;
    if (wantBundle) Object.assign(schema.properties, { bundle: { type: 'STRING' }, era: C.ERA_SCHEMA });
    if (wantFresh) Object.assign(schema.properties, { fresh: F.SCHEMA, freshWhy: { type: 'STRING' } });
    if (wantKind) {
      Object.assign(schema.properties, {
        kind: { type: 'STRING', enum: K().IDS },
        kindWhy: { type: 'STRING' },
        kindSure: { type: 'BOOLEAN' },
        purposes: { type: 'ARRAY', items: { type: 'STRING' } },
      });
      schema.required.push('kind', 'kindWhy', 'kindSure');
    }
    const card = await callJson({ ...cfg, what: '복습 카드·자동 정리' }, prompt, schema);
    const clean = a => (Array.isArray(a) ? a : []).map(s => String(s || '').trim()).filter(Boolean);
    const out = {
      summary: String(card.summary || '').trim(),
      keyPoints: clean(card.keyPoints).slice(0, 3),
      recallQs: clean(card.recallQs).slice(0, 3),
      cardAt: Date.now(),
      cardModel: cfg.model,
    };
    if (!out.summary || !out.keyPoints.length) throw new Error('Gemini 응답이 비어 있어요. 다시 해 보세요.');
    if (tl && tl.includes(card.topic)) out.topic = card.topic;
    if (wantKind && K().IDS.includes(card.kind)) {
      out.kind = card.kind;
      out.kindWhy = String(card.kindWhy || '').trim().slice(0, 80);
      out.kindSure = card.kindSure !== false;
      const pm = card.followUp && card.followUp.mode === 'purpose';
      out.purposes = card.kind === 'once' || pm ? clean(card.purposes).map(s => s.slice(0, 40)).slice(0, 3) : [];
    }
    if (wantFollow) {
      const f = K().normFollow(card.followUp, rec);
      if (f) out.followUp = f;
    }
    if (wantTable && (opts.tableSure || out.kind === 'buy')) {
      const t = D.normTable(card.table);
      if (t) out.table = t;
    }
    if (wantBundle && out.kind !== 'junk') {
      // 묶을 게 없다고 하면 이름 없이 저장 (다시 묻지 않게)
      out.bundle = C.normBundle(card.bundle) || { name: '', by: 'gemini', at: Date.now() };
      const e = C.eraFromGemini(card.era);
      if (e) out.era = e;
    }
    if (wantFresh) {
      const f = F.fromGemini(out.kind === 'junk' ? 'none' : card.fresh, card.freshWhy);
      if (f) out.fresh = f;
    }
    return out;
  }

  // 예전 기록 여러 개의 주제 묶음·시대를 호출 한 번으로 (0.4.5, 30개씩 권장). recs는 시간순.
  // 돌려주는 값: { [id]: { bundle, era } }
  async function makeBundles(recs, opts, cfg) {
    cfg = cfg || await getConfig();
    opts = opts || {};
    const C = root.AILContext;
    const lines = recs.map((r, i) => {
      const d = new Date(r.createdAt || Date.now());
      const qs = (r.turns || []).map(t => t.q || '').filter(Boolean).slice(0, 3).join(' / ');
      const sum = r.summary || String(((r.turns || [])[0] || {}).a || '').replace(/\s+/g, ' ').slice(0, 160);
      return `${i + 1}. (${d.getMonth() + 1}/${d.getDate()}) 제목: ${r.title || ''} | 질문: ${qs.slice(0, 200)} | 내용: ${String(sum).slice(0, 200)}`;
    });
    const prompt = `아래는 내가 AI에 물어본 대화 목록이야 (시간순). 같은 덩어리를 여러 번 찾아본 기록끼리 묶으려고 해.
각 번호(n)마다:
- ${C.bundlePrompt(opts.names)}
이 목록 안에서 같은 덩어리인 기록끼리도 같은 이름을 써. 모든 번호에 대해 하나씩.

${lines.join('\n')}`;
    const item = { type: 'OBJECT', properties: { n: { type: 'INTEGER' }, bundle: { type: 'STRING' }, era: C.ERA_SCHEMA }, required: ['n', 'bundle'] };
    const data = await callJson({ ...cfg, what: '주제 묶음' }, prompt, { type: 'OBJECT', properties: { items: { type: 'ARRAY', items: item } }, required: ['items'] });
    const out = {};
    for (const it of (data && data.items) || []) {
      const r = recs[(it.n | 0) - 1];
      if (!r) continue;
      out[r.id] = { bundle: C.normBundle(it.bundle), era: C.eraFromGemini(it.era) };
    }
    return out;
  }

  // 이미 결정·선택으로 분류된 기록들의 비교표만 (0.4.3, 5개씩 권장). 돌려주는 값: { [id]: table }
  async function makeTables(recs, opts, cfg) {
    cfg = cfg || await getConfig();
    opts = opts || {};
    const D = root.AILDecide;
    const blocks = recs.map((r, i) => {
      const d = new Date(r.createdAt || Date.now());
      const body = (r.turns || []).slice(0, 4).map(t => `Q: ${String(t.q || '').slice(0, 200)}\nA: ${String(t.a || '').slice(0, 1600)}`).join('\n');
      return `### ${i + 1}. (${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}) ${r.title || ''}\n${body}`;
    });
    const prompt = `아래는 내가 AI에 물어본 결정·선택 대화들이야. 각 번호(n)마다 비교표를 만들어 줘.
- n: 번호
- ${D.tablePrompt(opts.subjects, true)}
후보가 하나뿐이라 비교할 게 없으면 rows를 빈 배열로.

${blocks.join('\n\n')}`;
    const item = { type: 'OBJECT', properties: { n: { type: 'INTEGER' }, table: D.TABLE_SCHEMA }, required: ['n', 'table'] };
    const data = await callJson({ ...cfg, what: '비교표' }, prompt, { type: 'OBJECT', properties: { items: { type: 'ARRAY', items: item } }, required: ['items'] });
    const out = {};
    for (const it of (data && data.items) || []) {
      const r = recs[(it.n | 0) - 1];
      const t = r && D.normTable(it.table);
      if (t) out[r.id] = t;
    }
    return out;
  }

  // 기존 기록 여러 개의 유형(+주제)을 호출 한 번으로 (0.4.0 일괄 분류). recs는 시간순으로 주면 목적 추측이 나아짐.
  // topicsFor(rec): 이 기록에 주제도 정할지 (내가 고른 주제면 false)
  // 돌려주는 값: { [id]: { kind, kindWhy, kindSure, purposes, topic? } }
  async function classifyKinds(recs, opts, cfg) {
    cfg = cfg || await getConfig();
    opts = opts || {};
    const topics = Array.isArray(opts.topics) && opts.topics.length ? opts.topics : null;
    const lines = recs.map((r, i) => {
      const d = new Date(r.createdAt || Date.now());
      const qs = (r.turns || []).map(t => t.q || '').filter(Boolean).slice(0, 3).join(' / ');
      const a = String(((r.turns || [])[0] || {}).a || '').replace(/\s+/g, ' ').slice(0, 220);
      return `${i + 1}. (${d.getMonth() + 1}/${d.getDate()} ${r.type === 'lens' ? '렌즈' : 'AI'}) 제목: ${r.title || ''} | 질문: ${qs.slice(0, 200)} | 답변 앞부분: ${a}`;
    });
    const prompt = `아래는 내가 AI에 물어본 대화 목록이야 (시간순, 괄호 안은 날짜). 각 대화를 분류해 줘.
${kindRules(opts.examples, opts.archiveRules, opts.interests)}
각 번호(n)마다:
- kind: 유형 id
- why: 이유 한 줄 (25자 안팎)
- sure: 확실하면 true, 애매하면 false
- purposes: kind가 once일 때만 내가 왜 찾아봤을지 추측한 목적 2~3개 (각 15자 안팎). 같은 날 앞뒤 대화를 참고해. 아니면 빈 배열.` +
      (topics ? `\n- topic: 주제. 반드시 다음 중 하나 그대로: ${topics.join(', ')}. 딱 맞는 게 없으면 '${topics[topics.length - 1]}'` : '') + `
모든 번호에 대해 하나씩.

${lines.join('\n')}`;
    const item = {
      type: 'OBJECT',
      properties: {
        n: { type: 'INTEGER' },
        kind: { type: 'STRING', enum: K().IDS },
        why: { type: 'STRING' },
        sure: { type: 'BOOLEAN' },
        purposes: { type: 'ARRAY', items: { type: 'STRING' } },
      },
      required: ['n', 'kind', 'why', 'sure'],
    };
    if (topics) { item.properties.topic = { type: 'STRING', enum: topics }; item.required.push('topic'); }
    const data = await callJson({ ...cfg, what: '유형 분류' }, prompt, { type: 'OBJECT', properties: { items: { type: 'ARRAY', items: item } }, required: ['items'] });
    const out = {};
    for (const it of (data && data.items) || []) {
      const r = recs[(it.n | 0) - 1];
      if (!r || !K().IDS.includes(it.kind)) continue;
      out[r.id] = {
        kind: it.kind,
        kindWhy: String(it.why || '').trim().slice(0, 80),
        kindSure: it.sure !== false,
        purposes: it.kind === 'once' ? (it.purposes || []).map(s => String(s).trim().slice(0, 40)).filter(Boolean).slice(0, 3) : [],
      };
      if (topics && topics.includes(it.topic)) out[r.id].topic = it.topic;
    }
    return out;
  }

  // 이미 분류된 기록들의 후속 질문만 호출 한 번으로 (0.4.1 A-2, 10개씩 권장)
  // recs: 시간순. opts.neighbors(rec) → 같은 날 앞뒤 제목. 돌려주는 값: { [id]: { followUp, purposes? } }
  async function followUps(recs, opts, cfg) {
    cfg = cfg || await getConfig();
    opts = opts || {};
    const lines = recs.map((r, i) => {
      const d = new Date(r.createdAt || Date.now());
      const kd = K().kindOf(r);
      const qs = (r.turns || []).map(t => t.q || '').filter(Boolean).slice(0, 3).join(' / ');
      const a = String(r.summary || ((r.turns || [])[0] || {}).a || '').replace(/\s+/g, ' ').slice(0, 500);
      const nb = opts.neighbors ? (opts.neighbors(r) || []).slice(0, 6).join(' / ') : '';
      return `${i + 1}. (${d.getMonth() + 1}/${d.getDate()}, 유형 ${K().label(kd.kind)}) 제목: ${r.title || ''} | 질문: ${qs.slice(0, 200)} | 답변: ${a}` +
        (nb ? ` | 같은 날 찾은 것: ${nb}` : '');
    });
    const prompt = `아래는 내가 AI에 물어본 대화 목록이야 (시간순). 각 번호(n)마다 후속 질문(followUp)을 정해 줘.
- n: 번호
- ${K().followPrompt()}
- purposes: followUp.mode가 purpose일 때만 목적 추측 2~3개 (각 15자 안팎). 아니면 [].
모든 번호에 대해 하나씩.

${lines.join('\n')}`;
    const item = {
      type: 'OBJECT',
      properties: { n: { type: 'INTEGER' }, followUp: K().FOLLOW_SCHEMA, purposes: { type: 'ARRAY', items: { type: 'STRING' } } },
      required: ['n', 'followUp'],
    };
    const data = await callJson({ ...cfg, what: '후속 질문' }, prompt, { type: 'OBJECT', properties: { items: { type: 'ARRAY', items: item } }, required: ['items'] });
    const out = {};
    for (const it of (data && data.items) || []) {
      const r = recs[(it.n | 0) - 1];
      if (!r) continue;
      const f = K().normFollow(it.followUp, r);
      if (!f) continue;
      out[r.id] = { followUp: f };
      if (f.mode === 'purpose') {
        const ps = (it.purposes || []).map(s => String(s).trim().slice(0, 40)).filter(Boolean).slice(0, 3);
        if (ps.length) out[r.id].purposes = ps;
      }
    }
    return out;
  }

  // 주제만 여러 개 한꺼번에 분류 (기록 수십 개를 호출 한 번으로 → 무료 한도 아끼기)
  // recs: 기록 배열 → 돌려주는 값: { [id]: 주제 이름 }
  async function classify(recs, topics, cfg) {
    cfg = cfg || await getConfig();
    const lines = recs.map((r, i) => {
      const t0 = (r.turns || [])[0] || {};
      const qs = (r.turns || []).map(t => t.q || '').filter(Boolean).slice(0, 3).join(' / ');
      const a = String(t0.a || '').replace(/\s+/g, ' ').slice(0, 160);
      return `${i + 1}. 제목: ${r.title || ''} | 질문: ${qs.slice(0, 200)} | 답변 앞부분: ${a}`;
    });
    const prompt = `아래는 내가 AI에 물어본 대화 목록이야. 각 대화의 주제를 골라 줘.
주제는 반드시 다음 중 하나 그대로: ${topics.join(', ')}. 딱 맞는 게 없으면 '${topics[topics.length - 1]}'.
결과는 번호(n)와 주제(topic)의 목록으로, 모든 번호에 대해 하나씩.

${lines.join('\n')}`;
    const schema = {
      type: 'OBJECT',
      properties: {
        items: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: { n: { type: 'INTEGER' }, topic: { type: 'STRING', enum: topics } },
            required: ['n', 'topic'],
          },
        },
      },
      required: ['items'],
    };
    const data = await callJson({ ...cfg, what: '주제 분류' }, prompt, schema);
    const out = {};
    for (const it of (data && data.items) || []) {
      const r = recs[(it.n | 0) - 1];
      if (r && topics.includes(it.topic)) out[r.id] = it.topic;
    }
    return out;
  }

  // ───────── 직접 써보는 퀴즈 채점 (0.3.10) ─────────
  // questions: 떠올리기 질문들, answer: 내가 쓴 답 → { verdict: 'correct'|'partial'|'wrong', missing, good }
  async function gradeAnswer(rec, questions, answer, cfg) {
    cfg = cfg || await getConfig();
    const ref = (rec.summary ? `요약: ${rec.summary}\n핵심: ${(rec.keyPoints || []).join(' / ')}\n\n` : '') + conversationText(rec).slice(0, 12000);
    const prompt = `나는 예전에 공부한 내용을 복습하는 중이야. 아래 "원래 내용"을 기준으로 내가 쓴 답을 채점해 줘.
- verdict: 핵심을 거의 다 맞혔으면 correct, 일부만 맞거나 중요한 게 빠졌으면 partial, 대부분 틀리거나 관계없으면 wrong
- good: 잘 기억한 점 한 줄 (없으면 빈 문자열)
- missing: 빠졌거나 틀린 핵심 내용 한두 줄 (정확한 사실로, 다 맞았으면 빈 문자열)
너그럽게 보되 틀린 사실은 꼭 짚어 줘. 표현이 달라도 뜻이 맞으면 맞은 거야. 쉬운 한국어로, 마크다운 기호 없이.

[질문]
${questions.map((q, i) => `${i + 1}. ${q}`).join('\n')}

[내가 쓴 답]
${String(answer).slice(0, 3000)}

[원래 내용]
${ref}`;
    const data = await callJson({ ...cfg, what: '퀴즈 채점' }, prompt, {
      type: 'OBJECT',
      properties: {
        verdict: { type: 'STRING', enum: ['correct', 'partial', 'wrong'] },
        good: { type: 'STRING' },
        missing: { type: 'STRING' },
      },
      required: ['verdict', 'good', 'missing'],
    });
    const verdict = ['correct', 'partial', 'wrong'].includes(data.verdict) ? data.verdict : 'partial';
    return { verdict, good: String(data.good || '').trim(), missing: String(data.missing || '').trim() };
  }

  // ───────── 주제별 정리 노트 (0.3.7) ─────────
  // recs: 노트에 넣을 기록들 (순서대로 [1], [2] … 번호), label: 주제나 태그 이름
  // 돌려주는 값: { title, body(마크다운) }
  const NOTE_BUDGET = 40000;
  async function makeNote(recs, label, cfg) {
    cfg = cfg || await getConfig();
    const per = Math.max(600, Math.min(2500, Math.floor(NOTE_BUDGET / Math.max(1, recs.length))));
    const blocks = recs.map((r, i) => {
      const d = new Date(r.createdAt || Date.now());
      const head = `[${i + 1}] ${r.title || ''} (${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()})`;
      const card = r.summary ? `요약: ${r.summary}\n핵심: ${(r.keyPoints || []).join(' / ')}\n` : '';
      const qa = (r.turns || []).map(t => `Q: ${t.q || ''}\nA: ${String(t.a || '').replace(/\]\(https?:[^)]*\)/g, ']')}`).join('\n');
      return (head + '\n' + card + qa).slice(0, per);
    });
    const prompt = `아래는 내가 "${label}"에 대해 AI에 물어본 대화 ${recs.length}개야. 이걸 모아서 나중에 다시 읽을 정리 노트 한 장을 한국어로 만들어 줘.
- title: 노트 제목 (20자 안팎)
- body: 마크다운 본문. 다음 순서로:
  ## 한눈에 보기 (3~4문장)
  ## 핵심 정리 (내용끼리 묶어서 ### 소제목 여러 개, 각 소제목 아래 짧은 글머리표)
  ## 헷갈리기 쉬운 점 (있을 때만)
  ## 더 알아보면 좋을 질문 (2~3개)
- 내용마다 근거가 된 대화 번호를 [1], [3]처럼 문장 끝에 붙여 줘. 번호는 아래 목록 번호만 써.
- 대화에 없는 내용은 지어내지 말고, 쉬운 말로 써. 표는 쓰지 마.

${blocks.join('\n\n---\n')}`;
    const data = await callJson({ ...cfg, what: '정리 노트' }, prompt, {
      type: 'OBJECT',
      properties: { title: { type: 'STRING' }, body: { type: 'STRING' } },
      required: ['title', 'body'],
    });
    const out = { title: String(data.title || label).trim().slice(0, 60), body: String(data.body || '').trim() };
    if (!out.body) throw new Error('Gemini 응답이 비어 있어요. 다시 해 보세요.');
    return out;
  }

  // ───────── 과제용 보고서 초안, 주간 리포트 요약 (0.3.13) ─────────
  function blocksOf(recs, budget) {
    const per = Math.max(500, Math.min(2500, Math.floor(budget / Math.max(1, recs.length))));
    return recs.map((r, i) => {
      const d = new Date(r.createdAt || Date.now());
      const head = `[${i + 1}] ${r.title || ''} (${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()})`;
      const card = r.summary ? `요약: ${r.summary}\n핵심: ${(r.keyPoints || []).join(' / ')}\n` : '';
      const qa = (r.turns || []).map(t => `Q: ${t.q || ''}\nA: ${String(t.a || '').replace(/\]\(https?:[^)]*\)/g, ']')}`).join('\n');
      return (head + '\n' + card + qa).slice(0, per);
    });
  }

  // 고른 기록들 → 과제 보고서 초안 { title, body }. topic: 사용자가 적은 보고서 주제(없으면 알아서)
  async function draftReport(recs, topic, cfg) {
    cfg = cfg || await getConfig();
    const prompt = `아래는 내가 과제를 준비하면서 AI에 물어본 대화 ${recs.length}개야. 이 내용을 바탕으로 대학 과제 보고서 초안을 한국어로 써 줘.
${topic ? `보고서 주제: ${topic}\n` : ''}- title: 보고서 제목
- body: 마크다운 본문. ## 서론 / ## 본론(### 소제목 여러 개) / ## 결론 순서. 문단 위주로, 글머리표는 꼭 필요할 때만.
- 사실마다 근거가 된 대화 번호를 [1], [3]처럼 문장 끝에 붙여 줘. 번호는 아래 목록 번호만 써.
- 대화에 없는 사실은 지어내지 말고, 부족한 부분은 "(추가 조사 필요)"라고 표시해 줘. 참고문헌 목록은 쓰지 마 (따로 붙일 거야).
- 내가 직접 고쳐 쓸 초안이니 너무 화려하지 않게, 학생이 쓴 것처럼 자연스럽게.

${blocksOf(recs, NOTE_BUDGET).join('\n\n---\n')}`;
    const data = await callJson({ ...cfg, what: '보고서 초안' }, prompt, {
      type: 'OBJECT',
      properties: { title: { type: 'STRING' }, body: { type: 'STRING' } },
      required: ['title', 'body'],
    });
    const out = { title: String(data.title || topic || '보고서 초안').trim().slice(0, 80), body: String(data.body || '').trim() };
    if (!out.body) throw new Error('Gemini 응답이 비어 있어요. 다시 해 보세요.');
    return out;
  }

  // AI 비서 (0.3.16): 내 기록을 근거로 질문에 답하기 → { answer(마크다운, [n] 번호), followups[] }
  // recs: 낱말·뜻으로 미리 골라 둔 관련 기록 몇 개, history: [{ role: 'me'|'ai', text }] 최근 대화
  // opts.hint (0.4.6): 같은 호출로 main(가장 직접 답하는 기록 번호)과 clues(스스로 떠올리게 하는 단서 2개)도 받음
  async function askRecords(question, recs, history, cfg, opts) {
    cfg = cfg || await getConfig();
    const hint = !!(opts && opts.hint) && recs.length > 0;
    const hist = (history || []).slice(-6).map(h => `${h.role === 'me' ? '나' : '비서'}: ${String(h.text || '').slice(0, 600)}`).join('\n');
    const prompt = `너는 내 개인 AI 비서야. 나는 구글 AI 모드·클로드·제미나이에 물어본 것을 "기록도서관"에 모아 두고 있어.
아래 [내 기록]을 근거로 내 질문에 한국어로 답해 줘.
- 말투: 친한 비서처럼 다정하고 짧게 ("~했어요", "~예요"). 처음에 핵심 답부터.
- 기록에서 가져온 문장 끝에는 근거 기록 번호를 [1], [2]처럼 붙여. 번호는 아래 목록 번호만.
- 기록에 없는 내용은 지어내지 마. 꼭 필요하면 "(기록 밖 일반 지식)"이라고 표시하고 짧게만.
- 관련 기록이 전혀 없으면 솔직히 "기록에서 못 찾았어요"라고 하고, 어떻게 물어보면 좋을지 알려 줘.
- 마크다운은 짧은 문단과 글머리표 정도만. 표·제목(#)은 쓰지 마. 전체 8줄 이내.
- followups: 내가 이어서 물어볼 만한 짧은 질문 2~3개 (각 20자 안팎).
- 가격·요금·영업시간·일정처럼 바뀌는 정보에는 "○월 기준" 같은 날짜 표시를 직접 붙이지 마 (따로 붙일 거야).
${hint ? `- main: 내 질문에 가장 직접 답하는 기록 번호 하나 (관련 기록이 없으면 0).
- clues: 내가 답을 보기 전에 스스로 떠올리게 돕는 단서 2개. 답을 그대로 말하지 마.
  첫째는 약하게(어느 쪽 이야기였는지, 비유, 관련된 장면), 둘째는 조금 더 강하게(핵심 낱말의 첫 글자, 빈칸 문장 등). 각 40자 이내, "~예요" 말투.
` : ''}${hist ? `\n[지금까지 대화]\n${hist}\n` : ''}
[내 질문] ${question}

[내 기록]
${recs.length ? blocksOf(recs, 14000).join('\n\n---\n') : '(관련 기록 없음)'}`;
    const data = await callJson({ ...cfg, what: 'AI 비서' }, prompt, {
      type: 'OBJECT',
      properties: {
        answer: { type: 'STRING' },
        followups: { type: 'ARRAY', items: { type: 'STRING' } },
        ...(hint ? { main: { type: 'INTEGER' }, clues: { type: 'ARRAY', items: { type: 'STRING' } } } : {}),
      },
      required: hint ? ['answer', 'main', 'clues'] : ['answer'],
    });
    const out = {
      answer: String(data.answer || '').trim() || '음… 답을 만들지 못했어요. 다시 물어봐 주세요.',
      followups: (data.followups || []).map(s => String(s).trim()).filter(Boolean).slice(0, 3),
    };
    if (hint) {
      const n = Number(data.main);
      out.main = Number.isInteger(n) && n >= 0 && n <= recs.length ? n : 0;
      out.clues = (data.clues || []).map(s => String(s).trim().slice(0, 80)).filter(Boolean).slice(0, 2);
    }
    return out;
  }

  // 지난주 기록들 → 주간 리포트의 "핵심 요약" 부분 (마크다운 몇 줄)
  // 0.4.20: opts.interests(관심사 저장 내용)를 주면 같은 호출로 관심사 짐작도 (out.interests)
  async function weeklySummary(recs, cfg, opts) {
    cfg = cfg || await getConfig();
    const I = root.AILInterests;
    const wantInt = !!(opts && opts.interests && I);
    const prompt = `아래는 내가 지난 한 주 동안 AI에 물어본 대화 ${recs.length}개야. 주간 돌아보기용으로 한국어로 정리해 줘.
- overview: 이번 주에 어떤 것들을 궁금해했는지 2~3문장 (나에게 말하듯 "~했어요" 말투)
- points: 이번 주에 알게 된 핵심 내용 3~5개. 각각 한 문장, 끝에 근거 대화 번호를 [2]처럼.
- next: 다음 주에 더 알아보면 좋을 것 1~2개` + (wantInt ? '\n- ' + I.guessPrompt(opts.interests) : '') + `
지어내지 말고 대화 내용만으로.

${blocksOf(recs, 30000).join('\n\n---\n')}`;
    const schema = {
      type: 'OBJECT',
      properties: {
        overview: { type: 'STRING' },
        points: { type: 'ARRAY', items: { type: 'STRING' } },
        next: { type: 'ARRAY', items: { type: 'STRING' } },
      },
      required: ['overview', 'points', 'next'],
    };
    if (wantInt) schema.properties.interests = I.SCHEMA;
    const data = await callJson({ ...cfg, what: '주간 리포트' }, prompt, schema);
    return {
      overview: String(data.overview || '').trim(),
      points: (data.points || []).map(s => String(s).trim()).filter(Boolean).slice(0, 6),
      next: (data.next || []).map(s => String(s).trim()).filter(Boolean).slice(0, 3),
      interests: wantInt ? I.fromGemini(data.interests, opts.interests) : [],
    };
  }

  // 0.4.20 내 관심사 짐작 (설정 "Gemini로 짐작하기" 버튼, 1번 호출). 제목·질문만 보냄 (답변은 안 보냄)
  async function guessInterests(recs, data, cfg) {
    cfg = cfg || await getConfig();
    const I = root.AILInterests;
    const d = r => { const t = new Date(r.createdAt || 0); return `${t.getMonth() + 1}/${t.getDate()}`; };
    const lines = [];
    let size = 0;
    for (const r of recs) {
      const qs = (r.turns || []).slice(1, 4).map(t => String((t && t.q) || '').slice(0, 40)).filter(Boolean);
      const line = `- ${d(r)} ${String(r.title || '').slice(0, 60)}${qs.length ? ' → ' + qs.join(' / ') : ''}${r.bundle && r.bundle.name ? ` [묶음: ${r.bundle.name}]` : ''}`;
      size += line.length;
      if (size > 14000) break;
      lines.push(line);
    }
    const prompt = `아래는 내가 AI에 물어본 질문 목록이야 (최근 것부터, 날짜·첫 질문 → 이어서 한 질문).
${I.guessPrompt(data)}
지어내지 말고 목록만 보고.

${lines.join('\n')}`;
    const out = await callJson({ ...cfg, what: '관심사 짐작' }, prompt, {
      type: 'OBJECT', properties: { interests: I.SCHEMA }, required: ['interests'],
    });
    return I.fromGemini(out.interests, data);
  }

  // ───────── 임베딩 (비슷한 기록, 말로 찾기용, 0.3.6) ─────────
  // 글 여러 개를 한 번에 숫자 벡터(768개)로 바꿈. taskType: 기록은 RETRIEVAL_DOCUMENT, 검색어는 RETRIEVAL_QUERY
  const EMBED_MODEL = 'gemini-embedding-001';
  async function embed(texts, cfg, taskType) {
    cfg = cfg || await getConfig();
    if (!cfg.apiKey) throw new Error('설정에서 Gemini API 키를 먼저 넣어 주세요.');
    const dim = (root.AILSimilar && root.AILSimilar.EMB_DIM) || 768;
    const res = await fetchTimed(ENDPOINT + EMBED_MODEL + ':batchEmbedContents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cfg.apiKey },
        body: JSON.stringify({
          requests: texts.map(text => ({
            model: 'models/' + EMBED_MODEL,
            content: { parts: [{ text: String(text || ' ') }] },
            taskType: taskType || 'RETRIEVAL_DOCUMENT',
            outputDimensionality: dim,
          })),
        }),
      }, cfg.signal, cfg.timeout);
    const data = await res.json().catch(() => null);
    noteUse(cfg.what || '뜻 검색(임베딩)', EMBED_MODEL, res.status, quotaText(data));
    if (!res.ok) throw friendlyError(res.status, quotaText(data) || res.statusText);
    const list = (data && data.embeddings) || [];
    if (list.length !== texts.length) throw new Error('Gemini 응답 개수가 맞지 않아요. 다시 해 보세요.');
    return list.map(e => Float32Array.from((e && e.values) || []));
  }

  // 0.4.8: 진짜로 짧은 답을 하나 받아 봄 (예전엔 모델 이름만 조회해서, 서버가 바빠도 "연결됐어요"라고 나왔음).
  // 모델마다 결과 → [{ model, ok, ms, why }]. 키가 틀리면 바로 오류.
  // 0.4.9: 한도를 아끼려고 되는 모델을 하나 찾으면 거기서 멈춤 (나머지는 확인 안 함)
  async function check(cfg) {
    if (!cfg.apiKey) throw new Error('API 키를 넣어 주세요.');
    const out = [];
    const body = JSON.stringify({ contents: [{ role: 'user', parts: [{ text: '"네"라고만 답해.' }] }] });
    for (const model of [...new Set([cfg.model || DEFAULT_MODEL, ...FALLBACKS])]) {
      const t0 = Date.now();
      try {
        const res = await fetchTimed(ENDPOINT + encodeURIComponent(model) + ':generateContent', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cfg.apiKey }, body,
        }, cfg.signal, 30000);
        const data = await res.json().catch(() => null);
        noteUse('연결 확인', model, res.status, quotaText(data));
        if (res.ok) { out.push({ model, ok: true, ms: Date.now() - t0 }); break; }
        const e = friendlyError(res.status, quotaText(data) || res.statusText);
        if (res.status === 400 || res.status === 403) throw e; // 키 문제는 모델과 상관없음
        out.push({ model, ok: false, ms: Date.now() - t0, why: res.status >= 500 ? `서버가 바빠요 (${res.status})` : res.status === 429 ? quotaWhy(quotaText(data)) : res.status === 404 ? '이 키로는 못 쓰는 모델 (404)' : `오류 ${res.status}` });
      } catch (e) {
        if (e && (e.status === 400 || e.status === 403 || e.aborted)) throw e;
        out.push({ model, ok: false, ms: Date.now() - t0, why: e && e.timeout ? '30초 넘게 답 없음' : String(e && e.message || e) });
      }
    }
    return out;
  }

  root.AILGemini = { DEFAULT_MODEL, EMBED_MODEL, quotaDay, nextReset, limitFor, usedToday, getConfig, setConfig, makeCard, makeTables, makeBundles, classify, classifyKinds, followUps, makeNote, gradeAnswer, draftReport, weeklySummary, guessInterests, askRecords, embed, check, FALLBACKS, USE_KEY, quotaWhy, lastModel: () => lastModel };
})(typeof globalThis !== 'undefined' ? globalThis : self);
