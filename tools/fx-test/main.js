import { neutralSettings, engineParams } from '../../src/lib/fx.js';
import workletSource from '../../src/lib/color-worklet.js?raw';
import workletUrl from '../../src/lib/color-worklet.js?url';
import { createFxChain, NativeFx, engineStatus, toPcmWav } from '../../src/lib/fx-chain.js';

const RATE = 48000;
const LOG_URL = new URLSearchParams(location.search).get('log');
const rows = document.getElementById('rows');
const logNode = document.getElementById('log');

function send(entry) {
  logNode.textContent += `${JSON.stringify(entry)}\n`;
  if (LOG_URL) fetch(LOG_URL, { method: 'POST', body: JSON.stringify(entry) }).catch(() => {});
}

function settingsWith(patch = {}, gains = null, bandCount = 8) {
  const s = neutralSettings();
  Object.assign(s, patch);
  s.bandCount = bandCount;
  if (gains) s.gains = { ...s.gains, [bandCount]: gains };
  return s;
}

function makeBuffer(seconds, fill) {
  const length = Math.round(seconds * RATE);
  const L = new Float32Array(length);
  const R = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const [l, r] = fill(i / RATE, i);
    L[i] = l;
    R[i] = r;
  }
  return { L, R, length };
}

const TONES = [40, 60, 110, 150, 400, 1000, 2400, 6000, 12000, 16000];
let seed = 1;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;

const SIGNALS = {
  tones: () => makeBuffer(3, (t) => { const v = TONES.reduce((sum, f) => sum + 0.04 * Math.sin(2 * Math.PI * f * t), 0); return [v, v]; }),
  burst: () => { seed = 7; return makeBuffer(3, (t) => { const v = t < 0.25 ? 0.3 * rand() : 0; return [v, v]; }); },
  click: () => makeBuffer(2, (t, i) => { const v = i === RATE / 2 ? 0.8 : 0; return [v, v]; }),
  stereo: () => makeBuffer(10, (t) => [0.2 * Math.sin(2 * Math.PI * 500 * t), 0.2 * Math.sin(2 * Math.PI * 700 * t)]),
  center: () => makeBuffer(3, (t) => { const v = 0.2 * Math.sin(2 * Math.PI * 1000 * t) + 0.2 * Math.sin(2 * Math.PI * 60 * t); return [v, v]; }),
  kicks: () => makeBuffer(3, (t) => { const p = t % 0.5; const v = 0.3 * Math.exp(-p * 12) * Math.sin(2 * Math.PI * 60 * p) + 0.05 * Math.sin(2 * Math.PI * 3000 * t); return [v, v]; }),
  sine: () => makeBuffer(3, (t) => { const v = 0.3 * Math.sin(2 * Math.PI * 1000 * t); return [v, v]; }),
  quiet: () => makeBuffer(12, (t) => { const v = 0.01 * Math.sin(2 * Math.PI * 1000 * t); return [v, v]; }),
};

async function render(signalName, settings, mode) {
  const signal = SIGNALS[signalName]();
  const ctx = new OfflineAudioContext(2, signal.length, RATE);
  const buffer = ctx.createBuffer(2, signal.length, RATE);
  buffer.copyToChannel(signal.L, 0);
  buffer.copyToChannel(signal.R, 1);
  const source = new AudioBufferSourceNode(ctx, { buffer });
  let used = mode;
  if (mode === 'engine') {
    const chain = await createFxChain(ctx, source);
    used = chain.mode;
    chain.apply(settings);
  } else if (mode === 'native') {
    const fx = new NativeFx(ctx);
    source.connect(fx.input);
    fx.output.connect(ctx.destination);
    fx.apply(engineParams(settings));
  } else source.connect(ctx.destination);
  source.start();
  const out = await ctx.startRendering();
  return { L: out.getChannelData(0), R: out.getChannelData(1), used };
}

