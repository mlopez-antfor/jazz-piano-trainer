// Lee un MusicXML (score-partwise) y lo convierte en una lista de "eventos":
// cada evento es un acorde (todas las notas que empiezan a la vez) con sus
// notas MIDI exactas, el pentagrama de cada nota y el cifrado vigente.
// No dibuja nada: la partitura se usa solo como fuente de datos.

const STEP_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

// Texto por defecto si el <kind> no trae atributo text.
const KIND_TEXT = {
  major: '', minor: 'm', augmented: '+', diminished: 'dim',
  dominant: '7', 'major-seventh': 'maj7', 'minor-seventh': 'm7',
  'diminished-seventh': 'dim7', 'augmented-seventh': '+7',
  'half-diminished': 'm7♭5', 'major-minor': 'm(maj7)',
  'major-sixth': '6', 'minor-sixth': 'm6',
  'dominant-ninth': '9', 'major-ninth': 'maj9', 'minor-ninth': 'm9',
  'dominant-11th': '11', 'major-11th': 'maj11', 'minor-11th': 'm11',
  'dominant-13th': '13', 'major-13th': 'maj13', 'minor-13th': 'm13',
  'suspended-second': 'sus2', 'suspended-fourth': 'sus4', power: '5',
};

const EPS = 1e-6;

function child(el, name) {
  for (const c of el.children) if (c.localName === name) return c;
  return null;
}
function childText(el, name) {
  const c = child(el, name);
  return c ? c.textContent.trim() : null;
}
function num(el, name, fallback) {
  const t = childText(el, name);
  const n = t === null ? NaN : Number(t);
  return Number.isFinite(n) ? n : fallback;
}

function accidental(alter) {
  if (alter === 1) return '♯';
  if (alter === -1) return '♭';
  if (alter === 2) return '𝄪';
  if (alter === -2) return '𝄫';
  return '';
}

function harmonySymbol(h) {
  const root = child(h, 'root');
  if (!root) return null;
  const step = childText(root, 'root-step');
  if (!step) return null;
  const alter = Math.round(num(root, 'root-alter', 0));
  const kindEl = child(h, 'kind');
  let kind = '';
  if (kindEl) {
    kind = kindEl.hasAttribute('text')
      ? kindEl.getAttribute('text')
      : (KIND_TEXT[kindEl.textContent.trim()] ?? '');
  }
  let bass = '';
  const bassEl = child(h, 'bass');
  if (bassEl) {
    const bs = childText(bassEl, 'bass-step');
    if (bs) bass = '/' + bs + accidental(Math.round(num(bassEl, 'bass-alter', 0)));
  }
  return step + accidental(alter) + kind + bass;
}

export function midiOf(step, alter, octave) {
  return (octave + 1) * 12 + STEP_PC[step] + alter;
}

/**
 * @param {string} text contenido del archivo
 * @returns {{title:string, tempo:number|null, measures:Array, events:Array, sections:Array}}
 */
