import { ids } from './games/index.js';
import { sfx, haptic, hint, unlockAudio, setAudioActive, isMuted, setMuted, reducedMotion } from './kit.js';

const $ = (s) => document.querySelector(s);
const stage = $('#stage');
const dialog = $('#list');
const grid = $('#played');
const doneMark = $('#done');
const soundBtn = $('#sound');

const PLAYED_KEY = 'ahh.played';
const store = {
  get(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
  },
};

let pool = [...ids];
let played = store.get(PLAYED_KEY, []).filter((id) => pool.includes(id));
let current = null;
let cleanup = null;
let token = 0;
let advanceTimer = 0;

const load = (id) => import(`./games/${id}.js`).then((m) => m.default);

function pickNext() {
  const fresh = pool.filter((id) => !played.includes(id) && id !== current);
  const choices = fresh.length ? fresh : pool.filter((id) => id !== current);
  return choices[Math.floor(Math.random() * choices.length)] ?? current;
}

function teardown() {
  clearTimeout(advanceTimer);
  try { cleanup?.(); } catch (err) { console.error(err); }
  cleanup = null;
  stage.replaceChildren();
  doneMark.classList.remove('show');
}

async function play(id) {
  const my = ++token;
  let game;
  try {
    game = await load(id);
  } catch (err) {
    console.error(err);
    pool = pool.filter((p) => p !== id);
    if (my === token && pool.length) play(pickNext());
    return;
  }
  if (my !== token) return;

  const swap = () => {
    teardown();
    current = id;
    played = [id, ...played.filter((p) => p !== id)];
    store.set(PLAYED_KEY, played);
    stage.dataset.game = id;

    let finished = false;
    const api = {
      sfx,
      haptic,
      hint: (opts) => hint(stage, opts),
      done() {
        if (finished || my !== token) return;
        finished = true;
        finish(my, id);
      },
    };
    try {
      cleanup = game.mount(stage, api) ?? null;
    } catch (err) {
      console.error(err);
    }
  };

  if (current && document.startViewTransition && !reducedMotion) {
    // The transition can time out on a busy device. swap still runs, so only the transition's own rejection needs to be caught
    const t = document.startViewTransition(swap);
    t.ready.catch(() => {});
    t.finished.catch(() => {});
  } else {
    swap();
  }
}

function finish(my, id) {
  document.dispatchEvent(new CustomEvent('ahh:done', { detail: id }));
  sfx.chime();
  haptic([12, 60, 18]);
  doneMark.classList.add('show');
  advanceTimer = setTimeout(() => {
    if (my === token) play(pickNext());
  }, 1600);
}

/* List of played games */
async function renderList() {
  const games = await Promise.all(played.map((id) => load(id).catch(() => null)));
  const tiles = [];
  played.forEach((id, i) => {
    const game = games[i];
    if (!game) return;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tile';
    b.setAttribute('aria-label', game.label ?? id);
    if (id === current) b.setAttribute('aria-current', 'true');
    b.innerHTML = game.icon;
    b.addEventListener('click', () => {
      dialog.close();
      play(id);
    });
    tiles.push(b);
  });
  for (const id of pool) {
    if (played.includes(id)) continue;
    const s = document.createElement('span');
    s.className = 'tile empty';
    s.setAttribute('aria-hidden', 'true');
    tiles.push(s);
  }
  grid.replaceChildren(...tiles);
}

$('#open-list').addEventListener('click', async () => {
  await renderList();
  dialog.showModal();
});
$('#close-list').addEventListener('click', () => dialog.close());
dialog.addEventListener('click', (e) => {
  if (e.target === dialog) dialog.close();
});

$('#skip').addEventListener('click', () => play(pickNext()));

const syncSound = () => soundBtn.setAttribute('aria-pressed', String(!isMuted()));
soundBtn.addEventListener('click', () => {
  setMuted(!isMuted());
  syncSound();
});
syncSound();

/* Browsers only allow audio to start after a user gesture */
addEventListener('pointerdown', unlockAudio, { capture: true });
addEventListener('keydown', unlockAudio, { capture: true });
document.addEventListener('visibilitychange', () => setAudioActive(document.visibilityState === 'visible'));

/* A #game-id in the URL opens that game directly (for development and sharing); otherwise pick one at random */
const fromHash = () => {
  const id = decodeURIComponent(location.hash.slice(1));
  return pool.includes(id) ? id : null;
};
addEventListener('hashchange', () => {
  const id = fromHash();
  if (id) play(id);
});
play(fromHash() ?? pickNext());
