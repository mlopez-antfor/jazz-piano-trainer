import { initMidi, onNoteOn, onNoteOff, onStateChange, onActivity, reconnect } from './midi.js?v=47';
import { parseMusicXML, exerciseNumbers, exercisePart } from './score.js?v=47';
import { Keyboard } from './keyboard.js?v=47';
import { WaitPractice } from './practice.js?v=47';
import * as store from './storage.js?v=47';
import * as lib from './library.js?v=47';
import { LeadSheet } from './leadsheet.js?v=47';
import { ScaleView } from './scaleview.js?v=47';
import { detectChord } from './chords.js?v=47';
import { TempoPractice } from './tempo.js?v=47';
import * as audio from './audio.js?v=47';
import { Backing } from './backing.js?v=47';

const $ = (id) => document.getElementById(id);

// Ajustes e historial viven en el Mac: traerlos antes de leer nada.
store.onRemoteStatus((ok) => {
  const el = $('save-status');
  el.hidden = ok;
});
await store.syncFromServer(['settings', 'history']);

// Solo se guardan rondas con el detalle de cada acorde (las que sirven para
// las estadísticas). Las anteriores a la v12 se borran (decisión del usuario).
const hasDetail = (r) => !!r && (r.kind === 'key' || (Array.isArray(r.st) && r.st.length > 0));
{
  const h = store.load('history', []);
  const kept = Array.isArray(h) ? h.filter(hasDetail) : [];
  if (!Array.isArray(h) || kept.length !== h.length) store.save('history', kept);
}

// Fundamental de la mano izquierda: octava exacta o cualquier octava en un rango.
const ROOT_RANGES = { exact: null, c2: [36, 48], c1: [24, 48] };

const settings = {
  showNotes: true,
  rootRange: 'c2',
  // Zonas extra del teclado además de la central (C2–C5).
  keys: { left: false, c5: false, c6: false, right: false },
  lastScore: null,
  mode: 'wait',        // 'wait' | 'tempo'
  tempo: 60,
  metronome: true,
  playChords: true,
  marginBeats: 1,
  audioOn: false,
  volAudio: 1,         // 1 = volumen del iPad; 0..2
  volChord: 1,
  audioByScore: {},    // nombre de partitura -> {file, tempo}: audio de iReal
  practiceMode: 'acordes', // 'escalas' | 'acordes' (Opciones → Modo de práctica)
  hand: 'rh',          // escalas: 'rh' | 'lh' | 'both'
  notes: {},           // comentarios editables por partitura ('modo|nombre' -> texto)
  exercise: 1,         // Essentials: ejercicio elegido (1..6)
  scaleImages: false,  // escalas: imágenes de digitación en lugar del pentagrama
  afterEnd: '',        // Essentials, al acabar, la escala: '' (la misma) | 'next' | 'random'
  afterEx: '',         // Essentials, al acabar, el ejercicio: '' (el mismo) | 'next' | 'random'
  ...store.load('settings', {}),
};
if (settings.flexRoot === false && !store.load('settings', {}).rootRange) settings.rootRange = 'exact'; // ajuste antiguo
settings.keys = { left: false, c5: false, c6: false, right: false, ...settings.keys };
delete settings.flexRoot;
delete settings.latch;
if (!(settings.rootRange in ROOT_RANGES)) settings.rootRange = 'c2';
if (settings.mode !== 'tempo') settings.mode = 'wait';
if (![1, 2, 3].includes(settings.marginBeats)) settings.marginBeats = 1; // ½ tiempo ya no existe
if (!['escalas', 'acordes'].includes(settings.practiceMode)) settings.practiceMode = 'acordes';
if (!['rh', 'lh', 'both'].includes(settings.hand)) settings.hand = 'rh';
if (![1, 2, 3, 4, 5, 6].includes(settings.exercise)) settings.exercise = 1;
settings.notes = settings.notes || {};
if (!['', 'next', 'random'].includes(settings.afterEnd)) settings.afterEnd = '';
if (!['', 'next', 'random'].includes(settings.afterEx)) settings.afterEx = '';
function saveSettings() { store.save('settings', settings); }

const isScales = () => settings.practiceMode === 'escalas';
// Tipo de partitura por el nombre del archivo (decisión del usuario): «Acordes
// 2-5-1» en el nombre = pantalla de acordes; «Essentials» (o «Escala») =
// escalas. Sin ninguna, acordes.
function scoreType(name) {
  if (/acordes\s*2-5-1/i.test(name)) return 'acordes';
  // «Essentials»: de momento, la pantalla de escalas (también «Escala»).
  if (/essentials|escala/i.test(name)) return 'escalas';
  return 'acordes';
}
// Escalas en A tempo: la nota se acepta medio tiempo antes o después (negras).
const SCALE_WINDOW = 0.45;

const TEMPO_MIN = 30;
const TEMPO_MAX = 300;
const TEMPO_STEP = 5;

function matchOptions() {
  // Escalas: octava exacta en las dos manos y sin contar la nota anterior que
  // sigue pulsada (tocar ligado).
  // Ejercicios 5 y 6 de Essentials (acordes con la fundamental en la izquierda):
  // la fundamental sigue la opción «rango de la fundamental», como en los 2-5-1.
  if (isScales()) {
    const range = BOTH_HANDS_EX.includes(settings.exercise) ? ROOT_RANGES[settings.rootRange] : null;
    return range ? { flexRoot: true, rootRange: range, ignoreStale: true } : { flexRoot: false, ignoreStale: true };
  }
  const range = ROOT_RANGES[settings.rootRange];
  return range ? { flexRoot: true, rootRange: range } : { flexRoot: false };
}

// ---------- Partituras ----------
// Solo las importadas por el usuario (desde iCloud Drive en el iPad),
// guardadas en IndexedDB. La app no depende del Mac.
let library = []; // {id:'i:nombre', name}
let loadToken = 0;

const SCORE_EXT = /\.(musicxml|xml)$/i;
const AUDIO_EXT = /\.(m4a|aac|mp3|wav)$/i;

function nameFromFile(file) {
  return file.replace(SCORE_EXT, '').replace(/\.music$/i, '');
}

async function refreshLibrary() {
  try {
    library = (await lib.listScores()).map((x) => ({ id: 'i:' + x.name, name: x.name }));
  } catch (err) {
    library = [];
    showMessage(err.message, true);
  }
  const sel = $('score-select');
  sel.textContent = '';
  if (!library.length) {
    const o = document.createElement('option');
    o.textContent = 'Sin partituras: pulsa Importar';
    o.value = '';
    sel.appendChild(o);
  }
  for (const s of library) {
    const o = document.createElement('option');
    o.value = s.id;
    o.textContent = s.name;
    sel.appendChild(o);
  }
}

async function selectScore(id) {
  const token = ++loadToken;
  resetDeleteButton();
  const entry = library.find((s) => s.id === id) || library[0];
  $('btn-delete').disabled = !entry;
  if (!entry) { score = fullScore = null; view().load(null); applyRegion(); updateNotesButton(); return; }
  $('score-select').value = entry.id;
  usePracticeMode(scoreType(entry.name)); // pantalla según el tipo de partitura
  try {
    const parsed = parseMusicXML(await lib.getScoreXml(entry.name));
    if (token !== loadToken) return; // se eligió otra mientras cargaba
    if (!parsed.events.length) {
      throw new Error('Esta partitura no tiene notas (solo cifrados). Para practicar hacen falta las notas del voicing.');
    }
    fullScore = parsed;
    score = exerciseOf(parsed);
    scaleFocus = 0;
    if (noLoopShuffle()) shuffle = false;
    loop = null;
    scaleView.quality = EX_QUALITY[settings.exercise] || '';
    setupKeyboardRange(score.events);
    view().load(score);
    applyRegion();
    settings.lastScore = entry.id;
    updateNotesButton();
    saveSettings();
    updateBackingSource();
    renderHistory();
    updateControls(); // el menú de ejercicios depende de lo que trae el archivo
  } catch (err) {
    if (token !== loadToken) return;
    score = fullScore = null;
    view().load(null);
    applyRegion();
    showMessage(err.message, true);
  }
}

// Teclado: zona central C2–C5 siempre; a la izquierda hasta A0 y a la
// derecha por octavas hasta C8 según las opciones. Si la partitura tiene
// notas fuera, se amplía para que siempre se vean las notas pedidas.
const RIGHT_ZONES = ['c5', 'c6', 'right']; // en orden: marcar una marca las anteriores
function setupKeyboardRange(events) {
  const z = settings.keys;
  let lo = z.left ? 21 : 36;
  let hi = z.right ? 108 : z.c6 ? 96 : z.c5 ? 84 : 72;
  // Si la partitura tiene notas fuera de las zonas elegidas, ampliar solo lo
  // justo para verlas (una tecla más), no una octava entera.
  for (const ev of events) for (const n of ev.notes) {
    if (n.midi < lo) lo = n.midi - 1;
    if (n.midi > hi) hi = n.midi + 1;
  }
  keyboard.setRange(lo, hi);
}

async function importFiles(files) {
  const added = [];
  const replaced = [];
  const errors = [];
  showMessage('Importando…');
  for (const file of files) {
    const name = nameFromFile(file.name);
    try {
      const xml = await file.text();
      const score = parseMusicXML(xml); // validar antes de guardar
      if (!score.events.length) throw new Error('no tiene notas (solo cifrados)');
      (await lib.putScore(name, xml, scoreType(name)) ? replaced : added).push(name);
      // Comentarios que trae el archivo: texto inicial si aún no hay ninguno.
      if (score.comment && !settings.notes[notesKey(name)]) { settings.notes[notesKey(name)] = score.comment; saveSettings(); }
    } catch (err) {
      errors.push(`${name}: ${err.message}`);
    }
  }
  await refreshLibrary();
  const last = [...added, ...replaced].pop();
  if (last) await selectScore('i:' + last);
  const parts = [];
  if (added.length) parts.push(`Importada${added.length > 1 ? 's' : ''}: ${added.length}`);
  if (replaced.length) parts.push(`Actualizada${replaced.length > 1 ? 's' : ''}: ${replaced.join(', ')}`);
  if (errors.length) parts.push('No se pudo importar — ' + errors.join(' · '));
  showMessage(parts.join(' · '), errors.length > 0);
}

// Borrar con confirmación dentro de la app (algunos navegadores integrados,
// como MIDIWeb, pueden no mostrar la ventana confirm() del sistema).
let deleteArmed = false;
let deleteTimer = 0;
function resetDeleteButton() {
  if (deleteArmed) showMessage('');
  deleteArmed = false;
  clearTimeout(deleteTimer);
  $('btn-delete').classList.remove('danger');
}
async function onDeleteClick() {
  const id = $('score-select').value;
  if (!id.startsWith('i:')) return;
  if (!deleteArmed) {
    deleteArmed = true;
    $('btn-delete').classList.add('danger');
    showMessage(`¿Borrar «${id.slice(2)}»? Toca otra vez la papelera.`, true, { bar: true });
    deleteTimer = setTimeout(resetDeleteButton, 4000);
    return;
  }
  resetDeleteButton();
  const name = id.slice(2);
  try {
    await lib.deleteScore(name);
    showMessage(`Borrada: ${name}`);
  } catch (err) {
    showMessage(err.message, true);
  }
  await refreshLibrary();
  await selectScore(library[0]?.id);
}

