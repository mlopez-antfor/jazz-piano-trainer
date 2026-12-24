// Vista del modo Escalas (ocupa el sitio del lead sheet).
//   Fila de botones (en index.html): manos | 12 escalas (este módulo los rellena).
//   Debajo: la escala actual en pentagrama, dibujado aquí en SVG (sin
//   librerías): clave de sol para la derecha, de fa para la izquierda
//   (cambia a sol cuando sube), armadura, 8va para las notas muy agudas y la
//   digitación encima (derecha) y debajo (izquierda). La subida en una línea
//   y la bajada en otra.
// Misma interfaz que LeadSheet (load, setCurrent, setResult, clearResults,
// setLoop, setStats, fit). Los resultados van por índice de evento (nota).

const NAMES_ES = { C: 'Do', D: 'Re', E: 'Mi', F: 'Fa', G: 'Sol', A: 'La', B: 'Si' };
const LETTERS = 'CDEFGAB';
const NATURAL = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SVG = 'http://www.w3.org/2000/svg';

// Posición diatónica (letra + 7·octava) de la línea inferior de cada clave.
const TREBLE_BOTTOM = 30; // E4
const BASS_BOTTOM = 18;   // G2
// Armaduras (posiciones en clave de sol; en fa, 14 menos).
const SHARP_POS = [38, 35, 39, 36, 33, 37, 34];
const FLAT_POS = [34, 37, 33, 36, 32, 35, 31];

const S = 11;            // separación entre líneas del pentagrama
const W = 760;           // ancho del dibujo (más pequeño = notas más grandes)
const PER_ROW = 15;      // notas por línea (la subida tiene 15)

