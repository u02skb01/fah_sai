// Fah Sai stage: boot, navigation, the timed journey and the test hooks.
// Keys and hooks follow stage/DATA_CONTRACT.md.

import { loadData } from './data.js';
import { Sensor } from './sensor.js';
import { renderDetails } from './details.js';
import { fitStage } from './fit.js';
import { TITLES, buildScene2, buildScene3, buildScene4, initScene1, playReveal, updateScene1 } from './scenes.js';

const STAGE_W = 1920;
const STAGE_H = 1080;
const DURATIONS_S = [12, 14, 13, 13]; // the timed journey: 52 s, then it rests on scene 4
const SCENES = DURATIONS_S.length;

const $ = (id) => document.getElementById(id);
const body = document.body;
const stageEl = $('stage');

/* ---------- URL parameters ---------- */

function readParams() {
  const q = new URLSearchParams(location.search);
  const scene = Number.parseInt(q.get('scene') || '1', 10);
  let station = 'http://127.0.0.1:8787';
  const raw = q.get('station');
  if (raw) {
    try {
      const u = new URL(raw);
      if (u.protocol === 'http:' || u.protocol === 'https:') station = u.href;
    } catch { /* keep the default */ }
  }
  return {
    scene: scene >= 1 && scene <= SCENES ? scene : 1,
    autoplay: q.get('autoplay') === '1',
    nosensor: q.get('nosensor') === '1',
    capture: q.get('capture') === '1',
    station,
  };
}

const params = readParams();

/* ---------- fixed 1920 x 1080 stage, scaled to the window ---------- */

function fit() {
  const s = Math.min(window.innerWidth / STAGE_W, window.innerHeight / STAGE_H);
  stageEl.style.transform = `translate(-50%, -50%) scale(${s})`;
}
window.addEventListener('resize', fit);
fit();

/* ---------- state ---------- */

const state = { scene: params.scene, playing: false, details: false, detailsPage: 0 };
let data = null;
let sensor = null;
let playTimer = null;
let fillAnimation = null;

function sensorView() {
  return sensor ? sensor.view() : null;
}

function refreshDetails() {
  if (!state.details || !data) return;
  const { page, pages } = renderDetails($('details-body'), state.scene, data, sensorView(), state.detailsPage);
  state.detailsPage = page;
  $('details-title').textContent = `Details · ${TITLES[state.scene - 1]}`;
  $('details-keys').textContent = pages > 1 ? `Page ${page + 1} of ${pages} · ${page + 1 < pages ? '↓ next page' : '↑ first page'} · D closes` : 'D closes';
}

function turnDetailsPage(step) {
  if (!state.details) return;
  state.detailsPage = Math.max(0, state.detailsPage + step);
  refreshDetails();
}

/* ---------- progress ---------- */

function drawProgress() {
  const segs = $('progress').querySelectorAll('.seg');
  segs.forEach((seg, i) => {
    seg.classList.toggle('done', i + 1 < state.scene);
    seg.classList.toggle('current', i + 1 === state.scene);
  });
  $('progress').setAttribute('aria-label', `Scene ${state.scene} of ${SCENES}`);
  $('progress-count').textContent = `${state.scene} / ${SCENES}`;
  if (fillAnimation) { fillAnimation.cancel(); fillAnimation = null; }
  const fill = segs[state.scene - 1].querySelector('i');
  if (state.playing && fill.animate) {
    fillAnimation = fill.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: DURATIONS_S[state.scene - 1] * 1000, easing: 'linear', fill: 'forwards' });
  }
}

/* ---------- scenes ---------- */

function showScene(n, { replayEntrance = true } = {}) {
  state.scene = n;
  body.dataset.scene = String(n);
  document.querySelectorAll('.scene').forEach((el, i) => {
    const active = i + 1 === n;
    el.classList.toggle('is-active', active);
    el.setAttribute('aria-hidden', active ? 'false' : 'true');
    if (active && replayEntrance) {
      el.classList.remove('enter');
      void el.offsetWidth;
      el.classList.add('enter');
    }
  });
  $('scene-no').textContent = String(n);
  $('scene-title').textContent = TITLES[n - 1];
  fitStage();
  if (n === 2 && replayEntrance) playReveal();
  drawProgress();
  if (state.details) { state.detailsPage = 0; refreshDetails(); }
}

/* ---------- the timed journey ---------- */

function clearPlayTimer() {
  if (playTimer) { clearTimeout(playTimer); playTimer = null; }
}

function scheduleAdvance() {
  clearPlayTimer();
  playTimer = setTimeout(() => {
    if (!state.playing) return;
    if (state.scene < SCENES) {
      showScene(state.scene + 1);
      scheduleAdvance();
    } else {
      stop(); // rests on the last scene
    }
  }, DURATIONS_S[state.scene - 1] * 1000);
}

function play({ fromTopAtEnd = true } = {}) {
  if (state.playing) return;
  setDetails(false);
  state.playing = true;
  body.dataset.playing = '1';
  // From the last scene at rest, the journey starts again from the top.
  showScene(fromTopAtEnd && state.scene === SCENES ? 1 : state.scene);
  scheduleAdvance();
}