// ---------- Práctica ----------
// ---------- Práctica ----------
// Dos modos con la misma interfaz (current, held, lastEval, percentages):
// Wait (practice.js) y A tempo (tempo.js). Solo uno está en uso a la vez.
let score = null;      // lo que se practica (en Essentials, la parte del ejercicio elegido)
let fullScore = null;  // la partitura entera tal como se leyó
// Bucle: null, o {kind, a, b}.
//   kind 'free': compases seguidos de a a b.
//   kind 'col' : una columna del lead sheet (misma posición en cada línea),
//                de la línea de a a la de b (p. ej. 1, 5, 9… = todos los ii).
let loop = null;
let loopSelecting = false;  // esperando el segundo toque para fijar el final
let shuffle = false;        // tonalidades en orden aleatorio
let reshuffle = null;       // nuevo orden aleatorio (una vez por ronda)
const KEY_MEASURES = 4;     // una tonalidad = una línea del lead sheet (ii, V, I, I)

// Compases que entran en el bucle (o en toda la partitura).
// Escalas sin bucle ni aleatorio: solo la escala elegida; al acabarla se para
// y no pasa sola a la siguiente (decisión del usuario: la cambia él).
let scaleFocus = 0;
const noLoopShuffle = () => isScales() && settings.exercise <= 6; // Essentials: sin bucle ni aleatorio por ahora (decisión del usuario)
const scaleFocusOn = () => isScales() && !loop && !shuffle && !!score && !!score.harmonies[scaleFocus];
function loopMeasures() {
  const n = score ? score.measures.length : 0;
  if (!loop && scaleFocusOn()) {
    const [a, b] = scaleMeasures(scaleFocus);
    return Array.from({ length: b - a + 1 }, (_, k) => a + k);
  }
  if (!loop) return [...Array(n).keys()];
  const out = [];
  if (loop.kind === 'weak') return loop.list.filter((i) => i < n);
  const step = loop.kind === 'col' ? KEY_MEASURES : 1;
  for (let i = loop.a; i <= loop.b && i < n; i += step) out.push(i);
  return out;
}

// Grupos que se tocan seguidos y que el aleatorio baraja: cada tonalidad
// (línea de 4 compases, recortada al bucle) o, en un bucle de columna, cada
// compás suelto.
function practiceGroups(sub, measures) {
  const groups = [];
  const add = (ms) => {
    const evs = sub.filter((ev) => ms.includes(ev.measureIndex));
    if (!evs.length) return;
    const first = score.measures[ms[0]];
    const last = score.measures[ms[ms.length - 1]];
    groups.push({ evs, startQ: first.startQ, lenQ: last.startQ + last.lengthQ - first.startQ });
  };
  if (isScales()) {
    // Cada escala es un grupo (aleatorio = escalas en otro orden).
    const byScale = new Map();
    for (const mi of measures) {
      const ev = score.events.find((e) => e.measureIndex === mi);
      const h = ev ? ev.harmonyIndex : -1;
      if (!byScale.has(h)) byScale.set(h, []);
      byScale.get(h).push(mi);
    }
    for (const ms of byScale.values()) add(ms);
  } else if (loop && loop.kind !== 'free') {
    for (const mi of measures) add([mi]);
  } else {
    const byRow = new Map();
    for (const mi of measures) {
      const r = Math.floor(mi / KEY_MEASURES);
      if (!byRow.has(r)) byRow.set(r, []);
      byRow.get(r).push(mi);
    }
    for (const ms of byRow.values()) add(ms);
  }
  return groups;
}

// Pone los grupos uno detrás de otro (barajados si se pide), recolocando los
// tiempos para que el modo A tempo los recorra como una partitura seguida.
function compactGroups(groups, baseQ, doShuffle) {
  const gs = [...groups];
  if (doShuffle) {
    for (let i = gs.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [gs[i], gs[j]] = [gs[j], gs[i]];
    }
  }
  const out = [];
  let q = baseQ;
  for (const g of gs) {
    for (const ev of g.evs) out.push({ ...ev, startQ: q + (ev.startQ - g.startQ) });
    q += g.lenQ;
  }
  return out;
}

let flashTimer = 0;
function flash() {
  const el = $('played-panel');
  el.classList.add('flash');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => el.classList.remove('flash'), 180);
}

function onPracticeEvent(e) {
  if (e.type === 'success') flash();
  // Essentials: al acabar el ejercicio (la escala elegida), la ventanita de 4 pulsos.
  if (e.type === 'success' && e.finishedPass && isScales() && settings.mode === 'wait' && !wait.repeat) Promise.resolve().then(openEndPop);
  if (e.type === 'result') {
    const k = resKey(e.event);
    view().setResult(k, e.result);
    roundRes[k] = e.result;
    if (e.hits !== undefined) roundStats[k] = [e.exact ? 1 : 0, e.hits, e.misses];
    if (settings.mode === 'tempo' && e.result !== 'miss') flash();
    if (isScales()) keyResult(e);
  }
  if (e.type === 'newpass') { view().clearResults(); roundRes = {}; roundStats = {}; }
  if (e.type === 'ended') {
    // A tempo terminó la partitura: parar también el audio.
    clearInterval(tickTimer);
    tickTimer = 0;
    audio.cutElement();
    backing.stop();
    updateControls();
    if (isScales()) openEndPop();
  }
  // Al acabar una ronda puede haberse parado (sin bucle): actualizar botones
  // cuando la práctica termine de procesar el acorde.
  if (e.type === 'pass') Promise.resolve().then(updateControls);
  if (e.type === 'pass') {
    // Essentials: las rondas van por tonalidad (cada escala completa), no por pasada.
    if (!isScales()) roundFinished(e);
    // Wait: la ronda siguiente, con otro orden (después de terminar este acorde).
    if (reshuffle && settings.mode === 'wait') Promise.resolve().then(() => wait.reorder(reshuffle()));
  }
  scheduleRender();
}

const wait = new WaitPractice(onPracticeEvent);
const tempo = new TempoPractice({
  now: audio.now,
  sound: { click: audio.click, chord: audio.chord, stopAll: audio.stopAll },
  onChange: onPracticeEvent,
});
const P = () => (settings.mode === 'tempo' ? tempo : wait);

// Ronda terminada: es lo único que se guarda (reiniciar a medias no cuenta).
// Colores de cada acorde en la ronda en curso (índice de cifrado -> resultado),
// para guardarlos con la ronda y poder volver a verlos desde el historial.
let roundRes = {};
// Detalle de cada acorde en la ronda en curso: [a la primera (1/0), notas bien, notas mal].
let roundStats = {};
const RES_CODE = { ok: 'o', late: 'l', miss: 'm' };
const RES_NAME = { o: 'ok', l: 'late', m: 'miss' };
// Los resultados van por cifrado en acordes y por nota (evento) en escalas.
const resKey = (ev) => (isScales() ? ev.index : ev.harmonyIndex);
const resSlots = () => (!score ? [] : isScales() ? score.events.map((e) => e.index) : score.harmonies.map((h) => h.index));

// ---------- Essentials: rondas por tonalidad ----------
// Cada escala tocada entera, desde su primera nota, es una ronda de esa
// tonalidad (también repitiéndola en bucle). Se guarda con el ejercicio, la
// mano, el modo y el tempo; el recuadro EXACTO y el círculo de quintas salen
// de estas rondas.
const KEY_POS = { C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, 'G♭': 6, 'F♯': 6, 'D♭': 7, 'C♯': 7, 'A♭': 8, 'E♭': 9, 'B♭': 10, F: 11 };
let keyRun = {}; // índice de escala -> {n, firstTry, res:{índice de evento: resultado}}
function scaleBounds(h) {
  const idx = P().events.filter((e) => e.harmonyIndex === h).map((e) => e.index);
  return { first: Math.min(...idx), last: Math.max(...idx), count: idx.length };
}
function keyResult(e) {
  const h = e.event.harmonyIndex;
  if (h < 0) return;
  const b = scaleBounds(h);
  if (e.event.index === b.first) keyRun[h] = { n: 0, firstTry: 0, res: {} };
  const run = keyRun[h];
  if (!run) return; // empezó a mitad de escala: esa vuelta no cuenta
  run.n++;
  if (e.result === 'ok') run.firstTry++;
  run.res[e.event.index] = e.result;
  if (e.event.index === b.last) {
    delete keyRun[h];
    if (run.n === b.count) keyRoundFinished(h, run, b);
  }
}
function keyRoundFinished(h, run, b) {
  const sym = score.harmonies[h].symbol;
  const exact = (100 * run.firstTry) / run.n;
  const codes = [];
  for (let i = b.first; i <= b.last; i++) codes.push(RES_CODE[run.res[i]] || '.');
  const history = store.load('history', []);
  history.push({
    date: new Date().toISOString(),
    score: settings.lastScore,
    kind: 'key', ex: settings.exercise, key: sym,
    pmode: settings.practiceMode, hand: curHand(),
    mode: settings.mode, tempo: settings.mode === 'tempo' ? settings.tempo : null,
    loop: null, exact, first: b.first, res: codes.join(''),
  });
  store.save('history', history.slice(-1000));
  showMessage(`${ScaleView.scaleTitle(sym, EX_QUALITY[settings.exercise])} · Exacto ${Math.round(exact)}%`);
  renderHistory();
}
function currentKeyIndex() {
  if (scaleFocusOn()) return scaleFocus;
  const cur = P().current;
  return cur && cur.harmonyIndex >= 0 ? cur.harmonyIndex : 0;
}
// Filtro común de las rondas de tonalidad (ejercicio, mano, modo y tempo).
function keyRowMatch(r, ex) {
  return r.kind === 'key' && r.ex === ex && sameScore(scoreKey(r.score), scoreKey(settings.lastScore)) &&
    r.hand === handFor(ex) && r.mode === settings.mode && (settings.mode !== 'tempo' || r.tempo === settings.tempo);
}
/** Media de Exacto de las 4 últimas rondas de cada tonalidad: índice de escala -> % */
function keyAverages(ex, all = store.load('history', [])) {
  const out = new Map();
  if (!score) return out;
  // Las tonalidades de ese ejercicio (en el dórico, C♯ y F♯ en vez de D♭ y G♭).
  const part = ex === settings.exercise ? score : (isScales() && fullScore ? exercisePart(fullScore, ex) : null);
  if (!part) return out;
  for (const h of part.harmonies) {
    const rows = all.filter((r) => keyRowMatch(r, ex) && r.key === h.symbol).slice(-LAST_ROUNDS);
    if (rows.length) out.set(h.index, rows.reduce((a, r) => a + r.exact, 0) / rows.length);
  }
  return out;
}
const avgOf = (vals) => (vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null);