function goertzel(data, freq, from, to) {
  const k = (2 * Math.PI * freq) / RATE;
  const coeff = 2 * Math.cos(k);
  let s1 = 0;
  let s2 = 0;
  for (let i = from; i < to; i++) {
    const s = data[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s;
  }
  const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
  return (2 * Math.sqrt(Math.max(0, power))) / (to - from);
}

const rms = (data, from, to) => { let e = 0; for (let i = from; i < to; i++) e += data[i] * data[i]; return Math.sqrt(e / Math.max(1, to - from)); };
const peak = (data, from, to) => { let p = 0; for (let i = from; i < to; i++) p = Math.max(p, Math.abs(data[i])); return p; };
const db = (ratio) => 20 * Math.log10(Math.max(1e-9, ratio));
const s = (sec) => Math.round(sec * RATE);
const fmt = (v) => (Number.isFinite(v) ? v.toFixed(1) : String(v));

const toneDb = (out, freq) => db(goertzel(out.L, freq, s(2), s(3)));

const CASES = [];
function add(name, signal, settings, metric, expect) {
  CASES.push({ name, signal, settings, metric, expect });
}

const flat = settingsWith();
add('Graves +15 dB à 40 Hz', 'tones', settingsWith({ bass: 15 }), (o, b) => toneDb(o, 40) - toneDb(b, 40), (v) => v > 10);
add('Graves +15 dB à 1 kHz (inchangé)', 'tones', settingsWith({ bass: 15 }), (o, b) => toneDb(o, 1000) - toneDb(b, 1000), (v) => Math.abs(v) < 1.5);
add('Filtre 100 % à 6 kHz', 'tones', settingsWith({ lowpass: 1 }), (o, b) => toneDb(o, 6000) - toneDb(b, 6000), (v) => v < -20);
add('Filtre 0 % à 16 kHz', 'tones', flat, (o, b) => toneDb(o, 16000) - toneDb(b, 16000), (v) => Math.abs(v) < 0.5);
const freqs8 = [60, 150, 400, 1000, 2400, 6000, 12000, 16000];
freqs8.forEach((f, i) => {
  const gains = new Array(8).fill(0);
  gains[i] = 12;
  add(`EQ 8 bandes : ${f} Hz +12`, 'tones', settingsWith({}, gains), (o, b) => toneDb(o, f) - toneDb(b, f), (v) => v > 7);
});
add('EQ 4 bandes : 400 Hz −12', 'tones', settingsWith({}, [0, -12, 0, 0], 4), (o, b) => toneDb(o, 400) - toneDb(b, 400), (v) => v < -7);
add('EQ 12 bandes : 4 kHz +12 (mesuré 2,4 k)', 'tones', settingsWith({}, [0, 0, 0, 0, 0, 0, 0, 12, 0, 0, 0, 0], 12), (o, b) => toneDb(o, 2400) - toneDb(b, 2400), (v) => v > 2);
const tail = (o) => db(rms(o.L, s(0.6), s(1.6)) / 0.3);
add('Réverb 100 % taille 2,5 s : queue (dB sous la salve)', 'burst', settingsWith({ reverb: 1 }), (o) => tail(o), (v) => v > -60);
add('Réverb 38 % taille 3,8 s : queue', 'burst', settingsWith({ reverb: 0.38, reverbSize: 3.8 }), (o) => tail(o), (v) => v > -70);
add('Réverb 0 % : queue', 'burst', flat, (o) => tail(o), (v) => v < -100);
add('Écho 50 % 300 ms : pic à 0,8 s', 'click', settingsWith({ echo: 0.5, echoTime: 0.3 }), (o) => db(peak(o.L, s(0.79), s(0.81)) / 0.8), (v) => v > -10);
const panSwing = (o) => {
  const ratios = [];
  for (let t = 1; t < 9.5; t += 0.5) ratios.push(db(goertzel(o.L, 500, s(t), s(t + 0.25)) / Math.max(1e-9, goertzel(o.R, 500, s(t), s(t + 0.25)))));
  return Math.max(...ratios) - Math.min(...ratios);
};
add('8D 100 % (écart G/D, dB)', 'stereo', settingsWith({ pan8d: 1, pan8dPeriod: 4 }), panSwing, (v) => v > 20);
add('Largeur +100 % : fuite 500 Hz à droite', 'stereo', settingsWith({ width: 1 }), (o) => db(goertzel(o.R, 500, s(2), s(3)) / 0.2), (v) => v > -10);
add('Largeur −100 % (mono) : fuite', 'stereo', settingsWith({ width: -1 }), (o) => db(goertzel(o.R, 500, s(2), s(3)) / 0.2), (v) => v > -10);
add('Son mono : fuite', 'stereo', settingsWith({ mono: true }), (o) => db(goertzel(o.R, 500, s(2), s(3)) / 0.2), (v) => v > -10);
add('Balance à gauche : droite', 'stereo', settingsWith({ balance: -1 }), (o) => db(rms(o.R, s(2), s(3)) / 0.14), (v) => v < -60);
add('Karaoké 100 % : voix 1 kHz', 'center', settingsWith({ karaoke: 1 }), (o, b) => toneDb(o, 1000) - toneDb(b, 1000), (v) => v < -20);
add('Karaoké 100 % : basse 60 Hz', 'center', settingsWith({ karaoke: 1 }), (o, b) => toneDb(o, 60) - toneDb(b, 60), (v) => v > -4);
add('Punch 100 % : pic des kicks', 'kicks', settingsWith({ punch: 1 }), (o, b) => db(peak(o.L, s(1), s(3)) / peak(b.L, s(1), s(3))), (v) => Math.abs(v) > 1);
const distortion = (o) => { const total = rms(o.L, s(2), s(3)); const tone = goertzel(o.L, 1000, s(2), s(3)) / Math.SQRT2; return db(Math.sqrt(Math.max(1e-18, total * total - tone * tone)) / tone); };
add('Lo-fi 100 % : distorsion (dB)', 'sine', settingsWith({ lofi: 1 }), distortion, (v) => v > -30);
add('Vinyle 100 % : bruit ajouté (dB)', 'sine', settingsWith({ vinyl: 1 }), distortion, (v) => v > -50);
add('Normalisation forte : gain sur son faible', 'quiet', settingsWith({ normalize: 'high' }), (o, b) => db(rms(o.L, s(11), s(12)) / rms(b.L, s(11), s(12))), (v) => v > 3);
add('Neutre : différence avec l’entrée', 'tones', flat, (o, b) => { let e = 0; for (let i = s(2); i < s(3); i++) e = Math.max(e, Math.abs(o.L[i] - b.L[i])); return db(e); }, (v) => v < -40);

async function runOffline() {
  document.getElementById('env').textContent = `UA ${navigator.userAgent}\nsecure ${window.isSecureContext} · origin ${location.origin} · AudioWorklet ${'AudioWorkletNode' in window}`;
  send({ kind: 'env', ua: navigator.userAgent, secure: window.isSecureContext, origin: location.origin });
  const baselines = {};
  for (const c of CASES) {
    baselines[c.signal] ??= await render(c.signal, flat, 'raw');
    const base = baselines[c.signal];
    const results = {};
    for (const mode of ['engine', 'native']) {
      try {
        const out = await render(c.signal, c.settings, mode);
        const value = c.metric(out, base);
        results[mode] = { value, ok: c.expect(value), used: out.used };
      } catch (error) {
        results[mode] = { value: NaN, ok: false, used: `erreur ${error.message}` };
      }
    }
    const tr = document.createElement('tr');
    for (const text of [c.name, results.engine, results.native]) {
      const td = document.createElement('td');
      if (typeof text === 'string') td.textContent = text;
      else {
        td.textContent = `${fmt(text.value)}${text.used !== 'engine' && text.used !== 'native' ? ` (${text.used})` : ''}`;
        td.className = text.ok ? 'ok' : 'ko';
      }
      tr.append(td);
    }
    const exp = document.createElement('td');
    exp.textContent = c.expect.toString().replace('(v) => ', '');
    tr.append(exp);
    rows.append(tr);
    send({ kind: 'case', name: c.name, engine: results.engine, native: results.native });
  }
  send({ kind: 'done' });
}

function wavBlob(seconds) {
  const length = seconds * RATE;
  const data = new DataView(new ArrayBuffer(44 + length * 4));
  const text = (offset, value) => [...value].forEach((ch, i) => data.setUint8(offset + i, ch.charCodeAt(0)));
  text(0, 'RIFF'); data.setUint32(4, 36 + length * 4, true); text(8, 'WAVE'); text(12, 'fmt ');
  data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 2, true); data.setUint32(24, RATE, true);
  data.setUint32(28, RATE * 4, true); data.setUint16(32, 4, true); data.setUint16(34, 16, true); text(36, 'data'); data.setUint32(40, length * 4, true);
  for (let i = 0; i < length; i++) {
    const t = i / RATE;
    const v = Math.round(3000 * (Math.sin(2 * Math.PI * 60 * t) + Math.sin(2 * Math.PI * 1000 * t)));
    data.setInt16(44 + i * 4, v, true);
    data.setInt16(46 + i * 4, v, true);
  }
  return new Blob([data], { type: 'audio/wav' });
}

