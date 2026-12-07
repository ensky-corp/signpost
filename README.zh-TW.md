<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.png">
  <img src="docs/assets/banner-light.png" alt="Signpost：在你自己的 Cloudflare 帳號上的短網址，給人與 AI 代理使用。" width="720">
</picture>

**[網站](https://signpost.enskyapp.com)** &middot; **[用 AI 代理部署](#用-ai-代理部署)** &middot; **[設計文件](docs/design.md)** &middot; **[版本發布](https://github.com/ensky-corp/signpost/releases)**

[![License: FSL-1.1-ALv2](https://img.shields.io/badge/license-FSL--1.1--ALv2-blue)](LICENSE.md)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white)](https://developers.cloudflare.com/workers/)
[![CI](https://github.com/ensky-corp/signpost/actions/workflows/ci.yml/badge.svg)](https://github.com/ensky-corp/signpost/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/ensky-corp/signpost)](https://github.com/ensky-corp/signpost/releases)

[English](README.md) · **繁體中文**

<img src="docs/assets/demo.gif" alt="AI 代理透過 MCP 建立短網址；訪客點擊；點擊紀錄會出現在管理介面。" width="720">

<sub>AI 代理透過 MCP 建立短網址。訪客點擊。點擊紀錄會出現在管理介面。</sub>

</div>

Signpost 是一個可以自行架設的短網址服務，完全跑在 Cloudflare Workers 上。你可以把短網址放在任何已經託管在 Cloudflare 的網域下，附帶點擊統計與 UTM 欄位，並且可以用瀏覽器、腳本或 AI 代理來管理。不需要架設伺服器：轉址、統計與管理介面全部都是 Workers。

> [!TIP]
> **適合誰使用**
>
> - 已經在 Cloudflare 上營運網站、想要有品牌的短網址與點擊統計，又不想再訂一套 SaaS 服務的人。
> - 團隊中的 AI 代理會發布內容，需要自己建立可追蹤連結的團隊。

<table>
  <tr>
    <td width="33%" valign="top"><strong>任何網域、任何路徑</strong><br>把短網址掛載在你已經在營運的網站的 <code>/go/</code> 下，或掛載在整個專用網域上。可以有任意多個網域，每個網域只能有一個掛載點。</td>
    <td width="33%" valign="top"><strong>尊重隱私的統計</strong><br>每次點擊記錄國家、來源網域、裝置、瀏覽器（包括 Threads、Instagram、LINE 等應用程式內建的瀏覽器）、作業系統，以及是否為機器人。不記錄 IP 位址，也不記錄完整的 user agent。</td>
    <td width="33%" valign="top"><strong>UTM 與活動</strong><br>每個連結都有 UTM 欄位，也能儲存可重複使用的預設組合。活動報表可以預覽你編輯連結的 UTM 時，會有多少點擊數跟著移動。</td>
  </tr>
  <tr>
    <td width="33%" valign="top"><strong>為代理而生（MCP）</strong><br>在管理網域的 <code>/mcp</code> 提供無狀態的 MCP 伺服器，讓 AI 代理自己建立連結、讀取點擊數。</td>
    <td width="33%" valign="top"><strong>REST 與 RPC</strong><br><code>/api/v1</code> 下的 REST 介面，附有自動產生的 OpenAPI 文件。同一帳號中的其他 Worker 可以透過服務綁定（service binding）呼叫。</td>
    <td width="33%" valign="top"><strong>以 Cloudflare Access 登入</strong><br>沒有密碼，也沒有使用者資料表。人員、服務權杖，以及 MCP 客戶端的 OAuth，都透過 Cloudflare Access 驗證。</td>
  </tr>
</table>

<table>
  <tr>
    <td width="50%"><img src="docs/assets/links.png" alt="管理介面的連結頁面" width="100%"><br><sub>連結</sub></td>
    <td width="50%"><img src="docs/assets/link.png" alt="管理介面的連結詳情頁面" width="100%"><br><sub>連結詳情</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/assets/campaigns.png" alt="管理介面的活動頁面" width="100%"><br><sub>活動</sub></td>
    <td width="50%"><img src="docs/assets/settings.png" alt="管理介面的設定頁面" width="100%"><br><sub>設定</sub></td>
  </tr>
</table>

## 用 AI 代理部署

把下面的提示詞交給可以執行指令的 AI 代理（Claude Code、Codex、Cursor 等）。提示詞刻意使用英文，因為代理遵循英文指令最穩定；之後你可以直接用中文回覆代理。

```text
Deploy Signpost (https://github.com/ensky-corp/signpost) to my Cloudflare account.

Follow docs/deploy-with-an-agent.md in that repo step by step. Before changing anything, ask me for:
- the admin hostname (for example links.example.com) and the email addresses allowed to sign in,
- each short-link mount: host, path prefix (for example /go/) and fallback URL,
- my report time zone.

Use wrangler (log in if needed). Never print or save my secrets in files. Stop and ask me whenever a step needs a permission you don't have, costs money beyond the Workers Paid plan, or touches DNS or routes on a hostname that already serves traffic. When you finish, open the admin UI, create a test link, show me that it redirects, then delete it.
```

遇到問題？[回報 Issue](https://github.com/ensky-corp/signpost/issues)，並寫明卡住的步驟。想自己動手？請照下面的[手動步驟](#自行架設手動步驟)操作。

## 運作方式

一個 Worker 同時提供公開的轉址與管理功能。訪客點擊短網址時，Worker 會驗證路徑、查詢 Cache API，只有在快取未命中時才會讀取最近的 D1 讀取副本——公開的路徑從不接觸主資料庫。每個請求都會寫入一筆資料到 Analytics Engine，每小時一次的排程觸發器會把原始事件彙總成每日次數，寫入 D1。管理介面、REST API 與 MCP 端點都位於同一個管理網域上，並由 Cloudflare Access 保護。詳細說明見 [docs/design.md](docs/design.md)。

- 路徑驗證 → Cache API 查詢（命中時快取 60 秒，未命中時 15 秒）→ 最近的 D1 讀取副本 → Analytics Engine 事件。
- 管理網域（管理介面、`/api/v1`、`/mcp`）由 Cloudflare Access 保護。
- 每小時把 Analytics Engine 的事件彙總到 D1。

## 需求與費用

- 一個使用 Workers Paid 方案的 Cloudflare 帳號（每月 US$5；[價格](https://developers.cloudflare.com/workers/platform/pricing/)）。一般的小型部署通常可以落在方案附含的用量內——這只是估計，不是保證；超過附含額度的轉址請求會依量計費。
- D1 的儲存與讀取（[價格](https://developers.cloudflare.com/d1/platform/pricing/)）。轉址路徑讀取的是副本，不是主資料庫。
- Analytics Engine，用來保存原始點擊事件（[價格](https://developers.cloudflare.com/analytics/analytics-engine/pricing/)）。
- 管理網域需要 Cloudflare Access。Zero Trust 免費方案最多支援 50 位使用者（[方案](https://www.cloudflare.com/plans/zero-trust-services/)）。
- 你要掛載前綴或網域的每個主機，都需要一個 Cloudflare 上的網域（zone）。
- 建置與部署需要 Node 22 以上與 pnpm。

## 自行架設（手動步驟）

下面的步驟與 [docs/deploy-with-an-agent.md](docs/deploy-with-an-agent.md) 相同。那份文件是寫給 AI 代理的，每一步都有驗證，並且標示了需要停下來詢問的時機；你也可以當成檢查清單來讀。

1. 複製這個儲存庫，並執行 `pnpm install`。
2. 建立 D1 資料庫，並把它的 id 複製到 `wrangler.jsonc`：

   ```sh
   wrangler d1 create signpost
   ```

3. 為資料庫開啟讀取副本（轉址路徑會讀取最近的副本）：[讀取副本文件](https://developers.cloudflare.com/d1/best-practices/read-replication/)。
4. 編輯 `wrangler.jsonc`，設定變數：`ADMIN_HOST`、`MOUNTS`、`REPORT_TZ`、`CF_ACCOUNT_ID` 與 `AE_DATASET`（`AE_DATASET` 必須等於 `EVENTS` 的 dataset 名稱）。
5. 為每個主機加上路由：管理網域使用自訂網域；每個掛載點則是一條路由，例如 `example.com/go/*`，或是前綴為 `/` 的掛載點使用自訂網域。每個掛載點都必須有對應的路由或自訂網域。
6. 在 Cloudflare Access 為管理網域建立 self-hosted 應用程式。把它的 Application Audience（AUD）標籤複製到 `ACCESS_AUD`，並把團隊網域（不含通訊協定）複製到 `ACCESS_TEAM_DOMAIN`（例如 `example.cloudflareaccess.com`）。
7. 選擇性：在同一個應用程式開啟 Access Managed OAuth，讓 MCP 客戶端可以用 OAuth 登入。
8. 建立只有「Account Analytics: Read」權限的帳號 API 權杖，並把它設為密鑰：

   ```sh
   wrangler secret put AE_SQL_TOKEN
   ```

9. 把 schema 套用到遠端資料庫：

   ```sh
   wrangler d1 migrations apply signpost --remote
   ```

10. 部署：

    ```sh
    wrangler deploy
    ```

11. 打開管理網域，透過 Access 登入，建立一個連結，確認部署成功。

另一種做法（我們的正式環境採用這種方式）：把這個儲存庫當成一個薄包裝 Worker 的相依套件。包裝 Worker 只保存自己的 `wrangler.jsonc`，入口檔為 `export { default, SignpostRpc } from "signpost"`。鎖定一個 tag，並把 D1 綁定的 `migrations_dir` 指向 `node_modules/signpost/migrations`。

## 掛載範例

掛載點是 `MOUNTS` 中的一筆 `{ host, prefix, fallback }`。**每個網域只能有一個掛載點**，而且任何掛載點都不能使用管理網域。

- 既有網站上的 `/go/` 前綴：

  ```json
  { "host": "example.com", "prefix": "/go/", "fallback": "https://example.com/" }
  ```

  搭配 Workers 路由 `example.com/go/*`。
- 整個專用網域（前綴為 `/`）：

  ```json
  { "host": "go.example.com", "prefix": "/", "fallback": "https://example.com/" }
  ```

  搭配 `go.example.com` 的自訂網域。

## 使用方式

**管理介面。** 管理網域上有四個頁面：連結、連結詳情、活動與設定。管理介面支援英文與繁體中文。

**REST。** 所有端點都位於管理網域的 `/api/v1` 之下；自動產生的 OpenAPI 文件在 `/api/v1/openapi.json`。完整的合約（欄位、錯誤與身分）見 [docs/api.md](docs/api.md)。腳本使用 Cloudflare Access 服務權杖驗證，以兩個標頭傳送：`CF-Access-Client-Id` 與 `CF-Access-Client-Secret`。

```sh
curl -X POST https://admin.example.com/api/v1/links \
  -H "CF-Access-Client-Id: <client-id>.access" \
  -H "CF-Access-Client-Secret: <secret>" \
  -H "Content-Type: application/json" \
  -d '{"host": "example.com", "path": "launch", "target_url": "https://example.com/summer-sale"}'
```

**MCP。** MCP 伺服器位於 `https://<admin-host>/mcp`（無狀態，Streamable HTTP）。客戶端可以透過 Access Managed OAuth 驗證，或使用 Access 服務權杖：

```sh
claude mcp add --transport http signpost https://admin.example.com/mcp
```

工具：`list_links`、`get_link`、`create_link`、`update_link`、`delete_link`、`list_presets`、`create_preset`、`update_preset`、`delete_preset`、`get_click_counts`、`get_totals`、`get_timeseries`、`get_breakdown`、`get_campaign_report`、`get_campaign_detail`、`preview_utm_move`、`list_facets`、`get_settings`。

**RPC。** 同一帳號中的其他 Worker 可以透過服務綁定呼叫 Signpost，設定 `entrypoint: "SignpostRpc"`：

```jsonc
{ "binding": "LINKS", "service": "signpost", "entrypoint": "SignpostRpc" }
```

方法：`createLink(input, createdBy)`、`getLink(id)`、`getClickCounts(ids, range?)`。RPC 呼叫端沒有 Access 身分，所以需要自己傳入 `createdBy`；它會被儲存為 `rpc:<createdBy>`。

**冪等建立。** 在 REST、MCP 與 RPC 中，若再次送出相同的 `external_ref`，且 `host`、`path`、`target_url` 與 UTM 欄位都一致，就會回傳既有的連結。這適合需要重試，或不能重複建立連結的排程工作。

## 分析說明

- 每次點擊會記錄國家、來源網域、裝置類型、瀏覽器、作業系統與是否為機器人。無效的請求（路徑未知、無效、已過期或已停用）也會記錄，但不計入點擊數。
- 永遠不儲存：IP 位址、完整的 user agent、查詢字串。
- 總數與每日時間序列來自 D1，會永久保留。細分數據（國家、來源、裝置等）來自 Analytics Engine，保留期為 90 天；較早的時間範圍會標示為「最近 90 天」。
- 每小時的排程會把原始事件彙總到 D1，因此總數與時間序列會落後約一小時。
- 連結變更約一分鐘內會對訪客生效（讀取副本延遲加上快取 TTL）。

## 設定參考

| 名稱                   | 必填 | 說明                                                                                                                         |
| ---------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------- |
| `DB`（綁定）           | 是   | D1 資料庫。寫入會進入主資料庫；轉址路徑會開啟讀取副本的工作階段。`migrations_dir` 為 `migrations`。                          |
| `EVENTS`（綁定）       | 是   | Analytics Engine dataset，每個請求寫入一筆資料。                                                                             |
| `ADMIN_HOST`           | 是   | 提供管理介面、`/api/v1` 與 `/mcp` 的唯一網域。任何掛載點都不能使用它。                                                       |
| `MOUNTS`               | 是   | `{ host, prefix, fallback }` 的陣列。也可以用 JSON 文字設定（儀表板覆寫）。                                                  |
| `REPORT_TZ`            | 是   | 用來切分報表日期與彙總時間窗的 IANA 時區，例如 `UTC` 或 `Asia/Taipei`。                                                      |
| `ACCESS_TEAM_DOMAIN`   | 是   | Cloudflare Access 的團隊網域，不含通訊協定（例如 `example.cloudflareaccess.com`）。                                          |
| `ACCESS_AUD`           | 是   | 保護管理網域的 Access 應用程式之 Application Audience（AUD）標籤。                                                           |
| `AE_DATASET`           | 是   | Analytics Engine SQL 查詢使用的 dataset 名稱；必須等於 `EVENTS` 綁定的 dataset。                                             |
| `CF_ACCOUNT_ID`        | 是   | Cloudflare 帳號 id，是 Analytics Engine SQL API URL 的一部分。                                                               |
| `AE_SQL_TOKEN`（密鑰） | 是   | 具有「Account Analytics: Read」權限的 API 權杖，用於 Analytics Engine SQL 查詢。用 `wrangler secret put AE_SQL_TOKEN` 設定。 |

另外必須設定：排程觸發器 `5 * * * *`（每小時彙總），以及 `compatibility_date` 為 2026-04-21 或更新的日期，讓 RPC 錯誤保留 `code` 屬性。

## 升級

拉取新版本（或在包裝 Worker 中調高鎖定的 tag），然後執行：

```sh
wrangler d1 migrations apply signpost --remote
wrangler deploy
```

遷移（migrations）只能向前：依序套用，且永遠不要修改已經套用過的遷移。

## 授權

Signpost 採用 [FSL-1.1-ALv2](LICENSE.md) 的 fair source 授權：你可以使用、自行架設（包括在公司內部）、閱讀並修改原始碼，但不能把它當成競爭性的產品或服務販售。每個版本在發布兩年後會改為 Apache-2.0（v0.1.0 將於 2028-12-06 改為 Apache-2.0）。

### 授權常見問題

**可以在公司使用嗎？**
可以。依 FSL-1.1-ALv2，內部使用屬於允許的用途，包括為自己的連結與活動自行架設。

**可以販售，或以託管服務的方式提供嗎？**
不行。若把 Signpost，或以它為基礎的產品，當成能取代它的商業產品或服務提供，就屬於「競爭性使用（Competing Use）」，不在授權範圍內。

**什麼時候會變成 Apache-2.0？**
每個版本在發布後兩年會變成 Apache-2.0。從那一天起，你手上的副本會改依新授權繼續使用。

## 支援

歡迎回報 Issue。目前不接受 Pull request。安全性問題請見 [SECURITY.md](SECURITY.md)。

由 [Ensky](https://ensky.tw) 製作。
