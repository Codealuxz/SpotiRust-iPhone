import workletSource from './color-worklet.js?raw';
import workletUrl from './color-worklet.js?url';
import { engineParams } from './fx.js';

const PROCESSOR = 'spotirust-fx';
const READY_TIMEOUT_MS = 2500;
const WATCHDOG_MS = 1000;
const STALL_MS = 3000;
const BROKEN_REPORTS = 4;
const QUIET_REPORTS = 6;

const RAMP_S = 0.02;
const BASS_HZ = 110;
const LOWPASS_OPEN_HZ = 20000;
const LOWPASS_CLOSED_HZ = 350;
const BUTTERWORTH_Q_DB = -3.0103;
const DRY_LOSS_WITH_REVERB = 0.35;
const ECHO_FEEDBACK = 0.55;
const MAX_ECHO_S = 1;
const KARAOKE_KEEP_BELOW_HZ = 150;
const EQ_SLOTS = 12;
const LIMITER = { threshold: -0.3, knee: 0, ratio: 20, attack: 0.002, release: 0.25 };

// Mesuré contre le moteur (tools/fx-test) : bruit blanc, même réglage, même énergie de queue.
const IR_ENERGY = 4.5;
const IR_MAX_S = 6;
const IR_DAMPING_START = 0.9;
const IR_DAMPING_END = 0.25;
const IR_REBUILD_MS = 150;

const WAV_HEADER_BYTES = 44;
const PCM_MAX = 32767;
// Au-delà, le décodage complet en mémoire devient risqué sur un téléphone (environ 12 minutes d'Opus).
export const DECODE_LIMIT_BYTES = 12 * 1024 * 1024;

export const NATIVE_MISSING = ['punch', 'lofi', 'vinyl', 'normalize'];

class EngineStatus extends EventTarget {
  constructor() {
    super();
    this.state = { mode: 'idle', reason: null, context: null, sampleRate: null, signal: null, resets: 0, source: null };
  }

  update(patch) {
    const next = { ...this.state, ...patch };
    if (Object.keys(next).every((key) => next[key] === this.state[key])) return;
    this.state = next;
    this.dispatchEvent(new Event('change'));
  }

  supports(key) {
    const { mode } = this.state;
    if (mode === 'none') return key === 'rate';
    if (mode === 'native') return !NATIVE_MISSING.includes(key);
    return true;
  }
}

export const engineStatus = new EngineStatus();

const message = (error) => (error instanceof Error ? error.message : String(error));

async function addModule(ctx) {
  const errors = [];
  const blobUrl = URL.createObjectURL(new Blob([workletSource], { type: 'text/javascript' }));
  try {
    await ctx.audioWorklet.addModule(blobUrl);
    return;
  } catch (error) {
    errors.push(`blob : ${message(error)}`);
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
  try {
    await ctx.audioWorklet.addModule(workletUrl);
  } catch (error) {
    errors.push(`${new URL(workletUrl, location.href).protocol} ${message(error)}`);
    throw new Error(`moteur non chargé (${errors.join(' ; ')})`);
  }
}

async function loadEngine(ctx) {
  if (!ctx.audioWorklet) throw new Error(window.isSecureContext ? 'AudioWorklet absent de ce WebKit' : 'AudioWorklet refusé : page non sécurisée');
  await addModule(ctx);
  const node = new AudioWorkletNode(ctx, PROCESSOR, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('le moteur ne répond pas')), READY_TIMEOUT_MS);
    node.onprocessorerror = () => {
      clearTimeout(timer);
      reject(new Error('le moteur a planté au démarrage'));
    };
    node.port.onmessage = (event) => {
      if (event.data?.type !== 'ready') return;
      clearTimeout(timer);
      resolve();
    };
  });
  return node;
}

function bandShape(index, count) {
  const quality = count <= 4 ? 0.7 : count <= 8 ? 1.1 : 1.6;
  if (index === 0) return ['lowshelf', quality];
  if (index + 1 === count) return ['highshelf', quality];
  return ['peaking', quality];
}