function roundFinished(e) {
  const fmt = (v) => (v === null ? '—' : Math.round(v) + '%');
  showMessage(`Ronda completa · Exacto ${fmt(e.exact)}`);
  const history = store.load('history', []);
  history.push({
    date: new Date().toISOString(),
    score: settings.lastScore,
    mode: settings.mode,
    tempo: settings.mode === 'tempo' ? settings.tempo : null,
    loop: loop ? [loop.a, loop.b, loop.kind] : null,
    shuffle,
    exact: e.exact,
    real: e.real,
    chords: e.stats.done,
    // Un carácter por cifrado: o = verde, l = naranja, m = rojo, . = sin tocar.
    res: resSlots().map((i) => RES_CODE[roundRes[i]] || '.').join(''),
    // Por cifrado (o por nota en escalas): [a la primera, notas bien, notas mal] o null.
    st: resSlots().map((i) => roundStats[i] || null),
    pmode: settings.practiceMode,
    hand: isScales() ? curHand() : null,
  });
  store.save('history', history.slice(-500));
  renderHistory();
}

// La misma partitura puede venir de la carpeta del Mac ('f:archivo.xml') o
// importada ('i:nombre'): el historial la identifica por su nombre.
function scoreKey(id) {
  if (!id) return '';
  return id.startsWith('f:') ? nameFromFile(id.slice(2)) : id.slice(2);
}

