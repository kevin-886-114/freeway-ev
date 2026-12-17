'use strict';
const VER = '7';   // 改版時與 sw.js 的快取名一起加一
const CLOUD = 'https://freeway-ev.kevindennttom.workers.dev/';   // 自己的雲端（worker/）：每 10 分鐘記錄的槍況、使用時間與停用公告；讀不到或太舊時改直接查 TDX
const API = 'https://tdx.transportdata.tw/api/basic/v1/EV/ConnectorLiveStatus/Freeway/ServiceArea?%24format=JSON';
const GUN = {1: 'CCS1', 2: 'CCS2', 3: 'CHAdeMO', 4: 'TPC'}, ST = {1: '可充電', 2: '使用中', 3: '維護中', 4: '公告暫停', 0: '狀態不明'};
const $ = s => document.querySelector(s);
const store = {get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }};
const el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
let S = [], live = store.get('live', null), news = store.get('news', null), opt = {road: '', dir: '', gun: '', sort: '', ...store.get('opt', {})}, me = null, busy = false, note = '';
const opened = new Set();

// ---- 資料 ----
// 業者公告：now 停用時段進行中、soon 七天內預告、open 沒說何時恢復。只有整站停用且寫明時段的才改槍況，其餘只提醒
function notices(s) {
  const t = Date.now();
  return (news ? news.items : []).filter(n => n.key === s.key).map(n => ({...n, a: +new Date(n.start), b: n.end ? +new Date(n.end) : 0}))
    .map(n => ({...n, when: n.a > t ? (n.a - t < 7 * 864e5 ? 'soon' : '') : !n.b ? 'open' : n.b > t ? 'now' : ''})).filter(n => n.when);
}
const halted = s => notices(s).find(n => n.when === 'now' && !n.part);
function noticeText(n, s) {
  const day = x => new Date(x).toLocaleDateString('zh-TW', {month: 'numeric', day: 'numeric'}), today = day(Date.now()), d = x => day(x) === today ? '今天' : day(x);
  const what = n.part ? '部分設備暫停' : '暫停充電', why = n.why ? `（${n.why}）` : '';
  if (n.when === 'open') return `業者 ${day(n.a)} 公告${what}${why}，還沒公告恢復` + (count(raw(s) || [], 2) ? '；但現在有車在充電，可能已經恢復' : '，出發前請先確認');
  return `業者公告${d(n.a)} ${hm(new Date(n.a))}～${day(n.a) === day(n.b) ? '' : d(n.b) + ' '}${hm(new Date(n.b))} ${what}${why}`;
}
// 這支槍用了多久：雲端每 10 分鐘看一次，所以是大約值；m 表示開始記錄時就在用了，只知道「至少」
function used(g) {
  if (stat(g) !== 2 || !g.f) return '';
  const m = Math.round((new Date(live.src) - g.f) / 60e3), r = Math.round(m / 5) * 5, t = r < 60 ? `${r} 分鐘` : `${Math.floor(r / 60)} 小時${r % 60 ? ` ${r % 60} 分` : ''}`;
  return g.m ? (m < 10 ? '' : `至少 ${t}`) : m < 10 ? '不到 10 分鐘' : `約 ${t}`;
}
async function cloud(signal) {     // 讀雲端整理好的資料；失敗回傳 null
  try {
    const r = await fetch(CLOUD, {signal, cache: 'no-cache'}), d = r.ok && await r.json(); if (!d) return null;
    if (d.notices && Array.isArray(d.notices.items)) { news = d.notices; store.set('news', news); }
    return d.src && Array.isArray(d.g) && d.g.length >= 50 ? d : null;
  } catch { return null; }
}
async function direct(signal) {    // 直接向 TDX 查（每個網路每天 20 次）
  const r = await fetch(API, {signal, cache: 'no-store'});
  if (r.status === 429) throw new Error('quota');
  if (!r.ok) throw new Error('http ' + r.status);
  const d = await r.json(); if (!Array.isArray(d.LiveStatuses) || d.LiveStatuses.length < 50) throw new Error('資料不完整');
  return {src: d.SrcUpdateTime, g: d.LiveStatuses.map(c => ({s: c.StationID, c: c.ConnectorID, k: c.ConnectorType, t: c.ConnectorStatus, u: c.LastUpdateTime}))};
}
function guns(s) {          // 回傳該站每支槍；沒有即時資料時回傳 null
  const g = raw(s); return g && halted(s) ? g.map(x => x.t === 1 && !x.tesla ? {...x, t: 4} : x) : g;
}
function raw(s) {
  if (!live) return null;
  const a = live.g.filter(g => g.s === s.id).map(g => ({...g, code: g.c.replace(/^.*-C/, '')}));
  if (!s.tesla) return a.length ? a : null;
  // iCharging 也列了同一批 Tesla 樁（槍號倒數第二碼為英文字母），但狀態不會更新，改用 Tesla 自己回報的
  const t = live.g.filter(g => g.s === s.tesla).map(g => ({...g, code: '', tesla: true}));
  const own = t.length ? a.filter(g => !/[A-Z]\d$/.test(g.code)) : a;
  return own.length + t.length ? [...own, ...t] : null;
}
const stat = g => ST[g.t] ? g.t : 0;
const count = (gs, n) => gs.filter(g => stat(g) === n).length;
const quotaDay = () => new Date().toISOString().slice(0, 10);     // TDX 額度在 UTC 0 點（台北 8 點）重置