// Même matrice que la fin du moteur : largeur stéréo, puis mono, puis balance.
function stereoMatrix(width, mono, balance) {
  const keep = (2 + width) / 2;
  const leak = -width / 2;
  const fold = mono / 2;
  const ll = keep * (1 - fold) + leak * fold;
  const rl = leak * (1 - fold) + keep * fold;
  const left = Math.min(1, 1 - balance);
  const right = Math.min(1, 1 + balance);
  return { ll: ll * left, rl: rl * left, lr: rl * right, rr: ll * right };
}

function impulse(ctx, seconds) {
  const length = Math.max(1, Math.round(Math.min(IR_MAX_S, seconds) * ctx.sampleRate));
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const data = buffer.getChannelData(c);
    let smooth = 0;
    let energy = 0;
    for (let i = 0; i < length; i++) {
      const t = i / length;
      const damping = IR_DAMPING_START + (IR_DAMPING_END - IR_DAMPING_START) * t;
      smooth += (Math.random() * 2 - 1 - smooth) * damping;
      data[i] = smooth * 10 ** ((-3 * i) / (seconds * ctx.sampleRate));
      energy += data[i] * data[i];
    }
    const scale = Math.sqrt(IR_ENERGY / energy);
    for (let i = 0; i < length; i++) data[i] *= scale;
  }
  return buffer;
}

