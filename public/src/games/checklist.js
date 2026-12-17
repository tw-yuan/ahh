import { onPointer, rand, reducedMotion } from '../kit.js';

// Checklist: tap a row (or swipe right) to check it off; swiping up and down checks every row it crosses. When every row is checked, the list clears away.

const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 12.6l3.7 3.7 7.3-8.1"/></svg>';
const SWIPE = 56; // How far (px) a right swipe must go to count as a check

export default {
  id: 'checklist',
  label: 'Checklist',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"/><path d="M9.7 12.2l1.7 1.7 3.1-3.4"/><path d="M22 12h17" opacity=".45"/><circle cx="12" cy="24" r="5"/><path d="M9.7 24.2l1.7 1.7 3.1-3.4"/><path d="M22 24h12" opacity=".45"/><circle cx="12" cy="36" r="5"/><path d="M22 36h15"/></svg>`,

  mount(stage, api) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('./checklist.css', import.meta.url).href;

    const root = document.createElement('div');
    root.className = 'cl';
    const card = document.createElement('div');
    card.className = 'cl-card';
    const list = document.createElement('ul');
    list.className = 'cl-list';
    list.setAttribute('aria-label', 'To-do list');
    card.append(list);
    root.append(card);

    const n = Math.round(rand(6, 8));
    const timers = [];
    const later = (f, ms) => timers.push(setTimeout(f, ms));
    const offs = [];
    let count = 0;
    let finished = false;
    let removeHint = null;
    let touched = false;

    const clearHint = () => {
      touched = true;
      removeHint?.();
      removeHint = null;
    };

    const finish = () => {
      finished = true;
      later(() => {
        root.classList.add('clearing');
        api.sfx.swish({ dur: 0.45, gain: 0.28, from: 900, to: 2600 });
      }, 480);
      const away = 480 + n * 45 + 300;
      later(() => {
        // Collapse the list and shrink the card into a small, clean square
        card.style.inlineSize = `${card.offsetWidth}px`;
        list.style.height = `${list.offsetHeight}px`;
        card.getBoundingClientRect();
        root.classList.add('clean');
        card.style.inlineSize = '';
        list.style.height = '0px';
      }, away);
      later(() => api.done(), away + 320);
    };

    const rows = Array.from({ length: n }, (_, i) => {
      const li = document.createElement('li');
      li.style.setProperty('--i', i);
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cl-row';
      b.setAttribute('role', 'checkbox');
      b.setAttribute('aria-checked', 'false');
      b.setAttribute('aria-label', `Item ${i + 1}`);
      const box = document.createElement('span');
      box.className = 'cl-box';
      box.innerHTML = CHECK;
      const lines = document.createElement('span');
      lines.className = 'cl-lines';
      const bars = Math.random() < 0.4 ? 2 : 1;
      for (let k = 0; k < bars; k++) {
        const bar = document.createElement('span');
        bar.className = 'cl-bar';
        bar.style.setProperty('--w', `${k ? rand(26, 56) : rand(44, 92)}%`);
        bar.style.setProperty('--d', `${0.12 + k * 0.1}s`);
        lines.append(bar);
      }
      b.append(box, lines);
      li.append(b);
      list.append(li);

      const row = { b, checked: false };
      // Tapping a checked row again gives a light bounce in response
      const nudge = () => {
        if (finished) return;
        if (!reducedMotion) box.animate([{ scale: 1 }, { scale: 0.84 }, { scale: 1.08 }, { scale: 1 }], { duration: 300, easing: 'ease-out' });
        api.sfx.click({ pitch: 1.3, gain: 0.25 });
        api.haptic(4);
      };
      const check = () => {
        if (row.checked || finished) return;
        row.checked = true;
        clearHint();
        b.setAttribute('aria-checked', 'true');
        b.setAttribute('aria-disabled', 'true');
        api.sfx.click({ pitch: 0.95, gain: 0.7 });
        api.sfx.note(count);
        api.haptic(10);
        // Scratch of the pen stroke
        later(() => api.sfx.swish({ dur: 0.16, gain: 0.3, from: 2200, to: 4800 }), 130);
        count++;
        if (count === n) finish();
      };

      // Swipe right: the row follows the finger a little and gets checked past the threshold. Swipe up/down: every row crossed gets checked
      let start = null;
      let paint = false;
      let skipClick = false;
      const setDx = (dx) => b.style.setProperty('--dx', `${dx}px`);
      offs.push(onPointer(b, {
        down(p) {
          clearHint();
          start = p;
          paint = false;
          skipClick = false;
        },
        move(p, held, e) {
          if (!held || !start) return;
          const dx = p.x - start.x;
          const dy = p.y - start.y;
          if (!paint && Math.abs(dy) > 18 && Math.abs(dy) > Math.abs(dx)) {
            paint = true;
            skipClick = true;
            b.classList.remove('dragging');
            setDx(0);
            check();
          }
          if (paint) {
            const hit = document.elementFromPoint(e.clientX, e.clientY)?.closest('.cl-row');
            rows.find((r) => r.b === hit)?.check();
            return;
          }
          if (row.checked) return;
          if (dx > 6) {
            b.classList.add('dragging');
            setDx(Math.min(dx, SWIPE) * 0.6);
          }
          if (dx >= SWIPE) {
            start = null;
            b.classList.remove('dragging');
            setDx(0);
            check();
          }
        },
        up() {
          start = null;
          paint = false;
          b.classList.remove('dragging');
          setDx(0);
        },
      }));
      b.addEventListener('click', () => {
        if (skipClick) {
          skipClick = false;
          return;
        }
        if (row.checked) nudge();
        else check();
      });
      row.check = check;
      return row;
    });

    // Up/down arrow keys move focus between rows
    const onKey = (e) => {
      const i = rows.findIndex((r) => r.b === document.activeElement);
      if (i < 0) return;
      const j = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: n - 1 }[e.key];
      if (j == null) return;
      e.preventDefault();
      clearHint();
      rows[Math.max(0, Math.min(n - 1, j))].b.focus();
    };
    list.addEventListener('keydown', onKey);

    // Until the first interaction, the hint follows the first row to its new position when the layout changes (rotation)
    const showHint = () => {
      if (touched || finished) return;
      removeHint?.();
      const s = stage.getBoundingClientRect();
      const r = rows[0].b.querySelector('.cl-box').getBoundingClientRect();
      removeHint = api.hint({ x: r.left + r.width / 2 - s.left, y: r.top + r.height / 2 - s.top });
    };
    const ro = new ResizeObserver(() => requestAnimationFrame(showHint));
    link.addEventListener('load', () => {
      root.classList.add('ready');
      ro.observe(root);
      ro.observe(card); // The card width animates; reposition once more after the transition
    });
    stage.append(link, root);

    return () => {
      timers.forEach(clearTimeout);
      ro.disconnect();
      offs.forEach((off) => off());
      list.removeEventListener('keydown', onKey);
      clearHint();
      root.remove();
      link.remove();
    };
  },
};
