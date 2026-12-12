(function () {
  'use strict';
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const view = $('#view');
  const params = new URLSearchParams(location.search);
  const API = (params.get('api') || (window.REPORT_CONFIG || {}).API_BASE || '').replace(/\/+$/, '');
  const KEY_STORE = 'report.key';
  const APPS = window.REPORT_APPS || [];
  const STATS_APPS = APPS.filter(a => a.stats);

  // ---------- 공통 ----------
  const fmt = n => Number(n || 0).toLocaleString('ko-KR');
  const pct = (a, b) => b ? `${Math.round(a / b * 1000) / 10}%` : '–';
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const getKey = () => { try { return localStorage.getItem(KEY_STORE) || ''; } catch (e) { return ''; } };
  const setKey = v => { try { v ? localStorage.setItem(KEY_STORE, v) : localStorage.removeItem(KEY_STORE); } catch (e) {} };
  const WD = ['일', '월', '화', '수', '목', '금', '토'];
  const dayLabel = d => { const t = new Date(`${d}T00:00:00Z`); return `${t.getUTCMonth() + 1}.${t.getUTCDate()} (${WD[t.getUTCDay()]})`; };
  const shortDay = d => `${Number(d.slice(5, 7))}.${Number(d.slice(8))}`;
  const kstToday = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const MOOD = { up: '상승', flat: '보합', down: '하락' };
  const moodBadge = m => MOOD[m] ? `<span class="mood ${m}">${MOOD[m]}</span>` : '';

  class AuthError extends Error {}
  async function api(path, opts = {}) {
    const headers = { Authorization: `Bearer ${getKey()}` };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    let r;
    try {
      r = await fetch(API + path, { method: opts.method || 'GET', headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
    } catch (e) { throw new Error('서버에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.'); }
    if (r.status === 204) return null;
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) { setKey(''); throw new AuthError(j.error || '비밀번호가 맞지 않아요'); }
    if (!r.ok) throw new Error(j.error || `불러오지 못했어요 (${r.status})`);
    return j;
  }

  let toastTimer;
  function toast(msg) {
    let t = $('.toast'); if (!t) { t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); document.body.append(t); }
    t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 2200);
  }
  const loading = () => { view.innerHTML = '<div class="loading">불러오는 중…</div>'; };
  const errorBox = (msg, retry = true) => `<div class="card"><p class="err">${esc(msg)}</p>${retry ? '<button class="btn sm" type="button" onclick="location.reload()">다시 시도</button>' : ''}</div>`;

  // ---------- 앱 기록 ----------
  const statsCache = new Map(); // `${id}:${days}` → { at, data }
  async function loadStats(id, days, force) {
    const k = `${id}:${days}`, c = statsCache.get(k);
    if (!force && c && Date.now() - c.at < 60e3) return c.data;
    const data = await api(`/api/apps/${encodeURIComponent(id)}/stats?days=${days}`);
    statsCache.set(k, { at: Date.now(), data });
    return data;
  }
  function dayList(data) { // 오래된 날 → 최근 날
    const out = [];
    for (let d = new Date(`${data.from}T00:00:00Z`), end = new Date(`${data.to}T00:00:00Z`); d <= end; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
    return out;
  }
  const sumOf = (R, ev, k) => { let n = 0; for (const c of R) if (c.ev === ev && (k == null || c.k === k)) n += c.n; return n; };
  function barsHtml(items, total) {
    if (!items.some(i => i.n)) return '<div class="empty">아직 기록이 없어요</div>';
    const max = Math.max(1, ...items.map(i => i.n));
    return `<div class="bars">${items.map(i => `<div class="br ${i.cls || ''}"><span class="lab">${esc(i.label)}</span><span class="track"><span class="fill" style="width:${(i.n / max * 100).toFixed(1)}%"></span></span><span class="num">${fmt(i.n)}${total ? `<em>${pct(i.n, total)}</em>` : ''}</span></div>`).join('')}</div>`;
  }
  const H = { sum: sumOf, bars: barsHtml, fmt, pct };

  function sparkSvg(values) {
    const n = values.length, max = Math.max(1, ...values), w = 86, h = 30, gap = 2, bw = (w - gap * (n - 1)) / n;
    return `<svg class="spark" viewBox="0 0 ${w} ${h}" aria-hidden="true">${values.map((v, i) => { const bh = Math.max(v ? 2 : 1, v / max * h); return `<rect class="${i === n - 1 ? 'last' : ''}" x="${(i * (bw + gap)).toFixed(1)}" y="${(h - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="1.5"/>`; }).join('')}</svg>`;
  }

  /** 날짜별 세로 막대 (한 가지 값). 눌러도·올려도 숫자가 나온다. */
  function columnChart(el, days, values, unit) {
    const draw = () => {
      const W = Math.max(260, el.clientWidth), Hh = 170, padL = 34, padB = 22, padT = 8;
      const n = days.length, max = Math.max(1, ...values);
      const step = niceStep(max), top = Math.ceil(max / step) * step;
      const cw = (W - padL) / n, bw = Math.max(3, Math.min(28, cw * 0.62));
      const y = v => padT + (Hh - padT - padB) * (1 - v / top);
      const every = Math.ceil(n / Math.max(2, Math.floor((W - padL) / 46)));
      let s = '';
      for (let v = 0; v <= top; v += step) s += `<line class="grid-l" x1="${padL}" x2="${W}" y1="${y(v)}" y2="${y(v)}"/><text class="axis" x="${padL - 6}" y="${y(v) + 4}" text-anchor="end">${fmt(v)}</text>`;
      days.forEach((d, i) => {
        const cx = padL + cw * i + cw / 2, v = values[i], bh = Math.max(v ? 2 : 0, y(0) - y(v));
        s += `<g data-i="${i}"><rect class="hit" x="${padL + cw * i}" y="${padT}" width="${cw}" height="${Hh - padT - padB}"/>`;
        if (bh) s += `<path class="col" d="${roundTop(cx - bw / 2, y(0) - bh, bw, bh, Math.min(4, bw / 2, bh))}"/>`;
        s += '</g>';
        if ((n - 1 - i) % every === 0) s += `<text class="axis" x="${cx}" y="${Hh - 6}" text-anchor="middle">${shortDay(d)}</text>`;
      });
      el.innerHTML = `<svg viewBox="0 0 ${W} ${Hh}" width="${W}" height="${Hh}" role="img" aria-label="날짜별 ${esc(unit)}">${s}</svg>`;
      const tip = $('#tip');
      const show = (g, x, yy) => {
        $$('g.on', el).forEach(x => x.classList.remove('on')); g.classList.add('on');
        const i = Number(g.dataset.i); tip.innerHTML = `${dayLabel(days[i])}<br>${esc(unit)} <b>${fmt(values[i])}</b>`;
        tip.hidden = false; tip.style.left = `${Math.min(window.innerWidth - 70, Math.max(70, x))}px`; tip.style.top = `${yy}px`;
      };
      $$('g[data-i]', el).forEach(g => {
        g.addEventListener('pointerenter', e => { const r = g.getBoundingClientRect(); show(g, r.left + r.width / 2, Math.max(r.top + 8, e.clientY - 4)); });
        g.addEventListener('pointerdown', e => { const r = g.getBoundingClientRect(); show(g, r.left + r.width / 2, r.top + 30); });
      });
    };
    const hide = () => { $('#tip').hidden = true; $$('g.on', el).forEach(x => x.classList.remove('on')); };
    el.addEventListener('pointerleave', hide);
    window.addEventListener('scroll', hide, { passive: true });
    cleanups.push(() => window.removeEventListener('scroll', hide));
    draw();
    const ro = new ResizeObserver(() => draw()); ro.observe(el);
    cleanups.push(() => ro.disconnect());
  }
  function niceStep(max) { const raw = max / 4, p = 10 ** Math.floor(Math.log10(raw || 1)), m = raw / p; return Math.max(1, (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p); }
  function roundTop(x, y, w, h, r) { return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`; }

  function appCard(a, data) {
    let stat = '<span class="stat">불러오는 중…</span>', spark = '';
    if (data && data.error) stat = `<span class="stat">${esc(data.error)}</span>`;
    else if (data) {
      const days = dayList(data).slice(-7), today = days[days.length - 1];
      const dev = days.map(d => data.devices.filter(x => x.day === d).reduce((s, x) => s + x.n, 0));
      const opens = data.counts.filter(c => c.ev === 'open' && c.day === today).reduce((s, c) => s + c.n, 0);
      stat = `<span class="stat">오늘 기기 <b>${fmt(dev[dev.length - 1])}</b> · 실행 <b>${fmt(opens)}</b> · 7일 기기 <b>${fmt(dev.reduce((s, v) => s + v, 0))}</b></span>`;
      spark = sparkSvg(dev);
      if (data.backup) stat += '<span class="stat">백업 기록</span>';
    }
    return `<a class="card app-card" href="#/apps/${a.id}" data-app="${a.id}"><span class="app-icon" aria-hidden="true">${a.icon || '📱'}</span><span class="meta"><span class="name">${esc(a.name)}</span>${stat}</span>${spark}<span class="chev" aria-hidden="true">›</span></a>`;
  }
  async function fillAppCards(root) {
    await Promise.all(STATS_APPS.map(async a => {
      let data; try { data = await loadStats(a.id, 7); } catch (e) { if (e instanceof AuthError) throw e; data = { error: e.message }; }
      const el = $(`[data-app="${a.id}"]`, root); if (el) el.outerHTML = appCard(a, data);
    }));
  }
  const soonChips = () => {
    const soon = APPS.filter(a => !a.stats);
    return soon.length ? `<div class="card"><h2>분석 준비 중 <small>기록 기능을 넣으면 여기서 볼 수 있어요</small></h2><div class="soon">${soon.map(a => `<span class="chip static">${a.icon || ''} ${esc(a.name)}</span>`).join('')}</div></div>` : '';
  };

  // ---------- 화면: 홈 ----------
  async function pageHome() {
    const today = kstToday();
    view.innerHTML = `
      <div class="page-head"><div><h1>오늘의 리포트</h1><div class="sub">${dayLabel(today)} · 한국 시간</div></div></div>
      <div class="sec-title"><h2>앱</h2><a href="#/apps">모두 보기</a></div>
      <div class="app-list" id="homeApps">${STATS_APPS.map(a => appCard(a)).join('') || '<div class="card empty">분석이 들어간 앱이 아직 없어요</div>'}</div>
      <div class="sec-title"><h2>최근 리포트</h2><a href="#/reports">모두 보기</a></div>
      <div class="rep-list" id="homeStocks"><div class="loading">불러오는 중…</div></div>
      <a class="card app-card" href="#/backups"><span class="app-icon" aria-hidden="true">🗄️</span><span class="meta"><span class="name">백업</span><span class="stat">매일 새벽 4시 · 앱 기록과 리포트</span></span><span class="chev" aria-hidden="true">›</span></a>`;
    const appsP = fillAppCards(view);
    try {
      const items = (await recentAll(3)).slice(0, 4);
      $('#homeStocks').innerHTML = items.length ? items.map(x => repCard(x, true)).join('') : '<div class="card"><p class="empty">아직 리포트가 없어요.</p><a class="btn primary sm" href="#/report-new">첫 리포트 쓰기</a></div>';
    } catch (e) { if (e instanceof AuthError) throw e; $('#homeStocks').innerHTML = stockError(e.message); }
    await appsP;
  }

  // ---------- 화면: 앱 목록 ----------
  async function pageApps() {
    view.innerHTML = `<div class="page-head"><div><h1>앱 분석</h1><div class="sub">익명 사용 기록 · 날짜별 횟수</div></div></div>
      <div class="app-list">${STATS_APPS.map(a => appCard(a)).join('')}</div>${soonChips()}`;
    await fillAppCards(view);
  }

  // ---------- 화면: 앱 하나 ----------
  const appState = {}; // 앱별로 고른 필터 기억
  async function pageApp(id) {
    const a = APPS.find(x => x.id === id);
    if (!a) { view.innerHTML = errorBox('없는 앱이에요', false); return; }
    if (!a.stats) { view.innerHTML = `<a class="back" href="#/apps">‹ 앱 분석</a>${errorBox(`${a.name}에는 아직 분석 기록이 없어요.`, false)}`; return; }
    const st = appState[id] || (appState[id] = { days: '14', plat: '', ver: '' });
    const L = Object.assign({ start: '시작', end: '끝냄', perOpen: '실행당 끝냄' }, a.labels);
    view.innerHTML = `
      <div><a class="back" href="#/apps">‹ 앱 분석</a>
      <div class="page-head"><div><h1>${a.icon || ''} ${esc(a.name)}</h1><div class="sub" id="range">불러오는 중…</div></div>
      <button class="btn sm" type="button" id="reload">새로고침</button></div></div>
      <div class="filters" id="filters">
        <select class="select" id="f-days" aria-label="기간">${[['7', '최근 7일'], ['14', '최근 14일'], ['30', '최근 30일'], ['90', '최근 90일']].map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
        <select class="select" id="f-plat" aria-label="플랫폼"><option value="">전체 플랫폼</option><option value="ios">iOS</option><option value="android">안드로이드</option><option value="web">웹</option></select>
        <select class="select" id="f-ver" aria-label="버전"><option value="">모든 버전</option></select>
        ${(a.filters || []).map(f => `<select class="select" id="f-x-${f.id}" aria-label="${esc(f.all)}"><option value="">${esc(f.all)}</option>${f.options.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('')}</select>`).join('')}
      </div>
      <div id="out"><div class="loading">불러오는 중…</div></div>`;
    $('#f-days').value = st.days; $('#f-plat').value = st.plat;
    for (const f of a.filters || []) $(`#f-x-${f.id}`).value = st[f.id] || '';
    let data;
    const load = async force => {
      $('#out').innerHTML = '<div class="loading">불러오는 중…</div>';
      try { data = await loadStats(id, st.days, force); } catch (e) { if (e instanceof AuthError) return route(); $('#range').textContent = '기록을 불러오지 못했어요'; $('#out').innerHTML = errorBox(e.message); return; }
      const vers = [...new Set([...data.counts.map(c => c.ver), ...data.devices.map(c => c.ver)])].sort((x, y) => y.localeCompare(x, undefined, { numeric: true }));
      $('#f-ver').innerHTML = '<option value="">모든 버전</option>' + vers.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
      $('#f-ver').value = vers.includes(st.ver) ? st.ver : '';
      render();
    };
    const render = () => {
      if (!view.contains($('#out'))) return;
      st.plat = $('#f-plat').value; st.ver = $('#f-ver').value;
      for (const f of a.filters || []) st[f.id] = $(`#f-x-${f.id}`).value;
      const okDim = c => (!st.plat || c.plat === st.plat) && (!st.ver || c.ver === st.ver);
      const R = data.counts.filter(c => okDim(c) && (a.filters || []).every(f => !st[f.id] || f.match(c, st[f.id])));
      const devs = data.devices.filter(okDim);
      const days = dayList(data);
      $('#range').textContent = `${dayLabel(data.from)} ~ ${dayLabel(data.to)} · 한국 시간${data.backup ? ' · 백업' : ''}`;
      const devBy = d => devs.filter(x => x.day === d).reduce((s, x) => s + x.n, 0);
      const devVals = days.map(devBy);
      const devSum = devVals.reduce((s, v) => s + v, 0);
      const opens = sumOf(R, 'open'), starts = sumOf(R, 'game_start'), ends = sumOf(R, 'game_end');
      const tiles = [[fmt(devVals[devVals.length - 1]), '오늘 기기'], [fmt(Math.round(devSum / days.length)), '하루 평균 기기'], [fmt(opens), '실행'], [fmt(starts), L.start], [fmt(ends), L.end], [opens ? (ends / opens).toFixed(2) : '–', L.perOpen], ...(a.tiles ? a.tiles(R, H) : [])];
      const by = (ev, d, k) => R.reduce((s, c) => s + (c.ev === ev && c.day === d && (k == null || c.k === k) ? c.n : 0), 0);
      const extra = a.daily || [];
      const evs = {}; for (const c of R) { const k = c.k ? `${c.ev} · ${c.k}` : c.ev; evs[k] = (evs[k] || 0) + c.n; }
      $('#out').innerHTML = `
        ${data.backup ? `<div class="card notice"><b>백업 기록을 보여 주고 있어요.</b> <span class="note">${esc(data.reason || '앱 서버에 연결하지 못했어요')} · 마지막 백업 ${timeText(data.savedAt)}</span></div>` : ''}
        <div class="tiles">${tiles.map(([v, l]) => `<div class="tile"><div class="v">${v}</div><div class="l">${esc(l)}</div></div>`).join('')}</div>
        <div class="card" style="margin-top:12px"><h2>날짜별 기기 수 <small>그날 한 번 이상 켠 기기</small></h2><div class="chart" id="devChart"></div></div>
        ${a.sections && a.sections.length ? `<div class="grid" style="margin-top:12px">${a.sections.map(s => `<section class="card"><h2>${esc(s.title)}${s.sub ? ` <small>${esc(s.sub)}</small>` : ''}</h2>${s.note ? `<p class="note">${esc(s.note)}</p>` : ''}${s.render(R, H)}</section>`).join('')}</div>` : ''}
        <section class="card" style="margin-top:12px"><h2>날짜별</h2><div class="tw"><table>
          <tr><th>날짜</th><th>기기</th><th>실행</th><th>${esc(L.start)}</th><th>${esc(L.end)}</th><th>실행당</th>${extra.map(([l]) => `<th>${esc(l)}</th>`).join('')}</tr>
          ${days.slice().reverse().map(d => { const o = by('open', d), e = by('game_end', d); return `<tr><td>${dayLabel(d)}</td><td>${fmt(devBy(d))}</td><td>${fmt(o)}</td><td>${fmt(by('game_start', d))}</td><td>${fmt(e)}</td><td>${o ? (e / o).toFixed(2) : '–'}</td>${extra.map(([, f]) => `<td>${fmt(f(by, d))}</td>`).join('')}</tr>`; }).join('')}
        </table></div></section>
        <details class="card" style="margin-top:12px"><summary>모든 이벤트 <small class="note">이름 · 값별 합계</small></summary><div class="tw"><table><tr><th>이벤트</th><th>횟수</th></tr>${Object.entries(evs).sort((x, y) => y[1] - x[1]).map(([k, n]) => `<tr><td>${esc(k)}</td><td>${fmt(n)}</td></tr>`).join('') || '<tr><td colspan="2">기록이 없어요</td></tr>'}</table></div></details>`;
      columnChart($('#devChart'), days, devVals, '기기');
    };
    $('#f-days').addEventListener('change', () => { st.days = $('#f-days').value; load(); });
    $('#reload').addEventListener('click', () => load(true));
    $$('#filters select:not(#f-days)').forEach(s => s.addEventListener('change', () => data && render()));
    await load();
  }

  // ---------- 화면: 리포트 (카테고리별) ----------
  // 원본은 홈페이지 서버(api.ohsangplay.com/site)의 reports. kind = 카테고리(예: stock=주식), key = 보통 날짜.
  // 내용(data)은 자유로운 JSON이라 자주 쓰는 칸(title·summary·본문·태그·흐름)만 골라 보여 주고 나머지는 표·목록으로 보여 준다.
  const isDayKey = k => /^\d{4}-\d{2}-\d{2}$/.test(k);
  const keyLabel = k => isDayKey(k) ? dayLabel(k) : k;
  const BODY_KEYS = ['body', 'markdown', 'content', 'analysis', 'report', 'text', 'note', 'notes'];
  const KNOWN = new Set(['title', 'summary', 'mood', 'tickers', 'tags', ...BODY_KEYS]);
  const KIND_RE = /^[A-Za-z0-9_.-]{1,64}$/;
  let kindsCache = null; // [{kind,label,count,updated_at}]
  async function loadKinds(force) {
    if (!force && kindsCache) return kindsCache;
    const j = await api('/api/reports'); kindsCache = j.kinds; return kindsCache;
  }
  const kindLabel = k => ((kindsCache || []).find(x => x.kind === k) || {}).label || (k === 'stock' ? '주식' : k);
  const rHref = (kind, key, edit) => `#/reports/${encodeURIComponent(kind)}${key ? `/${encodeURIComponent(key)}` : ''}${edit ? '/edit' : ''}`;

  function norm(row, kind) {
    const d = row.data && typeof row.data === 'object' && !Array.isArray(row.data) ? row.data : { value: row.data };
    const bodyKey = BODY_KEYS.find(k => typeof d[k] === 'string' && d[k].trim()) || null;
    const asList = v => Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split(/[,\s]+/).filter(Boolean) : null;
    const tagKey = d.tickers != null ? 'tickers' : d.tags != null ? 'tags' : ((kind || row.kind) === 'stock' ? 'tickers' : 'tags');
    let tags = asList(d.tickers) || asList(d.tags) || [];
    let derived = false;
    if (!tags.length) for (const arrKey of ['items', 'stocks', 'holdings', 'positions', 'watchlist']) {
      if (Array.isArray(d[arrKey])) { tags = d[arrKey].map(x => x && typeof x === 'object' ? (x.ticker || x.symbol || x.name || x.code) : null).filter(Boolean).map(String); if (tags.length) { derived = true; break; } }
    }
    const extra = {}; for (const [k, v] of Object.entries(d)) if (!KNOWN.has(k)) extra[k] = v;
    return {
      kind: kind || row.kind, key: row.key, data: d, created: row.created_at, updated: row.updated_at,
      title: typeof d.title === 'string' && d.title.trim() ? d.title : `${keyLabel(row.key)} 리포트`,
      summary: typeof d.summary === 'string' ? d.summary : '',
      mood: MOOD[d.mood] ? d.mood : '', tags: [...new Set(tags)].slice(0, 12), tagKey, tagsDerived: derived,
      bodyKey, body: bodyKey ? d[bodyKey] : '', extra,
    };
  }
  const prettyKey = k => String(k).replace(/[_-]+/g, ' ');
  const fmtVal = v => v == null ? '–' : typeof v === 'number' ? v.toLocaleString('ko-KR', { maximumFractionDigits: 4 }) : typeof v === 'boolean' ? (v ? '예' : '아니요') : typeof v === 'object' ? JSON.stringify(v) : String(v);
  function renderValue(v, depth = 0) {
    if (v == null || typeof v !== 'object') {
      const t = fmtVal(v);
      return typeof v === 'string' && (v.includes('\n') || v.length > 120) ? `<div class="md">${renderMd(v)}</div>` : esc(t);
    }
    if (Array.isArray(v)) {
      if (!v.length) return '<span class="note">비어 있어요</span>';
      if (v.every(x => x && typeof x === 'object' && !Array.isArray(x))) {
        const cols = [...new Set(v.flatMap(x => Object.keys(x)))].slice(0, 10);
        return `<div class="tw"><table class="vt"><tr>${cols.map(c => `<th>${esc(prettyKey(c))}</th>`).join('')}</tr>${v.map(x => `<tr>${cols.map(c => `<td>${esc(fmtVal(x[c]))}</td>`).join('')}</tr>`).join('')}</table></div>`;
      }
      return `<ul class="vl">${v.map(x => `<li>${renderValue(x, depth + 1)}</li>`).join('')}</ul>`;
    }
    if (depth > 2) return esc(JSON.stringify(v));
    return `<dl class="kv">${Object.entries(v).map(([k, x]) => `<dt>${esc(prettyKey(k))}</dt><dd>${renderValue(x, depth + 1)}</dd>`).join('')}</dl>`;
  }
  /** 남은 칸: 짧은 값은 한 카드에 모으고, 표·목록은 칸마다 따로 */
  function extraSections(extra) {
    const simple = {}, big = [];
    for (const [k, v] of Object.entries(extra)) { if (v && typeof v === 'object') big.push([k, v]); else simple[k] = v; }
    return (Object.keys(simple).length ? `<section class="card"><h2>세부 내용</h2>${renderValue(simple)}</section>` : '')
      + big.map(([k, v]) => `<section class="card"><h2>${esc(prettyKey(k))}</h2>${renderValue(v, 1)}</section>`).join('');
  }
  const linkHint = msg => /연결/.test(msg) ? `<a class="btn primary sm" href="#/backups">백업 화면에서 연결하기</a>` : '';
  const stockError = msg => `<div class="card"><p class="err">${esc(msg)}</p>${linkHint(msg)}</div>`;

  function repCard(row, showKind) {
    const r = norm(row);
    return `<a class="card rep" href="${rHref(r.kind, r.key)}">
      <div class="top-l">${showKind ? `<span class="kind">${esc(kindLabel(r.kind))}</span>` : ''}<span>${esc(keyLabel(r.key))}</span>${moodBadge(r.mood)}</div>
      <h3>${esc(r.title)}</h3>${r.summary ? `<p>${esc(r.summary)}</p>` : ''}
      ${r.tags.length ? `<div class="tags">${r.tags.map(t => `<span class="tag">${esc(t)}</span>`).join('')}</div>` : ''}</a>`;
  }
  /** 모든 카테고리에서 최근 것 (카테고리마다 첫 쪽만 받아 합친다) */
  async function recentAll(perKind) {
    const kinds = (await loadKinds()).filter(k => k.count > 0);
    const lists = await Promise.all(kinds.map(k => api(`/api/reports/${encodeURIComponent(k.kind)}?limit=${perKind}`).then(j => j.items.map(x => ({ ...x, kind: k.kind })), () => [])));
    return lists.flat().sort((x, y) => (y.key > x.key ? 1 : y.key < x.key ? -1 : 0) || String(y.updated_at).localeCompare(String(x.updated_at)));
  }

  const listState = { q: '', tag: '' };
  async function pageReports(kind) {
    view.innerHTML = `
      <div class="page-head"><div><h1>리포트</h1><div class="sub" id="cnt">&nbsp;</div></div>
        <div style="display:flex;gap:8px">${kind ? '<button class="btn sm" type="button" id="renameKind">이름 바꾸기</button>' : ''}<div class="head-actions"><a class="btn primary" href="#/report-new${kind ? `/${encodeURIComponent(kind)}` : ''}">＋ 새 리포트</a></div></div></div>
      <div class="chips cats" id="cats"></div>
      <form class="search" id="sForm" role="search"><input class="input" id="q" type="search" placeholder="불러온 리포트에서 찾기" value="${esc(listState.q)}" enterkeyhint="search" aria-label="검색"></form>
      <div class="chips" id="tagChips"></div>
      <div class="rep-list" id="list"><div class="loading">불러오는 중…</div></div>
      <div class="more"><button class="btn" type="button" id="more" hidden>더 보기</button></div>
      <a class="fab" href="#/report-new${kind ? `/${encodeURIComponent(kind)}` : ''}" aria-label="새 리포트">＋</a>`;
    let kinds; try { kinds = await loadKinds(true); } catch (e) { if (e instanceof AuthError) return route(); $('#list').innerHTML = stockError(e.message); $('#cnt').textContent = ''; return; }
    if (!view.contains($('#list'))) return;
    const total = kinds.reduce((s, k) => s + k.count, 0);
    $('#cats').innerHTML = [`<a class="chip ${!kind ? 'on' : ''}" href="#/reports">전체 <b>${fmt(total)}</b></a>`, ...kinds.map(k => `<a class="chip ${kind === k.kind ? 'on' : ''}" href="${rHref(k.kind)}">${esc(k.label)} <b>${fmt(k.count)}</b></a>`)].join('');
    let rows = [], next = null;
    const render = () => {
      const q = listState.q.toLowerCase();
      const all = rows.map(x => norm(x));
      const tags = [...new Set(all.flatMap(r => r.tags))].sort();
      $('#tagChips').innerHTML = tags.length ? ['', ...tags].map(t => `<button type="button" class="chip sm ${listState.tag === t ? 'on' : ''}" data-t="${esc(t)}">${t ? esc(t) : '모든 태그'}</button>`).join('') : '';
      const shown = rows.filter((row, i) => { const r = all[i];
        return (!listState.tag || r.tags.includes(listState.tag)) && (!q || `${r.title} ${r.summary} ${r.body} ${r.tags.join(' ')} ${r.key} ${kindLabel(r.kind)}`.toLowerCase().includes(q)); });
      $('#cnt').textContent = `${kind ? `${kindLabel(kind)} · ` : ''}${fmt(shown.length)}개${next ? ' (더 있어요)' : ''}`;
      $('#list').innerHTML = shown.length ? shown.map(x => repCard(x, !kind)).join('') : `<div class="card"><p class="empty">${q || listState.tag ? '찾는 리포트가 없어요.' : '아직 리포트가 없어요.'}</p></div>`;
      $('#more').hidden = !next;
    };
    const load = async more => {
      try {
        if (kind) {
          const qs = new URLSearchParams({ limit: '30' }); if (more && next) qs.set('before', next);
          const j = await api(`/api/reports/${encodeURIComponent(kind)}?${qs}`);
          const items = j.items.map(x => ({ ...x, kind }));
          rows = more ? rows.concat(items) : items; next = j.next_before;
        } else { rows = await recentAll(20); next = null; }
      } catch (e) { if (e instanceof AuthError) return route(); $('#list').innerHTML = stockError(e.message); return; }
      if (view.contains($('#list'))) render();
    };
    $('#q').addEventListener('input', () => { listState.q = $('#q').value.trim(); if (rows.length) render(); });
    $('#sForm').addEventListener('submit', e => { e.preventDefault(); $('#q').blur(); });
    $('#tagChips').addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (!b) return; listState.tag = b.dataset.t; render(); });
    $('#more').addEventListener('click', () => load(true));
    if (kind) $('#renameKind').addEventListener('click', async () => {
      const v = prompt(`'${kind}' 카테고리를 화면에서 뭐라고 부를까요?`, kindLabel(kind)); if (v == null) return;
      try { await api(`/api/report-kinds/${encodeURIComponent(kind)}`, { method: 'PUT', body: { label: v.trim() } }); toast('이름을 바꿨어요'); kindsCache = null; route(); } catch (e) { toast(e.message); }
    });
    await load(false);
  }

  const renderMd = s => window.DOMPurify && window.marked ? DOMPurify.sanitize(marked.parse(s || '', { gfm: true, breaks: true })) : `<p>${esc(s).replace(/\n/g, '<br>')}</p>`;

  async function pageReport(kind, key) {
    loading();
    let row; try { [row] = await Promise.all([api(`/api/reports/${encodeURIComponent(kind)}/${encodeURIComponent(key)}`), loadKinds().catch(() => null)]); }
    catch (e) { if (e instanceof AuthError) return route(); view.innerHTML = `<a class="back" href="${rHref(kind)}">‹ 리포트</a>${stockError(e.message)}`; return; }
    const r = norm(row, kind);
    const extraKeys = Object.keys(r.extra);
    view.innerHTML = `
      <div><a class="back" href="${rHref(kind)}">‹ ${esc(kindLabel(kind))}</a>
      <div class="meta-line"><a class="kind" href="${rHref(kind)}">${esc(kindLabel(kind))}</a><span>${esc(keyLabel(r.key))}</span>${moodBadge(r.mood)}</div>
      <div class="page-head" style="margin-top:4px"><h1>${esc(r.title)}</h1>
        <div style="display:flex;gap:8px"><a class="btn sm" href="${rHref(kind, r.key, true)}">수정</a><button class="btn sm danger" type="button" id="del">삭제</button></div></div>
      ${r.tags.length ? `<div class="tags">${r.tags.map(t => `<a class="tag" href="${rHref(kind)}" data-t="${esc(t)}">${esc(t)}</a>`).join('')}</div>` : ''}</div>
      ${r.summary ? `<div class="summary-box">${esc(r.summary)}</div>` : ''}
      ${r.body ? `<article class="card md">${renderMd(r.body)}</article>` : ''}
      ${extraSections(r.extra)}
      ${!r.body && !extraKeys.length ? '<div class="card"><p class="empty">내용이 없어요.</p></div>' : ''}
      <details class="card"><summary>원본 JSON</summary><pre class="json">${esc(JSON.stringify(r.data, null, 2))}</pre></details>
      <p class="note">작성 ${new Date(r.created).toLocaleString('ko-KR')}${r.updated !== r.created ? ` · 수정 ${new Date(r.updated).toLocaleString('ko-KR')}` : ''}</p>`;
    $$('.tags [data-t]').forEach(a => a.addEventListener('click', () => { listState.tag = a.dataset.t; listState.q = ''; }));
    $('#del').addEventListener('click', async () => {
      if (!confirm(`"${r.title}" 리포트를 지울까요? 되돌릴 수 없어요.\n(백업이 있으면 백업 화면에서 복원할 수 있어요)`)) return;
      try { await api(`/api/reports/${encodeURIComponent(kind)}/${encodeURIComponent(r.key)}`, { method: 'DELETE' }); toast('지웠어요'); kindsCache = null; location.hash = rHref(kind); }
      catch (e) { if (e instanceof AuthError) return route(); toast(e.message); }
    });
  }

  // 편집기(Toast UI Editor)는 리포트를 쓸 때만 불러온다 (용량이 커서)
  let editorLib = null;
  function loadEditorLib() {
    if (editorLib) return editorLib;
    const css = href => new Promise(res => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; l.onload = res; l.onerror = res; document.head.append(l); });
    editorLib = Promise.all([
      css('vendor/toastui/toastui-editor.min.css'), css('vendor/toastui/toastui-editor-dark.min.css'),
      new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = 'vendor/toastui/toastui-editor-ko.min.js'; sc.onload = res; sc.onerror = () => rej(new Error('편집기를 불러오지 못했어요')); document.head.append(sc); }),
    ]).then(() => window.toastui.Editor);
    editorLib.catch(() => { editorLib = null; });
    return editorLib;
  }
  const isDark = () => window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches;
  const isNarrow = () => window.innerWidth < 760;

  async function pageEdit(kind, key) {
    let kinds = []; try { kinds = await loadKinds(); } catch (e) { if (e instanceof AuthError) return route(); view.innerHTML = stockError(e.message); return; }
    let r = { kind: kind || (kinds[0] || {}).kind || 'stock', key: kstToday(), title: '', summary: '', tags: [], tagKey: null, mood: '', body: '', bodyKey: null, data: {}, extra: {} };
    if (key) { loading(); try { r = norm(await api(`/api/reports/${encodeURIComponent(kind)}/${encodeURIComponent(key)}`), kind); } catch (e) { if (e instanceof AuthError) return route(); view.innerHTML = stockError(e.message); return; }
      if (!r.data.title) r.title = ''; }
    const back = key ? rHref(kind, key) : rHref(kind || '');
    const kindOpts = [...new Set([...kinds.map(k => k.kind), r.kind])].map(k => `<option value="${esc(k)}" ${k === r.kind ? 'selected' : ''}>${esc(kindLabel(k))}${kindLabel(k) !== k ? ` (${esc(k)})` : ''}</option>`).join('');
    view.innerHTML = `
      <div><a class="back" href="${back}">‹ ${key ? '리포트' : '리포트 목록'}</a><div class="page-head"><h1>${key ? '리포트 수정' : '새 리포트'}</h1></div></div>
      <form class="card" id="ef" novalidate style="display:flex;flex-direction:column;gap:14px">
        <div class="row2">
          <label class="field"><span>카테고리 ${key ? '<small>(바꿀 수 없어요)</small>' : ''}</span>
            <select class="select" name="kind" ${key ? 'disabled' : ''}>${kindOpts}${key ? '' : '<option value="__new">＋ 새 카테고리 만들기</option>'}</select></label>
          <label class="field"><span>날짜 (키) ${key ? '<small>(바꿀 수 없어요)</small>' : '<small>날짜로 쓰면 날짜순으로 정렬돼요</small>'}</span><input class="input" name="day" value="${esc(r.key)}" ${key ? 'disabled' : ''} placeholder="2026-12-12" autocomplete="off"></label>
        </div>
        <div class="row2" id="newKind" hidden>
          <label class="field"><span>새 카테고리 이름</span><input class="input" name="kindLabel" maxlength="30" placeholder="예: 앱 운영, 주간 회고"></label>
          <label class="field"><span>영문 이름 <small>주소에 쓰여요 · 영문·숫자·_.-</small></span><input class="input" name="kindSlug" maxlength="64" placeholder="예: ops, weekly" autocapitalize="off" autocomplete="off"></label>
        </div>
        <label class="field fm"><span>제목</span><input class="input" name="title" value="${esc(r.title)}" maxlength="200" placeholder="리포트 제목"></label>
        <label class="field fm"><span>태그 <small>쉼표로 나눠요 (주식은 종목)</small></span><input class="input" name="tags" value="${esc(r.tags.join(', '))}" placeholder="예: SPYM, QQQM" autocomplete="off"></label>
        <div class="field fm" id="moodField"><span>흐름</span><div class="seg" role="radiogroup" aria-label="흐름">${[['', '없음'], ['up', '상승'], ['flat', '보합'], ['down', '하락']].map(([v, l]) => `<label><input type="radio" name="mood" value="${v}" ${r.mood === v ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div></div>
        <label class="field fm"><span>한 줄 요약</span><input class="input" name="summary" value="${esc(r.summary)}" maxlength="400" placeholder="꼭 알아야 할 한 가지"></label>
        <div class="field">
          <div class="mode-head"><span class="lbl">내용</span>
            <div class="tabs" role="tablist" aria-label="편집 방식"><button type="button" class="on" data-mode="md" role="tab" aria-selected="true">편집기</button><button type="button" data-mode="json" role="tab" aria-selected="false">JSON</button></div></div>
          <div id="mdWrap"><div id="mdEditor" class="tui-box"><div class="loading">편집기 불러오는 중…</div></div>
            <p class="note">툴바의 표 버튼으로 표를 넣을 수 있어요. 아래 탭에서 마크다운·위지윅을 바꿀 수 있어요.</p></div>
          <div id="jsonWrap" hidden>
            <div class="json-bar"><label class="btn sm"><input type="file" id="jsonFile" accept=".json,application/json" hidden>JSON 파일 불러오기</label><button class="btn sm" type="button" id="jsonFmt">줄 맞추기</button></div>
            <textarea class="textarea" id="json" spellcheck="false" aria-label="리포트 JSON"></textarea>
            <p class="note">리포트 전체를 JSON으로 고쳐요. 표는 <code>"items": [{"이름": "…", "값": 1}]</code>처럼 객체 배열로 넣으면 보기 화면에서 표로 나와요. <code>title</code>·<code>summary</code>·<code>body</code>(마크다운)·<code>tags</code>(주식은 <code>tickers</code>)·<code>mood</code>(up/flat/down)는 위 칸과 같은 값이에요.</p>
          </div>
        </div>
        <p class="err" id="eerr" hidden></p>
        <div class="sticky-save"><a class="btn" href="${back}">취소</a><button class="btn primary" type="submit" id="save">저장</button></div>
      </form>`;
    const f = $('#ef'), err = m => { $('#eerr').textContent = m; $('#eerr').hidden = !m; };
    let mode = 'md', editor = null, base = JSON.parse(JSON.stringify(r.data || {})), bodyKey = r.bodyKey || 'body';
    const curKind = () => key ? r.kind : (f.kind.value === '__new' ? f.kindSlug.value.trim() : f.kind.value);
    const syncKindUi = () => {
      $('#newKind').hidden = key || f.kind.value !== '__new';
      $('#moodField').hidden = mode === 'json' || !(curKind() === 'stock' || r.mood);
    };
    f.kind.addEventListener('change', syncKindUi); syncKindUi();

    try {
      const Editor = await loadEditorLib();
      if (!view.contains($('#mdEditor'))) return;
      $('#mdEditor').innerHTML = '';
      editor = new Editor({
        el: $('#mdEditor'), height: isNarrow() ? '58vh' : '520px', minHeight: '320px', language: 'ko-KR', usageStatistics: false,
        initialEditType: 'wysiwyg', previewStyle: isNarrow() ? 'tab' : 'vertical', initialValue: r.body || '', theme: isDark() ? 'dark' : 'light',
        placeholder: '본문을 써 주세요. 표, 목록, 굵게 등을 툴바에서 넣을 수 있어요.',
        toolbarItems: isNarrow() ? [['heading', 'bold', 'table'], ['ul', 'ol'], ['italic', 'task', 'link', 'hr'], ['code', 'codeblock']]
          : [['heading', 'bold', 'italic', 'strike'], ['hr', 'quote'], ['ul', 'ol', 'task', 'indent', 'outdent'], ['table', 'link'], ['code', 'codeblock']],
      });
    } catch (e) {
      $('#mdEditor').innerHTML = `<textarea class="textarea" id="mdPlain" aria-label="본문">${esc(r.body || '')}</textarea><p class="note">${esc(e.message)} — 마크다운으로 직접 써 주세요.</p>`;
    }
    const getMd = () => editor ? editor.getMarkdown() : ($('#mdPlain') ? $('#mdPlain').value : '');
    const setMd = v => editor ? editor.setMarkdown(v || '', false) : ($('#mdPlain') && ($('#mdPlain').value = v || ''));

    /** 위 칸과 편집기 내용을 원래 데이터에 합친 전체 JSON */
    const buildData = () => {
      const d = JSON.parse(JSON.stringify(base));
      const set = (k, v) => { if (v === '' || v == null || (Array.isArray(v) && !v.length)) delete d[k]; else d[k] = v; };
      set('title', f.title.value.trim()); set('summary', f.summary.value.trim());
      if (!$('#moodField').hidden || d.mood) set('mood', f.mood.value);
      const ck = curKind();
      const tags = [...new Set(f.tags.value.split(/[,\s]+/).map(t => t.trim()).filter(Boolean).map(t => ck === 'stock' || r.tagKey === 'tickers' ? t.toUpperCase() : t))];
      const tagKey = r.tagKey || (ck === 'stock' ? 'tickers' : 'tags');
      const unchangedDerived = r.tagsDerived && tags.join(',') === r.tags.join(',');
      if (!unchangedDerived) set(tagKey, tags);
      set(bodyKey, getMd().replace(/\s+$/, ''));
      return d;
    };
    const applyData = d => {
      base = d; const n = norm({ key: r.key, data: d }, curKind()); bodyKey = n.bodyKey || 'body'; r = { ...r, tags: n.tags, tagKey: n.tagKey, tagsDerived: n.tagsDerived, mood: n.mood };
      f.title.value = d.title || ''; f.summary.value = n.summary; f.tags.value = n.tags.join(', ');
      $$('input[name=mood]', f).forEach(x => { x.checked = x.value === n.mood; }); setMd(n.body);
    };
    const parseJson = () => {
      let d; try { d = JSON.parse($('#json').value || '{}'); } catch (e) { throw new Error(`JSON 형식이 올바르지 않아요: ${e.message}`); }
      if (d && typeof d === 'object' && !Array.isArray(d) && d.data && typeof d.data === 'object' && typeof d.key === 'string') d = d.data; // API·백업에서 받은 모양
      if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('리포트 하나는 JSON 객체({ … })여야 해요');
      return d;
    };
    const setMode = m => {
      if (m === mode) return;
      if (m === 'json') $('#json').value = JSON.stringify(buildData(), null, 2);
      else { try { applyData(parseJson()); } catch (e) { err(e.message); return; } }
      mode = m; err('');
      $$('[data-mode]', f).forEach(x => { x.classList.toggle('on', x.dataset.mode === m); x.setAttribute('aria-selected', x.dataset.mode === m); });
      $('#mdWrap').hidden = m !== 'md'; $('#jsonWrap').hidden = m !== 'json';
      $$('.fm', f).forEach(x => { x.hidden = m === 'json'; }); syncKindUi();
    };
    $$('[data-mode]', f).forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
    $('#jsonFmt').addEventListener('click', () => { try { $('#json').value = JSON.stringify(parseJson(), null, 2); err(''); } catch (e) { err(e.message); } });
    $('#jsonFile').addEventListener('change', async e => {
      const file = e.target.files[0]; e.target.value = ''; if (!file) return;
      if (file.size > 1024 * 1024) return err('1MB까지 올릴 수 있어요');
      let d; try { d = JSON.parse(await file.text()); } catch (x) { return err(`JSON 파일이 아니에요: ${x.message}`); }
      if (!key && d && typeof d === 'object') {
        if (typeof d.key === 'string') f.day.value = d.key;
        if (typeof d.kind === 'string' && KIND_RE.test(d.kind)) { if ([...f.kind.options].some(o => o.value === d.kind)) f.kind.value = d.kind; else { f.kind.value = '__new'; f.kindSlug.value = d.kind; } syncKindUi(); }
      }
      if (d && typeof d === 'object' && !Array.isArray(d) && d.data && typeof d.data === 'object' && typeof d.key === 'string') d = d.data;
      $('#json').value = JSON.stringify(d, null, 2);
      try { parseJson(); err(''); toast('파일 내용을 불러왔어요. 확인하고 저장해 주세요'); } catch (x) { err(x.message); }
    });

    f.addEventListener('submit', async e => {
      e.preventDefault(); err('');
      const kd = curKind(), day = key ? r.key : f.day.value.trim();
      if (!key && !KIND_RE.test(kd)) { if (f.kind.value === '__new') f.kindSlug.focus(); return err('카테고리 영문 이름은 영문·숫자·_.- 로 써 주세요'); }
      if (!key && !/^[A-Za-z0-9_.:-]{1,128}$/.test(day)) return err('날짜(키)는 2026-12-12처럼 영문·숫자·_.:- 로 써 주세요');
      let data; try { data = mode === 'json' ? parseJson() : buildData(); } catch (x) { return err(x.message); }
      if (!data.title || !String(data.title).trim()) { if (mode === 'md') f.title.focus(); return err('제목을 넣어 주세요'); }
      $('#save').disabled = true;
      try {
        if (!key && f.kind.value === '__new' && f.kindLabel.value.trim()) await api(`/api/report-kinds/${encodeURIComponent(kd)}`, { method: 'PUT', body: { label: f.kindLabel.value.trim() } });
        const url = `/api/reports/${encodeURIComponent(kd)}/${encodeURIComponent(day)}`;
        if (!key) await api(`${url}?new=1`, { method: 'PUT', body: data });
        else if (mode === 'json') await api(url, { method: 'PUT', body: data });
        else {
          // 편집기에서 고친 칸만 합친다 (그 사이 다른 곳에서 바뀐 다른 칸은 건드리지 않게)
          const patch = {}; for (const k of new Set([...Object.keys(data), ...Object.keys(r.data)])) {
            const now = data[k] === undefined ? null : data[k];
            if (JSON.stringify(now) !== JSON.stringify(r.data[k] === undefined ? null : r.data[k])) patch[k] = now;
          }
          if (Object.keys(patch).length) await api(url, { method: 'PATCH', body: patch });
        }
        kindsCache = null; toast('저장했어요'); location.hash = rHref(kd, day);
      } catch (x) {
        if (x instanceof AuthError) return route();
        err(x.message); $('#save').disabled = false;
      }
    });
    if (!key) f.title.focus({ preventScroll: true });
  }

  // ---------- 화면: 백업 ----------
  const SRC_NAME = id => id === 'stocks' ? '리포트' : (APPS.find(a => a.id === id) || {}).name || id;
  const timeText = ms => ms ? new Date(Number(ms)).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '–';
  async function downloadJson(path, name) {
    const r = await fetch(API + path, { headers: { Authorization: `Bearer ${getKey()}` } });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `내려받지 못했어요 (${r.status})`); }
    const url = URL.createObjectURL(await r.blob());
    const a = document.createElement('a'); a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function pageBackups() {
    view.innerHTML = `<div class="page-head"><div><h1>백업</h1><div class="sub">매일 새벽 4시 자동 · 원본은 각 서버에 있어요</div></div><button class="btn primary sm" type="button" id="runNow">지금 백업</button></div><div id="bOut"><div class="loading">불러오는 중…</div></div>`;
    const load = async () => {
      let j; try { j = await api('/api/backups'); } catch (e) { if (e instanceof AuthError) return route(); $('#bOut').innerHTML = errorBox(e.message); return; }
      if (!view.contains($('#bOut'))) return;
      const appRows = STATS_APPS.map(a => {
        const b = j.apps.find(x => x.source === a.id);
        const ready = j.appsReady.includes(a.id);
        return `<div class="b-row"><span class="app-icon sm" aria-hidden="true">${a.icon || '📱'}</span><div class="meta"><b>${esc(a.name)}</b><span class="note">${b ? `${fmt(b.days)}일치 · ${shortDay(b.first)} ~ ${shortDay(b.last)} · 저장 ${timeText(b.saved)}` : ready ? '아직 백업 전이에요' : '앱 서버가 연결되지 않았어요'}</span></div>${b ? `<button class="btn sm" type="button" data-dl-app="${a.id}">내려받기</button>` : ''}</div>`;
      }).join('');
      const snapRows = j.snaps.length ? j.snaps.slice(0, 14).map(sn => `<div class="b-row"><div class="meta"><b>${dayLabel(sn.day)}</b><span class="note">리포트 ${fmt(sn.count)}개 · 저장 ${timeText(sn.saved)}</span></div><button class="btn sm" type="button" data-dl-snap="${sn.day}">내려받기</button><button class="btn sm" type="button" data-restore="${sn.day}">복원</button></div>`).join('')
        : `<p class="empty">${j.stockReady ? '아직 백업 전이에요' : '아직 연결 전이라 백업이 없어요'}</p>`;
      const runRows = j.runs.length ? j.runs.map(r => `<div class="b-run"><span class="${r.ok ? 'ok' : 'bad'}" aria-label="${r.ok ? '성공' : '실패'}">${r.ok ? '✓' : '✕'}</span><span>${timeText(r.at)}</span><b>${esc(SRC_NAME(r.source))}</b><span class="note">${esc(r.msg)}</span></div>`).join('') : '<p class="empty">아직 실행 기록이 없어요</p>';
      $('#bOut').innerHTML = `
        <div class="grid">
          <section class="card"><h2>앱 기록 <small>날짜별로 계속 보관</small></h2><p class="note">앱 서버가 응답하지 않으면 앱 분석 화면에 이 백업이 대신 나와요.</p>${appRows}</section>
          <section class="card"><h2>리포트 <small>원본: 홈페이지 서버 · 모든 카테고리 · 백업 하루 한 벌, 최근 90일</small></h2>
            <div id="siteLink" class="link-box"><span class="note">연결 상태 확인 중…</span></div>
            <p class="note">복원하면 백업에 있는 리포트를 그 내용으로 되돌려요. 백업 뒤에 새로 만든 리포트는 그대로 둬요.</p>${snapRows}</section>
        </div>
        <section class="card" style="margin-top:12px"><h2>최근 실행</h2>${runRows}</section>
        <section class="card" style="margin-top:12px" id="devs"><h2>로그인한 기기 <small>메일로 허용한 기기 · 60일 유지</small></h2><div class="loading">불러오는 중…</div></section>`;
      loadDevices(); loadLink();
    };
    let linkTimer = null;
    cleanups.push(() => clearTimeout(linkTimer));
    const showLink = st => {
      const box = $('#siteLink'); if (!box) return;
      clearTimeout(linkTimer);
      if (st.pending) {
        const left = Math.max(0, Math.round((st.pending.expiresAt - Date.now()) / 1000));
        box.innerHTML = `<div class="wait"><span class="spin" aria-hidden="true"></span><span>메일에서 허용을 기다리는 중 · ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}</span></div>
          <p class="note">메일에 나온 확인 코드가 <b class="code">${esc(st.pending.code || '')}</b> 인지 보고 <b>허용</b>을 눌러 주세요.</p>`;
        linkTimer = setTimeout(async () => { try { const r = await api('/api/site-link/poll', { method: 'POST', body: {} }); if (r.ended) toast(r.ended === 'denied' ? '메일에서 거절했어요' : '시간이 지났어요. 다시 연결해 주세요'); if (r.connected && !st.connected) toast('리포트를 연결했어요'); showLink(r); } catch (e) { if (!(e instanceof AuthError)) linkTimer = setTimeout(() => showLink(st), 5000); } }, 5000);
        return;
      }
      if (st.connected) {
        const days = st.expiresAt ? Math.ceil((Date.parse(st.expiresAt) - Date.now()) / 86400e3) : null;
        box.innerHTML = `<div class="b-row" style="border-top:0;padding-top:0"><div class="meta"><b>✓ 연결됨</b><span class="note">${st.expiresAt ? `${new Date(st.expiresAt).toLocaleDateString('ko-KR')}까지 (${days}일 남음)` : ''}${days != null && days <= 14 ? ' · 곧 끝나요, 다시 연결해 주세요' : ''}</span></div>
          <button class="btn sm" type="button" data-link="request">다시 연결</button><button class="btn sm danger" type="button" data-link="unlink">끊기</button></div>`;
      } else {
        box.innerHTML = `<p class="note">홈페이지 서버에 있는 리포트를 보려면 한 번 연결해야 해요. 누르면 허용 메일이 가고, 허용하면 90일 동안 연결돼요.</p><button class="btn primary sm" type="button" data-link="request">연결하기</button>`;
      }
    };
    const loadLink = async () => { try { showLink(await api('/api/site-link')); } catch (e) { if (e instanceof AuthError) return route(); const b = $('#siteLink'); if (b) b.innerHTML = `<p class="err">${esc(e.message)}</p>`; } };
    const loadDevices = async () => {
      let j; try { j = await api('/api/sessions'); } catch (e) { if (e instanceof AuthError) return route(); return; }
      const box = $('#devs'); if (!box) return;
      const rows = j.sessions.map(d => `<div class="b-row"><div class="meta"><b>${esc(d.device || '기기')}${d.current ? ' <span class="tag">지금 이 기기</span>' : ''}</b><span class="note">${esc(d.place || '지역 모름')} · 로그인 ${timeText(d.created)} · 최근 ${timeText(d.lastUsed)}</span></div>${d.current ? '' : `<button class="btn sm danger" type="button" data-revoke="${esc(d.id)}">로그아웃</button>`}</div>`).join('');
      box.innerHTML = `<h2>로그인한 기기 <small>메일로 허용한 기기 · 60일 유지</small></h2>${rows || '<p class="empty">없어요</p>'}${j.sessions.some(d => !d.current) ? '<button class="btn sm danger" type="button" id="revokeOthers" style="margin-top:10px">이 기기 빼고 모두 로그아웃</button>' : ''}`;
    };
    $('#bOut').addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b) return;
      try {
        if (b.dataset.link === 'request') { b.disabled = true; const r = await api('/api/site-link', { method: 'POST', body: {} }); showLink({ ...(await api('/api/site-link')), pending: r.pending }); return; }
        if (b.dataset.link === 'unlink') { if (!confirm('리포트 연결을 끊을까요? 다시 보려면 메일로 다시 허용해야 해요.')) return; await api('/api/site-link', { method: 'DELETE' }); toast('연결을 끊었어요'); return loadLink(); }
        if (b.dataset.revoke) {
          if (!confirm('이 기기를 로그아웃할까요?')) return;
          await api(`/api/sessions/${encodeURIComponent(b.dataset.revoke)}`, { method: 'DELETE' }); toast('로그아웃했어요'); return loadDevices();
        }
        if (b.id === 'revokeOthers') {
          if (!confirm('이 기기 말고 모든 기기를 로그아웃할까요?')) return;
          const r = await api('/api/sessions/revoke-others', { method: 'POST', body: {} }); toast(`${fmt(r.count)}대 로그아웃했어요`); return loadDevices();
        }
        if (b.dataset.dlApp) await downloadJson(`/api/backups/apps/${b.dataset.dlApp}`, `${b.dataset.dlApp}-backup-${kstToday()}.json`);
        else if (b.dataset.dlSnap) await downloadJson(`/api/backups/stocks/${b.dataset.dlSnap}`, `reports-backup-${b.dataset.dlSnap}.json`);
        else if (b.dataset.restore) {
          if (!confirm(`${dayLabel(b.dataset.restore)} 백업으로 리포트를 복원할까요?\n백업에 있는 리포트는 그때 내용으로 되돌아가고, 백업 뒤에 새로 만든 리포트는 그대로 남아요.`)) return;
          b.disabled = true;
          const r = await api(`/api/backups/stocks/${b.dataset.restore}/restore`, { method: 'POST', body: { replace: false } });
          toast(`리포트 ${fmt(r.count)}개를 복원했어요`); b.disabled = false;
        }
      } catch (err) { if (err instanceof AuthError) return route(); toast(err.message); b.disabled = false; }
    });
    $('#runNow').addEventListener('click', async () => {
      const b = $('#runNow'); b.disabled = true; b.textContent = '백업하는 중…';
      try { const r = await api('/api/backups/run', { method: 'POST', body: {} }); const bad = r.results.filter(x => !x.ok); toast(r.results.length ? (bad.length ? `${bad.length}곳 실패: ${bad.map(x => SRC_NAME(x.source)).join(', ')}` : '백업했어요') : '연결된 서버가 없어요'); await load(); }
      catch (e) { if (e instanceof AuthError) return route(); toast(e.message); }
      b.disabled = false; b.textContent = '지금 백업';
    });
    await load();
  }

  // ---------- 로그인 (메일로 허용) ----------
  const PENDING = 'report.loginPending';
  let pollTimer = null;
  const stopPoll = () => { clearTimeout(pollTimer); pollTimer = null; };
  const getPending = () => { try { return JSON.parse(sessionStorage.getItem(PENDING) || 'null'); } catch (e) { return null; } };
  const setPending = v => { try { v ? sessionStorage.setItem(PENDING, JSON.stringify(v)) : sessionStorage.removeItem(PENDING); } catch (e) {} };
  async function publicApi(path, opts = {}) {
    let r; try { r = await fetch(API + path, opts); } catch (e) { throw new Error('서버에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `잠시 뒤 다시 시도해 주세요 (${r.status})`);
    return j;
  }

  function pageLogin(msg) {
    showNav(false); stopPoll();
    const p = getPending();
    if (p && p.until > Date.now()) return pageWaiting(p);
    setPending(null);
    view.innerHTML = `<div class="card login"><h1>오상플레이 리포트</h1>
      <p class="note">로그인 요청을 보내면 등록된 메일로 허용 메일이 가요. 메일에서 <b>허용</b>을 누르면 이 기기가 바로 들어가요.</p>
      <button class="btn primary" type="button" id="reqBtn">로그인 요청 메일 보내기</button>
      ${msg ? `<p class="err">${esc(msg)}</p>` : ''}
      <button class="link small" type="button" id="useKey">비밀번호로 들어가기</button>
      <form id="lf" hidden><input class="input" id="key" type="password" autocomplete="current-password" aria-label="비밀번호" placeholder="비밀번호">
      <button class="btn" type="submit">들어가기</button></form></div>`;
    $('#reqBtn').addEventListener('click', async () => {
      const b = $('#reqBtn'); b.disabled = true; b.textContent = '보내는 중…';
      try {
        const j = await publicApi('/api/login/request', { method: 'POST' });
        const p = { id: j.id, poll: j.poll, email: j.email, until: Date.now() + j.expiresIn * 1000 };
        setPending(p); pageWaiting(p);
      } catch (e) { pageLogin(e.message); }
    });
    $('#useKey').addEventListener('click', () => { $('#lf').hidden = false; $('#useKey').hidden = true; $('#key').focus(); });
    $('#lf').addEventListener('submit', async e => {
      e.preventDefault(); const v = $('#key').value.trim(); if (!v) return;
      setKey(v);
      try { await api('/api/me'); route(); } catch (err) { pageLogin(err.message); }
    });
  }

  function pageWaiting(p) {
    showNav(false); stopPoll();
    view.innerHTML = `<div class="card login"><h1>메일을 확인해 주세요</h1>
      <p class="note"><b>${esc(p.email)}</b>로 로그인 허용 메일을 보냈어요. 메일에서 <b>허용</b>을 누르면 이 화면이 저절로 넘어가요.</p>
      <div class="wait"><span class="spin" aria-hidden="true"></span><span id="left">기다리는 중…</span></div>
      <p class="note">메일이 안 보이면 스팸함도 확인해 주세요.</p>
      <div style="display:flex;gap:8px"><button class="btn" type="button" id="cancel">취소</button><button class="btn" type="button" id="again">다시 보내기</button></div></div>`;
    const done = msg => { stopPoll(); setPending(null); pageLogin(msg); };
    $('#cancel').addEventListener('click', () => done());
    $('#again').addEventListener('click', () => { setPending(null); pageLogin(); $('#reqBtn') && $('#reqBtn').click(); });
    const tick = async () => {
      const left = Math.max(0, Math.round((p.until - Date.now()) / 1000));
      if (!left) return done('10분이 지났어요. 다시 요청해 주세요.');
      const el = $('#left'); if (el) el.textContent = `허용을 기다리는 중 · ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} 남음`;
      try {
        const j = await publicApi(`/api/login/status?id=${encodeURIComponent(p.id)}&poll=${encodeURIComponent(p.poll)}`);
        if (j.status === 'approved' && j.token) { stopPoll(); setPending(null); setKey(j.token); toast('로그인했어요'); return route(); }
        if (j.status === 'denied') return done('메일에서 거절했어요.');
        if (j.status === 'expired') return done('10분이 지났어요. 다시 요청해 주세요.');
        if (j.status === 'missing') return done('요청을 찾지 못했어요. 다시 요청해 주세요.');
      } catch (e) { /* 잠깐 끊겨도 계속 묻는다 */ }
      if (view.contains($('#left'))) pollTimer = setTimeout(tick, 2500);
    };
    tick();
  }
  // 메일 앱에 갔다가 돌아오면 바로 다시 묻는다
  document.addEventListener('visibilitychange', () => { if (!document.hidden && pollTimer && getPending()) { stopPoll(); pageWaiting(getPending()); } });

  function showNav(on) { $('#nav').hidden = !on; $('#tabbar').hidden = !on; }
  $('#logout').addEventListener('click', async () => {
    try { await api('/api/logout', { method: 'POST', body: {} }); } catch (e) { /* 이미 끝난 로그인이어도 나간다 */ }
    setKey(''); statsCache.clear(); location.hash = '#/'; pageLogin();
  });

  // ---------- 길 찾기 ----------
  let cleanups = [];
  async function route() {
    cleanups.forEach(f => f()); cleanups = []; $('#tip').hidden = true;
    if (!getKey()) return pageLogin();
    const h = location.hash.replace(/^#/, '') || '/';
    const parts = h.split('/').filter(Boolean).map(decodeURIComponent);
    // 예전 주소(#/stocks…)는 주식 카테고리로
    if (parts[0] === 'stocks') { location.replace(parts[1] === 'new' ? '#/report-new/stock' : `#/reports/stock${parts[1] ? `/${encodeURIComponent(parts[1])}` : ''}${parts[2] === 'edit' ? '/edit' : ''}`); return; }
    const tab = parts[0] === 'apps' ? 'apps' : (parts[0] === 'reports' || parts[0] === 'report-new') ? 'reports' : parts[0] === 'backups' ? 'backups' : 'home';
    showNav(true);
    $$('[data-tab]').forEach(a => a.classList.toggle('on', a.dataset.tab === tab));
    const titles = { home: '오상플레이 리포트', apps: '앱 분석 · 오상 리포트', reports: '리포트 · 오상 리포트', backups: '백업 · 오상 리포트' };
    document.title = titles[tab];
    window.scrollTo(0, 0);
    try {
      if (parts[0] === 'apps' && parts[1]) await pageApp(parts[1]);
      else if (parts[0] === 'apps') await pageApps();
      else if (parts[0] === 'report-new') await pageEdit(parts[1] || '');
      else if (parts[0] === 'reports' && parts[2] && parts[3] === 'edit') await pageEdit(parts[1], parts[2]);
      else if (parts[0] === 'reports' && parts[2]) await pageReport(parts[1], parts[2]);
      else if (parts[0] === 'reports') await pageReports(parts[1] || '');
      else if (parts[0] === 'backups') await pageBackups();
      else await pageHome();
    } catch (e) {
      if (e instanceof AuthError) return pageLogin(e.message);
      view.innerHTML = errorBox(e.message);
    }
  }
  window.addEventListener('hashchange', route);
  route();
})();
