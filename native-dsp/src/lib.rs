//! Moteur d'effets de SpotiRust bureau (dsp.rs et params.rs, copiés tels quels) exposé en C pour le lecteur iOS.
//!
//! Les réglages arrivent du fil principal, le son du fil audio : les réglages passent par un verrou que le fil
//! audio ne fait qu'essayer, il ne l'attend jamais.

#![allow(dead_code)]

pub mod dsp;
mod params;

use std::f32::consts::TAU;
use std::sync::Mutex;

use dsp::Processor;
use params::{Band, MAX_BANDS, Params, Settings};

// Le karaoké du bureau sépare la voix par un modèle ONNX, trop lourd ici : on retire le centre du mixage
// au-dessus de cette fréquence, pour garder basse et grosse caisse.
const KARAOKE_KEEP_BELOW_HZ: f32 = 180.0;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct SrParams {
    pub bass_db: f32,
    pub reverb: f32,
    pub reverb_size: f32,
    pub echo: f32,
    pub echo_time: f32,
    pub pan8d: f32,
    pub pan8d_period: f32,
    pub lowpass: f32,
    pub punch: f32,
    pub karaoke: f32,
    pub lofi: f32,
    pub width: f32,
    pub vinyl: f32,
    pub vinyl_speed: f32,
    pub normalize: f32,
    pub mono: f32,
    pub balance: f32,
    pub band_count: u32,
    pub band_frequency: [f32; MAX_BANDS],
    pub band_gain_db: [f32; MAX_BANDS],
}

struct Pending {
    settings: Settings,
    karaoke: f32,
}

pub struct SrDsp {
    processor: Processor,
    pending: Mutex<Option<Pending>>,
    karaoke: f32,
    karaoke_coefficient: f32,
    karaoke_low: f32,
}

fn bounded(value: f32) -> f32 {
    if value.is_finite() { value.clamp(0.0, 1.0) } else { 0.0 }
}

impl SrDsp {
    fn new(sample_rate: f32) -> Self {
        let rate = if sample_rate.is_finite() && sample_rate > 8_000.0 { sample_rate } else { 48_000.0 };
        Self {
            processor: Processor::new(rate),
            pending: Mutex::new(None),
            karaoke: 0.0,
            karaoke_coefficient: 1.0 - (-TAU * KARAOKE_KEEP_BELOW_HZ / rate).exp(),
            karaoke_low: 0.0,
        }
    }

    fn adopt_pending(&mut self) {
        let Ok(mut slot) = self.pending.try_lock() else { return };
        if let Some(next) = slot.take() {
            self.processor.set_settings(next.settings);
            self.karaoke = next.karaoke;
        }
    }

    fn remove_center(&mut self, left: f32, right: f32) -> (f32, f32) {
        if self.karaoke == 0.0 {
            return (left, right);
        }
        let mid = (left + right) * 0.5;
        self.karaoke_low += self.karaoke_coefficient * (mid - self.karaoke_low);
        let center = (mid - self.karaoke_low) * self.karaoke;
        (left - center, right - center)
    }
}

fn settings_from(raw: &SrParams) -> Settings {
    let count = (raw.band_count as usize).min(MAX_BANDS);
    let params = Params {
        bass_db: raw.bass_db,
        reverb: raw.reverb,
        reverb_size: raw.reverb_size,
        echo: raw.echo,
        echo_time: raw.echo_time,
        pan8d: raw.pan8d,
        pan8d_period: raw.pan8d_period,
        lowpass: raw.lowpass,
        punch: raw.punch,
        karaoke: raw.karaoke,
        lofi: raw.lofi,
        width: raw.width,
        vinyl: raw.vinyl,
        vinyl_speed: raw.vinyl_speed,
        vinyl_volume: 1.0,
        normalize: raw.normalize,
        mono: raw.mono,
        balance: raw.balance,
        bands: (0..count).map(|i| Band { frequency: raw.band_frequency[i], gain_db: raw.band_gain_db[i] }).collect(),
    };
    Settings::from(&params)
}

/// # Safety
/// Rien de particulier : renvoie un pointeur à rendre avec `sr_dsp_free`.
#[unsafe(no_mangle)]
pub extern "C" fn sr_dsp_new(sample_rate: f32) -> *mut SrDsp {
    Box::into_raw(Box::new(SrDsp::new(sample_rate)))
}