function stop() {
  clearPlayTimer();
  if (!state.playing) return;
  state.playing = false;
  delete body.dataset.playing;
  drawProgress();
}

/* ---------- navigation (any manual move ends the timed journey) ---------- */

function goto(n) {
  const target = Math.min(SCENES, Math.max(1, Math.trunc(Number(n)) || 1));
  stop();
  showScene(target);
}
const next = () => { if (state.scene < SCENES) goto(state.scene + 1); else stop(); };
const prev = () => { if (state.scene > 1) goto(state.scene - 1); else stop(); };

function restart() {
  stop();
  setDetails(false);
  if (sensor) sensor.recording.restart();
  showScene(1);
  renderSensor();
}

/* ---------- details layer ---------- */

function setDetails(open) {
  if (open === state.details) return;
  state.details = open;
  const panel = $('details');
  if (open) {
    stop();
    body.dataset.details = '1';
    panel.hidden = false;
    state.detailsPage = 0;
    refreshDetails();
  } else {
    delete body.dataset.details;
    panel.hidden = true;
  }
  $('keys-hint').textContent = open ? 'D closes' : 'D details';
}

/* ---------- full screen ---------- */

function toggleFullScreen() {
  const el = document.documentElement;
  const current = document.fullscreenElement || document.webkitFullscreenElement;
  try {
    if (current) {
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      if (exit) Promise.resolve(exit.call(document)).catch(() => {});
    } else {
      const enter = el.requestFullscreen || el.webkitRequestFullscreen;
      if (enter) Promise.resolve(enter.call(el)).catch(() => {});
    }
  } catch { /* full screen is a convenience; the browser's own full screen works too */ }
}

/* ---------- keys ---------- */

function onKey(e) {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key;
  let handled = true;
  if (k === 'ArrowRight' || k === ' ' || k === 'Spacebar' || k === 'PageDown') next();
  else if (k === 'ArrowLeft' || k === 'PageUp') prev();
  else if (k >= '1' && k <= String(SCENES) && k.length === 1) goto(Number(k));
  else if (k === 'p' || k === 'P') { if (state.playing) stop(); else play(); }
  else if (k === 'd' || k === 'D') setDetails(!state.details);
  else if (k === 'f' || k === 'F') toggleFullScreen();
  else if (k === 'r' || k === 'R') restart();
  else if (k === 'b' || k === 'B') { if (state.scene === 2) playReveal(); }
  else if (k === 'Escape') setDetails(false);
  else if ((k === 'ArrowDown' || k === 'ArrowUp') && state.details) turnDetailsPage(k === 'ArrowDown' ? 1 : -1);
  else handled = false;
  if (handled) e.preventDefault();
}
window.addEventListener('keydown', onKey);

/* ---------- pointer: hidden while idle, always hidden when capturing ---------- */

let idleTimer = null;
function pointerMoved() {
  if (params.capture) return;
  body.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => body.classList.add('idle'), 2500);
}
window.addEventListener('mousemove', pointerMoved);

/* ---------- sensor ---------- */

let fittedFor = null;
function renderSensor() {
  const v = sensorView();
  if (!v) return;
  updateScene1(v);
  if (v.kind !== fittedFor) { fittedFor = v.kind; fitStage(); } // another label: the status row is measured again
  if (state.details && state.scene === 1) refreshDetails();
}

/* ---------- test hooks ---------- */

window.__stage = {
  goto,
  next,
  prev,
  play: () => play(),
  stop,
  state: () => ({ scene: state.scene, playing: state.playing, sensor: body.dataset.sensor, details: state.details }),
  details: (open) => setDetails(open === undefined ? !state.details : !!open),
  replayReveal: playReveal,
  restart,
};

/* ---------- boot ---------- */

async function boot() {
  if (params.capture) {
    body.classList.add('capture');
    $('capture-tag').hidden = false;
  }
  data = await loadData();

  if (data.notReal.length) {
    const bar = $('devbar');
    bar.textContent = `DEVELOPMENT DATA · stand-in files, not real evidence: ${data.notReal.join(', ')}`;
    bar.hidden = false;
    body.classList.add('has-devbar');
  }

  initScene1(data);
  buildScene2($('scene-2'), data);
  buildScene3($('scene-3'), data);
  buildScene4($('scene-4'), data);

  sensor = new Sensor({ base: params.station, disabled: params.nosensor, recording: data.recording, onChange: renderSensor });
  await sensor.start(); // the first decision is made before the first frame
  renderSensor();
  showScene(state.scene);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitStage).catch(() => {});

  requestAnimationFrame(() => requestAnimationFrame(() => {
    body.dataset.ready = '1';
    pointerMoved();
    if (params.autoplay) play({ fromTopAtEnd: false });
  }));
}

boot().catch((err) => {
  const box = $('boot');
  if (box) box.querySelector('p:nth-child(2)').textContent = `The stage could not start: ${err && err.message ? err.message : err}`;
});