export function parseMusicXML(text) {
  if (typeof text !== 'string' || !text.trim()) {
    throw new Error('El archivo está vacío.');
  }
  if (text.startsWith('PK')) {
    throw new Error('Es un MusicXML comprimido (.mxl). Expórtalo como MusicXML sin comprimir (.xml).');
  }
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) {
    throw new Error('El archivo no es un MusicXML válido.');
  }
  const rootEl = doc.documentElement;
  if (rootEl.localName === 'score-timewise') {
    throw new Error('Formato "score-timewise" no soportado. Exporta en formato partwise.');
  }
  if (rootEl.localName !== 'score-partwise') {
    throw new Error('El archivo no es una partitura MusicXML.');
  }

  const title =
    doc.querySelector('work > work-title')?.textContent.trim() ||
    doc.querySelector('movement-title')?.textContent.trim() || '';

  const parts = [...rootEl.children].filter((c) => c.localName === 'part');
  if (!parts.length) throw new Error('La partitura no tiene ninguna parte.');

  const measures = [];      // {index, number, startQ, lengthQ, beats, beatType}
  const notesByTime = new Map(); // key -> {startQ, measureIndex, notes:[]}
  const harmonies = [];     // {timeQ, symbol}
  const sections = [];      // marcas de ensayo: {measureIndex, text}
  const labels = new Map(); // texto encima de una nota (<words>): instante -> texto (nombre del acorde)
  let tempo = null;

  parts.forEach((part, partIndex) => {
    let divisions = 1;
    let beats = 4;
    let beatType = 4;
    let fifths = null; // armadura vigente (<key><fifths>)
    let measureStartQ = 0;
    const measureEls = [...part.children].filter((c) => c.localName === 'measure');

    measureEls.forEach((m, mi) => {
      let pos = 0;        // en divisiones
      let maxPos = 0;
      let lastStart = 0;

      for (const el of m.children) {
        switch (el.localName) {
          case 'attributes': {
            divisions = num(el, 'divisions', divisions);
            const key = child(el, 'key');
            if (key && child(key, 'fifths')) fifths = num(key, 'fifths', 0);
            const time = child(el, 'time');
            if (time) {
              beats = num(time, 'beats', beats);
              beatType = num(time, 'beat-type', beatType);
            }
            break;
          }
          case 'backup':
            pos -= num(el, 'duration', 0);
            if (pos < 0) pos = 0;
            break;
          case 'forward':
            pos += num(el, 'duration', 0);
            maxPos = Math.max(maxPos, pos);
            break;
          case 'sound':
            if (tempo === null && el.hasAttribute('tempo')) tempo = Number(el.getAttribute('tempo')) || null;
            break;
          case 'direction': {
            const s = child(el, 'sound');
            if (s && tempo === null && s.hasAttribute('tempo')) tempo = Number(s.getAttribute('tempo')) || null;
            // Marca de ensayo («Ejercicio 2…»): separa ejercicios dentro de un archivo.
            if (partIndex === 0) {
              for (const dt of el.children) {
                const r = dt.localName === 'direction-type' ? child(dt, 'rehearsal') : null;
                if (r && r.textContent.trim()) sections.push({ measureIndex: mi, text: r.textContent.trim() });
                const w = dt.localName === 'direction-type' ? child(dt, 'words') : null;
                if (w && w.textContent.trim()) labels.set((measureStartQ + pos / divisions).toFixed(6), w.textContent.trim());
              }
            }
            break;
          }
          case 'harmony': {
            const symbol = harmonySymbol(el);
            const offset = num(el, 'offset', 0);
            if (symbol) harmonies.push({ timeQ: measureStartQ + (pos + offset) / divisions, symbol, fifths });
            break;
          }
          case 'note': {
            if (child(el, 'grace')) break; // las notas de adorno no se validan
            const isChord = !!child(el, 'chord');
            const duration = num(el, 'duration', 0);
            const start = isChord ? lastStart : pos;
            if (!isChord) {
              lastStart = pos;
              pos += duration;
              maxPos = Math.max(maxPos, pos);
            }
            if (child(el, 'rest')) break;
            const pitch = child(el, 'pitch');
            if (!pitch) break; // notas sin altura (percusión) se ignoran
            // Continuación de una ligadura: no es una pulsación nueva.
            const ties = [...el.children].filter((c) => c.localName === 'tie');
            if (ties.some((t) => t.getAttribute('type') === 'stop')) break;

            const step = childText(pitch, 'step');
            const alter = Math.round(num(pitch, 'alter', 0));
            const octave = num(pitch, 'octave', 4);
            if (!(step in STEP_PC)) break;
            const midi = midiOf(step, alter, octave);
            const staff = num(el, 'staff', 1);
            const startQ = measureStartQ + start / divisions;
            const key = startQ.toFixed(6);
            let ev = notesByTime.get(key);
            if (!ev) {
              ev = { startQ, measureIndex: mi, notes: [], durQ: 0 };
              notesByTime.set(key, ev);
            }
            if (!ev.notes.some((n) => n.midi === midi)) {
              // name: nota escrita (p. ej. «C♭»); finger: digitación si la trae.
              const tech = child(child(el, 'notations') || el, 'technical');
              // Solo la digitación principal (la del profesor): las alternativas
              // (<fingering alternate="yes">) se ignoran (decisión del usuario).
              const fing = tech ? [...tech.children].find((c) => c.localName === 'fingering' && c.getAttribute('alternate') !== 'yes' && c.textContent.trim()) : null;
              const finger = fing ? (Number(fing.textContent.trim()) || fing.textContent.trim()) : null;
              ev.notes.push({ midi, staff, part: partIndex, name: step + accidental(alter), finger });
            }
            ev.durQ = Math.max(ev.durQ, duration / divisions);
            break;
          }
          default:
            break;
        }
      }

      const nominalQ = (beats * 4) / beatType;
      const lengthQ = Math.max(nominalQ, maxPos / divisions);
      if (partIndex === 0) {
        measures.push({
          index: mi,
          number: m.getAttribute('number') || String(mi + 1),
          startQ: measureStartQ,
          lengthQ,
          beats,
          beatType,
        });
      }
      measureStartQ += lengthQ;
    });
  });

  harmonies.sort((a, b) => a.timeQ - b.timeQ);
  // Quitar cifrados duplicados (p. ej. el mismo cifrado en dos partes).
  const uniqueHarmonies = harmonies.filter((x, i) =>
    i === 0 || Math.abs(x.timeQ - harmonies[i - 1].timeQ) > EPS || x.symbol !== harmonies[i - 1].symbol);
  // Compás de cada cifrado (para dibujar el lead sheet).
  let mi = 0;
  uniqueHarmonies.forEach((x, i) => {
    while (mi + 1 < measures.length && measures[mi + 1].startQ <= x.timeQ + EPS) mi++;
    x.index = i;
    x.measureIndex = mi;
  });

  const events = [...notesByTime.values()].sort((a, b) => a.startQ - b.startQ);

  let h = -1;
  events.forEach((ev, i) => {
    while (h + 1 < uniqueHarmonies.length && uniqueHarmonies[h + 1].timeQ <= ev.startQ + EPS) h++;
    ev.index = i;
    ev.harmonyIndex = h;
    ev.symbol = h >= 0 ? uniqueHarmonies[h].symbol : '';
    ev.measureNumber = measures[ev.measureIndex]?.number ?? String(ev.measureIndex + 1);
    ev.notes.sort((a, b) => a.midi - b.midi);
    const lab = labels.get(ev.startQ.toFixed(6));
    if (lab) ev.label = lab; // p. ej. «Fm7» o «C/E» (la vista de escalas lo pone encima)
  });

  // Comentarios que trae el propio archivo (texto inicial editable en la app).
  const commentEl = [...doc.getElementsByTagName('miscellaneous-field')].find((f) => f.getAttribute('name') === 'comentarios');
  const comment = commentEl ? commentEl.textContent.trim() : '';

  return { title, tempo, measures, harmonies: uniqueHarmonies, events, comment, sections };
}