// 更新按鈕與標題下方進度條：busy 更新中、ok 完成、bad 失敗；完成與失敗停留兩秒再變回「更新」
let bt; function button(state, text) {
  const b = $('#refresh'); clearTimeout(bt); b.className = state; b.disabled = state === 'busy'; b.querySelector('span').textContent = text; $('#prog').hidden = state !== 'busy';
  if (state === 'ok' || state === 'bad') bt = setTimeout(() => button('', '更新'), 2000);
}
async function load(force) {
  if (busy) return;
  const age = live ? Date.now() - live.at : Infinity;
  if (age < 60e3) { if (force) { button('ok', '已是最新'); toast(`剛剛才查過，目前是 ${hm(new Date(live.src))} 的槍況。請 1 分鐘後再更新。`); } return; }
  busy = true; note = ''; button('busy', '更新中…'); stamp();
  const t0 = Date.now(), old = live; let ok = false, why = ''; $('#toast').hidden = $('#msg').hidden = true;
  const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 20e3);
  try {
    const c = await cloud(AbortSignal.timeout(8e3)); let d = c;
    if (!c || Date.now() - new Date(c.src) > 25 * 60e3) try {      // 雲端讀不到或太舊：直接查，使用時間沿用狀態沒變的槍
      d = await direct(ctl.signal); const was = new Map((c ? c.g : []).map(g => [g.s + g.c, g]));
      d.g = d.g.map(g => { const w = was.get(g.s + g.c); return w && w.t === g.t ? {...g, f: w.f, m: w.m} : g; });
    } catch (e) { if (!c) throw e; d = c; }
    live = {at: Date.now(), src: d.src, g: d.g};
    store.set('live', live); ok = true;
  } catch (e) {
    note = why = e.message === 'quota' ? '這個網路今天的免費查詢次數已用完，早上 8 點後恢復。' : navigator.onLine === false ? '目前沒有網路。' : '暫時連不到官方資料，請稍後再按更新。';
    if (live) note += '下面是較早的槍況，請留意時間。';
    note += '急用請改看高公局 1968 或業者 App。';
  } finally {
    clearTimeout(tm); await new Promise(r => setTimeout(r, Math.max(0, 800 - (Date.now() - t0))));   // 太快完成時也讓人看得到有在更新
    busy = false; button(ok ? 'ok' : 'bad', ok ? '已更新' : '沒有更新'); render();
    if (force) toast(ok ? result(old) : '沒有更新：' + why);
  }
}
function result(old) {
  const t = hm(new Date(live.src)); if (!old) return `已更新，${t} 的槍況`;
  if (old.src === live.src) return `已查詢，官方最新仍是 ${t} 的槍況（約 10 分鐘更新一次）`;
  const was = new Map(old.g.map(g => [g.s + g.c, g.t])), n = live.g.filter(g => was.has(g.s + g.c) && was.get(g.s + g.c) !== g.t).length;
  return `已更新到 ${t}，${n ? n + ' 支槍狀態有變' : '槍況沒有變化'}`;
}

