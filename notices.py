# -*- coding: utf-8 -*-
"""GitHub Actions 用：讀 iCharging（中興電工）在 iParking 官網發布的充電站停用公告，整理成 notices.json 給 App 使用。
python notices.py          更新 notices.json
python notices.py --list   只列出每則公告的判讀結果，供人工核對"""
import sys, re, json, html, datetime as dt, urllib.request, urllib.parse
from pathlib import Path
HERE = Path(__file__).resolve().parent
API = 'https://www.findata.com.tw/iparking/news/getMore'
UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130 Safari/537.36'
TPE = dt.timezone(dt.timedelta(hours=8))
OPEN_DAYS = 30        # 「即日起暫停」一直沒公告恢復時，最多顯示幾天
MD, HM, TO = r'(\d{1,2})/(\d{1,2})(?:\([^)]*\))?', r'(\d{1,2}):(\d{2})', r'[~\-至到]'

def fetch(n=80):
    r = urllib.request.Request(API, urllib.parse.urlencode({'category': 'all', 'page': 1, 'limit': n}).encode(), {'User-Agent': UA})
    return json.loads(urllib.request.urlopen(r, timeout=40).read())['data']

def plain(s):
    s = re.sub(r'<[^>]+>', '', s or '')
    s = re.sub(r'(\d/\d{1,2})\s+(\d{1,2}:)', r'\1 \2', html.unescape(s).replace('　', ' ').replace('\xa0', ' '))
    s = re.sub(r'(?<!\d) | (?!\d)|[\r\n\t]', '', re.sub(r' +', ' ', s))          # 只留兩個數字之間的空白，12/17 08:00 才不會黏成 12/1708:00
    return s.translate(str.maketrans('（）～－–：／', '()~--:/'))

def windows(t, posted):
    """從公告文字取出停用時段；沒寫時間回傳 []"""
    def at(m, d, H=0, M=0):
        m, d, H, M = int(m), int(d), int(H), int(M)
        y = posted.year + (1 if posted.month >= 11 and m <= 2 else -1 if posted.month == 1 and m == 12 else 0)
        return dt.datetime(y, m, d, tzinfo=TPE) + dt.timedelta(hours=H, minutes=M)
    day = dt.timedelta(days=1)
    if m := re.search(MD + TO + MD + ' ?' + HM + TO + HM, t):                 # 12/24-12/25 07:00~09:00：每天同一時段
        a, b, out = at(*m.group(1, 2)), at(*m.group(3, 4)), []
        while a <= b: out.append((at(a.month, a.day, *m.group(5, 6)), at(a.month, a.day, *m.group(7, 8)))); a += day
        return out
    out = []
    for m in re.finditer(MD + ' ?' + HM + TO + '(?:' + MD + ' ?)?' + HM, t):   # 12/17 08:00~11:00、2/5 21:00~2/6 06:00
        a, b = at(*m.group(1, 2, 3, 4)), at(m[5] or m[1], m[6] or m[2], m[7], m[8])
        out.append((a, b if b > a else b + day))
    if out: return out
    if m := re.search(r'(?:至|預計於?)(?:' + MD + ' ?)?' + HM, t):             # 預計於 7/8 20:00 恢復、預計 19:30 復電
        b = at(m[1] or posted.month, m[2] or posted.day, m[3], m[4]); return [(posted, b)] if b > posted else []
    if m := re.search(MD + TO + MD, t): return [(at(*m.group(1, 2)), at(*m.group(3, 4)) + day)]
    if m := re.search(MD, t): return [(at(*m.group(1, 2)), at(*m.group(1, 2)) + day)]
    return []

