# 國道快充

國道服務區快充站即時槍況，可加到手機主畫面的網頁 App。

- 即時槍況：交通部 TDX（中興電工、源點科技、Tesla 回報）。App 讀自己的雲端 https://freeway-ev.kevindennttom.workers.dev/ ；雲端讀不到或超過 25 分鐘沒更新時，改由手機直接向 TDX 查（免金鑰，每個網路每天 20 次）。
- 站點清單 `stations.json`：依高公局《國道服務區充電樁設備一覽表》，座標與 `gid` 為 Google 地圖上該充電站的地標，`apos` 為 Apple 地圖上充電樁的座標（用 Apple 的地標編號導航會停在服務區主建築前，所以只給座標；23 站都確認過終點在樁旁的車道）。TDX 的座標有 3 站差約 300 公尺（湖口北、東山、東草屯），不採用。
- 湖口、清水、東山的 Tesla 樁採用 Tesla 回報的狀態；iCharging 重複列出的同一批槍不會更新，已略過。
- 停用公告：`worker/notices.js` 讀 iCharging 在 iParking 官網的公告。公告 2026/12/22 起可能移到 iCharging App，屆時要重新確認來源。
- 雲端 `worker/`、`wrangler.jsonc`：Cloudflare Worker，白天每 10 分鐘用 TDX 會員金鑰查一次槍況，記下每支槍從何時開始使用，並整理停用公告。推到 main 會自動部署；金鑰 `TDX_CLIENT_ID`、`TDX_CLIENT_SECRET` 只放在 Cloudflare 後台的 Secret。
- 不蒐集任何資料；定位只在手機上用來排序。
