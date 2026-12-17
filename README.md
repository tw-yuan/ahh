# ahh

Ad-free ASMR mini games with no text. When you open the site, a random game starts. When you finish it, the next one starts. The button in the top-left corner lets you replay any game you have already played.

Live site: <https://ahhh.yuan-tw.net>

## Games

There are 53 games. The topics come from research into short-video trends, ASMR studies, stress-relief mobile games, and recent trends in Taiwan, Japan and Korea (2025–2026). No game has a fail state, and playing it "wrong" still gives a fun result. For example, a circle pushed into the triangle hole gets squeezed through.

| Type | Games |
| --- | --- |
| Squeeze | Crispy squishy `crispy-squishy`, slow-rising squishy `slow-squishy`, crunchy slime `slime`, frozen honey `honey-coil` |
| Press and sort | Bubble wrap `bubble-wrap`, pop it `pop-it`, keycaps `keycaps`, poke board `poke-board`, fuse beads `fuse-beads`, checklist `checklist`, color gradient puzzle `hue-sort` |
| Crush and cut | Slicing kinetic sand `sand-slice`, glass fruit `glass-fruit`, hydraulic press `hydraulic-press`, paper shredder `paper-shred`, frozen jelly `frozen-jelly`, snapping chocolate `choco-snap`, crumpling paper `crumple-paper`, splitting chopsticks `chopsticks` |
| Scrape and clean | Pressure washing `pressure-wash`, scratch card `scratch-card`, sheep shearing `sheep-shear`, fabric shaver `lint-shave`, zen garden `zen-rake`, fresh snow `snow-press` |
| Peel and stick | Peeling a screen protector `peel-film`, masking tape `tape-reveal`, peeling fruit `fruit-peel`, puffy stickers `puffy-stickers`, crunchy leaves `leaf-crunch` |
| Shape and make | Pottery wheel `pottery`, wood lathe `wood-lathe`, cake decorating `cake-decor`, tamagoyaki `tamagoyaki`, stirring paint `paint-stir` |
| Pour, flow, fire and ice | Molten metal `molten-pour`, sand art bottle `sand-art`, campfire `campfire`, stones on ice `ice-skip`, pouring water `pour-glass`, rain on the window `rain-window` |
| Swing, snap and spin | Newton's cradle `newtons-cradle`, magnetic balls `magnet-balls`, pinball board `pachinko`, fidget spinner `fidget-spinner`, dominoes with physics `dominoes` |
| Take apart and ring | Unscrewing `unscrew`, shape sorter `shape-fit`, capsule toy machine `gacha`, bead bracelet `bead-bracelet`, wind chimes `wind-chimes`, tapping board `tap-board`, flipping pages `page-flip` |

## Running locally

The site is plain static files. It has no build step and no dependencies.

```sh
python3 -m http.server -d public 8000
# or
npx wrangler pages dev public
```

Open <http://localhost:8000>. Add `#game-id` to the URL (for example `#bubble-wrap`) to open a specific game.

## Deploying to Cloudflare Pages

**Git integration:** create a Pages project in the Cloudflare dashboard, connect this repo, and use these settings:

| Setting | Value |
| --- | --- |
| Production branch | `main` |
| Framework preset | None |
| Build command | (leave empty) |
| Build output directory | `public` |

**Direct upload with Wrangler:**

```sh
npx wrangler pages deploy public --project-name ahh
```

`public/_headers` sets the Content Security Policy and other security headers.

## Adding a game

1. Add `<id>.js` to `public/src/games/`. The comment at the top of `public/src/games/index.js` describes the format, and `bubble-wrap.js` is a short example.
2. Add the id to the `ids` list in `public/src/games/index.js`.

Shared helpers live in `public/src/kit.js`: canvas setup, the animation loop, pointer input, sound, haptics and gesture hints. Every sound is synthesized live with Web Audio, so the site has no audio files.

## How it was made

The project was built with Claude. Claude subagents ran in parallel to research what people currently find satisfying, and they wrote and tested most of the code. The author set the concept and the rules, chose the games and reviewed the results.

## Third-party code

- [planck](https://github.com/piqnt/planck.js) 1.5.1 (MIT), a JavaScript port of Box2D, is in `public/vendor/`. The dominoes, glass fruit and frozen jelly games use it for physics.
