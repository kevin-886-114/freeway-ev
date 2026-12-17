// 讀 iCharging（中興電工）在 iParking 官網發布的充電站停用公告，判讀停用時段
import data from '../stations.json' with { type: 'json' };

const API = 'https://www.findata.com.tw/iparking/news/getMore', SOURCE = 'https://www.findata.com.tw/iparking/news';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130 Safari/537.36';
const HOUR = 36e5, DAY = 24 * HOUR, TZ = 8 * HOUR, OPEN_DAYS = 30;      // 「即日起暫停」一直沒公告恢復時，最多顯示幾天
const MD = '(\\d{1,2})/(\\d{1,2})(?:\\([^)]*\\))?', HM = '(\\d{1,2}):(\\d{2})', TO = '[~\\-至到]';
const ENT = {nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'"};

export const iso = t => new Date(t + TZ).toISOString().slice(0, 16) + '+08:00';           // 台北時間，到分鐘
const parse = s => Date.parse(s.replace(' ', 'T') + '+08:00');

export function plain(s) {
  s = (s || '').replace(/<[^>]+>/g, '').replace(/&(#x?[0-9a-f]+|\w+);/gi, (a, e) => e[0] === '#' ? String.fromCodePoint(/^#x/i.test(e) ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e.toLowerCase()] ?? a);
  s = s.replace(/[　 ]/g, ' ').replace(/(\d\/\d{1,2})\s+(\d{1,2}:)/g, '$1 $2').replace(/ +/g, ' ');
  s = s.replace(/(?<!\d) | (?!\d)|[\r\n\t]/g, '');                 // 只留兩個數字之間的空白，12/17 08:00 才不會黏成 12/1708:00
  return s.replace(/[（）～－–：／]/g, c => '()~--:/'['（）～－–：／'.indexOf(c)]);
}

// 從公告文字取出停用時段；沒寫時間回傳 []
export function windows(t, posted) {
  const P = new Date(posted + TZ), Y = P.getUTCFullYear(), M = P.getUTCMonth() + 1;
  const at = (m, d, H = 0, N = 0) => Date.UTC(Y + (M >= 11 && +m <= 2 ? 1 : M === 1 && +m === 12 ? -1 : 0), m - 1, +d, +H, +N) - TZ;
  let m, out = [];
  if (m = t.match(new RegExp(MD + TO + MD + ' ?' + HM + TO + HM))) {                        // 12/24-12/25 07:00~09:00：每天同一時段
    for (let a = at(m[1], m[2]); a <= at(m[3], m[4]); a += DAY) out.push([a + m[5] * HOUR + m[6] * 6e4, a + m[7] * HOUR + m[8] * 6e4]);
    return out;
  }
  for (m of t.matchAll(new RegExp(MD + ' ?' + HM + TO + '(?:' + MD + ' ?)?' + HM, 'g'))) {   // 12/17 08:00~11:00、2/5 21:00~2/6 06:00
    const a = at(m[1], m[2], m[3], m[4]), b = at(m[5] || m[1], m[6] || m[2], m[7], m[8]); out.push([a, b > a ? b : b + DAY]);
  }
  if (out.length) return out;
  if (m = t.match(new RegExp('(?:至|預計於?)(?:' + MD + ' ?)?' + HM))) { const b = at(m[1] || M, m[2] || P.getUTCDate(), m[3], m[4]); return b > posted ? [[posted, b]] : []; }   // 預計於 7/8 20:00 恢復
  if (m = t.match(new RegExp(MD + TO + MD))) return [[at(m[1], m[2]), at(m[3], m[4]) + DAY]];
  if (m = t.match(new RegExp(MD))) return [[at(m[1], m[2]), at(m[1], m[2]) + DAY]];
  return [];
}

// 一則公告 → {kind, keys, win, part, why, posted}；不是充電站停用公告則回傳 null
export function read(x) {
  const title = plain(x.title), body = plain(x.content).replace(/^【.*?】/, ''), sub = plain(x.subTitle), all = sub + body;
  if (!/務區|休息站/.test(title)) return null;
  const S = title.includes('南'), N = title.includes('北');
  const hit = data.stations.filter(s => s.op === 'iCharging' && title.includes(s.name.slice(0, 2))); if (!hit.length) return null;
  const keys = hit.filter(s => s.dir === 'B' || S === N || s.dir === (S ? 'S' : 'N')).map(s => s.key), posted = parse(x.startAt);
  if (/^恢復充電|已完成|完成(維護|復電)作業/.test(all)) return {kind: 'clear', keys, win: [], part: false, why: '', posted};
  if (!/暫停|停用|停止|影響|無法|僅提供|維護|檢修/.test(all)) return null;
  return {kind: 'stop', keys, win: windows(body, posted), part: /部分|部份|僅提供|CCS|特斯拉/.test(title + all), why: sub.split(/[，,！!]/)[0].slice(0, 16), posted};
}

export function build(rows, now) {
  const P = rows.map(read).filter(Boolean).sort((a, b) => a.posted - b.posted), out = [];
  P.forEach((p, i) => { if (p.kind === 'stop') for (const key of p.keys) {
    const later = P.slice(i + 1).filter(q => q.keys.includes(key)), add = (start, end) => out.push({key, start, end, part: p.part, why: p.why, posted: p.posted});
    // 沒寫結束時間：公告恢復、或之後另有整站公告，就不再顯示
    if (!p.win.length && !later.some(q => q.kind === 'clear' || !q.part) && now - p.posted <= OPEN_DAYS * DAY) add(p.posted, null);
    for (const [a, b] of p.win) if (b > now && a - now <= 14 * DAY && !later.some(q => q.kind === 'clear' && q.posted >= a)) add(a, b);
  } });
  const seen = new Set(), cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  const items = out.sort((a, b) => cmp(a.key, b.key) || a.start - b.start || a.posted - b.posted).map(o => ({...o, start: iso(o.start), end: o.end && iso(o.end), posted: iso(o.posted)}))
    .filter(o => { const z = o.key + o.start + o.end; return !seen.has(z) && seen.add(z); });
  const cleared = P.filter(p => p.kind === 'clear' && now - p.posted < 14 * DAY).flatMap(p => p.keys.map(key => ({key, posted: iso(p.posted)}))).sort((a, b) => cmp(a.posted, b.posted) || cmp(a.key, b.key));
  return {items, cleared, count: P.length};
}

export async function notices(now) {
  const r = await fetch(API, {method: 'POST', signal: AbortSignal.timeout(20e3), headers: {'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA}, body: 'category=all&page=1&limit=40'});
  if (!r.ok) throw new Error('公告讀取失敗 ' + r.status);
  const {items, cleared, count} = build((await r.json()).data, +now); if (count < 5) throw new Error('公告數量異常');
  return {checked: iso(+now), source: SOURCE, items, cleared};
}
