// Portage JS du moteur d'effets de SpotiRust bureau (audio-engine/src/dsp.rs) : mêmes étages, même ordre, mêmes constantes.
const BLOCK_FRAMES = 16;
const SMOOTHING_S = 0.05;
const DELAY_SMOOTHING_S = 0.15;
const SETTLED_RATIO = 1e-5;
const INPUT_LIMIT = 8;
const CEILING = 1;
const REPORT_EVERY_S = 0.5;

const MIN_FILTER_HZ = 10;
const MAX_FILTER_RATE_RATIO = 0.45;
const BASS_HZ = 110;
const LOWPASS_OPEN_HZ = 20000;
const LOWPASS_CLOSED_HZ = 350;

const DRY_LOSS_WITH_REVERB = 0.35;
const ECHO_FEEDBACK = 0.55;
const MAX_ECHO_S = 1;

const COMB_TUNINGS = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const ALLPASS_TUNINGS = [556, 441, 341, 225];
const TUNING_RATE = 44100;
const STEREO_SPREAD = 23;
const COMB_DAMPING = 0.25;
const ALLPASS_FEEDBACK = 0.5;

const PUNCH_CROSSOVER_HZ = 140;
const PUNCH_FAST_ATTACK_S = 0.001;
const PUNCH_FAST_RELEASE_S = 0.05;
const PUNCH_SLOW_S = 0.12;
const PUNCH_BOOST = 2.2;
const PUNCH_SQUEEZE = 0.3;
const PUNCH_GAIN_S = 0.002;
const PUNCH_FLOOR = 1e-4;

const LOFI_BITS_CLEAN = 16;
const LOFI_BITS_CRUSHED = 4;
const LOFI_HOLD_MAX = 12;

const VINYL_CLICKS_PER_S = 18;
const VINYL_CLICK_S = 0.0006;
const VINYL_CLICK_LEVEL = 0.22;
const VINYL_POP_CHANCE = 0.08;
const VINYL_HISS_LEVEL = 0.006;
const VINYL_HISS_HZ = 5500;
const VINYL_WARMTH_HZ = 9000;
const VINYL_GATE_LEVEL = 0.004;
const VINYL_GATE_S = 0.08;

const LIMITER_LOOKAHEAD_S = 0.002;
const LIMITER_RELEASE_S = 0.25;

const LEVEL_TARGET_DB = -16;
const LEVEL_MAX_BOOST_DB = 9;
const LEVEL_MAX_CUT_DB = 14;
const LEVEL_WINDOW_S = 3;
const LEVEL_FALL_S = 2;
const LEVEL_RISE_S = 6;
const LEVEL_GATE_DB = -45;
const LEVEL_DETECTOR_HZ = 150;

// Le bureau sépare la voix par une IA ; ici on retire le centre du mixage en gardant les graves.
const KARAOKE_KEEP_BELOW_HZ = 150;

// Son haptique : mêmes bandes, seuils et règles que le bureau (app/src/audio.rs, Groove ; audio-engine/src/engine.rs, Meter).
const METER_CROSSOVERS_HZ = [250, 2500];
const METER_MEMORY_S = 0.12;
const METER_SILENCE = 1e-15;
const BEAT_TICK_S = 0.01;
const BEAT_STRONG = 1.8;
const BEAT_AVERAGE_RATE = 0.04;
const KICK_RULE = { gap: 0.16, floor: 0.02, rise: 1.25, overAverage: 1.4 };
const SNARE_RULE = { gap: 0.14, floor: 0.02, rise: 1.3, overAverage: 1.6 };
const HAT_RULE = { gap: 0.09, floor: 0.008, rise: 1.25, overAverage: 1.45 };
const RUMBLE_LEVEL = 0.3;
const RUMBLE_HOLD = 0.8;
const RUMBLE_AFTER_S = 0.28;
const RUMBLE_MAX_S = 2.5;
const HAPTIC_STRENGTH = { strong: 1, medium: 0.66, light: 0.33 };

const UNPANNED = [1, 0, 1, 0];
const SHAPE = { lowShelf: 0, highShelf: 1, peaking: 2, lowPass: 3 };

const poleFromHz = (hz, rate) => 1 - Math.exp((-2 * Math.PI * hz) / rate);
const poleFromSeconds = (seconds, rate) => 1 - Math.exp(-1 / (seconds * rate));

class Smoothed {
  constructor(value, seconds, stepsPerSecond) {
    this.value = value;
    this.target = value;
    this.rate = poleFromSeconds(seconds, stepsPerSecond);
  }

