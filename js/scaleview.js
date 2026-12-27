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
const FROW = 15;         // separación entre filas de dedos (acordes)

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
    this.quality = 'mayor'; // nombre de la escala del ejercicio (para los textos)
    // Imágenes de digitación (botón Pentagrama/Imágenes): imageFor(símbolo,
    // 'RH'|'LH', 'ASC'|'DESC') da la dirección de la imagen o null.
    this.imageMode = false;
    this.imageFor = null;
    // fingerMark(símbolo, 'RH'|'LH'): true si la digitación difiere de la imagen
    // (se pone un * al principio de esa fila de dedos).
    this.fingerMark = null;
    // rowSplit(nº de eventos): reparto en líneas (p. ej. [3, 3]); null = subida | bajada.
    this.rowSplit = null;
    this.rowLabels = null;
    this.fixedClefs = null; // () => true: derecha siempre en sol, izquierda en fa // () => ['Tipo A', 'Tipo B'] (por defecto Sube / Baja)
    this.dir = 'ASC';
    this.imgKey = '';
    this.stats = null;
    this.currentCol = null;
    keysEl.addEventListener('click', (e) => {
      const b = e.target.closest ? e.target.closest('.sv-key') : null;
      if (b) onScaleTap(Number(b.dataset.h));
    });
  }

  /** «Mi♭ mayor», «Do dórico»… (quality: nombre de la escala del ejercicio). */
  static scaleTitle(symbol, quality = 'mayor') {
    return (NAMES_ES[symbol[0]] || symbol[0]) + symbol.slice(1) + (quality ? ' ' + quality : '');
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
      b.title = ScaleView.scaleTitle(h.symbol, this.quality);
      this.keysEl.appendChild(b);
      this.keys[h.index] = b;
    });
    this.staffBox = document.createElement('div');
    this.staffBox.className = 'sv-staff';
    this.imgBox = document.createElement('div');
    this.imgBox.className = 'sv-images';
    this.container.append(this.staffBox, this.imgBox);
    this.dir = 'ASC';
    this.imgKey = '';
    this._applyMode();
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
    if (this.imageMode) this._applyMode();
  }

  // ---------- Imágenes de digitación ----------
  /** Pentagrama (false) o imágenes (true) en el panel. */
  setImageMode(on) {
    on = !!on;
    if (on === this.imageMode) return;
    this.imageMode = on;
    this._applyMode();
  }

  _applyMode() {
    if (!this.staffBox) return;
    // Una escala sin imágenes (p. ej. C mayor, que no las necesita) se ve en pentagrama.
    const show = this.imageMode && this._hasImages();
    this.staffBox.hidden = show;
    this.imgBox.hidden = !show;
    this.imgKey = '';
    if (show) this._drawImages();
  }

  _hasImages() {
    const h = this.score && this.score.harmonies[this.shown];
    return !!(h && this.imageFor && this.imageFor(h.symbol, 'RH', 'ASC'));
  }

  /**
   * Las imágenes de la escala actual: subida y bajada de cada mano activa.
   * Una mano: subida arriba y bajada abajo. Las dos: derecha arriba (subida |
   * bajada) e izquierda abajo. Se marca la del sentido en que se va.
   */
  _drawImages() {
    if (!this.score || this.shown < 0 || !this.score.harmonies[this.shown] || this.imgBox.hidden) return;
    const sym = this.score.harmonies[this.shown].symbol;
    const hands = [];
    if (this.hand !== 'lh') hands.push('RH');
    if (this.hand !== 'rh') hands.push('LH');
    const key = `${sym}|${hands.join()}`;
    if (key !== this.imgKey) { // otra escala o mano: se cargan; si no, solo cambia la marca
      this.imgKey = key;
      this.imgBox.textContent = '';
      this.imgBox.classList.toggle('two', hands.length === 2);
      for (const hand of hands) {
        for (const dir of ['ASC', 'DESC']) {
          const missing = () => {
            const d = document.createElement('div');
            d.className = 'sv-noimg';
            d.dataset.dir = dir;
            d.textContent = `Sin imagen: ${ScaleView.scaleTitle(sym, this.quality)} · mano ${hand === 'RH' ? 'derecha' : 'izquierda'} · ${dir === 'ASC' ? 'subida' : 'bajada'}`;
            return d;
          };
          const url = this.imageFor ? this.imageFor(sym, hand, dir) : null;
          if (!url) { this.imgBox.appendChild(missing()); continue; }
          const img = document.createElement('img');
          img.className = 'sv-img';
          img.dataset.dir = dir;
          img.alt = `${ScaleView.scaleTitle(sym, this.quality)} · ${hand} · ${dir}`;
          img.onerror = () => { if (img.isConnected) { const m = missing(); m.classList.toggle('current', img.classList.contains('current')); img.replaceWith(m); } };
          img.src = url;
          this.imgBox.appendChild(img);
        }
      }
    }
    for (const c of this.imgBox.children) c.classList.toggle('current', c.dataset.dir === this.dir);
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
    // Armadura: la del archivo (<key><fifths>); si no la trae, la de las notas de la escala.
    const harm = this.score && this.score.harmonies[evs[0].harmonyIndex];
    let keyCount, keyPos;
    if (harm && Number.isFinite(harm.fifths)) {
      keyCount = Math.abs(harm.fifths);
      keyPos = harm.fifths > 0 ? SHARP_POS : FLAT_POS;
    } else {
      const names = evs.slice(0, 7).map((ev) => (ev.notes[0].name || ''));
      const sharps = names.filter((n) => n.includes('♯')).length;
      const flats = names.filter((n) => n.includes('♭')).length;
      keyCount = Math.max(sharps, flats);
      keyPos = sharps ? SHARP_POS : FLAT_POS;
    }
    const x0 = 70 + keyCount * 11 + 12;
    // Subida en una línea y bajada en otra (la nota o el acorde de arriba, en la subida).
    const split = this.rowSplit && this.rowSplit(evs.length);
    let rows;
    if (split) { rows = []; let a = 0; for (const n of split) { rows.push(evs.slice(a, a + n)); a += n; } rows = rows.filter((r) => r.length); }
    else { const half = Math.floor(evs.length / 2) + 1; rows = [evs.slice(0, half), evs.slice(half)]; }
    const step = (W - x0 - 18) / Math.max(...rows.map((r) => r.length), 8);
    // Cada mano: sus notas de cada evento (una en las escalas, varias en los acordes).
    const hands = [];
    if (this.hand !== 'lh') hands.push({ key: 'r', pick: (ev) => ev.notes.filter((n) => n.staff === 1) });
    if (this.hand !== 'rh') hands.push({ key: 'l', pick: (ev) => ev.notes.filter((n) => n.staff >= 2) });

    const svg = el('svg', { class: 'sv-svg', preserveAspectRatio: 'xMidYMid meet' });
    let y = 4;
    rows.forEach((row, ri) => {
      if (ri > 0) { svg.appendChild(el('line', { class: 'sv-sep', x1: 4, x2: W - 4, y1: y + 4, y2: y + 4 })); y += 12; }
      // Columnas (una por nota) para el resaltado y los colores.
      const cols = row.map((ev, i) => ({ ev, x: x0 + step * (i + 0.5) }));
      const rowTop = y;
      // Nombre de cada acorde (C/E, Fm7…) encima de todo, si el archivo lo trae.
      const hasLabels = row.some((ev) => ev.label);
      if (hasLabels) y += 26;
      const staves = [];
      hands.forEach((hand, hi) => {
        // Notas de esta mano repartidas entre sol (C4 o más) y fa (por debajo).
        // Claves fijas (derecha en sol, izquierda en fa) si la vista lo pide (acordes con fundamental).
        const fixed = !!(this.fixedClefs && this.fixedClefs());
        // Por columna, las notas de grave a agudo; 8va para todo el acorde si lo de arriba es muy agudo.
        const notes = cols.map((c) => {
          const ns = hand.pick(c.ev).slice().sort((a, b) => a.midi - b.midi);
          if (!ns.length) return null;
          const top = ns[ns.length - 1];
          const ott = hand.key === 'r' && top.midi >= 60 && diaPos(top) >= 43;
          // Un acorde va entero en un pentagrama: en sol si llega al Do central (con líneas adicionales abajo).
          return ns.map((n) => {
            const treble = fixed ? hand.key === 'r' : ns.length > 1 ? top.midi >= 60 : n.midi >= 60;
            const ottava = ott && treble;
            return { n, pos: diaPos(n) - (ottava ? 7 : 0), treble, ottava };
          });
        });
        const pickClef = (treble) => notes.map((arr) => {
          const t = arr ? arr.filter((d) => d.treble === treble) : [];
          return t.length ? t : null;
        });
        const groups = [
          { clef: 'treble', bottom: TREBLE_BOTTOM, list: pickClef(true) },
          { clef: 'bass', bottom: BASS_BOTTOM, list: pickClef(false) },
        ].filter((g) => g.list.some(Boolean));
        if (hi > 0 && groups.length) { staves.push({ sep: true }); }
        // Filas de dedos: tantas como notas con digitación en un mismo acorde (0 = sin fila).
        const rowsF = Math.max(0, ...notes.map((arr) => (arr ? arr.filter((d) => d.n.finger != null).length : 0)));
        for (const g of groups) staves.push({ ...g, hand: hand.key, fingerRows: rowsF });
      });
      // Colocar los pentagramas. Misma mano: sol y fa a la distancia de un
      // sistema de piano (entre la última línea de sol y la primera de fa,
      // dos espacios: el Do central en su línea adicional). Manos distintas:
      // más separadas. Los dedos van en una fila por mano: la derecha encima
      // de su pentagrama de arriba, la izquierda debajo del de abajo.
      const reach = (st) => {
        let hi = st.bottom + 8;
        let lo = st.bottom;
        let ottava = false;
        for (const arr of st.list) if (arr) {
          if (arr.some((d) => d.ottava)) ottava = true;
          const lowP = arr[0].pos, highP = arr[arr.length - 1].pos;
          const up = (lowP + highP) / 2 < st.bottom + 4;
          hi = Math.max(hi, highP + (up ? 7 : 1));
          lo = Math.min(lo, lowP - (up ? 1 : 7));
        }
        return { hi, lo, ottava };
      };
      let prev = null;
      for (const st of staves) {
        if (st.sep) { st.y = y + 16; y += 32; prev = null; continue; }
        const r = reach(st);
        const sameHand = prev && prev.hand === st.hand;
        // Encima: líneas adicionales y plicas, la fila de dedos (derecha) y el 8va.
        const above = (r.hi - (st.bottom + 8)) * (S / 2) + (!sameHand && st.hand === 'r' && st.fingerRows ? 26 + (st.fingerRows - 1) * FROW : 4) + (r.ottava ? 22 : 0);
        st.top = sameHand ? prev.bottomY + 2 * S : y + Math.max(above, 4);
        st.bottomY = st.top + 4 * S;
        st.lowY = st.bottomY + (st.bottom - r.lo) * (S / 2); // lo más bajo que dibuja
        st.highY = st.top - (r.hi - (st.bottom + 8)) * (S / 2);
        y = Math.max(st.bottomY, st.lowY) + 6;
        prev = st;
        const isLastOfHand = (() => { const i = staves.indexOf(st); const n = staves[i + 1]; return !n || n.sep || n.hand !== st.hand; })();
        if (isLastOfHand && st.hand === 'l') y += st.fingerRows ? 22 + (st.fingerRows - 1) * FROW : 4; // filas de dedos de la izquierda
      }
      // Fila de dedos de cada mano.
      for (const hand of ['r', 'l']) {
        const mine = staves.filter((st) => !st.sep && st.hand === hand);
        if (!mine.length) continue;
        const laneY = hand === 'r'
          ? Math.min(mine[0].top - 8, mine[0].highY - 10)
          : Math.max(mine[mine.length - 1].bottomY + 18, ...mine.map((st) => st.lowY + 16));
        for (const st of mine) st.laneY = laneY;
        const sym = this.score && this.score.harmonies[evs[0].harmonyIndex] ? this.score.harmonies[evs[0].harmonyIndex].symbol : '';
        if (this.fingerMark && this.fingerMark(sym, hand === 'r' ? 'RH' : 'LH')) {
          const t = el('text', { class: 'sv-finger sv-fmark ' + (hand === 'r' ? 'rh' : 'lh'), x: x0 - 4, y: laneY });
          t.textContent = '*';
          const tt = el('title', {}); tt.textContent = 'La digitación de la imagen es distinta'; t.appendChild(tt);
          svg.appendChild(t);
        }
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
        if (c.ev.label) g.appendChild(el('text', { class: 'sv-label', x: c.x, y: rowTop + 19 }, c.ev.label));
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
    const labels = (this.rowLabels && this.rowLabels()) || ['Sube', 'Baja'];
    if (rowLabel >= 0 && labels[rowLabel]) svg.appendChild(el('text', { class: 'sv-rowlabel', x: 12, y: st.top - 8 }, labels[rowLabel]));
    let ottavaStart = null;
    st.list.forEach((arr, i) => {
      const c = cols[i];
      if (!arr) {
        if (ottavaStart !== null) this._ottava(svg, st, ottavaStart, c.x - step + 8), ottavaStart = null;
        return;
      }
      const lowP = arr[0].pos, highP = arr[arr.length - 1].pos;
      for (let p = st.bottom - 2; p >= lowP; p -= 2) svg.appendChild(el('line', { class: 'sv-line', x1: c.x - 10, x2: c.x + 10, y1: yOf(p), y2: yOf(p) }));
      for (let p = st.bottom + 10; p <= highP; p += 2) svg.appendChild(el('line', { class: 'sv-line', x1: c.x - 10, x2: c.x + 10, y1: yOf(p), y2: yOf(p) }));
      const up = (lowP + highP) / 2 < st.bottom + 4;
      const whole = (c.ev.durQ || 1) >= 4; // redonda: cabeza hueca y sin plica
      for (const d of arr) {
        const yN = yOf(d.pos);
        c.g.appendChild(el('ellipse', { class: 'sv-head' + (whole ? ' whole' : ''), cx: c.x, cy: yN, rx: whole ? 7.4 : 6.6, ry: whole ? 5 : 4.8, transform: `rotate(-20 ${c.x} ${yN})` }));
      }
      if (!whole) {
        const sx = up ? c.x + 6 : c.x - 6;
        const sy1 = up ? yOf(lowP) : yOf(highP);
        const sy2 = up ? yOf(highP) - 3.4 * S : yOf(lowP) + 3.4 * S;
        c.g.appendChild(el('line', { class: 'sv-stem', x1: sx, x2: sx, y1: sy1, y2: sy2 }));
      }
      // Dedos: el de la nota más aguda arriba. Derecha: filas hacia arriba desde laneY; izquierda, hacia abajo.
      arr.forEach((d, k) => {
        if (d.n.finger == null) return;
        const y = st.hand === 'r' ? st.laneY - k * FROW : st.laneY + (arr.length - 1 - k) * FROW;
        // El pulgar, resaltado: en lugar del 1, el nombre de la nota en rojo (decisión del usuario).
        const thumb = d.n.finger === 1 && d.n.name;
        c.g.appendChild(el('text', { class: 'sv-finger ' + (st.hand === 'r' ? 'rh' : 'lh') + (thumb ? ' thumb' : ''), x: c.x, y }, thumb ? d.n.name : String(d.n.finger)));
      });
      const ott = arr.some((d) => d.ottava);
      if (ott && ottavaStart === null) ottavaStart = c.x;
      const next = st.list[i + 1];
      if (ottavaStart !== null && (!next || !next.some((d) => d.ottava))) {
        this._ottava(svg, st, ottavaStart, ott ? c.x + 8 : c.x - step + 8);
        ottavaStart = null;
      }
    });
  }

  _ottava(svg, st, x1, x2) {
    // Encima de la fila de dedos; sin dedos, justo encima de la nota más alta.
    const yo = st.fingerRows
      ? (st.laneY != null ? Math.min(st.laneY - (st.hand === 'r' ? (st.fingerRows - 1) * FROW : 0), st.top) : st.top) - 20
      : Math.min(st.highY, st.top) - 12;
    svg.appendChild(el('text', { class: 'sv-8va', x: x1 - 8, y: yo }, '8va'));
    svg.appendChild(el('line', { class: 'sv-8va-line', x1: x1 + 18, x2, y1: yo - 4, y2: yo - 4 }));
    svg.appendChild(el('line', { class: 'sv-8va-line', x1: x2, x2, y1: yo - 4, y2: yo + 4 }));
  }

  /** @param {{index:number, harmonyIndex:number}|null} ev */
  setCurrent(ev) {
    if (ev && ev.harmonyIndex >= 0) {
      // Sentido: hasta la nota de arriba (la mitad de la escala), subida; después, bajada.
      const evs = this.byScale[ev.harmonyIndex] || [];
      const pos = evs.length ? ev.index - evs[0].index : 0;
      this.dir = pos <= Math.floor(evs.length / 2) ? 'ASC' : 'DESC';
      this._showScale(ev.harmonyIndex);
      if (this.imageMode) this._drawImages();
    }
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
   * de Exacto); el Exacto, en el texto emergente del botón.
   * @param {Map<number,{exact:number}>|null} stats
   */
  setStats(stats) {
    this.stats = stats;
    this.keys.forEach((k, h) => {
      if (!k) return;
      const s = stats && stats.get(h);
      const r = s ? Math.round(s.exact) : -1;
      k.classList.toggle('stat-good', r >= 85 && r < 95);
      k.classList.toggle('stat-great', r >= 95);
      k.classList.toggle('stat-low', r >= 0 && r < 85);
      k.title = ScaleView.scaleTitle(k.textContent, this.quality) + (s ? ` · Exacto ${r}%` : '');
    });
  }

  fit() {}
}
