# ahh

隨機的 ASMR 舒壓小遊戲。畫面上沒有任何文字，打開就玩，玩完自動換下一個；左上角可以回去重玩玩過的遊戲。

## 遊戲

| id | 內容 |
| --- | --- |
| `bubble-wrap` | 戳泡泡紙 |
| `chopsticks` | 拆免洗筷 |
| `peel-film` | 撕保護膜 |
| `pressure-wash` | 高壓清洗 |
| `paint-stir` | 攪拌顏料 |
| `sand-slice` | 切動力沙 |
| `dominoes` | 推骨牌 |
| `hue-sort` | 顏色漸層排序 |
| `checklist` | 待辦打勾 |
| `shape-fit` | 形狀剛好塞進去 |

## 本機執行

純靜態網站，沒有建置步驟，也沒有相依套件。

```sh
python3 -m http.server -d public 8000
# 或
npx wrangler pages dev public
```

打開 <http://localhost:8000>。網址加上 `#遊戲id`（例如 `#bubble-wrap`）可以直接開某個遊戲。

## 部署到 Cloudflare Pages

**Git 自動部署**：在 Cloudflare Dashboard 建立 Pages 專案並連結這個 repo，設定如下：

| 欄位 | 值 |
| --- | --- |
| Production branch | `main` |
| Framework preset | None |
| Build command | 留空 |
| Build output directory | `public` |

**用 Wrangler 直接上傳**：

```sh
npx wrangler pages deploy public --project-name ahh
```

`public/_headers` 會設定 CSP 等安全標頭。

## 新增遊戲

1. 在 `public/src/games/` 新增 `<id>.js`，格式寫在 `public/src/games/index.js` 開頭的註解，可以參考 `bubble-wrap.js`。
2. 把 id 加進 `public/src/games/index.js` 的 `ids`。

共用工具（畫布、指標、音效、震動、手勢提示）都在 `public/src/kit.js`，音效全部用 Web Audio 即時合成。
