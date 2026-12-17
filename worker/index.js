// Cloudflare Worker：定時向 TDX 查國道槍況、記下每支槍從何時開始是目前的狀態，並整理 iCharging 停用公告；App 與 Telegram 通知都讀這裡的結果
import { notices } from './notices.js';

const BASE = 'https://tdx.transportdata.tw';
const LIVE = BASE + '/api/basic/v1/EV/ConnectorLiveStatus/Freeway/ServiceArea?%24format=JSON';
const UA = 'Mozilla/5.0 (compatible; freeway-ev)';
const MIN = 60e3;

async function token(env, renew) {
  const old = !renew && await env.KV.get('token'); if (old) return old;
  const r = await fetch(BASE + '/auth/realms/TDXConnect/protocol/openid-connect/token', {method: 'POST', signal: AbortSignal.timeout(20e3),
    headers: {'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA},
    body: new URLSearchParams({grant_type: 'client_credentials', client_id: env.TDX_CLIENT_ID.trim(), client_secret: env.TDX_CLIENT_SECRET.trim()})});
  if (!r.ok) throw new Error('金鑰登入失敗 ' + r.status);
  const d = await r.json(); await env.KV.put('token', d.access_token, {expirationTtl: Math.max(60, (d.expires_in || 3600) - 600)});
  return d.access_token;
}

async function live(env) {
  if (!env.TDX_CLIENT_ID || !env.TDX_CLIENT_SECRET) throw new Error('還沒設定 TDX 金鑰');
  const ask = async renew => fetch(LIVE, {signal: AbortSignal.timeout(25e3), headers: {Authorization: 'Bearer ' + await token(env, renew), 'User-Agent': UA}});
  let r = await ask(false); if (r.status === 401) r = await ask(true);
  if (!r.ok) throw new Error('槍況查詢失敗 ' + r.status);
  const d = await r.json(); if (!Array.isArray(d.LiveStatuses) || d.LiveStatuses.length < 50) throw new Error('槍況資料不完整');
  return d;
}

// 每支槍：s 站、c 槍號、k 槍型、t 狀態、u 業者回報時間、f 目前狀態的起始時間（毫秒）、m=1 表示只知道「至少」從 f 開始、l 狀態不明（0）前的狀態
export function merge(old, d) {
  const now = +new Date(d.SrcUpdateTime), was = old && old.src ? +new Date(old.src) : 0, gap = now - was;
  const prev = new Map(old && old.g && gap < 70 * MIN ? old.g.map(g => [g.s + g.c, g]) : []);      // 中斷超過 70 分鐘就重新起算
  const g = d.LiveStatuses.map(x => {
    const n = {s: x.StationID, c: x.ConnectorID, k: x.ConnectorType, t: x.ConnectorStatus, u: x.LastUpdateTime}, p = prev.get(n.s + n.c), pt = p && (p.t || p.l || 0);
    if (!p || !pt) return {...n, f: now, m: 1};
    if (!n.t) return {...n, f: p.f, ...(p.m ? {m: 1} : {}), l: pt};          // 一時斷訊，先保留原本的計時
    if (n.t === pt) return {...n, f: p.f, ...(p.m ? {m: 1} : {})};
    return gap > 20 * MIN ? {...n, f: now, m: 1} : {...n, f: Math.round(now - gap / 2)};  // 變化發生在兩次查詢之間，取中間
  });
  return {src: d.SrcUpdateTime, g};
}

export async function update(env, now = new Date()) {
  const old = JSON.parse(await env.KV.get('data') || '{}'), out = {...old, at: now.toISOString(), err: {}};
  const [a, b] = await Promise.allSettled([live(env), notices(now)]);
  if (a.status === 'fulfilled') { if (!old.src || new Date(a.value.SrcUpdateTime) > new Date(old.src)) Object.assign(out, merge(old, a.value)); } else out.err.live = String(a.reason.message || a.reason);
  if (b.status === 'fulfilled') out.notices = b.value; else out.err.notices = String(b.reason.message || b.reason);
  if (Object.keys(out.err).length) console.error(JSON.stringify(out.err));
  await env.KV.put('data', JSON.stringify(out));
  return out;
}

export default {
  async scheduled(event, env) { await update(env, new Date(event.scheduledTime)); },
  async fetch(req, env) {
    const h = {'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=30'};
    if (req.method !== 'GET') return new Response('{"error":"只提供讀取"}', {status: 405, headers: h});
    const s = await env.KV.get('data');
    return s ? new Response(s, {headers: h}) : new Response('{"error":"還沒有資料，請等下一次定時查詢"}', {status: 503, headers: {...h, 'Cache-Control': 'no-store'}});
  },
};
