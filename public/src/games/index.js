// 遊戲清單。每個 id 對應同資料夾的 <id>.js，進場時才載入。
//
// 每個遊戲檔 export default：
//   id      與檔名相同
//   label   中文名稱，只給螢幕閱讀器用，畫面上不顯示
//   icon    48x48 的單色 SVG 字串，顏色用 currentColor，不可有 style 屬性
//   mount(stage, api) → cleanup()
//     stage 是空的全螢幕容器；api.done() 完成時呼叫一次；
//     api.sfx 音效、api.haptic(ms) 震動、api.hint({x, y, toX, toY}) 手勢提示（回傳移除函式）
//     cleanup 要停掉迴圈、聲音、事件，並清空自己加進 stage 的東西
export const ids = [
  'bubble-wrap',
  'chopsticks',
  'peel-film',
  'pressure-wash',
  'paint-stir',
  'sand-slice',
  'dominoes',
  'hue-sort',
  'checklist',
  'shape-fit',
  'pop-it',
  'keycaps',
  'poke-board',
  'fuse-beads',
  'glass-fruit',
  'hydraulic-press',
  'paper-shred',
  'frozen-jelly',
  'scratch-card',
  'sheep-shear',
  'lint-shave',
  'zen-rake',
  'fruit-peel',
  'tape-reveal',
  'puffy-stickers',
  'leaf-crunch',
  'pottery',
  'wood-lathe',
  'cake-decor',
  'tamagoyaki',
  'molten-pour',
  'sand-art',
  'campfire',
  'ice-skip',
  'newtons-cradle',
  'magnet-balls',
  'pachinko',
  'fidget-spinner',
  'unscrew',
  'gacha',
  'bead-bracelet',
  'wind-chimes',
  'tap-board',
  'rain-window',
  'pour-glass',
  'page-flip',
  'crumple-paper',
  'choco-snap',
  'snow-press',
];