  snap(value) {
    this.value = value;
    this.target = value;
  }

  advance() {
    if (this.value === this.target) return false;
    const gap = this.target - this.value;
    if (Math.abs(gap) <= SETTLED_RATIO * Math.max(Math.abs(this.target), 1)) this.value = this.target;
    else this.value += gap * this.rate;
    return true;
  }
}

class Biquad {
  constructor() {
    this.b0 = 1;
    this.b1 = 0;
    this.b2 = 0;
    this.a1 = 0;
    this.a2 = 0;
    this.state = new Float64Array(4);
    this.active = false;
  }

  tune(shape, rate, frequency, gainDb, quality = 1) {
    const f = Math.min(rate * MAX_FILTER_RATE_RATIO, Math.max(MIN_FILTER_HZ, frequency));
    const w = (2 * Math.PI * f) / rate;
    const sin = Math.sin(w);
    const cos = Math.cos(w);
    const amp = 10 ** (gainDb / 40);
    const slope = 2 * Math.sqrt(amp) * ((sin / 2) * Math.SQRT2);
    const above = amp + 1;
    const below = amp - 1;
    let b;
    let a;
    if (shape === SHAPE.lowShelf) {
      b = [amp * (above - below * cos + slope), 2 * amp * (below - above * cos), amp * (above - below * cos - slope)];
      a = [above + below * cos + slope, -2 * (below + above * cos), above + below * cos - slope];
    } else if (shape === SHAPE.highShelf) {
      b = [amp * (above + below * cos + slope), -2 * amp * (below + above * cos), amp * (above + below * cos - slope)];
      a = [above - below * cos + slope, 2 * (below - above * cos), above - below * cos - slope];
    } else if (shape === SHAPE.peaking) {
      const alpha = sin / (2 * quality);
      b = [1 + alpha * amp, -2 * cos, 1 - alpha * amp];
      a = [1 + alpha / amp, -2 * cos, 1 - alpha / amp];
    } else {
      const alpha = sin / (2 * Math.SQRT1_2);
      b = [(1 - cos) / 2, 1 - cos, (1 - cos) / 2];
      a = [1 + alpha, -2 * cos, 1 - alpha];
    }
    this.b0 = b[0] / a[0];
    this.b1 = b[1] / a[0];
    this.b2 = b[2] / a[0];
    this.a1 = a[1] / a[0];
    this.a2 = a[2] / a[0];
    this.active = true;
  }

  bypass() {
    this.state.fill(0);
    this.active = false;
  }

  clear() {
    this.state.fill(0);
  }

  process(frame) {
    if (!this.active) return;
    const s = this.state;
    for (let c = 0; c < 2; c++) {
      const x = frame[c];
      const y = this.b0 * x + s[c * 2];
      s[c * 2] = this.b1 * x - this.a1 * y + s[c * 2 + 1];
      s[c * 2 + 1] = this.b2 * x - this.a2 * y;
      frame[c] = y;
    }
  }
}

function bandShape(index, count) {
  const quality = count <= 4 ? 0.7 : count <= 8 ? 1.1 : 1.6;
  if (index === 0) return [SHAPE.lowShelf, quality];
  if (index + 1 === count) return [SHAPE.highShelf, quality];
  return [SHAPE.peaking, quality];
}

class Panner {
  constructor() {
    this.phase = 0;
    this.gains = Float64Array.from(UNPANNED);
    this.targets = Float64Array.from(UNPANNED);
    this.steps = new Float64Array(4);
  }

  retarget(depth, period, blockSeconds) {
    this.gains.set(this.targets);
    this.phase = (this.phase + 2 * Math.PI * (blockSeconds / period)) % (2 * Math.PI);
    const position = depth * Math.sin(this.phase);
    if (position === 0) this.targets.set(UNPANNED);
    else if (position < 0) {
      const angle = (position + 1) * (Math.PI / 2);
      this.targets.set([1, Math.cos(angle), Math.sin(angle), 0]);
    } else {
      const angle = position * (Math.PI / 2);
      this.targets.set([Math.cos(angle), 0, 1, Math.sin(angle)]);
    }
    for (let i = 0; i < 4; i++) this.steps[i] = (this.targets[i] - this.gains[i]) / BLOCK_FRAMES;
  }

  process(frame) {
    const g = this.gains;
    const left = frame[0];
    const right = frame[1];
    frame[0] = left * g[0] + right * g[1];
    frame[1] = right * g[2] + left * g[3];
    for (let i = 0; i < 4; i++) g[i] += this.steps[i];
  }
}