// Même montage que le lecteur : <audio> → MediaElementSource → chaîne d'effets, déclenché par un toucher.
async function recordedTone(mime) {
  const rec = new AudioContext();
  rec.resume();
  const dest = rec.createMediaStreamDestination();
  const a = new OscillatorNode(rec, { frequency: 60 });
  const b = new OscillatorNode(rec, { frequency: 1000 });
  const g = new GainNode(rec, { gain: 0.2 });
  a.connect(g); b.connect(g); g.connect(dest);
  a.start(); b.start();
  const recorder = new MediaRecorder(dest.stream, { mimeType: mime });
  const chunks = [];
  recorder.ondataavailable = (e) => chunks.push(e.data);
  const done = new Promise((r) => { recorder.onstop = r; });
  recorder.start();
  await new Promise((r) => setTimeout(r, 6000));
  recorder.stop();
  await done;
  rec.close();
  return new Blob(chunks, { type: mime });
}

let recorded = null;
async function runLive() {
  const fmt = new URLSearchParams(location.search).get('fmt');
  const mime = fmt === 'webm' ? 'audio/webm;codecs=opus' : fmt === 'mp4' ? 'audio/mp4' : null;
  const ctx = new AudioContext({ latencyHint: 'playback' });
  ctx.resume();
  if (mime && !recorded) {
    recorded = await recordedTone(mime);
    send({ kind: 'recorded', size: recorded.size });
    return;
  }
  const convert = new URLSearchParams(location.search).has('convert');
  const started = performance.now();
  const blob = mime ? (convert ? await toPcmWav(recorded) : recorded) : wavBlob(20);
  if (convert) send({ kind: 'converted', ms: Math.round(performance.now() - started), size: blob.size });
  send({ kind: 'source', fmt: fmt ?? 'wav', size: blob.size, supported: mime ? MediaRecorder.isTypeSupported(mime) : true });
  const audio = new Audio(URL.createObjectURL(blob));
  audio.loop = true;
  const source = ctx.createMediaElementSource(audio);
  const chain = await createFxChain(ctx, source, () => !audio.paused);
  let lastStats = null;
  chain.engine?.port.addEventListener('message', (event) => { if (event.data?.type === 'stats') lastStats = event.data; });
  chain.output.disconnect();
  const analyser = new AnalyserNode(ctx, { fftSize: 8192 });
  const silent = new GainNode(ctx, { gain: 0 });
  chain.output.connect(analyser).connect(silent).connect(ctx.destination);
  await audio.play();
  send({ kind: 'playing', duration: audio.duration, ctx: ctx.state });
  const bins = new Float32Array(analyser.frequencyBinCount);
  const level = (f) => { analyser.getFloatFrequencyData(bins); return bins[Math.round((f / ctx.sampleRate) * analyser.fftSize)]; };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  await wait(1500);
  const before = { low: level(60), mid: level(1000) };
  chain.apply(settingsWith({ bass: 15 }));
  await wait(1500);
  const bass = { low: level(60), mid: level(1000) };
  chain.apply(settingsWith({}, [0, 0, 0, 12, 0, 0, 0, 0]));
  await wait(1500);
  const eq = { low: level(60), mid: level(1000) };
  audio.pause();
  send({ kind: 'live', mode: chain.mode, lastStats, state: ctx.state, sampleRate: ctx.sampleRate, status: engineStatus.state, before, bass, eq });
}