// Para comparar nombres de partitura: «PJP 1101 - Acordes de séptima» y
// «PJP-1101-Acordes de séptima» son la misma (solo cambian espacios, guiones
// o mayúsculas).
function sameScore(a, b) {
  const norm = (s) => String(s || '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  return norm(a) === norm(b);
}

// Audio asociado a una partitura (aunque se guardara con el nombre escrito de otra forma).
function audioEntryFor(name) {
  const k = Object.keys(settings.audioByScore).find((x) => sameScore(x, name));
  return k ? { key: k, value: settings.audioByScore[k] } : null;
}

// Columnas de rondas anteriores (partitura y modo actuales, sin bucles).
const HISTORY_SHOWN = 40; // más de las que caben: el resto se recorta por abajo
function historyRows() {
  if (isScales()) {
    const key = score && score.harmonies[currentKeyIndex()] ? score.harmonies[currentKeyIndex()].symbol : '';
    return store.load('history', []).filter((r) => keyRowMatch(r, settings.exercise) && r.key === key);
  }
  return store.load('history', [])
    .filter((r) => sameScore(scoreKey(r.score), scoreKey(settings.lastScore)) && r.mode === settings.mode && !r.loop &&
      (r.pmode || 'acordes') === settings.practiceMode && (!isScales() || r.hand === curHand()) &&
      // En A tempo solo se compara lo hecho al mismo tempo (decisión del usuario).
      (settings.mode !== 'tempo' || r.tempo === settings.tempo))
    .slice(-HISTORY_SHOWN - 1);
}

// Recuadro EXACTO (decisión del usuario): las 4 últimas rondas (partitura y
// modo actuales; en A tempo, mismo tempo; sin bucles) y, en grande, su media.
const LAST_ROUNDS = 4;
let lastAvg = null;
function renderHistory() {
  // Una más de las que se ven, para colorear también la más antigua.
  const withPrev = historyRows().slice(-(LAST_ROUNDS + 1));
  const rows = withPrev.slice(-LAST_ROUNDS);
  const before = withPrev.length > rows.length ? withPrev[0] : null;
  const ol = $('hist-exact');
  ol.textContent = '';
  const frag = document.createDocumentFragment();
  // De la más reciente a la más antigua, comparando con la anterior.
  for (let i = rows.length - 1; i >= 0; i--) {
    const v = rows[i].exact === null ? null : Math.round(rows[i].exact);
    const p0 = i > 0 ? rows[i - 1] : before;
    const prev = p0 && p0.exact !== null ? Math.round(p0.exact) : null;
    const li = document.createElement('li');
    const dt = new Date(rows[i].date);
    const d = document.createElement('span');
    d.className = 'd';
    d.textContent = `${String(dt.getDate()).padStart(2, '0')}/${String(dt.getMonth() + 1).padStart(2, '0')}`;
    const p = document.createElement('span');
    p.textContent = v === null ? '—' : v + '%';
    if (v !== null && prev !== null && v !== prev) p.className = v > prev ? 'up' : 'down';
    li.append(d, p);
    li.dataset.date = rows[i].date;
    if (rows[i].date === shownRound) li.classList.add('selected');
    if (rows[i].res) li.classList.add('has-res');
    frag.appendChild(li);
  }
  ol.appendChild(frag);
  const vals = rows.map((r) => r.exact).filter((v) => v !== null && v !== undefined);
  lastAvg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  visibleRows = rows.slice().reverse(); // de la más reciente a la más antigua
  renderStats();
  updateStats();
  renderEssentials();
}

// Essentials: «EXACTO Eb», círculo de quintas (media de cada tonalidad del
// ejercicio y, en el centro, la de todas) y «% GENERAL» (media de los ejercicios).
const SVGNS = 'http://www.w3.org/2000/svg';
function svgEl(name, attrs, text) {
  const e = document.createElementNS(SVGNS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}
function pctClass(v) { const r = Math.round(v); return r >= 95 ? 'great' : r >= 85 ? 'good' : ''; }
function renderEssentials() {
  const on = isScales() && !!score;
  $('circle-box').hidden = !on;
  const key = on && score.harmonies[currentKeyIndex()] ? score.harmonies[currentKeyIndex()].symbol : '';
  // «Exacto en: N / C»: ese ejercicio en esa tonalidad (decisión del usuario).
  $('exact-label').textContent = on ? `Exacto en: ${settings.exercise} / ${key}` : 'Exacto';
  if (!on) return;
  const all = store.load('history', []);
  const avgs = keyAverages(settings.exercise, all);
  // Lo que no tiene ninguna ronda cuenta como 0 % (decisión del usuario).
  const center = score.harmonies.length ? [...avgs.values()].reduce((a, v) => a + v, 0) / score.harmonies.length : null;
  // % GENERAL: los 6 ejercicios × 12 tonalidades; lo que aún no tiene ninguna
  // ronda cuenta como 0 % (decisión del usuario).
  const perEx = Array.from({ length: 6 }, (_, k) => keyAverages(k + 1, all));
  const general = perEx.map((m) => [...m.values()].reduce((a, v) => a + v, 0) / 12).reduce((a, v) => a + v, 0) / 6;
  // Cada tonalidad del círculo: su media en los 6 ejercicios (sin rondas = 0 %;
  // decisión del usuario). Todos los ejercicios van en el mismo orden de tonalidades.
  const keyAll = (h) => perEx.reduce((a, m) => a + (m.get(h) ?? 0), 0) / 6;
  const svg = svgEl('svg', { viewBox: '0 0 320 300', preserveAspectRatio: 'xMidYMid meet' });
  const cx = 160, cy = 150, R = 78;
  svg.appendChild(svgEl('circle', { class: 'cf-ring', cx, cy, r: R }));
  const labels = ['C', 'G', 'D', 'A', 'E', 'B', 'F♯/G♭', 'D♭', 'A♭', 'E♭', 'B♭', 'F'];
  const byPos = new Map();
  for (const h of score.harmonies) if (h.symbol in KEY_POS) byPos.set(KEY_POS[h.symbol], h.index);
  labels.forEach((lab0, i) => {
    const a = (-90 + i * 30) * Math.PI / 180;
    const pt = (r) => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
    const [t1x, t1y] = pt(R - 5), [t2x, t2y] = pt(R + 5);
    svg.appendChild(svgEl('line', { class: 'cf-tick', x1: t1x, y1: t1y, x2: t2x, y2: t2y }));
    const h = byPos.get(i);
    let lab = h !== undefined ? score.harmonies[h].symbol : lab0; // la escala tal como está escrita (G♭, C♯…)
    // Escalas mayores enarmónicas: los dos nombres, como en las imágenes de digitación (decisión del usuario).
    if (EX_QUALITY[settings.exercise] === 'mayor' && ENHARMONIC[lab]) lab = ENHARMONIC[lab];
    // Zona táctil grande: un círculo que cubre la tonalidad y su porcentaje.
    const g = svgEl('g', { class: 'cf-g' + (h === currentKeyIndex() ? ' current' : '') });
    if (h !== undefined) {
      g.dataset.h = String(h);
      const k = scaleView.keys[h];
      if (k) { g.classList.toggle('in-loop', k.classList.contains('in-loop')); g.classList.toggle('loop-out', k.classList.contains('loop-out')); }
    }
    const [hx, hy] = pt(R + 36);
    g.appendChild(svgEl('circle', { class: 'cf-hit', cx: hx, cy: hy, r: 27 }));
    // Tonalidad arriba y porcentaje debajo, los dos centrados en su círculo.
    g.appendChild(svgEl('text', { class: 'cf-key' + (lab.includes('/') ? ' two' : '') + (h === currentKeyIndex() ? ' current' : ''), x: hx, y: hy - 8 }, lab));
    svg.appendChild(g);
    const v = h !== undefined ? keyAll(h) : undefined;
    if (v !== undefined) {
      const px = hx, py = hy + 10;
      g.appendChild(svgEl('text', { class: 'cf-pct ' + pctClass(v), x: px, y: py }, Math.round(v) + '%'));
    }
  });
  svg.appendChild(svgEl('text', { class: 'cf-center', x: cx, y: cy - 4 }, center === null ? '—' : Math.round(center) + '%'));
  svg.appendChild(svgEl('text', { class: 'cf-center-label', x: cx, y: cy + 20 }, `EJERCICIO ${settings.exercise}`));
  $('circle').textContent = '';
  $('circle').appendChild(svg);
  $('general').textContent = `Essentials Practice Guide: ${Math.round(general)}%`;
}
// Tocar una tonalidad del círculo: ir a esa escala.
$('circle').addEventListener('click', (e) => {
  const t = e.target.closest('[data-h]');
  if (t) jumpToScale(Number(t.dataset.h));
});

// ---------- Ejercicio (Essentials) ----------
const EX_COUNT = 6;
const ENHARMONIC = { 'D♭': 'D♭/C♯', 'G♭': 'G♭/F♯', 'B': 'B/C♭' };
const EX_QUALITY = { 1: 'mayor', 2: 'dórico', 3: 'mayor', 4: 'menor', 5: 'mayor', 6: 'mayor' }; // nombre de la escala de cada ejercicio
// Ejercicios que trae el archivo (marcas de ensayo «Ejercicio N»).
const availableExercises = () => (fullScore ? exerciseNumbers(fullScore) : [1]);
function exerciseOf(parsed) {
  if (!isScales()) return parsed;
  const nums = exerciseNumbers(parsed);
  if (!nums.includes(settings.exercise)) settings.exercise = nums[0];
  return exercisePart(parsed, settings.exercise);
}
// Cambiar de ejercicio: otra parte del mismo archivo, en la misma tonalidad.
function applyExercise() {
  if (!fullScore) return;
  const h = score && score.harmonies.length ? currentKeyIndex() : 0;
  score = exerciseOf(fullScore);
  loop = null;
  if (noLoopShuffle()) shuffle = false;
  scaleFocus = score.harmonies[h] ? h : 0;
  scaleView.quality = EX_QUALITY[settings.exercise] || '';
  scaleView.setHand(curHand());
  setupKeyboardRange(score.events);
  view().load(score);
  applyRegion();
  if (h > 0 && score.harmonies[h]) jumpToScale(h);
  renderHistory();
}
function updateExerciseUI(running) {
  const b = $('btn-exercise');
  if (isScales()) {
    b.textContent = String(settings.exercise);
    b.disabled = !!running;
    b.title = $('ex-menu').querySelector(`[data-ex="${settings.exercise}"]`).textContent;
    // Arriba, junto al lápiz: «· Escala mayor en 2 octavas» (sin el número).
    $('ex-title').textContent = b.title.replace(/^\s*\d+\s*·\s*/, '');
    $('ex-title').hidden = false;
  } else {
    b.textContent = '2-5-1';
    b.disabled = true;
    b.title = 'Partitura de acordes 2-5-1';
    $('ex-title').hidden = true;
    $('ex-menu').hidden = true;
  }
  const avail = availableExercises();
  for (const o of $('ex-menu').querySelectorAll('button')) {
    o.classList.toggle('selected', Number(o.dataset.ex) === settings.exercise);
    o.disabled = !avail.includes(Number(o.dataset.ex));
  }
}
$('btn-exercise').addEventListener('click', (e) => {
  e.stopPropagation();
  updateExerciseUI(false);
  $('ex-menu').hidden = !$('ex-menu').hidden;
});
$('ex-menu').addEventListener('click', (e) => {
  const o = e.target.closest('button[data-ex]');
  if (!o || o.disabled) return;
  e.stopPropagation();
  const ex = Math.min(EX_COUNT, Number(o.dataset.ex));
  $('ex-menu').hidden = true;
  if (ex === settings.exercise) return;
  settings.exercise = ex;
  saveSettings();
  applyExercise();
  updateControls();
});
document.addEventListener('click', () => { $('ex-menu').hidden = true; });

// ---------- Fin de ejercicio (Essentials) ----------
// Al acabar la escala elegida: ventanita con 4 pulsos de 0,5 s (4 clics) y luego
// empieza lo que dice el rótulo «ejercicio / escala». Interruptores
// (decisión del usuario): siguiente ejercicio | ejercicio al azar y siguiente
// escala | escala al azar (cada pareja, excluyente; todos apagados = repetir
// lo mismo). Stop la cierra y deja parado; pausa detiene la cuenta.
let endBeatMs = 500; // pulsos de 0,5 s (decisión del usuario, 2027-01-02)
let endTimer = 0;
let endT0 = 0;
let endBeat = -1;
let endPaused = false;
const endOpen = () => !$('end-pop').hidden;
function endTargetKey() {
  const h = currentKeyIndex();
  if (settings.afterEnd === 'next') return (h + 1) % score.harmonies.length; // orden del curso: C, F, B♭…
  if (settings.afterEnd === 'random') return -1; // se elige al empezar
  return h;
}
function endTargetEx() {
  const a = availableExercises();
  if (settings.afterEx === 'next') return a[(a.indexOf(settings.exercise) + 1) % a.length];
  if (settings.afterEx === 'random') return a.length > 1 ? -1 : settings.exercise;
  return settings.exercise;
}
function keySymFor(ex, h) {
  if (h < 0) return '?';
  const part = ex < 0 || ex === settings.exercise ? score : exercisePart(fullScore, ex);
  const hh = part && part.harmonies[h];
  return hh ? hh.symbol : '?';
}
function randomOf(list) { return list[Math.floor(Math.random() * list.length)]; }
function renderEndPop() {
  const ex = endTargetEx();
  $('end-label').textContent = `${ex < 0 ? '?' : ex} / ${keySymFor(ex, endTargetKey())}`;
  $('end-ex-next').classList.toggle('selected', settings.afterEx === 'next');
  $('end-ex-random').classList.toggle('selected', settings.afterEx === 'random');
  $('end-ex-next').disabled = $('end-ex-random').disabled = availableExercises().length < 2;
  $('end-key-next').classList.toggle('selected', settings.afterEnd === 'next');
  $('end-key-random').classList.toggle('selected', settings.afterEnd === 'random');
  $('end-pause').classList.toggle('selected', endPaused);
  $('end-pause').querySelector('use').setAttribute('href', endPaused ? '#i-play' : '#i-pausa');
  $('end-pause').title = endPaused ? 'Seguir la cuenta' : 'Pausar la cuenta';
  $('end-pop').querySelector('.dialog').classList.toggle('paused', endPaused);
}
function startEndCount() {
  for (const d of $('end-pop').querySelectorAll('.end-dots span')) d.classList.remove('on');
  endPaused = false;
  endT0 = performance.now();
  endBeat = -1;
  clearInterval(endTimer);
  endTimer = setInterval(endTick, 20);
  renderEndPop();
  endTick();
}
function openEndPop() {
  if (!isScales() || !score || isRunning() || endOpen()) return;
  $('end-pop').hidden = false;
  startEndCount();
}
function endTick() {
  const beat = Math.floor((performance.now() - endT0) / endBeatMs);
  if (beat >= 4) { endGo(true); return; }
  if (beat !== endBeat) {
    endBeat = beat;
    $('end-pop').querySelectorAll('.end-dots span')[beat].classList.add('on');
    audio.click(audio.now(), beat === 0);
  }
}
function closeEndPop() {
  clearInterval(endTimer);
  endTimer = 0;
  endPaused = false;
  $('end-pop').hidden = true;
}
/** Ir a lo que marca el rótulo; start = en marcha. */
function endGo(start) {
  const cur = currentKeyIndex();
  let h = endTargetKey();
  let ex = endTargetEx();
  closeEndPop();
  if (h < 0) {
    const n = score.harmonies.length;
    h = n > 1 ? randomOf([...Array(n).keys()].filter((k) => k !== cur)) : 0;
  }
  if (ex < 0) ex = randomOf(availableExercises().filter((x) => x !== settings.exercise));
  if (ex !== settings.exercise) {
    settings.exercise = ex;
    saveSettings();
    applyExercise();
  }
  jumpToScale(score.harmonies[h] ? h : 0); // vuelve al principio de esa escala
  if (start) play();
  updateControls();
}
$('end-stop').addEventListener('click', () => endGo(false));
$('end-pause').addEventListener('click', () => {
  if (endPaused) { startEndCount(); return; } // seguir: la cuenta empieza otra vez
  endPaused = true;
  clearInterval(endTimer);
  endTimer = 0;
  renderEndPop();
});
for (const [id, key, v] of [['end-ex-next', 'afterEx', 'next'], ['end-ex-random', 'afterEx', 'random'], ['end-key-next', 'afterEnd', 'next'], ['end-key-random', 'afterEnd', 'random']]) {
  $(id).addEventListener('click', () => {
    settings[key] = settings[key] === v ? '' : v; // excluyentes por parejas; otro toque lo apaga
    saveSettings();
    renderEndPop();
  });
}

// ---------- Estadísticas por compás ----------
// Media de Exacto y Real de cada compás en las rondas que se ven en las
// columnas del historial (misma partitura, modo y, en A tempo, tempo).
let visibleRows = [];
let statsOn = false;

function shownRows() {
  // Las mismas rondas que el recuadro Exacto (las 4 últimas).
  return visibleRows;
}

/**
 * Acordes: compás -> medias. Escalas: escala (índice de cifrado) -> medias de
 * todas sus notas.
 * Solo el Exacto (decisión del usuario: el Real desaparece del todo).
 * @returns {Map<number, {exact:number}>} (0..100)
 */
function measureStats() {
  const out = new Map();
  if (!score) return out;
  const rows = shownRows().filter((r) => Array.isArray(r.st) && r.st.length);
  const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  if (isScales()) {
    for (const [h, v] of keyAverages(settings.exercise)) out.set(h, { exact: v });
    return out;
  }
  for (const [mi] of score.measures.entries()) {
    const hs = score.harmonies.filter((h) => h.measureIndex === mi);
    const ex = [];
    for (const h of hs) {
      for (const r of rows) {
        const s = r.st[h.index];
        if (!s) continue;
        ex.push(s[0] * 100);
      }
    }
    if (ex.length) out.set(mi, { exact: avg(ex) });
  }
  return out;
}

function updateStats() {
  view().setStats(statsOn ? measureStats() : null);
  $('btn-stats').classList.toggle('selected', statsOn);
}
$('btn-stats').addEventListener('click', () => {
  statsOn = !statsOn;
  updateStats();
  if (statsOn && !measureStats().size) showMessage('Aún no hay rondas con estadísticas por compás (se guardan desde ahora).');
});
window.addEventListener('resize', () => { if (statsOn) updateStats(); });

// Ver en el lead sheet cómo quedó una ronda (parado o en pausa): se toca una
// línea del historial; tocarla otra vez quita los colores.
let shownRound = null;
function isRunning() { return settings.mode === 'tempo' ? tempo.running : wait.active; }
function showRound(row) {
  view().clearResults();
  shownRound = row && row.res ? row.date : null;
  if (shownRound) {
    const off = row.kind === 'key' ? row.first : 0; // ronda de tonalidad: desde su primera nota
    [...row.res].forEach((ch, i) => { if (RES_NAME[ch]) view().setResult(off + i, RES_NAME[ch]); });
    const d = new Date(row.date);
    showMessage(`Ronda del ${d.getDate()}/${d.getMonth() + 1} a las ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`);
  } else if (row) {
    showMessage('Esa ronda es de antes de guardar los colores.');
  } else {
    showMessage('');
  }
  renderHistory();
}
function onHistoryTap(e) {
  const li = e.target.closest('li[data-date]');
  if (!li || isRunning()) return;
  const row = historyRows().find((r) => r.date === li.dataset.date);
  showRound(row && row.date !== shownRound ? row : null);
}
$('hist-exact').addEventListener('click', onHistoryTap);
// Los porcentajes grandes: la última ronda.
$('pct-exact').addEventListener('click', () => {
  if (isRunning()) return;
  const rows = historyRows();
  const last = rows[rows.length - 1];
  showRound(last && last.date !== shownRound ? last : null);
});

// Escalas: solo las notas de la mano elegida (pentagrama 1 = derecha,
// 2 = izquierda; juntas = las dos). Acordes: todos los eventos.
function practiceEvents() {
  if (!score) return [];
  if (!isScales() || curHand() === 'both') return score.events;
  const want = curHand() === 'rh' ? (n) => n.staff === 1 : (n) => n.staff >= 2;
  const out = [];
  for (const ev of score.events) {
    const notes = ev.notes.filter(want);
    if (notes.length) out.push({ ...ev, notes });
  }
  return out;
}

// Eventos de la región que se practica (toda la partitura o el bucle).
/** @param {boolean} keepRunning si el ejercicio estaba en marcha, seguir (bucle, aleatorio) */
function applyRegion(keepRunning = false) {
  const wasRunning = keepRunning && (settings.mode === 'tempo' ? tempo.running : wait.active);
  stopAll();
  const events = practiceEvents();
  let sub = events;
  let region = { startQ: 0, endQ: 0 };
  let order = null; // orden de cada pasada si no es el de la partitura
  reshuffle = null;
  if (score && score.measures.length) {
    const measures = loopMeasures();
    sub = events.filter((ev) => measures.includes(ev.measureIndex));
    const groups = practiceGroups(sub, measures);
    if (loop && loop.kind !== 'free') {
      // Compases sueltos: se tocan seguidos, uno detrás de otro.
      const total = groups.reduce((s, g) => s + g.lenQ, 0);
      region = { startQ: 0, endQ: total };
      order = () => compactGroups(groups, 0, shuffle);
      if (shuffle) reshuffle = order;
    } else {
      const ma = score.measures[measures[0]];
      const mb = score.measures[measures[measures.length - 1]];
      region = { startQ: ma.startQ, endQ: mb.startQ + mb.lengthQ };
      if (shuffle && sub.length) reshuffle = order = () => compactGroups(groups, region.startQ, true);
    }
  }
  const barQ = score && score.measures.length ? score.measures[0].lengthQ : 4;
  wait.load(order ? order() : sub);
  tempo.load(order ? order() : sub, region, barQ);
  tempo.orderFor = reshuffle; // A tempo: otro orden en cada pasada
  // Sin bucle, la partitura se toca una vez y se para; con bucle, se repite.
  wait.repeat = tempo.repeat = backing.repeat = !!loop;
  view().setLoop(loop ? loopMeasures() : null);
  if (isScales()) renderEssentials(); // el bucle se marca en el círculo
  view().clearResults();
  updateControls();
  render();
  if (wasRunning) play(true);
}

// Parar todo y volver al principio de la región; los porcentajes se descartan.
let tickTimer = 0;
const backing = new Backing();
function stopAll() {
  closeEndPop();
  roundRes = {};
  keyRun = {};
  roundStats = {};
  if (shownRound) { shownRound = null; renderHistory(); }
  clearInterval(tickTimer);
  tickTimer = 0;
  audio.cutElement(); // cortar de golpe, sin esperar a que se vacíe el búfer
  backing.stop();
  tempo.stop();
  wait.restart();
  view().clearResults();
}

/** @param {boolean} keepMessage no borrar el mensaje (al seguir tras cambiar bucle o aleatorio) */
function play(keepMessage = false) {
  if (shownRound) {
    // Volver a los colores de la ronda en curso (si se estaba en pausa).
    shownRound = null;
    view().clearResults();
    for (const [i, r] of Object.entries(roundRes)) view().setResult(Number(i), r);
    renderHistory();
  }
  closeEndPop();
  audio.unlock();
  audio.loadPiano('sonidos/piano/'); // por si no se cargó al empezar
  if (settings.mode === 'wait') {
    wait.start();
  } else if (!tempo.running) {
    view().clearResults();
    const withAudio = audioUsable() && !!backing.url;
    audioRun = withAudio;
    tempoOptions();
    tempo.setOptions({ countIn: !withAudio }); // el audio de iReal ya trae su cuenta previa
    tempo.start();
    if (withAudio) {
      // El audio trae su compás de cuenta previa: empezar un compás antes.
      audio.routeElement(backing.el);
      audio.restoreElement();
      backing.start({ regionStartQ: tempo.regionStartQ, relQ: tempo.startRelQ - tempo.barQ, bpm: settings.tempo })
        .catch((err) => {
          backing.stop();
          audioRun = false; // sin base: vuelve el piano de la app
          tempoOptions();
          showMessage('No se pudo reproducir el audio: ' + (err.message || err), true);
        });
    }
    clearInterval(tickTimer);
    tickTimer = setInterval(() => {
      if (withAudio && backing.active) {
        // Hasta que el audio suene de verdad, todo espera (también la cuenta
        // previa), para que los pulsos caigan con el audio. Si el audio
        // falla, backing.active pasa a false y se sigue sin él.
        if (!backing.playing) { tempo.hold(); return; }
        backing.sync(tempo);
      }
      tempo.tick();
    }, 25);
  }
  if (!keepMessage) showMessage('');
  updateControls();
  render();
}

// Stop: vuelve al principio y se queda parado (no hay pausa; decisión del usuario).
function stopEx() {
  // Escalas: ↺ vuelve al principio de la escala actual, no de todo el ejercicio.
  const h = isScales() && score ? currentKeyIndex() : -1;
  stopAll();
  if (h > 0) {
    const i = P().events.findIndex((e) => e.harmonyIndex === h);
    if (i > 0) P().goTo(i);
  }
  showMessage('');
  updateControls();
  render();
}
// Reiniciar: vuelve al principio y empieza otra vez.
function restart() {
  stopEx();
  play();
}

function updateControls() {
  const isTempo = settings.mode === 'tempo';
  const running = isTempo ? tempo.running : wait.active;
  $('btn-play').disabled = running || !(score && score.events.length);
  $('btn-stop').disabled = !(score && score.events.length);
  $('btn-restart').disabled = !(score && score.events.length);
  const st = $('state');
  st.textContent = running ? 'En marcha' : 'Parado';
  st.classList.toggle('on', running);
  $('btn-mode-wait').classList.toggle('selected', !isTempo);
  $('btn-mode-tempo').classList.toggle('selected', isTempo);
  $('bpm').textContent = settings.tempo;
  $('btn-loop').classList.toggle('selected', !!loop);
  $('loop-modes').hidden = !loop;
  $('btn-loop-free').classList.toggle('selected', !!loop && loop.kind === 'free');
  $('btn-loop-col').classList.toggle('selected', !!loop && loop.kind === 'col');
  $('btn-loop-col').hidden = isScales(); // en escalas no hay columnas
  $('btn-hand-rh').classList.toggle('selected', curHand() !== 'lh');
  $('btn-hand-lh').classList.toggle('selected', curHand() !== 'rh');
  $('btn-hand-rh').disabled = $('btn-hand-lh').disabled = running || fixedHand();
  $('btn-hand-rh').hidden = $('btn-hand-lh').hidden = !isScales();
  $('played-panel').classList.toggle('with-hands', isScales());
  // Pentagrama / imágenes: solo en el ejercicio 1 (las imágenes son de las escalas mayores).
  const imgOk = isScales() && settings.exercise === 1;
  $('btn-images').hidden = !isScales();
  $('btn-images').disabled = !imgOk;
  $('btn-images').classList.toggle('selected', imgOk && settings.scaleImages);
  scaleView.setImageMode(imgOk && settings.scaleImages);
  updateExerciseUI(running);
  $('btn-stats').disabled = isScales(); // en escalas los porcentajes ya están en el círculo
  $('btn-loop-weak').classList.toggle('selected', !!loop && loop.kind === 'weak');
  const a = currentAudio();
  const usable = audioUsable();
  $('btn-audio').classList.toggle('selected', usable && settings.audioOn && !!a);
  // Sin audio asignado a la partitura, el botón no hace nada: desactivado
  // (el audio se elige en Opciones → Elegir audio).
  $('btn-audio').disabled = !usable || running || !a;
  $('btn-shuffle').classList.toggle('selected', shuffle);
  // Mientras se toca, solo pausar, reiniciar, tempo y opciones (decisión del
  // usuario): lo demás cambiaría el ejercicio a mitad de ronda.
  for (const id of ['btn-shuffle', 'btn-loop', 'btn-loop-free', 'btn-loop-col', 'btn-loop-weak', 'btn-mode-wait', 'btn-mode-tempo', 'btn-import', 'score-select']) {
    $(id).disabled = running;
  }
  // Essentials, ejercicios 1 y 2: sin bucle ni aleatorio (decisión del usuario;
  // para los demás ejercicios, preguntarle).
  if (noLoopShuffle()) $('btn-loop').disabled = $('btn-shuffle').disabled = true;
  if (running) $('btn-delete').disabled = true;
  else $('btn-delete').disabled = !score;
  $('btn-audio').title = a ? `Audio: ${a.file}` : 'Sin audio: elígelo en Opciones';
  $('opt-audio-name').textContent = a ? a.file : 'ninguno';
}

// ---------- Audio de acompañamiento (iReal) ----------
// Solo en A tempo, tocando la partitura entera y en orden: con bucle o
// aleatorio el audio de iReal no cuadraría (decisión del usuario).
function audioUsable() {
  return settings.mode === 'tempo' && !loop && !shuffle && !isScales();
}

// Los audios se importan desde iCloud Drive y se guardan en el iPad, como
// las partituras. Cada partitura recuerda el suyo; el botón del ribbon lo
// enciende y apaga (solo suena en A tempo).
function currentAudio() {
  if (!score) return null;
  const e = audioEntryFor(scoreKey(settings.lastScore));
  return e ? e.value : null;
}

// El audio se reproduce desde un objectURL del archivo guardado; se libera
// al cambiar para no acumular memoria.
let audioUrl = null;
let audioUrlName = null;
let audioToken = 0;
async function updateBackingSource() {
  const token = ++audioToken;
  const a = currentAudio();
  stopAll();
  const want = settings.audioOn && a ? a.file : null;
  if (want !== audioUrlName) {
    let url = null;
    if (want) {
      try {
        const blob = await lib.getAudio(want);
        if (token !== audioToken) return;
        if (blob) url = URL.createObjectURL(blob);
        else showMessage(`El audio «${want}» ya no está en el iPad. Vuelve a importarlo.`, true);
      } catch (err) {
        if (token !== audioToken) return;
        showMessage(err.message, true);
      }
    }
    backing.setSource(url, a ? a.tempo : 60);
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    audioUrl = url;
    audioUrlName = url ? want : null;
  } else {
    backing.setSource(backing.url, a ? a.tempo : 60); // solo cambia el tempo de exportación
  }
  updateControls();
  render();
}

async function loadAudioList() {
  try {
    return await lib.listAudios();
  } catch (err) {
    showMessage(err.message, true);
    return [];
  }
}

async function importAudios(files) {
  const done = [];
  const errors = [];
  showMessage('Importando audio…');
  for (const file of files) {
    if (!AUDIO_EXT.test(file.name)) { errors.push(`${file.name}: no es un audio (m4a, mp3, wav)`); continue; }
    try {
      await lib.putAudio(file.name, file);
      done.push(file.name);
    } catch (err) {
      errors.push(`${file.name}: ${err.message}`);
    }
  }
  // Si se ha sustituido el que suena, recargarlo.
  if (done.includes(audioUrlName)) { audioUrlName = null; await updateBackingSource(); }
  showMessage([done.length ? `Audio importado: ${done.join(', ')}` : '', errors.length ? 'No se pudo importar — ' + errors.join(' · ') : '']
    .filter(Boolean).join(' · '), errors.length > 0);
  if (!$('audio-dialog').hidden) renderAudioList();
}

let pickerTempo = 60;
async function openAudioPicker() {
  if (!score) return;
  const cur = currentAudio();
  pickerTempo = cur ? cur.tempo : 60;
  $('audio-tempo').textContent = pickerTempo;
  $('audio-for').textContent = scoreKey(settings.lastScore);
  await renderAudioList();
  $('audio-dialog').hidden = false;
}

let audioDeleteArmed = null;
async function renderAudioList() {
  const cur = currentAudio();
  const list = $('audio-list');
  const files = await loadAudioList();
  list.textContent = '';
  audioDeleteArmed = null;
  if (!files.length) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = 'Aún no hay audios. Pulsa «Importar audio…» y elige el que exportaste de iReal a iCloud Drive.';
    list.appendChild(p);
  }
  for (const f of files) {
    const row = document.createElement('div');
    row.className = 'pick-row';
    const b = document.createElement('button');
    b.textContent = f.replace(AUDIO_EXT, '');
    b.dataset.file = f;
    if (cur && cur.file === f) b.classList.add('selected');
    const del = document.createElement('button');
    del.className = 'tool';
    del.dataset.del = f;
    del.title = 'Borrar este audio del iPad';
    del.setAttribute('aria-label', 'Borrar audio');
    del.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';
    row.append(b, del);
    list.appendChild(row);
  }
}

$('audio-list').addEventListener('click', async (e) => {
  const d = e.target.closest('button[data-del]');
  if (d) {
    // Borrar con doble toque (confirmación dentro de la app).
    const name = d.dataset.del;
    if (audioDeleteArmed !== name) {
      audioDeleteArmed = name;
      for (const x of $('audio-list').querySelectorAll('button[data-del]')) x.classList.toggle('danger', x === d);
      showMessage(`¿Borrar el audio «${name}» del iPad? Toca otra vez la papelera.`, true, { bar: true });
      return;
    }
    audioDeleteArmed = null;
    try {
      await lib.deleteAudio(name);
      for (const k of Object.keys(settings.audioByScore)) if (settings.audioByScore[k].file === name) delete settings.audioByScore[k];
      saveSettings();
      showMessage(`Audio borrado: ${name}`);
    } catch (err) {
      showMessage(err.message, true);
    }
    await renderAudioList();
    updateBackingSource();
    return;
  }
  const b = e.target.closest('button[data-file]');
  if (!b) return;
  const old = audioEntryFor(scoreKey(settings.lastScore));
  if (old) delete settings.audioByScore[old.key];
  settings.audioByScore[scoreKey(settings.lastScore)] = { file: b.dataset.file, tempo: pickerTempo };
  settings.audioOn = true;
  saveSettings();
  $('audio-dialog').hidden = true;
  updateBackingSource();
});
$('audio-none').addEventListener('click', () => {
  const old = audioEntryFor(scoreKey(settings.lastScore));
  if (old) delete settings.audioByScore[old.key];
  saveSettings();
  $('audio-dialog').hidden = true;
  updateBackingSource();
});
function changePickerTempo(d) {
  pickerTempo = Math.max(TEMPO_MIN, Math.min(TEMPO_MAX, pickerTempo + d));
  $('audio-tempo').textContent = pickerTempo;
  const cur = currentAudio();
  if (cur) { cur.tempo = pickerTempo; saveSettings(); updateBackingSource(); }
}
$('audio-slower').addEventListener('click', () => changePickerTempo(-TEMPO_STEP));
$('audio-faster').addEventListener('click', () => changePickerTempo(TEMPO_STEP));
$('audio-import').addEventListener('click', () => $('audio-input').click());
$('audio-input').addEventListener('change', (e) => {
  const files = e.target.files ? [...e.target.files] : [];
  e.target.value = '';
  if (files.length) importAudios(files);
});
$('audio-close').addEventListener('click', () => { $('audio-dialog').hidden = true; });
$('audio-dialog').addEventListener('click', (e) => { if (e.target === $('audio-dialog')) $('audio-dialog').hidden = true; });
$('opt-audio-pick').addEventListener('click', () => { $('options').hidden = true; openAudioPicker(); });
$('btn-audio').addEventListener('click', () => {
  if (settings.audioOn && currentAudio()) {
    settings.audioOn = false;
    saveSettings();
    updateBackingSource();
  } else if (currentAudio()) {
    settings.audioOn = true;
    saveSettings();
    updateBackingSource();
  }
});

let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; render(); });
}