// ---- 分享與導航 ----
const pos = s => `${s.lat},${s.lng}`;
// Google 用充電站的地標編號；Apple 用地標編號會停在服務區主建築前，改給充電樁座標，路線才會走到樁旁的車道（23 站逐一測過）
const gmap = s => `https://www.google.com/maps/search/?api=1&query=${pos(s)}&query_place_id=${s.gid}`;
const iOS = navigator.userAgent.match(/ OS (\d+)_(\d+)/), oldiOS = iOS && +iOS[1] * 100 + +iOS[2] < 1804;   // 新式路線連結需 iOS 18.4 以上
const links = s => ({google: `https://www.google.com/maps/dir/?api=1&destination=${pos(s)}&destination_place_id=${s.gid}&travelmode=driving`,
  apple: oldiOS ? `https://maps.apple.com/?daddr=${s.apos}&dirflg=d` : `https://maps.apple.com/directions?destination=${s.apos}&mode=driving`,
  line: 'https://line.me/R/share?text=' + encodeURIComponent(shareText(s))});
function shareText(s) {
  const gs = guns(s), t = live && new Date(live.src);
  const now = gs ? `${hm(t)} 可充電 ${count(gs, 1)}/${gs.length} 槍` + (count(gs, 3) ? `，維護中 ${count(gs, 3)} 槍` : '') : '';
  const warn = notices(s).map(n => '⚠️ ' + noticeText(n, s));
  return [`⚡ ${s.name}（${s.road} ${s.km}K）`, now, ...warn, `充電樁位置：${s.loc}`, `地圖：${gmap(s)}`, `即時槍況：${location.origin}${location.pathname}#${s.key}`].filter(Boolean).join('\n');
}
async function share(data) {
  if (!navigator.share) { try { await navigator.clipboard.writeText(data.url || data.text); toast('這個瀏覽器不支援分享選單，已複製連結'); } catch { toast('這個瀏覽器不支援分享'); } return; }
  try { await navigator.share(data); } catch (e) { if (e.name !== 'AbortError') toast('分享沒有成功，請再試一次'); }
}

// ---- 畫面 ----
const hm = d => d.toLocaleTimeString('zh-TW', {hour: '2-digit', minute: '2-digit', hour12: false});
const dist = s => { if (!me) return null; const r = Math.PI / 180, a = Math.sin((s.lat - me.lat) * r / 2) ** 2 + Math.cos(me.lat * r) * Math.cos(s.lat * r) * Math.sin((s.lng - me.lng) * r / 2) ** 2; return 12742 * Math.asin(Math.sqrt(a)); };
let tt; function toast(t) { const e = $('#toast'); e.textContent = t; e.hidden = false; clearTimeout(tt); tt = setTimeout(() => e.hidden = true, 4500); }