class Echo {
  constructor(rate) {
    const length = Math.ceil(MAX_ECHO_S * rate) + 2;
    this.lines = [new Float32Array(length), new Float32Array(length)];
    this.write = 0;
    this.wet = [0, 0];
  }

  process(left, right, delayFrames) {
    const length = this.lines[0].length;
    const delay = Math.min(length - 2, Math.max(1, delayFrames));
    const whole = Math.floor(delay);
    const fraction = delay - whole;
    let newer = this.write + length - whole;
    if (newer >= length) newer -= length;
    const older = newer === 0 ? length - 1 : newer - 1;
    const input = [left, right];
    for (let c = 0; c < 2; c++) {
      const line = this.lines[c];
      const delayed = line[newer] + (line[older] - line[newer]) * fraction;
      line[this.write] = input[c] + delayed * ECHO_FEEDBACK;
      this.wet[c] = delayed;
    }
    this.write = this.write + 1 === length ? 0 : this.write + 1;
    return this.wet;
  }

  clear() {
    for (const line of this.lines) line.fill(0);
  }
}

class DelayLine {
  constructor(length) {
    this.samples = new Float32Array(Math.max(1, length));
    this.position = 0;
  }

  advance() {
    this.position = this.position + 1 === this.samples.length ? 0 : this.position + 1;
  }
}

class ReverbChannel {
  constructor(rate, spread) {
    const scaled = (tuning) => Math.round(((tuning + spread) * rate) / TUNING_RATE);
    this.combs = COMB_TUNINGS.map((tuning) => ({ line: new DelayLine(scaled(tuning)), feedback: 0, damped: 0 }));
    this.allpasses = ALLPASS_TUNINGS.map((tuning) => new DelayLine(scaled(tuning)));
  }

  process(input) {
    let output = 0;
    for (const comb of this.combs) {
      const { line } = comb;
      const delayed = line.samples[line.position];
      comb.damped = delayed * (1 - COMB_DAMPING) + comb.damped * COMB_DAMPING;
      line.samples[line.position] = input + comb.damped * comb.feedback;
      line.advance();
      output += delayed;
    }
    for (const allpass of this.allpasses) {
      const entering = output;
      const delayed = allpass.samples[allpass.position];
      allpass.samples[allpass.position] = entering + delayed * ALLPASS_FEEDBACK;
      allpass.advance();
      output = delayed - entering;
    }
    return output;
  }

  clear() {
    for (const comb of this.combs) {
      comb.line.samples.fill(0);
      comb.damped = 0;
    }
    for (const allpass of this.allpasses) allpass.samples.fill(0);
  }
}

class Reverb {
  constructor(rate, decaySeconds) {
    this.rate = rate;
    this.channels = [new ReverbChannel(rate, 0), new ReverbChannel(rate, STEREO_SPREAD)];
    this.inputGain = 0;
    this.wet = [0, 0];
    this.setDecay(decaySeconds);
  }

  setDecay(seconds) {
    let energy = 0;
    for (const channel of this.channels) {
      for (const comb of channel.combs) {
        const loopSeconds = comb.line.samples.length / this.rate;
        comb.feedback = 10 ** ((-3 * loopSeconds) / seconds);
        energy += 1 / (1 - comb.feedback * comb.feedback);
      }
    }
    this.inputGain = Math.sqrt(this.channels.length / energy);
  }

  process(left, right) {
    const mono = (left + right) * 0.5 * this.inputGain;
    this.wet[0] = this.channels[0].process(mono);
    this.wet[1] = this.channels[1].process(mono);
    return this.wet;
  }

  clear() {
    for (const channel of this.channels) channel.clear();
  }
}

class Limiter {
  constructor(rate) {
    const lookahead = Math.max(1, Math.round(LIMITER_LOOKAHEAD_S * rate));
    this.delayedL = new Float32Array(lookahead);
    this.delayedR = new Float32Array(lookahead);
    this.window = new Float32Array(lookahead).fill(1);
    this.windowSum = lookahead;
    this.position = 0;
    this.held = 1;
    this.holdFrames = 0;
    this.release = poleFromSeconds(LIMITER_RELEASE_S, rate);
  }