/// # Safety
/// `dsp` vient de `sr_dsp_new` et n'est plus utilisé ensuite, ni par le fil audio.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sr_dsp_free(dsp: *mut SrDsp) {
    if !dsp.is_null() {
        // SAFETY: pointeur créé par Box::into_raw dans sr_dsp_new, rendu une seule fois.
        drop(unsafe { Box::from_raw(dsp) });
    }
}

/// # Safety
/// `dsp` vient de `sr_dsp_new` ; `params` pointe une structure valide. Appelable depuis n'importe quel fil.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sr_dsp_set(dsp: *mut SrDsp, params: *const SrParams) {
    if dsp.is_null() || params.is_null() {
        return;
    }
    // SAFETY: l'appelant garantit les deux pointeurs ; seul le verrou est touché, le fil audio n'y fait qu'un essai.
    let (dsp, raw) = unsafe { (&*dsp, &*params) };
    let next = Pending { settings: settings_from(raw), karaoke: bounded(raw.karaoke) };
    if let Ok(mut slot) = dsp.pending.lock() {
        *slot = Some(next);
    }
}

/// Traite `frames` échantillons en place. `right` peut être nul pour un flux mono.
///
/// # Safety
/// Appelé par un seul fil (le fil audio) ; `left` et `right` (s'il n'est pas nul) ont `frames` échantillons.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sr_dsp_process(dsp: *mut SrDsp, left: *mut f32, right: *mut f32, frames: u32) {
    if dsp.is_null() || left.is_null() {
        return;
    }
    // SAFETY: garanti par l'appelant, voir ci-dessus.
    let dsp = unsafe { &mut *(dsp as *mut SrDsp) };
    dsp.adopt_pending();
    let frames = frames as usize;
    // SAFETY: tampons de `frames` échantillons fournis par l'appelant.
    let left = unsafe { std::slice::from_raw_parts_mut(left, frames) };
    if right.is_null() {
        for sample in left.iter_mut() {
            let (l, r) = dsp.processor.process(*sample, *sample);
            *sample = (l + r) * 0.5;
        }
        return;
    }
    // SAFETY: idem pour le canal droit.
    let right = unsafe { std::slice::from_raw_parts_mut(right, frames) };
    for (l, r) in left.iter_mut().zip(right.iter_mut()) {
        let (cl, cr) = dsp.remove_center(*l, *r);
        let (ol, or) = dsp.processor.process(cl, cr);
        *l = ol;
        *r = or;
    }
}

#[cfg(test)]
mod ffi_tests {
    use super::*;

    fn neutral() -> SrParams {
        SrParams {
            bass_db: 0.0, reverb: 0.0, reverb_size: 2.5, echo: 0.0, echo_time: 0.3, pan8d: 0.0, pan8d_period: 9.0,
            lowpass: 0.0, punch: 0.0, karaoke: 0.0, lofi: 0.0, width: 0.0, vinyl: 0.0, vinyl_speed: 1.0,
            normalize: 0.0, mono: 0.0, balance: 0.0, band_count: 0, band_frequency: [1000.0; MAX_BANDS], band_gain_db: [0.0; MAX_BANDS],
        }
    }

    fn render(params: SrParams) -> (Vec<f32>, Vec<f32>) {
        let dsp = sr_dsp_new(48_000.0);
        unsafe { sr_dsp_set(dsp, &params) };
        let mut left: Vec<f32> = (0..48_000).map(|i| (i as f32 * TAU * 60.0 / 48_000.0).sin() * 0.3).collect();
        let mut right = left.clone();
        unsafe { sr_dsp_process(dsp, left.as_mut_ptr(), right.as_mut_ptr(), left.len() as u32) };
        unsafe { sr_dsp_free(dsp) };
        (left, right)
    }

    fn rms(samples: &[f32]) -> f32 {
        (samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32).sqrt()
    }

    #[test]
    fn neutral_settings_keep_the_signal() {
        let (left, _) = render(neutral());
        let tail = &left[24_000..];
        assert!((rms(tail) - 0.3 / 2f32.sqrt()).abs() < 0.02, "rms {}", rms(tail));
    }

    #[test]
    fn bass_boost_raises_a_low_tone() {
        let (plain, _) = render(neutral());
        let (boosted, _) = render(SrParams { bass_db: 12.0, ..neutral() });
        assert!(rms(&boosted[24_000..]) > rms(&plain[24_000..]) * 1.5);
    }

    #[test]
    fn karaoke_keeps_low_centre() {
        let (left, _) = render(SrParams { karaoke: 1.0, ..neutral() });
        assert!(rms(&left[24_000..]) > 0.1);
    }
}
