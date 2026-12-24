// Vista del modo Escalas (ocupa el sitio del lead sheet).
//   Arriba: la escala actual, nota a nota (subida y bajada), con la
//   digitación de la mano derecha encima y la de la izquierda debajo.
//   Abajo: una casilla por escala (las 12 tonalidades) para saltar a ella,
//   elegir el bucle y ver sus estadísticas.
// Misma interfaz que LeadSheet (load, setCurrent, setResult, clearResults,
// setLoop, setStats, fit) para que main.js las use igual. Los resultados van
// por índice de evento (cada nota), no por cifrado.

const NAMES_ES = { C: 'Do', D: 'Re', E: 'Mi', F: 'Fa', G: 'Sol', A: 'La', B: 'Si' };

export class ScaleView {
  /**
   * @param {HTMLElement} container
   * @param {(harmonyIndex:number)=>void} onScaleTap
   */
  constructor(container, onScaleTap) {
    this.container = container;
    this.onScaleTap = onScaleTap;
    this.score = null;
    this.byScale = [];    // harmonyIndex -> eventos de esa escala (todas las manos)
    this.cells = new Map(); // índice de evento -> celda (solo la escala visible)
    this.tiles = [];      // harmonyIndex -> casilla
    this.results = new Map(); // índice de evento -> 'ok' | 'late' | 'miss'
    this.shown = -1;      // escala que se está mostrando
    this.currentCell = null;
    container.addEventListener('click', (e) => {
      const t = e.target.closest ? e.target.closest('.sv-tile') : null;
      if (t) onScaleTap(Number(t.dataset.h));
    });
  }

  load(score) {
    this.container.textContent = '';
    this.cells.clear();
    this.results.clear();
    this.tiles = [];
    this.byScale = [];
    this.shown = -1;
    this.currentCell = null;
    this.score = score;
    if (!score) return;
    for (const ev of score.events) {
      if (ev.harmonyIndex < 0) continue;
      (this.byScale[ev.harmonyIndex] = this.byScale[ev.harmonyIndex] || []).push(ev);
    }
    const head = document.createElement('div');
    head.className = 'sv-head';
    this.title = document.createElement('div');
    this.title.className = 'sv-title';
    head.appendChild(this.title);
    this.scaleBox = document.createElement('div');
    this.scaleBox.className = 'sv-scale';
    const keys = document.createElement('div');
    keys.className = 'sv-keys';
    score.harmonies.forEach((h) => {
      const t = document.createElement('div');
      t.className = 'sv-tile';
      t.dataset.h = String(h.index);
      const n = document.createElement('span');
      n.className = 'sv-tile-name';
      n.textContent = h.symbol;
      t.appendChild(n);
      keys.appendChild(t);
      this.tiles[h.index] = t;
    });
    this.container.append(head, this.scaleBox, keys);
    this._showScale(0);
  }

  /** Nombre en español de la escala: «C» -> «Do mayor», «B♭» -> «Si♭ mayor». */
  static scaleTitle(symbol) {
    return (NAMES_ES[symbol[0]] || symbol[0]) + symbol.slice(1) + ' mayor';
  }

  _showScale(h) {
    if (h === this.shown || !this.score) return;
    this.shown = h;
    this.cells.clear();
    this.currentCell = null;
    this.scaleBox.textContent = '';
    const evs = this.byScale[h] || [];
    const sym = this.score.harmonies[h] ? this.score.harmonies[h].symbol : '';
    this.title.textContent = sym ? `${sym} · ${ScaleView.scaleTitle(sym)}` : '';
    // La nota más aguda separa la subida de la bajada.
    const rhPitch = (ev) => Math.max(...ev.notes.map((n) => n.midi));
    let top = 0;
    evs.forEach((ev, i) => { if (rhPitch(ev) > rhPitch(evs[top])) top = i; });
    const rows = [evs.slice(0, top + 1), evs.slice(top + 1)];
    rows.forEach((list, r) => {
      const row = document.createElement('div');
      row.className = 'sv-row';
      const lab = document.createElement('span');
      lab.className = 'sv-row-label';
      lab.textContent = r === 0 ? 'Sube' : 'Baja';
      row.appendChild(lab);
      for (const ev of list) {
        const rh = ev.notes.find((n) => n.staff === 1) || ev.notes[0];
        const lh = ev.notes.find((n) => n.staff >= 2);
        const cell = document.createElement('div');
        cell.className = 'sv-note';
        cell.dataset.ev = String(ev.index);
        const f1 = document.createElement('span');
        f1.className = 'sv-f sv-f-rh';
        f1.textContent = rh && rh.finger != null ? rh.finger : '';
        const nm = document.createElement('span');
        nm.className = 'sv-n';
        nm.textContent = (rh || lh).name || '';
        const f2 = document.createElement('span');
        f2.className = 'sv-f sv-f-lh';
        f2.textContent = lh && lh.finger != null ? lh.finger : '';
        cell.append(f1, nm, f2);
        const res = this.results.get(ev.index);
        if (res) cell.classList.add('res-' + res);
        row.appendChild(cell);
        this.cells.set(ev.index, cell);
      }
      this.scaleBox.appendChild(row);
    });
    this.tiles.forEach((t, i) => t && t.classList.toggle('current', i === h));
  }

  /** Mano que se practica: 'rh' | 'lh' | 'both' (qué digitaciones se ven). */
  setHand(hand) {
    this.container.classList.toggle('hand-rh', hand === 'rh');
    this.container.classList.toggle('hand-lh', hand === 'lh');
    this.container.classList.toggle('hand-both', hand === 'both');
  }

  /** @param {{index:number, harmonyIndex:number}|null} ev */
  setCurrent(ev) {
    if (ev && ev.harmonyIndex >= 0) this._showScale(ev.harmonyIndex);
    const cell = ev ? this.cells.get(ev.index) || null : null;
    if (cell !== this.currentCell) {
      this.currentCell?.classList.remove('current');
      cell?.classList.add('current');
      this.currentCell = cell;
    }
  }

  setResult(eventIndex, result) {
    this.results.set(eventIndex, result);
    const cell = this.cells.get(eventIndex);
    if (cell) {
      cell.classList.remove('res-ok', 'res-late', 'res-miss');
      cell.classList.add('res-' + result);
    }
  }

  clearResults() {
    this.results.clear();
    for (const c of this.cells.values()) c.classList.remove('res-ok', 'res-late', 'res-miss');
  }

  /** Marca las escalas del bucle (por sus compases); null lo quita. */
  setLoop(measures) {
    const set = measures ? new Set(measures) : null;
    this.byScale.forEach((evs, h) => {
      const t = this.tiles[h];
      if (!t) return;
      const inside = !!set && evs.some((ev) => set.has(ev.measureIndex));
      t.classList.toggle('in-loop', inside);
      t.classList.toggle('loop-out', !!set && !inside);
    });
  }

  /**
   * Estadísticas de cada escala en su casilla: «exacto% / real%».
   * @param {Map<number,{exact:number, real:number}>|null} stats harmonyIndex -> medias
   */
  setStats(stats) {
    this.tiles.forEach((t, h) => {
      if (!t) return;
      let el = t.querySelector('.ls-stat');
      const s = stats && stats.get(h);
      if (!s) { if (el) el.remove(); return; }
      if (!el) {
        el = document.createElement('span');
        el.className = 'ls-stat';
        t.appendChild(el);
      }
      const r = Math.round(s.real);
      el.textContent = `${Math.round(s.exact)}% / ${r}%`;
      el.classList.toggle('good', r >= 85 && r < 95);
      el.classList.toggle('great', r >= 95);
    });
  }

  fit() {}
}