document.getElementById('live').addEventListener('click', () => runLive().catch((error) => send({ kind: 'live-error', message: error.message })));
async function probe() {
  const results = { secure: window.isSecureContext, origin: location.origin, workletUrl: new URL(workletUrl, location.href).href };
  const ways = {
    blob: () => URL.createObjectURL(new Blob([workletSource], { type: 'text/javascript' })),
    url: () => workletUrl,
    data: () => `data:text/javascript;base64,${btoa(unescape(encodeURIComponent(workletSource)))}`,
  };
  for (const [name, make] of Object.entries(ways)) {
    const ctx = new AudioContext();
    try {
      if (!ctx.audioWorklet) throw new Error('pas de ctx.audioWorklet');
      await Promise.race([ctx.audioWorklet.addModule(make()), new Promise((_, reject) => setTimeout(() => reject(new Error('addModule bloqué')), 4000))]);
      const node = new AudioWorkletNode(ctx, 'spotirust-fx', { outputChannelCount: [2] });
      await new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error('pas de ready')), 3000); node.port.onmessage = (e) => { if (e.data?.type === 'ready') { clearTimeout(t); resolve(); } }; });
      results[name] = 'ok';
    } catch (error) {
      results[name] = `${error.name}: ${error.message}`;
    }
    ctx.close();
  }
  document.getElementById('env').textContent = JSON.stringify(results, null, 1);
  send({ kind: 'probe', ...results });
}
probe();
if (location.search.includes('offline')) runOffline().catch((error) => send({ kind: 'error', message: error.message, stack: error.stack }));

async function bench() {
  const blob = new Blob([await (await fetch('../opus-test/sample.webm')).arrayBuffer()], { type: 'audio/webm' });
  for (let run = 0; run < 2; run++) {
    const t0 = performance.now();
    const decoder = new OfflineAudioContext(2, 1, 48000);
    const decoded = await decoder.decodeAudioData(await blob.arrayBuffer());
    const t1 = performance.now();
    const wav = await toPcmWav(blob);
    const t2 = performance.now();
    send({ kind: 'bench', run, decodeMs: Math.round(t1 - t0), fullMs: Math.round(t2 - t1), seconds: decoded.duration, wavBytes: wav.size });
  }
}
if (location.search.includes('bench')) bench().catch((error) => send({ kind: 'bench-error', message: error.message }));