  process(frame) {
    const lookahead = this.window.length;
    const peak = Math.max(Math.abs(frame[0]), Math.abs(frame[1]));
    const required = peak > CEILING ? CEILING / peak : 1;
    if (required <= this.held) {
      this.held = required;
      this.holdFrames = lookahead;
    } else if (this.holdFrames > 0) this.holdFrames--;
    else this.held = Math.min(required, this.held + (1 - this.held) * this.release);

    this.windowSum += this.held - this.window[this.position];
    this.window[this.position] = this.held;
    const gain = this.windowSum / lookahead;
    const left = this.delayedL[this.position];
    const right = this.delayedR[this.position];
    this.delayedL[this.position] = frame[0];
    this.delayedR[this.position] = frame[1];
    this.position = this.position + 1 === lookahead ? 0 : this.position + 1;
    frame[0] = Math.min(CEILING, Math.max(-CEILING, left * gain));
    frame[1] = Math.min(CEILING, Math.max(-CEILING, right * gain));
  }

  clear() {
    this.delayedL.fill(0);
    this.delayedR.fill(0);
    this.window.fill(1);
    this.windowSum = this.window.length;
    this.held = 1;
    this.holdFrames = 0;
  }
}

class Leveler {
  constructor(rate) {
    const blockRate = rate / BLOCK_FRAMES;
    this.bass = 0;
    this.bassCoef = poleFromHz(LEVEL_DETECTOR_HZ, rate);
    this.power = 0;
    this.weight = 0;
    this.powerCoef = poleFromSeconds(LEVEL_WINDOW_S, rate);
    this.gainDb = 0;
    this.gain = 1;
    this.fall = poleFromSeconds(LEVEL_FALL_S, blockRate);
    this.rise = poleFromSeconds(LEVEL_RISE_S, blockRate);
  }

  process(frame) {
    const mono = (frame[0] + frame[1]) * 0.5;
    this.bass += (mono - this.bass) * this.bassCoef;
    const heard = mono - this.bass;
    this.power += (heard * heard - this.power) * this.powerCoef;
    this.weight += (1 - this.weight) * this.powerCoef;
    frame[0] *= this.gain;
    frame[1] *= this.gain;
  }

  update(strength) {
    let wanted = 0;
    if (strength !== 0) {
      const levelDb = 10 * Math.log10(Math.max(1e-12, this.power / Math.max(this.weight, 1.1920929e-7)));
      if (levelDb < LEVEL_GATE_DB) return;
      wanted = Math.min(LEVEL_MAX_BOOST_DB * strength, Math.max(-LEVEL_MAX_CUT_DB * strength, LEVEL_TARGET_DB - levelDb));
    }
    this.gainDb += (wanted - this.gainDb) * (wanted < this.gainDb ? this.fall : this.rise);
    this.gain = 10 ** (this.gainDb / 20);
  }

  clear() {
    this.bass = 0;
    this.power = 0;
    this.weight = 0;
  }
}

class Punch {
  constructor(rate) {
    this.low = [0, 0];
    this.lowCoef = poleFromHz(PUNCH_CROSSOVER_HZ, rate);
    this.fast = 0;
    this.fastAttack = poleFromSeconds(PUNCH_FAST_ATTACK_S, rate);
    this.fastRelease = poleFromSeconds(PUNCH_FAST_RELEASE_S, rate);
    this.slow = 0;
    this.slowCoef = poleFromSeconds(PUNCH_SLOW_S, rate);
    this.gain = 1;
    this.gainCoef = poleFromSeconds(PUNCH_GAIN_S, rate);
  }

  process(frame, amount) {
    this.low[0] += (frame[0] - this.low[0]) * this.lowCoef;
    this.low[1] += (frame[1] - this.low[1]) * this.lowCoef;
    const level = (Math.abs(this.low[0]) + Math.abs(this.low[1])) * 0.5;
    this.fast += (level - this.fast) * (level > this.fast ? this.fastAttack : this.fastRelease);
    this.slow += (level - this.slow) * this.slowCoef;
    const attack = Math.min(1, Math.max(0, (this.fast - this.slow) / (this.slow + PUNCH_FLOOR)));
    const wanted = 1 + amount * (PUNCH_BOOST * attack - PUNCH_SQUEEZE * (1 - attack));
    this.gain += (wanted - this.gain) * this.gainCoef;
    const extra = this.gain - 1;
    frame[0] += this.low[0] * extra;
    frame[1] += this.low[1] * extra;
  }

  clear() {
    this.low = [0, 0];
    this.fast = 0;
    this.slow = 0;
    this.gain = 1;
  }
}

class Lofi {
  constructor() {
    this.held = [0, 0];
    this.phase = 0;
  }

