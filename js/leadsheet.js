// Lead sheet: cuadrícula de compases con los cifrados, 4 compases por línea.
// Se dibuja una vez al cargar la partitura; después solo se mueve el
// resaltado del acorde actual (nada de redibujar).

const PER_ROW = 4;

export class LeadSheet {
  /**
   * @param {HTMLElement} container elemento con scroll
   * @param {(measureIndex:number)=>void} onMeasureTap
   */
  constructor(container, onMeasureTap) {
    this.container = container;
    this.cells = [];   // measureIndex -> celda
    this.chords = [];  // harmonyIndex -> span
    this.currentCell = null;
    this.currentChord = null;
    this.currentRow = -1;
    this.marked = new Set();
    // Reajustar el alto de las líneas si cambia el tamaño (girar el iPad,
    // ampliar el teclado…).
    if (typeof ResizeObserver !== 'undefined') {
      this.resizer = new ResizeObserver(() => this.fit());
      this.resizer.observe(container);
    } else {
      window.addEventListener('resize', () => this.fit());
    }
    container.addEventListener('click', (e) => {
      const cell = e.target.closest ? e.target.closest('.ls-measure') : null;
      if (cell) onMeasureTap(Number(cell.dataset.measure));
    });
  }

  /** @param {{measures:Array, harmonies:Array}} score */
  load(score) {
    this.container.textContent = '';
    this.cells = [];
    this.chords = [];
    this.marked = new Set();
    this.currentCell = this.currentChord = null;
    this.currentRow = -1;
    if (!score) return;

    const byMeasure = score.measures.map(() => []);
    for (const h of score.harmonies) byMeasure[h.measureIndex]?.push(h);

    const frag = document.createDocumentFragment();
    let row = null;
    score.measures.forEach((m, i) => {
      if (i % PER_ROW === 0) {
        row = document.createElement('div');
        row.className = 'ls-row';
        frag.appendChild(row);
      }
      const cell = document.createElement('div');
      cell.className = 'ls-measure';
      cell.dataset.measure = String(i);
      const num = document.createElement('span');
      num.className = 'ls-num';
      num.textContent = m.number;
      cell.appendChild(num);
      const chords = document.createElement('div');
      chords.className = 'ls-chords';
      for (const h of byMeasure[i]) {
        const s = document.createElement('span');
        s.className = 'ls-chord';
        s.textContent = h.symbol;
        chords.appendChild(s);
        this.chords[h.index] = s;
      }
      cell.appendChild(chords);
      row.appendChild(cell);
      this.cells[i] = cell;
    });
    this.container.appendChild(frag);
    this.container.scrollTop = 0;
    this.fit();
  }

  /**
   * Reparte el alto disponible entre las líneas para que quepan todas sin
   * scroll (p. ej. las 12 líneas de 48 compases). El cifrado se escala con
   * el alto. Si quedarían demasiado bajas, se deja el tamaño normal y scroll.
   */
  fit() {
    const c = this.container;
    const rows = c.querySelectorAll('.ls-row').length;
    const s = c.style;
    if (!rows) { s.removeProperty('--ls-row-h'); s.removeProperty('--ls-font'); return; }
    const cs = getComputedStyle(c);
    const avail = c.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    const gap = 4; // margin-bottom de cada línea
    const rowH = Math.floor((avail - gap * rows) / rows);
    if (rowH < 40) { s.removeProperty('--ls-row-h'); s.removeProperty('--ls-font'); return; }
    const h = Math.min(rowH, 90);
    s.setProperty('--ls-row-h', h + 'px');
    s.setProperty('--ls-font', Math.round(Math.max(18, Math.min(30, h * 0.52))) + 'px');
  }

  /** Marca los compases del bucle (lista de índices); null lo quita. */
  setLoop(measures) {
    const set = measures ? new Set(measures) : null;
    this.cells.forEach((cell, i) => {
      const inside = !!set && set.has(i);
      cell.classList.toggle('in-loop', inside);
      cell.classList.toggle('loop-out', !!set && !inside);
    });
  }

  /**
   * Estadísticas en la esquina de cada compás: «exacto% / real%».
   * Blanco; amarillo con Real ≥ 85 %; verde con Real ≥ 95 %. null las quita.
   * @param {Map<number,{exact:number, real:number}>|null} stats
   */
  setStats(stats) {
    this.container.classList.toggle('stats-on', !!stats);
    this.cells.forEach((cell, i) => {
      let el = cell.querySelector('.ls-stat');
      const s = stats && stats.get(i);
      if (!s) { if (el) el.remove(); return; }
      if (!el) {
        el = document.createElement('span');
        el.className = 'ls-stat';
        cell.appendChild(el);
      }
      const r = Math.round(s.real);
      el.textContent = `${Math.round(s.exact)}% / ${r}%`;
      el.classList.toggle('good', r >= 85 && r < 95);
      el.classList.toggle('great', r >= 95);
    });
  }

  /** Resultado de un acorde: 'ok' | 'late' | 'miss'. */
  setResult(harmonyIndex, result) {
    const el = this.chords[harmonyIndex];
    if (!el) return;
    el.classList.remove('res-ok', 'res-late', 'res-miss');
    el.classList.add('res-' + result);
    this.marked.add(el);
  }

  clearResults() {
    for (const el of this.marked) el.classList.remove('res-ok', 'res-late', 'res-miss');
    this.marked.clear();
  }

  /** @param {{measureIndex:number, harmonyIndex:number}|null} ev */
  setCurrent(ev) {
    const cell = ev ? this.cells[ev.measureIndex] : null;
    const chord = ev && ev.harmonyIndex >= 0 ? this.chords[ev.harmonyIndex] : null;
    if (cell !== this.currentCell) {
      this.currentCell?.classList.remove('current');
      cell?.classList.add('current');
      this.currentCell = cell;
    }
    if (chord !== this.currentChord) {
      this.currentChord?.classList.remove('current');
      chord?.classList.add('current');
      this.currentChord = chord;
    }
    if (cell) {
      const row = Math.floor(ev.measureIndex / PER_ROW);
      if (row !== this.currentRow) {
        this.currentRow = row;
        // Mantener la línea actual en el segundo puesto visible, para ver
        // también la anterior y las siguientes.
        const rowEl = cell.parentElement;
        const target = rowEl.offsetTop - this.container.offsetTop - rowEl.offsetHeight;
        this.container.scrollTop = Math.max(0, target);
      }
    }
  }
}
