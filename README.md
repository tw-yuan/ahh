# ahh

隨機的 ASMR 舒壓小遊戲。畫面上沒有任何文字，打開就玩，玩完自動換下一個；左上角可以回去重玩玩過的遊戲。

## 遊戲

共 53 個。題材來自 2025–2026 年短影音、ASMR 研究、舒壓手遊與臺日韓流行趨勢的調查。每個遊戲都沒有失敗狀態，亂玩也會有好玩的回饋。

| 類型 | 遊戲 |
| --- | --- |
| 捏、擠 | 脆皮捏捏 `crispy-squishy`、慢回彈捏捏 `slow-squishy`、史萊姆 `slime`、擠凍蜂蜜 `honey-coil` |
| 按、戳、排 | 泡泡紙 `bubble-wrap`、翻面 Pop It `pop-it`、鍵帽 `keycaps`、戳戳樂 `poke-board`、拼豆 `fuse-beads`、待辦打勾 `checklist`、顏色排序 `hue-sort` |
| 碎、壓、切 | 切動力沙 `sand-slice`、玻璃水果 `glass-fruit`、液壓機 `hydraulic-press`、碎紙機 `paper-shred`、冷凍果凍 `frozen-jelly`、掰巧克力 `choco-snap`、揉紙團 `crumple-paper`、拆免洗筷 `chopsticks` |
| 刮、洗、剃、耙 | 高壓清洗 `pressure-wash`、刮刮樂 `scratch-card`、剪羊毛 `sheep-shear`、除毛球 `lint-shave`、枯山水 `zen-rake`、踩新雪 `snow-press` |
| 撕、削、貼、踩 | 撕保護膜 `peel-film`、撕紙膠帶 `tape-reveal`、削果皮 `fruit-peel`、果凍貼紙 `puffy-stickers`、踩落葉 `leaf-crunch` |
| 轉、塑、做 | 拉坯 `pottery`、木工車床 `wood-lathe`、蛋糕裝飾 `cake-decor`、玉子燒 `tamagoyaki`、攪拌顏料 `paint-stir` |
| 倒、流、火、冰 | 熔金屬澆鑄 `molten-pour`、倒彩沙瓶 `sand-art`、營火 `campfire`、冰湖丟石 `ice-skip`、倒水 `pour-glass`、雨打窗 `rain-window` |
| 擺、吸、彈、轉 | 牛頓擺 `newtons-cradle`、磁力球 `magnet-balls`、彈珠台 `pachinko`、指尖陀螺 `fidget-spinner`、推骨牌（物理）`dominoes` |
| 拆、配、串、響 | 拆螺絲 `unscrew`、形狀配對（亂塞也行）`shape-fit`、扭蛋機 `gacha`、串珠手鍊 `bead-bracelet`、風鈴 `wind-chimes`、敲敲板 `tap-board`、翻書 `page-flip` |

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

## 第三方

- [planck](https://github.com/piqnt/planck.js) 1.5.1（MIT，Box2D 的 JS 移植），放在 `public/vendor/`，骨牌、玻璃水果、冷凍果凍使用。