  process(frame, amount) {
    const hold = 1 + (LOFI_HOLD_MAX - 1) * amount;
    this.phase += 1;
    if (this.phase >= hold) {
      this.phase -= hold;
      const bits = LOFI_BITS_CLEAN + (LOFI_BITS_CRUSHED - LOFI_BITS_CLEAN) * amount;
      const steps = 2 ** (bits - 1);
      this.held[0] = Math.round(frame[0] * steps) / steps;
      this.held[1] = Math.round(frame[1] * steps) / steps;
    }
    frame[0] = this.held[0];
    frame[1] = this.held[1];
  }

  clear() {
    this.held = [0, 0];
    this.phase = 0;
  }
}

class Vinyl {
  constructor(rate) {
    this.seed = 0x9e3779b9;
    this.click = [0, 0];
    this.clickDecay = Math.exp(-1 / (VINYL_CLICK_S * rate));
    this.clickChance = VINYL_CLICKS_PER_S / rate;
    this.hiss = [0, 0];
    this.hissCoef = poleFromHz(VINYL_HISS_HZ, rate);
    this.warmth = [0, 0];
    this.warmthCoef = poleFromHz(VINYL_WARMTH_HZ, rate);
    this.gate = 0;
    this.gateCoef = poleFromHz(1 / VINYL_GATE_S, rate);
  }

  random() {
    let s = this.seed;
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    this.seed = s >>> 0;
    return this.seed / 4294967295;
  }

  process(frame, amount, speed) {
    const level = Math.max(Math.abs(frame[0]), Math.abs(frame[1]));
    this.gate += (Math.min(1, level / VINYL_GATE_LEVEL) - this.gate) * this.gateCoef;
    if (this.random() < this.clickChance * amount * speed) {
      const pop = this.random() < VINYL_POP_CHANCE ? 2.5 : 1;
      const strength = VINYL_CLICK_LEVEL * pop * (0.3 + 0.7 * this.random());
      const side = this.random();
      this.click[0] = strength * (0.6 + 0.4 * side);
      this.click[1] = strength * (1 - 0.4 * side);
    }
    for (let c = 0; c < 2; c++) {
      const crackle = this.click[c] * (this.random() * 2 - 1);
      this.click[c] *= this.clickDecay;
      this.hiss[c] += (this.random() * 2 - 1 - this.hiss[c]) * this.hissCoef;
      this.warmth[c] += (frame[c] - this.warmth[c]) * this.warmthCoef;
      const toned = frame[c] + (this.warmth[c] - frame[c]) * amount;
      frame[c] = toned + (crackle * amount + this.hiss[c] * VINYL_HISS_LEVEL * amount) * this.gate;
    }
  }

  clear() {
    this.click = [0, 0];
    this.hiss = [0, 0];
    this.warmth = [0, 0];
    this.gate = 0;
  }
}

class Meter {
  constructor(rate) {
    this.coefficients = METER_CROSSOVERS_HZ.map((hz) => poleFromHz(hz, rate));
    this.states = [0, 0];
    this.block = [0, 0, 0];
    this.levels = [0, 0, 0];
  }

  feed(sample) {
    const s = this.states;
    s[0] += this.coefficients[0] * (sample - s[0]);
    s[1] += this.coefficients[1] * (sample - s[1]);
    const b = this.block;
    b[0] = Math.max(b[0], Math.abs(s[0]));
    b[1] = Math.max(b[1], Math.abs(s[1] - s[0]));
    b[2] = Math.max(b[2], Math.abs(sample - s[1]));
  }

  finish(fade) {
    for (let i = 0; i < 3; i++) this.levels[i] = Math.max(this.block[i], this.levels[i] * fade);
    this.block.fill(0);
    for (let i = 0; i < 2; i++) if (Math.abs(this.states[i]) < METER_SILENCE) this.states[i] = 0;
    return this.levels;
  }

  clear() {
    this.states = [0, 0];
    this.block.fill(0);
    this.levels.fill(0);
  }
}

class BeatDetector {
  constructor(rule) {
    this.rule = rule;
    this.average = 0;
    this.previous = 0;
    this.last = -Infinity;
  }

  feed(level, now) {
    const rule = this.rule;
    const beat = now - this.last >= rule.gap && level > rule.floor && level > this.previous * rule.rise && level > this.average * rule.overAverage;
    const strong = level > this.average * BEAT_STRONG;
    this.average += (level - this.average) * BEAT_AVERAGE_RATE;
    this.previous = level;
    if (!beat) return null;
    this.last = now;
    return strong;
  }
}

class Groove {
  constructor() {
    this.kick = new BeatDetector(KICK_RULE);
    this.snare = new BeatDetector(SNARE_RULE);
    this.hat = new BeatDetector(HAT_RULE);
    this.heldSince = null;
    this.heldPeak = 0;
  }