let lastKeyShown = -1;
function render() {
  const practice = P();
  const ev = practice.current;
  const r = practice.lastEval;
  view().setCurrent(ev);
  // Essentials: al cambiar de tonalidad, su recuadro EXACTO.
  if (isScales() && score && currentKeyIndex() !== lastKeyShown) { lastKeyShown = currentKeyIndex(); renderHistory(); }
  renderPlayed(ev);

  const states = new Map();
  if (ev && r) {
    const showMissing = settings.showNotes || r.hasFreshWrong;
    for (const m of r.missing) if (showMissing) states.set(m, settings.showNotes ? 'expected' : 'missing');
    for (const [m, st] of r.pressed) {
      states.set(m, st === 'ok' ? 'ok' : st === 'wrong' ? 'wrong' : 'held');
    }
  } else if (ev) {
    // Sin contar (parado, en pausa o cuenta previa): solo lo que se pulsa.
    if (settings.showNotes) for (const n of ev.notes) states.set(n.midi, 'expected');
    for (const m of practice.held.keys()) states.set(m, 'held');
  }
  keyboard.setStates(states);
  renderStats();
}

// Intervalo entre dos notas por semitonos: M mayor, m menor, J justa, A aumentada.
// Más de una octava: el compuesto (9M, 10m…).
const INTERVALS = ['8J', '2m', '2M', '3m', '3M', '4J', '4A', '5J', '6m', '6M', '7m', '7M'];
function intervalName(semis) {
  if (semis <= 0) return semis === 0 ? '1J' : '';
  const oct = Math.floor((semis - 1) / 12);
  const base = INTERVALS[semis % 12];
  const num = semis % 12 === 0 ? 8 : Number(base[0]);
  // El tritono con sus tres nombres (decisión del usuario).
  if (semis % 12 === 6) return `${4 + 7 * oct}A/${5 + 7 * oct}D/TRI`;
  return (num + 7 * oct) + base.slice(1);
}
// Visor del acorde tocado: lectura literal de lo que suena ahora mismo.
let lastPlayedKey = '';
function renderPlayed(ev) {
  const notes = [...P().held.keys()];
  const key = notes.sort((a, b) => a - b).join(',') + '|' + (ev ? ev.symbol : '');
  if (key === lastPlayedKey) return;
  lastPlayedKey = key;
  const { name, notes: names } = detectChord(notes, ev ? ev.symbol : '');
  // Dos notas: el intervalo (3M, 4J…) en lugar del acorde (decisión del usuario).
  const iv = notes.length === 2 ? intervalName(notes[1] - notes[0]) : '';
  $('played').textContent = notes.length ? (iv || name || '?') : '—';
  $('played').classList.toggle('tri', iv.includes('/')); // «4A/5D/TRI» más pequeño para que quepa
  $('played-notes').textContent = names;
}