/** Número de ejercicio de una marca de ensayo («Ejercicio 2 · …» → 2). */
function sectionNumber(text) {
  const m = /^\s*(?:ejercicio|exercise)?\s*(\d+)/i.exec(text);
  return m ? Number(m[1]) : null;
}

/** Ejercicios que trae la partitura (por sus marcas de ensayo). Sin marcas: [1]. */
export function exerciseNumbers(score) {
  const nums = (score.sections || []).map((s) => sectionNumber(s.text)).filter((n) => n !== null);
  return nums.length ? [...new Set(nums)].sort((a, b) => a - b) : [1];
}

/**
 * La parte de la partitura de un ejercicio, como si fuera una partitura
 * propia (compases, cifrados y eventos renumerados desde 0). Sin marcas de
 * ensayo, el ejercicio 1 es la partitura entera. null si no lo trae.
 */
export function exercisePart(score, ex) {
  const marks = (score.sections || []).map((s) => ({ mi: s.measureIndex, n: sectionNumber(s.text) })).filter((s) => s.n !== null);
  if (!marks.length) return ex === 1 ? score : null;
  const i = marks.findIndex((s) => s.n === ex);
  if (i < 0) return null;
  const a = marks[i].mi;
  const b = i + 1 < marks.length ? marks[i + 1].mi : score.measures.length; // sin incluir
  const q0 = score.measures[a].startQ;
  const measures = score.measures.slice(a, b).map((m, k) => ({ ...m, index: k, startQ: m.startQ - q0 }));
  const inside = (mi) => mi >= a && mi < b;
  const hs = score.harmonies.filter((h) => inside(h.measureIndex));
  const h0 = hs.length ? hs[0].index : 0;
  const harmonies = hs.map((h, k) => ({ ...h, index: k, measureIndex: h.measureIndex - a, timeQ: h.timeQ - q0 }));
  const events = score.events.filter((e) => inside(e.measureIndex)).map((e, k) => ({
    ...e, index: k, measureIndex: e.measureIndex - a, startQ: e.startQ - q0,
    harmonyIndex: e.harmonyIndex >= h0 ? e.harmonyIndex - h0 : -1,
  }));
  return { ...score, measures, harmonies, events };
}