def read(x, stations):
    """一則公告 → (類型, 站代碼清單, 時段清單, 是否只影響部分設備, 原因, 發布時間)；不是充電站停用公告則回傳 None"""
    title, body, sub = plain(x.get('title')), re.sub(r'^【.*?】', '', plain(x.get('content'))), plain(x.get('subTitle'))
    if not re.search('務區|休息站', title): return None
    hit = [s for s in stations if s['op'] == 'iCharging' and s['name'][:2] in title]
    if not hit: return None
    d = {'S'} if '南' in title and '北' not in title else {'N'} if '北' in title and '南' not in title else {'S', 'N'}
    keys = [s['key'] for s in hit if s['dir'] == 'B' or s['dir'] in d]
    posted = dt.datetime.fromisoformat(x['startAt']).replace(tzinfo=TPE)
    if re.search('^恢復充電|已完成|完成(維護|復電)作業', sub + body): return 'clear', keys, [], False, '', posted
    if not re.search('暫停|停用|停止|影響|無法|僅提供|維護|檢修', sub + body): return None
    return 'stop', keys, windows(body, posted), bool(re.search('部分|部份|僅提供|CCS|特斯拉', title + sub + body)), re.split('[，,！!]', sub)[0][:16], posted

def build(rows, stations, now):
    P, out = sorted((p for p in (read(x, stations) for x in rows) if p), key=lambda p: p[5]), []
    for i, (kind, keys, win, part, why, posted) in enumerate(P):
        if kind != 'stop': continue
        for k in keys:
            later = [p for p in P[i + 1:] if k in p[1]]
            if not win:     # 沒寫結束時間：公告恢復、或之後另有整站公告，就不再顯示
                if any(p[0] == 'clear' or not p[3] for p in later) or now - posted > dt.timedelta(days=OPEN_DAYS): continue
                out.append(dict(key=k, start=posted, end=None, part=part, why=why, posted=posted))
            for a, b in win:
                if b <= now or a - now > dt.timedelta(days=14) or any(p[0] == 'clear' and p[5] >= a for p in later): continue
                out.append(dict(key=k, start=a, end=b, part=part, why=why, posted=posted))
    seen, res = set(), []
    for o in sorted(out, key=lambda o: (o['key'], o['start'], o['posted'])):
        o = {a: (b.isoformat(timespec='minutes') if isinstance(b, dt.datetime) else b) for a, b in o.items()}
        if (z := (o['key'], o['start'], o['end'])) not in seen: seen.add(z); res.append(o)
    return res

def cleared(rows, stations, now):
    """最近 14 天公告恢復的站（Telegram 通知用）"""
    P = [p for p in (read(x, stations) for x in rows) if p and p[0] == 'clear' and now - p[5] < dt.timedelta(days=14)]
    return sorted(({'key': k, 'posted': p[5].isoformat(timespec='minutes')} for p in P for k in p[1]), key=lambda c: (c['posted'], c['key']))

def main():
    stations = json.loads((HERE / 'stations.json').read_text(encoding='utf-8'))['stations']; now = dt.datetime.now(TPE); f = HERE / 'notices.json'
    if '--list' in sys.argv:
        for x in fetch(150):
            p = read(x, stations)
            if p or re.search('務區|充電', x['title']): print(x['startAt'][:16], x['title'], '→', p and (p[0], p[1], [f'{a:%Y/%m/%d %H:%M}~{b:%m/%d %H:%M}' for a, b in p[2]], '部分' if p[3] else '', p[4]))
        return 0
    old = json.loads(f.read_text(encoding='utf-8')) if f.exists() else {}
    try:
        rows = fetch()
        if sum(bool(read(x, stations)) for x in rows) < 5: raise ValueError('公告數量異常')
    except Exception as e: print('::warning::公告讀取失敗，保留前一版：', e); return 0      # App 會依 checked 提醒資料過舊
    items, back = build(rows, stations, now), cleared(rows, stations, now)
    if (items, back) == (old.get('items'), old.get('cleared')) and now - dt.datetime.fromisoformat(old['checked']) < dt.timedelta(hours=20): print('公告沒有變化'); return 0
    f.write_text(json.dumps({'checked': now.isoformat(timespec='minutes'), 'source': 'https://www.findata.com.tw/iparking/news', 'items': items, 'cleared': back}, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
    print(f'已更新：{len(items)} 筆'); return 0

if __name__ == '__main__': sys.stdout.reconfigure(encoding='utf-8'); sys.exit(main())