function renderStats() {
  // En Essentials, una tonalidad sin rondas es un 0 %.
  const v = lastAvg === null && isScales() && score ? 0 : lastAvg;
  $('pct-exact').textContent = v === null ? '—' : Math.round(v) + '%';
}

// Mensajes: los cortos, en la barra de arriba (a la izquierda del estado);
// los largos y los errores, en una ventanita con «Aceptar» (decisión del
// usuario). opts.bar: siempre en la barra (p. ej. «toca otra vez la papelera»).
const MSG_BAR_MAX = 60;
function showMessage(text, isError = false, opts = {}) {
  const el = $('message');
  if (text && !opts.bar && (isError || text.length > MSG_BAR_MAX)) {
    $('msg-text').textContent = text;
    $('msg-text').classList.toggle('error', isError);
    $('msg-dialog').hidden = false;
    text = ''; // la barra se limpia
  }
  el.textContent = text;
  el.title = text;
  el.classList.toggle('error', isError && !!text);
}
$('msg-ok').addEventListener('click', () => { $('msg-dialog').hidden = true; $('msg-text').textContent = ''; });

// ---------- Entrada ----------
function press(midi) {
  P().noteOn(midi);
}
function release(midi) {
  P().noteOff(midi);
}

const keyboard = new Keyboard($('keyboard'), { onPress: press, onRelease: release });

// Tocar un compás del lead sheet: con el bucle activo, elige su inicio y
// final; si no, salta a ese compás.
const leadsheet = new LeadSheet($('leadsheet'), (measureIndex) => {
  if (settings.mode === 'tempo' ? tempo.running : wait.active) return; // en marcha no se salta ni se cambia el bucle
  if (loop) {
    selectLoopMeasure(measureIndex);
    return;
  }
  const practice = P();
  if (practice === tempo && tempo.running) return; // en marcha no se salta
  // Primer acorde de ese compás o, si no tiene, el siguiente de su tonalidad.
  const row = Math.floor(measureIndex / KEY_MEASURES);
  let i = practice.events.findIndex((e) => Math.floor(e.measureIndex / KEY_MEASURES) === row && e.measureIndex >= measureIndex);
  if (i < 0) i = practice.events.findIndex((e) => e.measureIndex >= measureIndex);
  if (i >= 0) practice.goTo(i);
  updateControls();
});

onNoteOn((note) => press(note));
onNoteOff((note) => release(note));

// Estado del MIDI. La lista de dispositivos no basta para saber si llegan
// notas (por Bluetooth la conexión puede quedarse colgada con el piano en la
// lista): un punto parpadea con cada mensaje y, si el piano manda su señal
// periódica de «sigo aquí» (0xFE) y deja de llegar, el aviso pasa a naranja.
// Tocar el estado reconecta.
let midiName = '';
let midiLastMsg = 0;
let midiSensing = false;   // el piano manda 0xFE: se puede vigilar la conexión
let midiBlinkTimer = 0;
function setMidiStatus(text, cls) {
  $('midi-text').textContent = text;
  $('midi-status').className = 'midi ' + (cls || '');
}
onStateChange((st) => {
  if (!st.supported) {
    midiName = '';
    setMidiStatus('MIDI: no disponible', 'off');
    if (st.error) showMessage(st.error, true);
  } else if (!st.inputs.length) {
    midiName = '';
    setMidiStatus('MIDI: sin dispositivos', 'off');
  } else {
    midiName = st.inputs.join(', ');
    setMidiStatus('MIDI: ' + midiName, 'on');
  }
});
onActivity((status) => {
  midiLastMsg = performance.now();
  if (status === 0xfe) midiSensing = true;
  if (midiName && $('midi-status').classList.contains('warn')) setMidiStatus('MIDI: ' + midiName, 'on');
  const dot = $('midi-dot');
  dot.classList.add('blink');
  clearTimeout(midiBlinkTimer);
  midiBlinkTimer = setTimeout(() => dot.classList.remove('blink'), 120);
});
setInterval(() => {
  if (midiName && midiSensing && performance.now() - midiLastMsg > 1500) {
    setMidiStatus('MIDI: sin señal · toca para reconectar', 'warn');
  }
}, 1000);
$('midi-status').addEventListener('click', async () => {
  setMidiStatus('MIDI: reconectando…', '');
  midiSensing = false;
  await reconnect();
});

// ---------- Controles ----------
const optShow = $('opt-show');
optShow.checked = settings.showNotes;
optShow.addEventListener('change', () => {
  settings.showNotes = optShow.checked;
  saveSettings();
  render();
});

function renderRootOption() {
  for (const b of $('opt-root').querySelectorAll('button')) {
    b.classList.toggle('selected', b.dataset.range === settings.rootRange);
  }
}
$('opt-root').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || !(b.dataset.range in ROOT_RANGES)) return;
  settings.rootRange = b.dataset.range;
  saveSettings();
  renderRootOption();
  renderKeysOption();
  wait.setOptions(matchOptions());
  tempo.setOptions(matchOptions());
  if (score) setupKeyboardRange(score.events);
});