  feed([low, mid, high], now, full) {
    const kick = this.kick.feed(low, now);
    const snare = this.snare.feed(mid, now);
    const hat = this.hat.feed(high, now);
    const rumble = this.rumble(low, now);
    if (kick !== null) return { kind: 'kick', haptic: kick ? 'strong' : 'medium' };
    if (!full) return null;
    if (snare !== null) return { kind: 'snare', haptic: 'medium' };
    if (hat !== null) return { kind: 'hihat', haptic: 'light' };
    if (rumble) return { kind: 'bass', haptic: 'light' };
    return null;
  }

  rumble(low, now) {
    if (low < RUMBLE_LEVEL || low < this.heldPeak * RUMBLE_HOLD) {
      this.heldSince = null;
      this.heldPeak = 0;
      return false;
    }
    this.heldPeak = Math.max(this.heldPeak, low);
    this.heldSince ??= now;
    const held = now - this.heldSince;
    return held >= RUMBLE_AFTER_S && held < RUMBLE_MAX_S;
  }
}

const NEUTRAL = {
  bass: 0, reverb: 0, reverbSize: 2.5, echo: 0, echoTime: 0.3, pan8d: 0, pan8dPeriod: 9, lowpass: 0,
  punch: 0, karaoke: 0, lofi: 0, width: 0, vinyl: 0, speed: 1, normalize: 0, mono: 0, balance: 0, bands: [],
};

class FxProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    const rate = sampleRate;
    const blockRate = rate / BLOCK_FRAMES;
    const perBlock = (value) => new Smoothed(value, SMOOTHING_S, blockRate);
    const perFrame = (value) => new Smoothed(value, SMOOTHING_S, rate);
    this.target = { ...NEUTRAL };
    this.blockPosition = 0;
    this.layoutCount = 0;
    this.bandGain = Array.from({ length: 12 }, () => perBlock(0));
    this.bandFrequency = Array.from({ length: 12 }, () => perBlock(1000));
    this.bands = Array.from({ length: 12 }, () => new Biquad());
    this.bassDb = perBlock(0);
    this.bass = new Biquad();
    this.lowpassAmount = perBlock(0);
    this.lowpass = new Biquad();
    this.panDepth = perBlock(0);
    this.panner = new Panner();
    this.reverbSize = perBlock(NEUTRAL.reverbSize);
    this.reverbMix = perFrame(0);
    this.reverb = new Reverb(rate, NEUTRAL.reverbSize);
    this.echoMix = perFrame(0);
    this.echoDelay = new Smoothed(NEUTRAL.echoTime * rate, DELAY_SMOOTHING_S, rate);
    this.echo = new Echo(rate);
    this.punchAmount = perBlock(0);
    this.punch = new Punch(rate);
    this.lofiAmount = perBlock(0);
    this.lofi = new Lofi();
    this.width = perBlock(0);
    this.mono = perBlock(0);
    this.balance = perBlock(0);
    this.vinylAmount = perBlock(0);
    this.vinyl = new Vinyl(rate);
    this.karaokeAmount = perBlock(0);
    this.karaokeLow = 0;
    this.karaokeCoef = poleFromHz(KARAOKE_KEEP_BELOW_HZ, rate);
    this.leveler = new Leveler(rate);
    this.limiter = new Limiter(rate);
    this.reverbLive = false;
    this.echoLive = false;
    this.frame = new Float64Array(2);
    this.haptics = { on: false, full: false, meter: new Meter(rate), groove: new Groove(), frames: 0, clock: 0, tick: Math.round(rate * BEAT_TICK_S) };
    this.report = { every: Math.round(rate * REPORT_EVERY_S), frames: 0, inPeak: 0, outPeak: 0, resets: 0, settings: 0 };
    this.port.onmessage = (event) => this.setSettings(event.data);
    this.port.postMessage({ type: 'ready', sampleRate: rate });
  }

  setSettings(raw) {
    if (!raw || typeof raw !== 'object') return;
    if (raw.type === 'haptics') return this.setHaptics(raw);
    this.report.settings++;
    const next = { ...NEUTRAL };
    for (const key of Object.keys(NEUTRAL)) {
      if (key === 'bands') continue;
      if (Number.isFinite(raw[key])) next[key] = raw[key];
    }
    next.bands = Array.isArray(raw.bands) ? raw.bands.slice(0, 12).filter((band) => Number.isFinite(band?.frequency) && Number.isFinite(band?.gain)) : [];
    this.target = next;
    this.bassDb.target = next.bass;
    this.lowpassAmount.target = next.lowpass;
    this.vinylAmount.target = next.vinyl;
    this.punchAmount.target = next.punch;
    this.lofiAmount.target = next.lofi;
    this.karaokeAmount.target = next.karaoke;
    this.width.target = next.width;
    this.mono.target = next.mono;
    this.balance.target = next.balance;
    this.panDepth.target = next.pan8d;
    this.reverbSize.target = next.reverbSize;
    this.reverbMix.target = next.reverb;
    this.echoMix.target = next.echo;
    this.echoDelay.target = next.echoTime * sampleRate;
  }

  setHaptics({ on, full }) {
    const haptics = this.haptics;
    if (on && !haptics.on) {
      haptics.meter.clear();
      haptics.groove = new Groove();
      haptics.frames = 0;
    }
    haptics.on = Boolean(on);
    haptics.full = Boolean(full);
  }

  listen(frame) {
    const haptics = this.haptics;
    haptics.meter.feed((frame[0] + frame[1]) * 0.5);
    if (++haptics.frames < haptics.tick) return;
    const fade = Math.exp(-haptics.frames / (METER_MEMORY_S * sampleRate));
    haptics.clock += haptics.frames / sampleRate;
    haptics.frames = 0;
    const pulse = haptics.groove.feed(haptics.meter.finish(fade), haptics.clock, haptics.full);
    if (pulse) this.port.postMessage({ type: 'beat', kind: pulse.kind, haptic: pulse.haptic, strength: HAPTIC_STRENGTH[pulse.haptic], time: currentTime });
  }

  updateEqualizer() {
    const bands = this.target.bands;
    const wanted = bands.length;
    if (this.layoutCount !== wanted && this.bandGain.every((gain) => gain.value === 0)) this.layoutCount = wanted;
    const changing = this.layoutCount !== wanted;
    for (let i = 0; i < 12; i++) {
      const band = bands[i];
      const gain = this.bandGain[i];
      const frequency = this.bandFrequency[i];
      gain.target = changing || i >= wanted ? 0 : band.gain;
      if (band) {
        if (gain.value === 0) frequency.snap(band.frequency);
        else frequency.target = band.frequency;
      }
      const moved = gain.advance();
      if (frequency.advance() || moved) {
        if (gain.value === 0) this.bands[i].bypass();
        else {
          const [shape, quality] = bandShape(i, this.layoutCount);
          this.bands[i].tune(shape, sampleRate, frequency.value, gain.value, quality);
        }
      }
    }
  }

  updateBlock() {
    this.leveler.update(this.target.normalize);
    this.updateEqualizer();
    if (this.bassDb.advance()) {
      if (this.bassDb.value === 0) this.bass.bypass();
      else this.bass.tune(SHAPE.lowShelf, sampleRate, BASS_HZ, this.bassDb.value);
    }
    if (this.lowpassAmount.advance()) {
      if (this.lowpassAmount.value === 0) this.lowpass.bypass();
      else this.lowpass.tune(SHAPE.lowPass, sampleRate, LOWPASS_OPEN_HZ * (LOWPASS_CLOSED_HZ / LOWPASS_OPEN_HZ) ** this.lowpassAmount.value, 0);
    }
    if (this.reverbSize.advance()) this.reverb.setDecay(this.reverbSize.value);
    if (this.lofiAmount.advance() && this.lofiAmount.value === 0) this.lofi.clear();
    if (this.karaokeAmount.advance() && this.karaokeAmount.value === 0) this.karaokeLow = 0;
    this.width.advance();
    this.mono.advance();
    this.balance.advance();
    if (this.punchAmount.advance() && this.punchAmount.value === 0) this.punch.clear();
    if (this.vinylAmount.advance() && this.vinylAmount.value === 0) this.vinyl.clear();
    this.panDepth.advance();
    this.panner.retarget(this.panDepth.value, this.target.pan8dPeriod, BLOCK_FRAMES / sampleRate);
  }

  processFrame(frame) {
    if (this.blockPosition === 0) this.updateBlock();
    this.blockPosition = (this.blockPosition + 1) % BLOCK_FRAMES;

    if (this.karaokeAmount.value !== 0) {
      const mid = (frame[0] + frame[1]) * 0.5;
      this.karaokeLow += (mid - this.karaokeLow) * this.karaokeCoef;
      const voice = (mid - this.karaokeLow) * this.karaokeAmount.value;
      frame[0] -= voice;
      frame[1] -= voice;
    }

    this.leveler.process(frame);
    for (let i = 0; i < this.layoutCount; i++) this.bands[i].process(frame);
    this.bass.process(frame);
    this.lowpass.process(frame);
    if (this.punchAmount.value !== 0) this.punch.process(frame, this.punchAmount.value);
    if (this.lofiAmount.value !== 0) this.lofi.process(frame, this.lofiAmount.value);
    this.panner.process(frame);
    const left = frame[0];
    const right = frame[1];

    this.reverbMix.advance();
    this.echoMix.advance();
    this.echoDelay.advance();
    let echoL = 0;
    let echoR = 0;
    if (this.echoMix.value === 0 && this.echoMix.target === 0) {
      if (this.echoLive) {
        this.echoLive = false;
        this.echo.clear();
      }
    } else {
      this.echoLive = true;
      const wet = this.echo.process(left, right, this.echoDelay.value);
      echoL = wet[0];
      echoR = wet[1];
    }
    let reverbL = 0;
    let reverbR = 0;
    if (this.reverbMix.value === 0 && this.reverbMix.target === 0) {
      if (this.reverbLive) {
        this.reverbLive = false;
        this.reverb.clear();
      }
    } else {
      this.reverbLive = true;
      const wet = this.reverb.process(left, right);
      reverbL = wet[0];
      reverbR = wet[1];
    }
    const reverbMix = this.reverbMix.value;
    const echoMix = this.echoMix.value;
    const dry = 1 - DRY_LOSS_WITH_REVERB * reverbMix;
    frame[0] = left * dry + reverbL * reverbMix + echoL * echoMix;
    frame[1] = right * dry + reverbR * reverbMix + echoR * echoMix;

    if (this.width.value !== 0) {
      const mid = (frame[0] + frame[1]) * 0.5;
      const side = (frame[0] - frame[1]) * 0.5 * (1 + this.width.value);
      frame[0] = mid + side;
      frame[1] = mid - side;
    }
    if (this.vinylAmount.value !== 0) this.vinyl.process(frame, this.vinylAmount.value, this.target.speed);

    const mono = this.mono.value;
    const balance = this.balance.value;
    if (mono !== 0 || balance !== 0) {
      const mid = (frame[0] + frame[1]) * 0.5;
      frame[0] = (frame[0] + (mid - frame[0]) * mono) * Math.min(1, 1 - balance);
      frame[1] = (frame[1] + (mid - frame[1]) * mono) * Math.min(1, 1 + balance);
    }
    this.limiter.process(frame);
  }

  clear() {
    for (const filter of [...this.bands, this.bass, this.lowpass]) filter.clear();
    this.echo.clear();
    this.reverb.clear();
    this.limiter.clear();
    this.leveler.clear();
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    const outL = output[0];
    const outR = output[1] ?? output[0];
    const inL = input[0];
    const inR = input[1] ?? input[0];
    const frame = this.frame;
    for (let i = 0; i < outL.length; i++) {
      const l = inL ? inL[i] : 0;
      const r = inR ? inR[i] : 0;
      frame[0] = Number.isFinite(l) ? Math.min(INPUT_LIMIT, Math.max(-INPUT_LIMIT, l)) : 0;
      frame[1] = Number.isFinite(r) ? Math.min(INPUT_LIMIT, Math.max(-INPUT_LIMIT, r)) : 0;
      this.processFrame(frame);
      if (!Number.isFinite(frame[0]) || !Number.isFinite(frame[1])) {
        this.clear();
        this.report.resets++;
        frame[0] = 0;
        frame[1] = 0;
      }
      outL[i] = frame[0];
      if (outR !== outL) outR[i] = frame[1];
      if (this.haptics.on) this.listen(frame);
    }
    this.measure(inputs[0], output, outL.length);
    return true;
  }

  // Le fil principal vérifie ainsi que le moteur tourne vraiment et ne rend pas que du silence.
  measure(input, output, length) {
    const report = this.report;
    for (const channel of input) for (let i = 0; i < length; i++) report.inPeak = Math.max(report.inPeak, Math.abs(channel[i]));
    for (const channel of output) for (let i = 0; i < length; i++) report.outPeak = Math.max(report.outPeak, Math.abs(channel[i]));
    report.frames += length;
    if (report.frames < report.every) return;
    this.port.postMessage({ type: 'stats', inPeak: report.inPeak, outPeak: report.outPeak, resets: report.resets, settings: report.settings });
    report.frames = 0;
    report.inPeak = 0;
    report.outPeak = 0;
  }
}

registerProcessor('spotirust-fx', FxProcessor);
