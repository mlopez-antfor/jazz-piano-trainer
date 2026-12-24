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
    this.title = document.createElement('div');
    this.title.className = 'sv-title';
    this.staffBox = document.createElement('div');
    this.staffBox.className = 'sv-staff';
    this.container.append(this.title, this.staffBox);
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
    this._renderTitle();
    this._draw(this.byScale[h] || []);
  }

  _renderTitle() {
    const h = this.shown;
    const sym = this.score.harmonies[h] ? this.score.harmonies[h].symbol : '';
    this.title.textContent = sym ? `${sym} · ${ScaleView.scaleTitle(sym)}` : '';
    const s = this.stats && this.stats.get(h);
    if (s) {
      const st = document.createElement('span');
      const r = Math.round(s.real);
      st.className = 'sv-title-stat ls-stat' + (r >= 95 ? ' great' : r >= 85 ? ' good' : '');
      st.textContent = `Exacto ${Math.round(s.exact)}% · Real ${r}%`;
      this.title.appendChild(st);
    }
  }

  // ---------- Dibujo del pentagrama ----------
  _draw(evs) {
    this.staffBox.textContent = '';
    this.cols.clear();
    this.currentCol = null;
    if (!evs.length) return;
    const showR = this.hand !== 'lh';
    const showL = this.hand !== 'rh';
    // Armadura a partir de las 7 primeras notas.
    const names = evs.slice(0, 7).map((ev) => (ev.notes[0].name || ''));
    const sharps = names.filter((n) => n.includes('♯')).length;
    const flats = names.filter((n) => n.includes('♭')).length;
    const keyCount = Math.max(sharps, flats);
    const keyPos = sharps ? SHARP_POS : FLAT_POS;
    const x0 = 70 + keyCount * 11 + 12;
    const step = (W - x0 - 18) / PER_ROW;
    const rows = [evs.slice(0, PER_ROW), evs.slice(PER_ROW)];

    // Datos de cada nota: posición, clave (izquierda), 8va (derecha).
    const prep = (ev) => {
      const rh = ev.notes.find((n) => n.staff === 1);
      const lh = ev.notes.find((n) => n.staff >= 2);
      const out = { ev };
      if (rh) {
        let p = diaPos(rh);
        const ottava = p >= 43; // de D6 hacia arriba, una octava más abajo con 8va
        if (ottava) p -= 7;
        out.r = { n: rh, pos: p, ottava };
      }
      if (lh) {
        const treble = lh.midi >= 60; // la izquierda pasa a clave de sol desde C4
        out.l = { n: lh, pos: diaPos(lh), treble };
      }
      return out;
    };

    // Altura de cada pentagrama según sus notas (líneas adicionales y dedos).
    const extent = (items, bottom, key) => {
      let lo = bottom - 4;
      let hi = bottom + 12;
      for (const it of items) {
        const d = it[key];
        if (!d) continue;
        const b = key === 'l' && d.treble ? TREBLE_BOTTOM : bottom;
        const rel = d.pos - b + bottom; // posición relativa a la clave del pentagrama
        lo = Math.min(lo, rel - 4);
        hi = Math.max(hi, rel + 8);
      }
      return { lo, hi };
    };

    const svg = el('svg', { class: 'sv-svg', preserveAspectRatio: 'xMidYMin meet' });
    let y = 6;
    rows.forEach((row, ri) => {
      const items = row.map(prep);
      const staves = [];
      if (showR) staves.push({ key: 'r', bottom: TREBLE_BOTTOM, clef: '𝄞', ext: extent(items, TREBLE_BOTTOM, 'r') });
      if (showL) staves.push({ key: 'l', bottom: BASS_BOTTOM, clef: '𝄢', ext: extent(items, BASS_BOTTOM, 'l') });
      const layout = [];
      for (const st of staves) {
        const above = (st.ext.hi - (st.bottom + 8)) * (S / 2) + (st.key === 'r' ? 20 : 4);
        const below = (st.bottom - st.ext.lo) * (S / 2) + (st.key === 'l' ? 22 : 6);
        const top = y + above;
        const bottomY = top + 4 * S;
        layout.push({ ...st, top, bottomY });
        y = bottomY + below + 6;
      }
      // Columnas resaltables: una por nota, de arriba abajo de la línea.
      const rowTop = layout[0].top - 30;
      const rowBottom = layout[layout.length - 1].bottomY + 36;
      items.forEach((it, i) => {
        const x = x0 + step * (i + 0.5);
        const g = el('g', { class: 'sv-col', 'data-ev': it.ev.index });
        g.appendChild(el('rect', { class: 'sv-band', x: x - step / 2 + 1, y: rowTop, width: step - 2, height: rowBottom - rowTop, rx: 6 }));
        it.g = g;
        it.x = x;
        svg.appendChild(g);
        this.cols.set(it.ev.index, g);
        const res = this.results.get(it.ev.index);
        if (res) g.classList.add('res-' + res);
      });
      for (const st of layout) this._drawStaff(svg, st, items, keyCount, keyPos, x0, step, ri);
      y += 12;
    });
    svg.setAttribute('viewBox', `0 0 ${W} ${Math.ceil(y)}`);
    this.staffBox.appendChild(svg);
  }

  _drawStaff(svg, st, items, keyCount, keyPos, x0, step, rowIndex) {
    const yOf = (pos, bottom) => st.bottomY - (pos - bottom) * (S / 2);
    for (let i = 0; i < 5; i++) svg.appendChild(el('line', { class: 'sv-line', x1: 8, x2: W - 8, y1: st.top + i * S, y2: st.top + i * S }));
    svg.appendChild(el('line', { class: 'sv-line', x1: 8, x2: 8, y1: st.top, y2: st.bottomY }));
    svg.appendChild(el('line', { class: 'sv-line', x1: W - 8, x2: W - 8, y1: st.top, y2: st.bottomY }));
    // Clave y armadura
    const clefY = st.key === 'r' ? st.bottomY + 9 : st.top + 3 * S + 3;
    svg.appendChild(el('text', { class: 'sv-clef', x: 12, y: clefY, style: `font-size:${st.key === 'r' ? 78 : 52}px` }, st.clef));
    const keyOff = st.key === 'r' ? 0 : -14;
    for (let k = 0; k < keyCount; k++) {
      const p = keyPos[k] + keyOff;
      svg.appendChild(el('text', { class: 'sv-acc', x: 70 + k * 11, y: yOf(p, st.bottom) + 5 }, keyPos === SHARP_POS ? '♯' : '♭'));
    }
    if (st.key === 'r') svg.appendChild(el('text', { class: 'sv-rowlabel', x: 14, y: st.top - 14 }, rowIndex === 0 ? 'Sube' : 'Baja'));

    let inTreble = false; // izquierda: clave de sol en curso
    let ottavaStart = null;
    items.forEach((it, i) => {
      const d = it[st.key];
      if (!d) return;
      if (st.key === 'l') {
        if (d.treble !== inTreble) {
          // Cambio de clave entre esta nota y la anterior.
          inTreble = d.treble;
          svg.appendChild(el('text', { class: 'sv-clef sv-clef-small', x: it.x - step * 0.7, y: inTreble ? st.bottomY + 6 : st.top + 3 * S + 2, style: `font-size:${inTreble ? 52 : 36}px` }, inTreble ? '𝄞' : '𝄢'));
        }
      }
      // Posición en el pentagrama dibujado (las líneas son las mismas).
      const pos = st.key === 'l' && inTreble ? d.pos - TREBLE_BOTTOM + st.bottom : d.pos;
      const yN = yOf(pos, st.bottom);
      // Líneas adicionales
      for (let p = st.bottom - 2; p >= pos; p -= 2) svg.appendChild(el('line', { class: 'sv-line', x1: it.x - 10, x2: it.x + 10, y1: yOf(p, st.bottom), y2: yOf(p, st.bottom) }));
      for (let p = st.bottom + 10; p <= pos; p += 2) svg.appendChild(el('line', { class: 'sv-line', x1: it.x - 10, x2: it.x + 10, y1: yOf(p, st.bottom), y2: yOf(p, st.bottom) }));
      // Cabeza y plica
      const mid = st.bottom + 4;
      const up = pos < mid;
      it.g.appendChild(el('ellipse', { class: 'sv-head', cx: it.x, cy: yN, rx: 6.6, ry: 4.8, transform: `rotate(-20 ${it.x} ${yN})` }));
      const sx = up ? it.x + 6 : it.x - 6;
      const sy2 = up ? yN - 3.4 * S : yN + 3.4 * S;
      it.g.appendChild(el('line', { class: 'sv-stem', x1: sx, x2: sx, y1: yN, y2: sy2 }));
      // Digitación: derecha encima, izquierda debajo.
      if (d.n.finger != null) {
        const fy = st.key === 'r'
          ? Math.min(st.top - 6, (up ? sy2 : yN) - 9)
          : Math.max(st.bottomY + 18, (up ? yN : sy2) + 17);
        it.g.appendChild(el('text', { class: 'sv-finger ' + (st.key === 'r' ? 'rh' : 'lh'), x: it.x, y: fy }, String(d.n.finger)));
      }
      // 8va (derecha)
      if (st.key === 'r') {
        if (d.ottava && ottavaStart === null) ottavaStart = it.x;
        const next = items[i + 1] && items[i + 1].r;
        if (ottavaStart !== null && (!d.ottava || !next || !next.ottava)) {
          const x2 = d.ottava ? it.x + 8 : it.x - step + 8;
          const yo = st.top - 30;
          svg.appendChild(el('text', { class: 'sv-8va', x: ottavaStart - 8, y: yo }, '8va'));
          svg.appendChild(el('line', { class: 'sv-8va-line', x1: ottavaStart + 18, x2: x2, y1: yo - 4, y2: yo - 4 }));
          svg.appendChild(el('line', { class: 'sv-8va-line', x1: x2, x2: x2, y1: yo - 4, y2: yo + 4 }));
          ottavaStart = null;
        }
      }
    });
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
    if (this.score && this.shown >= 0) this._renderTitle();
  }

  fit() {}
}