function renderKeysOption() {
  for (const b of $('opt-keys').querySelectorAll('button[data-zone]')) {
    b.classList.toggle('selected', !!settings.keys[b.dataset.zone]);
  }
}
$('opt-keys').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-zone]');
  if (!b) return;
  const zone = b.dataset.zone;
  const on = !settings.keys[zone];
  if (zone === 'left') {
    settings.keys.left = on;
  } else {
    // El teclado es continuo: C6 incluye C5, y el ✱ derecho incluye ambas.
    const i = RIGHT_ZONES.indexOf(zone);
    RIGHT_ZONES.forEach((name, j) => {
      if (on && j <= i) settings.keys[name] = true;
      if (!on && j >= i) settings.keys[name] = false;
    });
  }
  saveSettings();
  renderKeysOption();
  if (score) setupKeyboardRange(score.events);
  render();
});

$('btn-options').addEventListener('click', () => { $('options').hidden = false; });
$('btn-close-options').addEventListener('click', () => { $('options').hidden = true; });
$('options').addEventListener('click', (e) => {
  if (e.target === $('options')) $('options').hidden = true; // tocar fuera cierra
});

// A tempo
const optMetro = $('opt-metronome');
const optChords = $('opt-chords');
optMetro.checked = settings.metronome;
optChords.checked = settings.playChords;
// Con la base de iReal sonando, el piano de la app se calla (decisión del
// usuario): si quiere piano, lo exporta en la propia base.
let audioRun = false;
function tempoOptions() {
  tempo.setOptions({
    metronome: settings.metronome,
    playChords: settings.playChords && !audioRun,
    // Escalas (negras): ventana de medio tiempo antes y después de cada nota.
    marginBeats: isScales() ? SCALE_WINDOW : settings.marginBeats,
    earlyBeats: isScales() ? SCALE_WINDOW : null,
  });
}
optMetro.addEventListener('change', () => { settings.metronome = optMetro.checked; saveSettings(); tempoOptions(); });
optChords.addEventListener('change', () => { settings.playChords = optChords.checked; saveSettings(); tempoOptions(); });
function renderMarginOption() {
  for (const b of $('opt-margin').querySelectorAll('button')) {
    b.classList.toggle('selected', Number(b.dataset.margin) === settings.marginBeats);
  }
}
$('opt-margin').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-margin]');
  if (!b) return;
  settings.marginBeats = Number(b.dataset.margin);
  saveSettings();
  renderMarginOption();
  tempoOptions();
});

// Volúmenes (mitad del recorrido = volumen del iPad)
for (const [id, key, apply] of [
  ['opt-vol-audio', 'volAudio', audio.setElementVolume],
  ['opt-vol-chord', 'volChord', audio.setChordVolume],
]) {
  const el = $(id);
  el.value = settings[key];
  apply(settings[key]);
  el.addEventListener('input', () => {
    settings[key] = Number(el.value);
    apply(settings[key]);
    saveSettings();
  });
}

// Transporte y modo
$('btn-play').addEventListener('click', () => play());
$('btn-stop').addEventListener('click', stopEx);
$('btn-restart').addEventListener('click', restart);
function setMode(mode) {
  if (settings.mode === mode) return;
  stopAll();
  settings.mode = mode;
  saveSettings();
  renderHistory();
  showMessage('');
  updateControls();
  render();
}
$('btn-mode-wait').addEventListener('click', () => setMode('wait'));
$('btn-mode-tempo').addEventListener('click', () => setMode('tempo'));
function changeTempo(delta) {
  settings.tempo = Math.max(TEMPO_MIN, Math.min(TEMPO_MAX, settings.tempo + delta));
  tempo.setTempo(settings.tempo); // también mientras suena
  backing.setTempo(settings.tempo);
  renderHistory();
  saveSettings();
  updateControls();
}
$('btn-slower').addEventListener('click', () => changeTempo(-TEMPO_STEP));
$('btn-faster').addEventListener('click', () => changeTempo(TEMPO_STEP));
// Al quitar bucle o aleatorio en escalas, se queda en la escala en la que se estaba.
function keepScaleFocus() {
  const cur = P().current;
  if (isScales() && cur && cur.harmonyIndex >= 0) scaleFocus = cur.harmonyIndex;
}
$('btn-shuffle').addEventListener('click', () => {
  if (shuffle) keepScaleFocus();
  shuffle = !shuffle;
  showMessage(shuffle ? 'Tonalidades en orden aleatorio.' : '');
  applyRegion(true);
});
// Elegir el bucle tocando compases del lead sheet.
//   Libre  : primer toque = inicio, segundo = final (compases seguidos).
//   Columna: primer toque = esa columna desde ese compás; segundo toque en la
//            misma columna = hasta ahí (en otra columna, empieza de nuevo).
function setLoop(next, message) {
  const prev = loop;
  loop = next;
  if (next && !score.events.some((ev) => loopMeasures().includes(ev.measureIndex))) {
    loop = prev;
    showMessage('Esa columna no tiene acordes nuevos (el acorde viene ligado del compás anterior).', true);
    return false;
  }
  applyRegion(true);
  if (message) showMessage(message);
  return true;
}
function colLabel(l) {
  const nums = [];
  for (let i = l.a; i <= l.b; i += KEY_MEASURES) nums.push(score.measures[i].number);
  return nums.length > 4 ? `${nums.slice(0, 3).join(', ')}… ${nums[nums.length - 1]}` : nums.join(', ');
}
function fullColumn(mi) {
  const col = mi % KEY_MEASURES;
  let b = col;
  while (b + KEY_MEASURES < score.measures.length) b += KEY_MEASURES;
  return { kind: 'col', a: col, b };
}
function selectLoopMeasure(mi) {
  if (loop.kind === 'weak') {
    showMessage('Para elegir compases a mano, pulsa Libre o Columna.');
    return;
  }
  if (loop.kind === 'col') {
    if (loopSelecting && mi % KEY_MEASURES === loop.a % KEY_MEASURES) {
      const next = { kind: 'col', a: Math.min(loop.a, mi), b: Math.max(loop.a, mi) };
      loopSelecting = false;
      setLoop(next, `Bucle en columna: compases ${colLabel(next)}`);
    } else {
      // Esa columna desde el compás tocado hacia abajo; un segundo toque en
      // la misma columna elige hasta dónde.
      const next = { kind: 'col', a: mi, b: fullColumn(mi).b };
      if (setLoop(next)) {
        loopSelecting = true;
        showMessage(`Bucle en columna: compases ${colLabel(next)}. Toca otro compás de esta columna para elegir hasta dónde.`);
      }
    }
    return;
  }
  if (!loopSelecting) {
    loopSelecting = true;
    setLoop({ kind: 'free', a: mi, b: mi }, 'Toca el último compás del bucle.');
  } else {
    loopSelecting = false;
    const next = { kind: 'free', a: Math.min(loop.a, mi), b: Math.max(loop.a, mi) };
    setLoop(next, `Bucle: compases ${score.measures[next.a].number}–${score.measures[next.b].number}`);
  }
}
function currentMeasure() {
  const cur = P().current;
  return cur ? cur.measureIndex : 0;
}
// Escalas: compases de una escala (por su índice de cifrado).
function scaleMeasures(h) {
  const ms = score.events.filter((ev) => ev.harmonyIndex === h).map((ev) => ev.measureIndex);
  return [Math.min(...ms), Math.max(...ms)];
}
function loopFree() {
  if (isScales()) {
    // La escala actual.
    const cur = P().current;
    const [a, b] = scaleMeasures(cur ? cur.harmonyIndex : 0);
    loopSelecting = false;
    setLoop({ kind: 'free', a, b, h: cur ? cur.harmonyIndex : 0 },
      'Bucle en esta escala. Para elegir otras, toca la primera y la última casilla.');
    return;
  }
  // La línea actual (4 compases = una tonalidad).
  const a = currentMeasure() - (currentMeasure() % KEY_MEASURES);
  loopSelecting = false;
  setLoop({ kind: 'free', a, b: Math.min(a + KEY_MEASURES - 1, score.measures.length - 1) },
    'Bucle en esta línea. Para elegir otro, toca el primer y el último compás.');
}
function loopColumn() {
  // La columna del compás actual, entera.
  loopSelecting = false;
  const next = fullColumn(currentMeasure());
  if (!setLoop(next)) return;
  showMessage(`Bucle en columna: compases ${colLabel(next)}. Toca un compás para elegir otra columna.`);
}
$('btn-loop').addEventListener('click', () => {
  loopSelecting = false;
  loopScaleStart = null;
  if (loop) {
    keepScaleFocus();
    loop = null;
    showMessage('');
    applyRegion(true);
  } else if (score && score.measures.length) {
    loopFree();
  }
});
$('btn-loop-free').addEventListener('click', () => { if (loop && loop.kind !== 'free') loopFree(); });
$('btn-loop-col').addEventListener('click', () => { if (loop && loop.kind !== 'col') loopColumn(); });
// Solo los compases con un Real medio por debajo del 85 % (en las rondas a la vista).
const WEAK_REAL = 85;
$('btn-loop-weak').addEventListener('click', () => {
  if (!loop || loop.kind === 'weak') return;
  let list = [...measureStats()].filter(([, s]) => s.exact < WEAK_REAL).map(([k]) => k).sort((a, b) => a - b);
  if (isScales()) {
    // Las claves son escalas: pasar a sus compases.
    list = list.flatMap((h) => { const [a, b] = scaleMeasures(h); return Array.from({ length: b - a + 1 }, (_, i) => a + i); });
  }
  if (!list.length) {
    showMessage(measureStats().size ? `Ningún compás por debajo del ${WEAK_REAL} % de Exacto. ¡Bien!` : 'Aún no hay rondas con estadísticas por compás.');
    return;
  }
  loopSelecting = false;
  setLoop({ kind: 'weak', a: list[0], b: list[list.length - 1], list },
    `Bucle con los ${list.length} compases por debajo del ${WEAK_REAL} % de Exacto.`);
});
$('score-select').addEventListener('change', (e) => { showMessage(''); selectScore(e.target.value); });
$('btn-import').addEventListener('click', () => $('file-input').click());
$('file-input').addEventListener('change', (e) => {
  const files = e.target.files ? [...e.target.files] : [];
  e.target.value = '';
  if (files.length) importFiles(files);
});
$('btn-delete').addEventListener('click', onDeleteClick);

// Si la app pasa a segundo plano (iPad bloqueado, otra app), iOS congela el
// audio: mejor parar limpio que volver con el reloj desfasado.
document.addEventListener('visibilitychange', () => {
  if (document.hidden && tempo.running) stopEx(); // parar (Reiniciar volvería a empezar)
});

// ---------- Copia de seguridad (ajustes + historial) ----------
// Un archivo .json que el usuario guarda donde quiera (iCloud Drive). Las
// partituras y los audios no van dentro: sus originales ya están en iCloud.
const BACKUP_APP = 'jazz-piano-trainer';
const BACKUP_OLD_DAYS = 7;

function renderBackupAge() {
  const el = $('backup-age');
  const last = settings.lastBackup ? new Date(settings.lastBackup) : null;
  if (!last || Number.isNaN(last.getTime())) {
    el.textContent = 'Aún no has guardado ninguna copia';
    el.classList.add('old');
    return;
  }
  const days = Math.floor((Date.now() - last.getTime()) / 86400000);
  el.textContent = days <= 0 ? 'Última copia: hoy' : days === 1 ? 'Última copia: ayer' : `Última copia: hace ${days} días`;
  el.classList.toggle('old', days >= BACKUP_OLD_DAYS);
}