function el(name, attrs = {}, text) {
  const e = document.createElementNS(SVG, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Posición diatónica de una nota escrita (letra de su nombre + su octava). */
function diaPos(n) {
  const letter = (n.name || 'C')[0];
  const oct = Math.floor((n.midi - NATURAL[letter] + 6) / 12) - 1;
  return LETTERS.indexOf(letter) + 7 * oct;
}

export class ScaleView {
  /**
   * @param {HTMLElement} container zona del pentagrama
   * @param {HTMLElement} keysEl contenedor de los 12 botones de escala
   * @param {(harmonyIndex:number)=>void} onScaleTap
   */
  constructor(container, keysEl, onScaleTap) {
    this.container = container;
    this.keysEl = keysEl;
    this.score = null;
    this.byScale = [];
    this.keys = [];
    this.cols = new Map();    // índice de evento -> <g> de esa nota (todas las manos)
    this.results = new Map(); // índice de evento -> 'ok' | 'late' | 'miss'
    this.shown = -1;
    this.hand = 'rh';
    this.stats = null;
    this.currentCol = null;
    keysEl.addEventListener('click', (e) => {
      const b = e.target.closest ? e.target.closest('.sv-key') : null;
      if (b) onScaleTap(Number(b.dataset.h));
    });
  }

  static scaleTitle(symbol) {
    return (NAMES_ES[symbol[0]] || symbol[0]) + symbol.slice(1) + ' mayor';
  }

  load(score) {
    this.container.textContent = '';
    this.keysEl.textContent = '';
    this.cols.clear();
    this.results.clear();
    this.keys = [];
    this.byScale = [];
    this.shown = -1;
    this.currentCol = null;
    this.score = score;
    if (!score) return;
    for (const ev of score.events) {
      if (ev.harmonyIndex < 0) continue;
      (this.byScale[ev.harmonyIndex] = this.byScale[ev.harmonyIndex] || []).push(ev);
    }
    score.harmonies.forEach((h) => {
      const b = document.createElement('button');
      b.className = 'sv-key';
      b.dataset.h = String(h.index);
      b.textContent = h.symbol;
      b.title = ScaleView.scaleTitle(h.symbol);
      this.keysEl.appendChild(b);
      this.keys[h.index] = b;
    });
    this.staffBox = document.createElement('div');
    this.staffBox.className = 'sv-staff';
    this.container.append(this.staffBox);
    this._showScale(0, true);
  }

  /** Mano que se practica: 'rh' | 'lh' | 'both' (qué pentagramas se ven). */
  setHand(hand) {
    if (hand === this.hand) return;
    this.hand = hand;
    if (this.score && this.shown >= 0) this._showScale(this.shown, true);
  }

  _showScale(h, force = false) {
    if (!this.score || (h === this.shown && !force)) return;
    this.shown = h;
    this.keys.forEach((k, i) => k && k.classList.toggle('current', i === h));
    this._draw(this.byScale[h] || []);
  }

  // ---------- Dibujo del pentagrama ----------
  // Sin cambios de clave dentro de un pentagrama (decisión del usuario): cada
  // mano tiene su clave de sol y/o de fa según las notas que use (desde C4,
  // sol; por debajo, fa), en pentagramas separados. Líneas grises entre manos
  // y entre la subida y la bajada.
  _draw(evs) {
    this.staffBox.textContent = '';
    this.cols.clear();
    this.currentCol = null;
    if (!evs.length) return;
    const names = evs.slice(0, 7).map((ev) => (ev.notes[0].name || ''));
    const sharps = names.filter((n) => n.includes('♯')).length;
    const flats = names.filter((n) => n.includes('♭')).length;
    const keyCount = Math.max(sharps, flats);
    const keyPos = sharps ? SHARP_POS : FLAT_POS;
    const x0 = 70 + keyCount * 11 + 12;
    const step = (W - x0 - 18) / PER_ROW;
    const hands = [];
    if (this.hand !== 'lh') hands.push({ key: 'r', pick: (ev) => ev.notes.find((n) => n.staff === 1) });
    if (this.hand !== 'rh') hands.push({ key: 'l', pick: (ev) => ev.notes.find((n) => n.staff >= 2) });

    const svg = el('svg', { class: 'sv-svg', preserveAspectRatio: 'xMidYMin meet' });
    let y = 4;
    const rows = [evs.slice(0, PER_ROW), evs.slice(PER_ROW)];
    rows.forEach((row, ri) => {
      if (ri > 0) { svg.appendChild(el('line', { class: 'sv-sep', x1: 4, x2: W - 4, y1: y + 4, y2: y + 4 })); y += 12; }
      // Columnas (una por nota) para el resaltado y los colores.
      const cols = row.map((ev, i) => ({ ev, x: x0 + step * (i + 0.5) }));
      const rowTop = y;
      const staves = [];
      hands.forEach((hand, hi) => {
        // Notas de esta mano repartidas entre sol (C4 o más) y fa (por debajo).
        const notes = cols.map((c) => {
          const n = hand.pick(c.ev);
          if (!n) return null;
          let pos = diaPos(n);
          const treble = n.midi >= 60;
          let ottava = false;
          if (treble && hand.key === 'r' && pos >= 43) { ottava = true; pos -= 7; }
          return { n, pos, treble, ottava };
        });
        const groups = [
          { clef: 'treble', bottom: TREBLE_BOTTOM, list: notes.map((d) => (d && d.treble ? d : null)) },
          { clef: 'bass', bottom: BASS_BOTTOM, list: notes.map((d) => (d && !d.treble ? d : null)) },
        ].filter((g) => g.list.some(Boolean));
        if (hi > 0 && groups.length) { staves.push({ sep: true }); }
        for (const g of groups) staves.push({ ...g, hand: hand.key });
      });
      // Colocar cada pentagrama según el alcance de sus notas y dedos.
      for (const st of staves) {
        if (st.sep) { st.y = y + 6; y += 14; continue; }
        let lo = st.bottom - 2;
        let hi = st.bottom + 10;
        for (const d of st.list) if (d) { lo = Math.min(lo, d.pos - (st.hand === 'l' ? 9 : 2)); hi = Math.max(hi, d.pos + (st.hand === 'r' ? 10 : 2)); }
        const above = (hi - (st.bottom + 8)) * (S / 2) + (st.hand === 'r' ? 10 : 2);
        const below = (st.bottom - lo) * (S / 2) + (st.hand === 'l' ? 12 : 2);
        st.top = y + Math.max(above, 6);
        st.bottomY = st.top + 4 * S;
        y = st.bottomY + Math.max(below, 6) + 4;
      }
      const rowBottom = y;
      cols.forEach((c) => {
        const g = el('g', { class: 'sv-col', 'data-ev': c.ev.index });
        g.appendChild(el('rect', { class: 'sv-band', x: c.x - step / 2 + 1, y: rowTop, width: step - 2, height: rowBottom - rowTop, rx: 6 }));
        c.g = g;
        svg.appendChild(g);
        this.cols.set(c.ev.index, g);
        const res = this.results.get(c.ev.index);
        if (res) g.classList.add('res-' + res);
      });
      let first = true;
      for (const st of staves) {
        if (st.sep) { svg.appendChild(el('line', { class: 'sv-sep sv-sep-hand', x1: 40, x2: W - 40, y1: st.y, y2: st.y })); continue; }
        this._drawStaff(svg, st, cols, keyCount, keyPos, step, first ? ri : -1);
        first = false;
      }
      y += 6;
    });
    svg.setAttribute('viewBox', `0 0 ${W} ${Math.ceil(y)}`);
    this.staffBox.appendChild(svg);
  }

  _drawStaff(svg, st, cols, keyCount, keyPos, step, rowLabel) {
    const yOf = (pos) => st.bottomY - (pos - st.bottom) * (S / 2);
    for (let i = 0; i < 5; i++) svg.appendChild(el('line', { class: 'sv-line', x1: 8, x2: W - 8, y1: st.top + i * S, y2: st.top + i * S }));
    svg.appendChild(el('line', { class: 'sv-line', x1: 8, x2: 8, y1: st.top, y2: st.bottomY }));
    svg.appendChild(el('line', { class: 'sv-line', x1: W - 8, x2: W - 8, y1: st.top, y2: st.bottomY }));
    const treble = st.clef === 'treble';
    svg.appendChild(el('text', { class: 'sv-clef', x: 12, y: treble ? st.bottomY + 9 : st.top + 3 * S + 3, style: `font-size:${treble ? 78 : 52}px` }, treble ? '𝄞' : '𝄢'));
    const keyOff = treble ? 0 : -14;
    for (let k = 0; k < keyCount; k++) {
      svg.appendChild(el('text', { class: 'sv-acc', x: 70 + k * 11, y: yOf(keyPos[k] + keyOff) + 5 }, keyPos === SHARP_POS ? '♯' : '♭'));
    }
    if (rowLabel >= 0) svg.appendChild(el('text', { class: 'sv-rowlabel', x: 12, y: st.top - 8 }, rowLabel === 0 ? 'Sube' : 'Baja'));
    let ottavaStart = null;
    st.list.forEach((d, i) => {
      const c = cols[i];
      if (!d) {
        if (ottavaStart !== null) this._ottava(svg, st, ottavaStart, c.x - step + 8), ottavaStart = null;
        return;
      }
      const yN = yOf(d.pos);
      for (let p = st.bottom - 2; p >= d.pos; p -= 2) svg.appendChild(el('line', { class: 'sv-line', x1: c.x - 10, x2: c.x + 10, y1: yOf(p), y2: yOf(p) }));
      for (let p = st.bottom + 10; p <= d.pos; p += 2) svg.appendChild(el('line', { class: 'sv-line', x1: c.x - 10, x2: c.x + 10, y1: yOf(p), y2: yOf(p) }));
      const up = d.pos < st.bottom + 4;
      c.g.appendChild(el('ellipse', { class: 'sv-head', cx: c.x, cy: yN, rx: 6.6, ry: 4.8, transform: `rotate(-20 ${c.x} ${yN})` }));
      const sx = up ? c.x + 6 : c.x - 6;
      const sy2 = up ? yN - 3.4 * S : yN + 3.4 * S;
      c.g.appendChild(el('line', { class: 'sv-stem', x1: sx, x2: sx, y1: yN, y2: sy2 }));
      if (d.n.finger != null) {
        const fy = st.hand === 'r'
          ? Math.min(st.top - 6, (up ? sy2 : yN) - 9)
          : Math.max(st.bottomY + 16, (up ? yN : sy2) + 16);
        c.g.appendChild(el('text', { class: 'sv-finger ' + (st.hand === 'r' ? 'rh' : 'lh'), x: c.x, y: fy }, String(d.n.finger)));
      }
      if (d.ottava && ottavaStart === null) ottavaStart = c.x;
      const next = st.list[i + 1];
      if (ottavaStart !== null && (!next || !next.ottava)) {
        this._ottava(svg, st, ottavaStart, d.ottava ? c.x + 8 : c.x - step + 8);
        ottavaStart = null;
      }
    });
  }

  _ottava(svg, st, x1, x2) {
    const yo = st.top - 30;
    svg.appendChild(el('text', { class: 'sv-8va', x: x1 - 8, y: yo }, '8va'));
    svg.appendChild(el('line', { class: 'sv-8va-line', x1: x1 + 18, x2, y1: yo - 4, y2: yo - 4 }));
    svg.appendChild(el('line', { class: 'sv-8va-line', x1: x2, x2, y1: yo - 4, y2: yo + 4 }));
  }

  /** @param {{index:number, harmonyIndex:number}|null} ev */
  setCurrent(ev) {
    if (ev && ev.harmonyIndex >= 0) this._showScale(ev.harmonyIndex);
    const col = ev ? this.cols.get(ev.index) || null : null;
    if (col !== this.currentCol) {
      this.currentCol?.classList.remove('current');
      col?.classList.add('current');
      this.currentCol = col;
    }
  }

  setResult(eventIndex, result) {
    this.results.set(eventIndex, result);
    const g = this.cols.get(eventIndex);
    if (g) {
      g.classList.remove('res-ok', 'res-late', 'res-miss');
      g.classList.add('res-' + result);
    }
  }

  clearResults() {
    this.results.clear();
    for (const g of this.cols.values()) g.classList.remove('res-ok', 'res-late', 'res-miss');
  }

  /** Marca las escalas del bucle (por sus compases); null lo quita. */
  setLoop(measures) {
    const set = measures ? new Set(measures) : null;
    this.byScale.forEach((evs, h) => {
      const k = this.keys[h];
      if (!k) return;
      const inside = !!set && evs.some((ev) => set.has(ev.measureIndex));
      k.classList.toggle('in-loop', inside);
      k.classList.toggle('loop-out', !!set && !inside);
    });
  }

  /**
   * Estadísticas por escala: color en su botón (amarillo ≥ 85 %, verde ≥ 95 %
   * de Real) y «Exacto / Real» de la escala actual junto al título.
   * @param {Map<number,{exact:number, real:number}>|null} stats
   */
  setStats(stats) {
    this.stats = stats;
    this.keys.forEach((k, h) => {
      if (!k) return;
      const s = stats && stats.get(h);
      const r = s ? Math.round(s.real) : -1;
      k.classList.toggle('stat-good', r >= 85 && r < 95);
      k.classList.toggle('stat-great', r >= 95);
      k.classList.toggle('stat-low', r >= 0 && r < 85);
      k.title = ScaleView.scaleTitle(k.textContent) + (s ? ` · Exacto ${Math.round(s.exact)}% · Real ${r}%` : '');
    });
  }

  fit() {}
}