// Repli en nœuds natifs quand l'AudioWorklet ne tourne pas : mêmes étages et mêmes réglages que le moteur, sauf ceux de NATIVE_MISSING.
class NativeFx {
  constructor(ctx) {
    this.ctx = ctx;
    this.input = ctx.createGain();
    const mid = new GainNode(ctx, { channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
    const keep = 1 - (1 - Math.exp((-2 * Math.PI * KARAOKE_KEEP_BELOW_HZ) / ctx.sampleRate));
    const voice = new IIRFilterNode(ctx, { feedforward: [keep, -keep], feedback: [1, -keep] });
    this.karaoke = new GainNode(ctx, { gain: 0 });
    const karaokeSum = new GainNode(ctx, { channelCount: 2, channelCountMode: 'explicit' });
    this.input.connect(karaokeSum);
    this.input.connect(mid).connect(voice).connect(this.karaoke).connect(karaokeSum);

    this.bands = Array.from({ length: EQ_SLOTS }, () => new BiquadFilterNode(ctx, { type: 'peaking', gain: 0 }));
    this.bass = new BiquadFilterNode(ctx, { type: 'lowshelf', frequency: BASS_HZ, gain: 0 });
    this.lowpass = new BiquadFilterNode(ctx, { type: 'peaking', gain: 0, Q: BUTTERWORTH_Q_DB });
    this.panner = new StereoPannerNode(ctx, { pan: 0 });
    this.lfo = new OscillatorNode(ctx, { frequency: 1 / 9 });
    this.lfoDepth = new GainNode(ctx, { gain: 0 });
    this.lfo.connect(this.lfoDepth).connect(this.panner.pan);
    this.lfo.start();
    [karaokeSum, ...this.bands, this.bass, this.lowpass, this.panner].reduce((from, to) => from.connect(to));

    const mix = new GainNode(ctx, { channelCount: 2, channelCountMode: 'explicit' });
    this.dry = new GainNode(ctx, { gain: 1 });
    this.panner.connect(this.dry).connect(mix);

    const reverbIn = new GainNode(ctx, { channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
    this.convolver = new ConvolverNode(ctx, { disableNormalization: true });
    this.reverbWet = new GainNode(ctx, { gain: 0 });
    this.panner.connect(reverbIn).connect(this.convolver).connect(this.reverbWet).connect(mix);
    this.reverbSize = null;

    this.delay = new DelayNode(ctx, { maxDelayTime: MAX_ECHO_S, delayTime: 0.3 });
    const feedback = new GainNode(ctx, { gain: ECHO_FEEDBACK });
    this.echoWet = new GainNode(ctx, { gain: 0 });
    this.panner.connect(this.delay).connect(this.echoWet).connect(mix);
    this.delay.connect(feedback).connect(this.delay);

    const split = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 });
    const merge = new ChannelMergerNode(ctx, { numberOfInputs: 2 });
    this.matrix = { ll: ctx.createGain(), rl: ctx.createGain(), lr: ctx.createGain(), rr: ctx.createGain() };
    mix.connect(split);
    split.connect(this.matrix.ll, 0).connect(merge, 0, 0);
    split.connect(this.matrix.rl, 1).connect(merge, 0, 0);
    split.connect(this.matrix.lr, 0).connect(merge, 0, 1);
    split.connect(this.matrix.rr, 1).connect(merge, 0, 1);
    this.output = new DynamicsCompressorNode(ctx, LIMITER);
    merge.connect(this.output);
  }

  set(param, value) {
    param.setTargetAtTime(value, this.ctx.currentTime, RAMP_S);
  }

  apply(params) {
    this.set(this.karaoke.gain, -params.karaoke);
    const count = params.bands.length;
    this.bands.forEach((filter, i) => {
      const band = params.bands[i];
      if (!band) {
        if (filter.type !== 'peaking') filter.type = 'peaking';
        this.set(filter.gain, 0);
        return;
      }
      const [type, quality] = bandShape(i, count);
      if (filter.type !== type) filter.type = type;
      filter.Q.value = quality;
      this.set(filter.frequency, band.frequency);
      this.set(filter.gain, band.gain);
    });
    this.set(this.bass.gain, params.bass);
    if (params.lowpass === 0) this.lowpass.type = 'peaking';
    else {
      this.lowpass.type = 'lowpass';
      this.set(this.lowpass.frequency, LOWPASS_OPEN_HZ * (LOWPASS_CLOSED_HZ / LOWPASS_OPEN_HZ) ** params.lowpass);
    }
    this.set(this.lfo.frequency, 1 / params.pan8dPeriod);
    this.set(this.lfoDepth.gain, params.pan8d);
    this.set(this.dry.gain, 1 - DRY_LOSS_WITH_REVERB * params.reverb);
    this.set(this.reverbWet.gain, params.reverb);
    if (params.reverb > 0) this.tuneReverb(params.reverbSize);
    this.set(this.echoWet.gain, params.echo);
    this.set(this.delay.delayTime, Math.min(MAX_ECHO_S, params.echoTime));
    const matrix = stereoMatrix(params.width, params.mono, params.balance);
    for (const key of Object.keys(matrix)) this.set(this.matrix[key].gain, matrix[key]);
  }

  tuneReverb(seconds) {
    if (this.reverbSize === seconds) return;
    this.reverbSize = seconds;
    clearTimeout(this.reverbTimer);
    const build = () => { this.convolver.buffer = impulse(this.ctx, seconds); };
    if (!this.convolver.buffer) build();
    else this.reverbTimer = setTimeout(build, IR_REBUILD_MS);
  }

  stop() {
    this.lfo.stop();
    clearTimeout(this.reverbTimer);
  }
}

class FxChain {
  constructor(ctx, input, output, isPlaying, onBeat) {
    this.ctx = ctx;
    this.onBeat = onBeat;
    this.haptics = { type: 'haptics', on: false, full: false };
    this.input = input;
    this.output = output;
    this.isPlaying = isPlaying;
    this.mode = 'none';
    this.engine = null;
    this.native = null;
    this.settings = null;
    this.broken = 0;
    this.quiet = 0;
  }

  get processing() {
    return this.mode !== 'none';
  }

  useEngine(node) {
    this.engine = node;
    this.mode = 'engine';
    node.port.onmessage = (event) => this.onReport(event.data);
    node.onprocessorerror = () => this.useNative('le moteur a planté');
    this.input.connect(node).connect(this.output);
    this.lastReport = performance.now();
    this.watchdog = setInterval(() => this.check(), WATCHDOG_MS);
    engineStatus.update({ mode: 'engine', reason: null, signal: null });
    if (this.settings) this.apply(this.settings);
    node.port.postMessage(this.haptics);
  }

  useNative(reason) {
    clearInterval(this.watchdog);
    if (this.engine) {
      this.input.disconnect();
      this.engine.disconnect();
      this.engine.port.onmessage = null;
      this.engine.onprocessorerror = null;
      this.engine = null;
    }
    let why = reason;
    try {
      this.native = new NativeFx(this.ctx);
      this.input.connect(this.native.input);
      this.native.output.connect(this.output);
      this.mode = 'native';
    } catch (error) {
      console.warn('Repli des effets impossible', error);
      this.native = null;
      this.input.connect(this.output);
      this.mode = 'none';
      why = `${reason} ; repli impossible : ${message(error)}`;
    }
    console.warn(`Moteur d’effets : ${this.mode}, ${why}`);
    engineStatus.update({ mode: this.mode, reason: why, signal: null });
    if (this.settings) this.apply(this.settings);
  }

  check() {
    if (this.mode !== 'engine') return;
    if (this.ctx.state !== 'running' || document.hidden) this.lastReport = performance.now();
    else if (performance.now() - this.lastReport > STALL_MS) this.useNative('le moteur s’est arrêté');
  }

  setHaptics(on, full) {
    this.haptics = { type: 'haptics', on: Boolean(on), full: Boolean(full) };
    this.engine?.port.postMessage(this.haptics);
  }

  onReport(report) {
    if (report?.type === 'beat') return this.onBeat?.({ kind: report.kind, strength: report.strength, haptic: report.haptic });
    if (report?.type !== 'stats') return;
    this.lastReport = performance.now();
    const playing = this.isPlaying();
    this.quiet = playing && report.inPeak === 0 ? this.quiet + 1 : 0;
    this.broken = playing && report.inPeak > 0 && report.outPeak === 0 ? this.broken + 1 : 0;
    if (this.broken >= BROKEN_REPORTS) return this.useNative('le moteur ne rend que du silence');
    engineStatus.update({ signal: !playing ? null : this.quiet >= QUIET_REPORTS ? 'silence' : 'ok', resets: report.resets });
  }

  apply(settings) {
    this.settings = settings;
    const params = engineParams(settings);
    if (this.engine) this.engine.port.postMessage(params);
    else this.native?.apply(params);
  }
}

export async function createFxChain(ctx, input, isPlaying = () => true, onBeat = null) {
  const output = ctx.createGain();
  output.connect(ctx.destination);
  const chain = new FxChain(ctx, input, output, isPlaying, onBeat);
  engineStatus.update({ mode: 'starting', reason: null, context: ctx.state, sampleRate: ctx.sampleRate });
  try {
    chain.useEngine(await loadEngine(ctx));
  } catch (error) {
    chain.useNative(message(error));
  }
  return chain;
}

// WebKit ne fait pas passer un fichier WebM dans MediaElementSource : Web Audio reçoit du silence et le <audio> joue
// tout seul, sans effets. Le même son en WAV passe par le lecteur AVFoundation, que MediaElementSource sait écouter.
export function needsPcm(blob) {
  return !blob.type || /webm|ogg/i.test(blob.type);
}

export async function toPcmWav(blob) {
  const decoder = new OfflineAudioContext(2, 1, 48000);
  const decoded = await decoder.decodeAudioData(await blob.arrayBuffer());
  const channels = Math.min(2, decoded.numberOfChannels);
  const left = decoded.getChannelData(0);
  const right = decoded.getChannelData(channels - 1);
  const frames = decoded.length;
  const bytes = new ArrayBuffer(WAV_HEADER_BYTES + frames * 4);
  const view = new DataView(bytes);
  const ascii = (offset, text) => { for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i)); };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + frames * 4, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, decoded.sampleRate, true);
  view.setUint32(28, decoded.sampleRate * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, frames * 4, true);
  const pcm = new Int16Array(bytes, WAV_HEADER_BYTES);
  for (let i = 0; i < frames; i++) {
    pcm[i * 2] = Math.max(-1, Math.min(1, left[i])) * PCM_MAX;
    pcm[i * 2 + 1] = Math.max(-1, Math.min(1, right[i])) * PCM_MAX;
  }
  return new Blob([bytes], { type: 'audio/wav' });
}

export { NativeFx, loadEngine };