async function saveBackup() {
  const now = new Date();
  const data = {
    app: BACKUP_APP,
    version: 1,
    date: now.toISOString(),
    settings: { ...settings, lastBackup: now.toISOString() },
    history: store.load('history', []),
  };
  // Siempre el mismo nombre: al guardarla en la misma carpeta de iCloud, iOS
  // ofrece reemplazar la anterior (una web no puede sobrescribirla sola).
  // La fecha va dentro del archivo.
  const name = 'Backup TrainerPiano.json';
  const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
  const file = new File([blob], name, { type: 'application/json' });
  let done = false;
  // 1) Hoja de compartir del sistema (en el iPad: «Guardar en Archivos»).
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file] }); // solo el archivo: con title, iOS guarda además un texto.txt
      done = true;
    }
  } catch (err) {
    if (err && err.name === 'AbortError') { showMessage('Copia cancelada.'); return; }
  }
  // 2) Descarga normal.
  if (!done) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    done = true;
  }
  settings.lastBackup = now.toISOString();
  saveSettings();
  renderBackupAge();
  showMessage(`Copia preparada: ${name}. Guárdala en tu carpeta de iCloud Drive y elige «Reemplazar».`);
}

async function restoreBackup(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    showMessage('Ese archivo no es una copia de la app.', true);
    return;
  }
  if (!data || data.app !== BACKUP_APP || !data.settings || !Array.isArray(data.history)) {
    showMessage('Ese archivo no es una copia de la app.', true);
    return;
  }
  // Historial: se juntan el actual y el de la copia (nada se pierde).
  const key = (r) => `${r.date}|${r.score}|${r.mode}`;
  const merged = new Map(store.load('history', []).map((r) => [key(r), r]));
  for (const r of data.history) if (r && r.date && hasDetail(r)) merged.set(key(r), r);
  const history = [...merged.values()].sort((x, y) => String(x.date).localeCompare(String(y.date)));
  store.save('history', history.slice(-500));
  // Ajustes: los de la copia, pero sin cambiar la partitura abierta.
  const restored = { ...data.settings, lastScore: settings.lastScore };
  store.save('settings', restored);
  const d = new Date(data.date);
  showMessage(`Copia del ${d.getDate()}/${d.getMonth() + 1} restaurada. Recargando…`);
  stopAll();
  setTimeout(() => location.reload(), 900);
}

$('btn-backup').addEventListener('click', saveBackup);
$('btn-restore').addEventListener('click', () => $('restore-input').click());
$('restore-input').addEventListener('change', (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (file) restoreBackup(file);
});

// Versión publicada (https): guardar la app para abrirla sin conexión.
if (location.protocol === 'https:' && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => { /* sin modo sin conexión */ });
}

// Acceso para las pruebas automáticas (solo con index.html?pruebas).
if (/[?&]pruebas\b/.test(location.search)) {
  window.__app = {
    tempo, wait, backing, audio,
    // Cargar una partitura sin pasar por la biblioteca (capturas de pantalla).
    // Pruebas: probar el código de dos manos aunque los ejercicios actuales sean de una.
    setEndBeatMs(ms) { endBeatMs = ms; },
    setRhOnly(list) { RH_ONLY_EX = list; scaleView.setHand(curHand()); applyRegion(); renderHistory(); updateControls(); },
    debugLoad(xml) { fullScore = parseMusicXML(xml); score = exerciseOf(fullScore); scaleFocus = 0; scaleView.quality = EX_QUALITY[settings.exercise] || ''; setupKeyboardRange(score.events); view().load(score); applyRegion(); renderHistory(); updateControls(); },
  };
}

// ---------- Arranque ----------
$('btn-start').addEventListener('click', async () => {
  $('start').hidden = true;
  audio.unlock();
  audio.loadPiano('sonidos/piano/'); // en segundo plano
  await initMidi();
});

// ---------- Modo Escalas ----------
// Tocar una casilla de escala: con bucle, elige la primera y la última escala
// del bucle; si no, salta a esa escala.
let loopScaleStart = null;
const scaleView = new ScaleView($('scaleview'), $('sv-keys'), (h) => jumpToScale(h));
// Imágenes de digitación de las escalas mayores (ejercicio 1), dentro de la app:
// recursos/escalas/mayor/F-RH-ASC.jpg (bemol = b, sostenido = s). Las prepara tools/preparar_recursos.sh.
// C mayor no tiene (no las necesita, decisión del usuario): se ve el pentagrama.
scaleView.imageFor = (sym, hand, dir) =>
  settings.exercise === 1 && sym !== 'C' ? `recursos/escalas/mayor/${sym.replace('♭', 'b').replace('♯', 's')}-${hand}-${dir}.jpg` : null;
// Líneas del pentagrama: cuatriadas (8 acordes) en una; 2-5-1, tipo A y tipo B.
scaleView.rowSplit = () => (settings.exercise === 5 ? [8] : settings.exercise === 6 ? [3, 3] : null);
scaleView.fixedClefs = () => BOTH_HANDS_EX.includes(settings.exercise);
scaleView.rowLabels = () => (settings.exercise === 6 ? ['Tipo A', 'Tipo B'] : null);
// Dónde la digitación del PDF del profesor difiere de las imágenes (ejercicio 1).
const IMAGE_DIFF = { 'F': ['LH'], 'B♭': ['RH'], 'E♭': ['RH'] };
scaleView.fingerMark = (sym, hand) => settings.exercise === 1 && (IMAGE_DIFF[sym] || []).includes(hand);
function jumpToScale(h) {
  if (!score || isRunning()) return;
  if (loop) {
    if (loopScaleStart === null) {
      loopScaleStart = h;
      const [a, b] = scaleMeasures(h);
      setLoop({ kind: 'free', a, b }, 'Toca la última escala del bucle.');
    } else {
      const h1 = Math.min(loopScaleStart, h);
      const h2 = Math.max(loopScaleStart, h);
      loopScaleStart = null;
      setLoop({ kind: 'free', a: scaleMeasures(h1)[0], b: scaleMeasures(h2)[1] },
        h1 === h2 ? 'Bucle en esta escala.' : `Bucle de ${score.harmonies[h1].symbol} a ${score.harmonies[h2].symbol}.`);
    }
    return;
  }
  if (isScales() && !shuffle) { scaleFocus = h; applyRegion(); renderHistory(); return; }
  const practice = P();
  const i = practice.events.findIndex((e) => e.harmonyIndex === h);
  if (i >= 0) practice.goTo(i);
  updateControls();
}

/** Vista que ocupa la izquierda: lead sheet (acordes) o escalas. */
function view() { return isScales() ? scaleView : leadsheet; }

function applyPracticeModeUI() {
  $('leadsheet').hidden = isScales();
  $('scales').hidden = !isScales();
  scaleView.setHand(curHand());
}

/** Cambia la pantalla al tipo de la partitura que se abre (acordes / escalas). */
function usePracticeMode(mode) {
  if (mode === settings.practiceMode) return;
  stopAll();
  loop = null;
  loopSelecting = false;
  loopScaleStart = null;
  shuffle = false;
  shownRound = null;
  view().load(null);
  settings.practiceMode = mode;
  saveSettings();
  applyPracticeModeUI();
  wait.setOptions(matchOptions());
  tempo.setOptions(matchOptions());
  tempoOptions();
}

// Ejercicios de Essentials que son solo de mano derecha (decisión del usuario):
// el botón de la izquierda sale desactivado y solo cuentan las rondas de la derecha.
// La mano elegida (settings.hand) se guarda para los ejercicios que usen las dos.
let RH_ONLY_EX = [1, 2, 3, 4];
// Ejercicios con las dos manos siempre (fundamental en la izquierda + acorde en la derecha).
const BOTH_HANDS_EX = [5, 6];
function rhOnly() { return isScales() && RH_ONLY_EX.includes(settings.exercise); }
function bothOnly() { return isScales() && BOTH_HANDS_EX.includes(settings.exercise); }
function fixedHand() { return rhOnly() || bothOnly(); }
function curHand() { return handFor(settings.exercise); }
/** La mano con la que cuenta cada ejercicio: 1-4 la derecha, 5-6 las dos (cada mano lleva sus estadísticas;
 *  el círculo y el general suman cada ejercicio con la suya, no con la del ejercicio abierto). */
function handFor(ex) {
  if (isScales() && RH_ONLY_EX.includes(ex)) return 'rh';
  if (isScales() && BOTH_HANDS_EX.includes(ex)) return 'both';
  return settings.hand;
}
// Manos: dos botones que se activan por separado (al menos uno encendido).
function toggleHand(which) {
  if (fixedHand()) return;
  let rh = settings.hand !== 'lh';
  let lh = settings.hand !== 'rh';
  if (which === 'rh') rh = !rh; else lh = !lh;
  if (!rh && !lh) return; // siempre al menos una mano
  setHand(rh && lh ? 'both' : rh ? 'rh' : 'lh');
}
$('btn-hand-rh').addEventListener('click', () => toggleHand('rh'));
$('btn-images').addEventListener('click', () => {
  settings.scaleImages = !settings.scaleImages;
  saveSettings();
  updateControls();
});
$('btn-hand-lh').addEventListener('click', () => toggleHand('lh'));
function setHand(hand) {
  if (hand === settings.hand) return;
  const cur = P().current;
  settings.hand = hand;
  saveSettings();
  scaleView.setHand(curHand());
  applyRegion();
  // Seguir en la misma escala con la otra mano.
  if (cur) {
    const i = P().events.findIndex((e) => e.harmonyIndex === cur.harmonyIndex);
    if (i > 0) P().goTo(i);
  }
  renderHistory(); // el historial va por mano
}

// ---------- Comentarios de cada partitura (lápiz) ----------
function notesKey(name) { return `${scoreType(name)}|${name}`; }
function currentScoreName() { return settings.lastScore ? settings.lastScore.slice(2) : ''; }
function updateNotesButton() {
  const name = score ? currentScoreName() : '';
  $('btn-notes').disabled = !name;
  $('btn-notes').classList.toggle('has-notes', !!(name && settings.notes[notesKey(name)]));
}
$('btn-notes').addEventListener('click', () => {
  const name = currentScoreName();
  if (!score || !name) return;
  $('notes-for').textContent = name;
  $('notes-text').value = settings.notes[notesKey(name)] || '';
  $('notes-dialog').hidden = false;
});
$('notes-cancel').addEventListener('click', () => { $('notes-dialog').hidden = true; });
$('notes-save').addEventListener('click', () => {
  const name = currentScoreName();
  const text = $('notes-text').value.trim();
  if (text) settings.notes[notesKey(name)] = text;
  else delete settings.notes[notesKey(name)];
  saveSettings();
  $('notes-dialog').hidden = true;
  updateNotesButton();
  showMessage('Comentarios guardados.');
});

(async function boot() {
  applyPracticeModeUI();
  renderRootOption();
  renderKeysOption();
  renderMarginOption();
  renderBackupAge();
  wait.setOptions(matchOptions());
  tempo.setOptions(matchOptions());
  tempoOptions();
  tempo.setTempo(settings.tempo);
  updateControls();
  lib.requestPersistence();
  await refreshLibrary();
  await selectScore(settings.lastScore);
})();