function stamp() {
  const e = $('#stamp'); if (busy) { e.textContent = '正在讀取最新槍況…'; e.className = ''; return; }
  if (!live) { e.textContent = '尚無槍況資料'; return; }
  const m = Math.max(0, Math.round((Date.now() - new Date(live.src)) / 60e3));
  e.textContent = `槍況 ${hm(new Date(live.src))}（${m < 1 ? '剛剛' : m < 60 ? m + ' 分鐘前' : m < 1440 ? Math.floor(m / 60) + ' 小時前' : Math.floor(m / 1440) + ' 天前'}）`;
  e.className = m > 20 ? 'old' : '';
}
function card(s) {
  const all = guns(s), gs = all && opt.gun ? all.filter(g => g.k === +opt.gun) : all, d = el('details'), h = el('summary'); d.id = s.key; d.open = opened.has(s.key);
  const left = el('div'), meta = el('p', 'meta'); left.append(el('h2', '', s.name));
  meta.append(el('span', 'road ' + s.road, `${s.road} ${s.km}K`), `・${s.op}・最高 ${s.kw} kW`); const km = dist(s); if (km != null) meta.append(`・直線 ${km < 10 ? km.toFixed(1) : Math.round(km)} 公里`); left.append(meta);
  const n = el('div', 'num');
  if (gs && gs.length) {
    const f = count(gs, 1), b = count(gs, 2), x = count(gs, 3), h4 = count(gs, 4), u = count(gs, 0), dead = x + h4 === gs.length;
    n.className = 'num' + (dead ? ' dead' : f ? '' : ' zero'); n.append(el('b', '', f), el('span', '', ` / ${gs.length}`), el('small', '', `${opt.gun ? GUN[opt.gun] + ' ' : ''}可充電`));
    const bar = el('div', 'bar'); [...gs].sort((p, q) => (stat(p) || 9) - (stat(q) || 9)).forEach(g => bar.append(el('i', 's' + stat(g))));
    h.append(left, n, bar, el('p', 'sum' + (dead ? ' dead' : ''), (dead ? (h4 ? '目前全部暫停使用，請改去別站' : `全部 ${x} 槍維護中，請改去別站`) : [f && `可充電 ${f}`, b && `使用中 ${b}`, h4 && `公告暫停 ${h4}`, x && `維護中 ${x}`, u && `不明 ${u}`].filter(Boolean).join('・')) + (opt.gun && all.length > gs.length ? `｜全部槍型 ${count(all, 1)} / ${all.length}` : '')));
  } else { n.append(el('small', '', '無即時資料')); h.append(left, n); }
  notices(s).forEach(n => h.append(el('p', 'warn', noticeText(n, s))));
  d.append(h);
  d.addEventListener('toggle', () => { if (d.open) { opened.add(s.key); if (!d.querySelector('.body')) d.append(body(s, all, gs)); } else opened.delete(s.key); });
  if (d.open) d.append(body(s, all, gs));
  return d;
}
function body(s, all, gs) {          // all 全部的槍、gs 符合槍型篩選的槍
  const b = el('div', 'body'), L = links(s), a1 = el('div', 'acts'), a2 = el('div', 'acts');
  const a = (t, u) => { const e = el('a', '', t); e.href = u; e.target = '_blank'; e.rel = 'noopener'; return e; };
  const bt = (t, f, c) => { const e = el('button', c, t); e.type = 'button'; e.onclick = f; return e; };
  a1.append(a('Google 地圖', L.google), a('Apple 地圖', L.apple), bt('送到 Tesla', () => share({url: gmap(s)}), 'wide'));
  a2.append(a('LINE', L.line), bt('其他 App', () => share({text: shareText(s)})));
  const w = el('p', 'where', '充電樁在 '); w.append(el('b', '', s.loc));     // 放最前面：晚上導航到了之後照著找
  b.append(w, el('p', 'lab', '導航到這裡'), a1, el('p', 'lab', '分享給朋友'), a2);
  if (all) {
    b.append(el('p', 'lab', opt.gun ? `每支 ${GUN[opt.gun]} 槍的狀態` : '每支槍的狀態')); const ul = el('ul'); let timed = false;
    [...gs].sort((p, q) => (p.tesla ? 1 : 0) - (q.tesla ? 1 : 0) || p.c.localeCompare(q.c)).forEach(g => { const li = el('li'); li.append(el('b', '', GUN[g.k] || '其他'), el('span', '', g.tesla ? 'Tesla 樁（無槍號）' : `${s.op === 'iCharging' ? '槍號' : '編號'} ${g.code}`), el('i', `tag t${stat(g)}`, ST[stat(g)])); const w = used(g); if (w) { timed = true; li.append(el('small', '', `已使用${w}`)); } ul.append(li); });
    b.append(ul);
    if (gs.some(g => g.tesla)) b.append(el('p', 'info', 'Tesla 沒有提供槍號，所以分不出是現場的哪一支。'));
    if (s.op === 'EVOASIS') b.append(el('p', 'info', '編號是 EVOASIS 報給交通部的，不一定和現場樁上的標示相同。'));
    if (timed) b.append(el('p', 'info', '使用時間是每 10 分鐘記錄一次推算的：充飽還沒拔槍也算在內；前後兩台車接得很近時，會連在一起算。'));
    const late = Math.round((new Date(live.src) - Math.max(...all.map(g => +new Date(g.u)))) / 60e3); if (late > 60) b.append(el('p', 'info', `注意：業者上次回報這一站是 ${Math.floor(late / 60)} 小時前。`));
  }
  if (halted(s)) b.append(el('p', 'info', '「公告暫停」是依業者公告的時段標示；業者回報的即時槍況不會反映這類停用。'));
  const more = [s.big, s.adapter && opt.gun !== '2' && '現場備有 CCS1 轉 TPC 轉接頭'].filter(Boolean).join('｜'); if (more) b.append(el('p', 'info', more));
  return b;
}
function render() {
  document.querySelectorAll('.seg').forEach(g => g.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === opt[g.dataset.k])));
  stamp(); const known = new Set(S.flatMap(s => [s.id, s.tesla])), extra = live ? new Set(live.g.map(g => g.s).filter(i => !known.has(i))).size : 0;
  const stale = news && Date.now() - new Date(news.checked) > 3 * 864e5;
  const m = [note, stale ? '業者停用公告已超過 3 天沒有更新，請改看業者 App。' : '', extra ? `官方資料多了 ${extra} 個站，清單還沒收錄。` : ''].filter(Boolean).join(' '); $('#msg').textContent = m; $('#msg').hidden = !m;
  const L = S.filter(s => (!opt.road || s.road === opt.road) && (!opt.dir || s.dir === 'B' || s.dir === opt.dir) && (!opt.gun || !guns(s) || guns(s).some(g => g.k === +opt.gun)));
  L.sort(opt.sort === 'near' && me ? (a, b) => dist(a) - dist(b) : (a, b) => a.road.localeCompare(b.road) || (opt.dir === 'N' ? b.km - a.km : a.km - b.km));
  const box = $('#list'); box.replaceChildren(...L.map(card)); if (!L.length) box.append(el('p', 'info', '沒有符合條件的站，請放寬篩選。'));
}
function locate() {
  if (!navigator.geolocation) { toast('這支手機不提供定位'); opt.sort = ''; return render(); }
  navigator.geolocation.getCurrentPosition(p => { me = {lat: p.coords.latitude, lng: p.coords.longitude}; render(); }, () => { toast('沒有取得定位，先依里程排列'); opt.sort = ''; store.set('opt', opt); render(); }, {timeout: 10e3, maximumAge: 60e3});
}
document.querySelectorAll('.seg').forEach(g => g.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; opt[g.dataset.k] = b.dataset.v; store.set('opt', opt); render(); if (g.dataset.k === 'sort' && b.dataset.v) locate(); }));
$('#refresh').onclick = () => { load(true); if (opt.sort === 'near') locate(); };
document.addEventListener('visibilitychange', () => { if (!document.hidden) { stamp(); if (!live || Date.now() - live.at > 5 * 60e3) load(); } });
setInterval(stamp, 30e3);
function focusHash() { const k = location.hash.slice(1), s = S.find(x => x.key === k); if (!s) return; opened.add(k); if (![...document.querySelectorAll('details')].some(d => d.id === k)) opt = {...opt, road: '', dir: '', gun: ''}; render(); document.getElementById(k).scrollIntoView({block: 'center'}); }
addEventListener('hashchange', focusHash);

(async () => {
  $('#app').textContent = VER;
  try { const d = await (await fetch('stations.json')).json(); S = d.stations; $('#ver').textContent = d.verified; } catch { note = '站點清單讀取失敗，請重新開啟。'; }
  render(); focusHash(); if (opt.sort === 'near') locate(); await load(); focusHash();
  if ('serviceWorker' in navigator && isSecureContext) {     // 有新版時自動換上，不必手動關掉重開
    const had = navigator.serviceWorker.controller; let done = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !done) { done = true; location.reload(); } });
    navigator.serviceWorker.register('sw.js').then(reg => document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); })).catch(() => {});
  }
})();
