// =============================================================
// MUSEX - CAMBIO DE TONALIDAD
// =============================================================
//
// Adaptador `Source` de Rodio que cambia el tono (en semitonos)
// sin alterar la velocidad, usando Signalsmith Stretch.
//
// Funciona igual que `EqualizerSource`: comparte un estado
// atómico (`PitchState`) con el resto de la aplicación, así que
// el tono puede cambiar en caliente mientras suena la canción.
//
// Con 0 semitonos el audio pasa sin procesar (sin latencia y
// sin coste de CPU) y el adaptador es transparente: delega en la
// fuente original hasta los límites de "span".
//
// IMPORTANTE (límites de span)
// ----------------------------
// Rodio mete toda la cola de un `Player` en un único conversor de
// frecuencia de muestreo y canales, que solo se vuelve a configurar
// en los límites de span que anuncia `current_span_len()`. Si este
// adaptador anunciara "sin límite" (`None`), al cambiar de pista el
// conversor seguiría configurado para la frecuencia de la anterior y
// la nueva sonaría más rápida o más lenta hasta reiniciar la app.
// Por eso nunca se devuelve `None`: sin tono se delega en la fuente y
// con tono se anuncia el tamaño del bloque en curso.
// =============================================================

use std::num::{NonZeroU16, NonZeroU32};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use rodio::{source::SeekError, Source};
use signalsmith_stretch::Stretch;

/// Rango permitido (una octava hacia cada lado).
pub const MIN_SEMITONES: f32 = -12.0;
pub const MAX_SEMITONES: f32 = 12.0;

/// Fotogramas procesados por bloque (~21 ms a 48 kHz).
const BLOCK_FRAMES: usize = 1024;

// =============================================================
// ESTADO COMPARTIDO
// =============================================================

pub struct PitchState {
    semitones_bits: AtomicU32,
    version: AtomicU64,
}

impl PitchState {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            semitones_bits: AtomicU32::new(0.0_f32.to_bits()),
            version: AtomicU64::new(0),
        })
    }

    pub fn semitones(&self) -> f32 {
        f32::from_bits(self.semitones_bits.load(Ordering::Acquire))
    }

    pub fn version(&self) -> u64 {
        self.version.load(Ordering::Acquire)
    }

    /// Cambia el tono. Valores no finitos se tratan como 0.
    pub fn set_semitones(&self, semitones: f32) {
        let value = if semitones.is_finite() {
            semitones.clamp(MIN_SEMITONES, MAX_SEMITONES)
        } else {
            0.0
        };

        self.semitones_bits
            .store(value.to_bits(), Ordering::Release);

        self.version.fetch_add(1, Ordering::Release);
    }
}

// =============================================================
// SOURCE
// =============================================================

pub struct PitchSource<S>
where
    S: Source<Item = f32>,
{
    inner: S,
    state: Arc<PitchState>,

    channels: usize,
    sample_rate: u32,

    stretch: Option<Stretch>,
    applied_version: u64,

    /// true mientras el tono es distinto de 0.
    active: bool,

    /// Bloque ya procesado (intercalado) y posición de lectura.
    out: Vec<f32>,
    out_pos: usize,

    /// Entrada del siguiente bloque.
    scratch: Vec<f32>,

    /// La fuente se agotó y ya se vació la cola del procesador.
    finished: bool,

    /// Muestras entregadas en modo directo (sirve para cambiar de modo
    /// solo en límites de fotograma y no mezclar canales).
    phase: usize,
}

impl<S> PitchSource<S>
where
    S: Source<Item = f32>,
{
    pub fn new(inner: S, state: Arc<PitchState>) -> Self {
        let channels = inner.channels().get() as usize;
        let sample_rate = inner.sample_rate().get();

        let mut source = Self {
            inner,
            state,
            channels,
            sample_rate,
            stretch: None,
            applied_version: u64::MAX,
            active: false,
            out: Vec::new(),
            out_pos: 0,
            scratch: Vec::new(),
            finished: false,
            phase: 0,
        };

        source.sync_state();

        source
    }

    /// Aplica el tono pedido si cambió desde el último bloque.
    fn sync_state(&mut self) {
        let version = self.state.version();

        if version == self.applied_version {
            return;
        }

        self.applied_version = version;

        let semitones = self.state.semitones();

        if semitones.abs() < 0.005 {
            self.active = false;
            return;
        }

        let channels = self.channels as u32;
        let sample_rate = self.sample_rate;

        let stretch = self
            .stretch
            .get_or_insert_with(|| Stretch::preset_default(channels, sample_rate));

        // Al reactivarse se parte de un estado limpio.
        if !self.active {
            stretch.reset();
        }

        stretch.set_transpose_factor_semitones(semitones, None);

        self.active = true;
    }

    /// Prepara el siguiente bloque procesado (solo con tono activo).
    /// Devuelve false si no queda audio.
    fn refill_active(&mut self) -> bool {
        self.out.clear();
        self.out_pos = 0;

        if self.finished {
            return false;
        }

        // ---- Leer un bloque de la fuente ----

        self.scratch.clear();

        let wanted = BLOCK_FRAMES * self.channels;

        while self.scratch.len() < wanted {
            match self.inner.next() {
                Some(sample) => self.scratch.push(sample),
                None => break,
            }
        }

        // Solo fotogramas completos.
        let frames = self.scratch.len() / self.channels;
        self.scratch.truncate(frames * self.channels);

        if frames == 0 {
            return self.drain_tail();
        }

        let Some(stretch) = self.stretch.as_mut() else {
            // No debería ocurrir: sin procesador se deja pasar el audio.
            std::mem::swap(&mut self.out, &mut self.scratch);
            return true;
        };

        self.out.resize(self.scratch.len(), 0.0);
        stretch.process(&self.scratch, &mut self.out);

        for sample in &mut self.out {
            *sample = sample.clamp(-1.0, 1.0);
        }

        true
    }

    /// Al terminar la fuente, saca el audio que aún tiene el procesador.
    fn drain_tail(&mut self) -> bool {
        self.finished = true;

        if !self.active {
            return false;
        }

        let Some(stretch) = self.stretch.as_mut() else {
            return false;
        };

        let frames = stretch.output_latency();

        if frames == 0 {
            return false;
        }

        self.out.resize(frames * self.channels, 0.0);
        stretch.flush(&mut self.out);

        for sample in &mut self.out {
            *sample = sample.clamp(-1.0, 1.0);
        }

        true
    }
}

impl<S> Iterator for PitchSource<S>
where
    S: Source<Item = f32>,
{
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        // 1) Quedan muestras procesadas del bloque en curso.
        if self.out_pos < self.out.len() {
            let sample = self.out[self.out_pos];
            self.out_pos += 1;

            return Some(sample);
        }

        // 2) El modo solo puede cambiar en un límite de fotograma.
        if self.phase % self.channels == 0 {
            self.sync_state();
        }

        // 3) Sin tono: el audio pasa directamente, sin bloques.
        if !self.active {
            let sample = self.inner.next();

            if sample.is_some() {
                self.phase = self.phase.wrapping_add(1);
            }

            return sample;
        }

        // 4) Con tono: siguiente bloque procesado.
        if !self.refill_active() {
            return None;
        }

        let sample = self.out[self.out_pos];
        self.out_pos += 1;

        Some(sample)
    }
}

impl<S> Source for PitchSource<S>
where
    S: Source<Item = f32>,
{
    /// Nunca devuelve `None`: ver la nota de la cabecera del archivo.
    fn current_span_len(&self) -> Option<usize> {
        // Resto del bloque procesado en curso.
        let remaining = self.out.len() - self.out_pos;

        if remaining > 0 {
            return Some(remaining);
        }

        // Con tono, el siguiente bloque (tamaño estimado).
        if self.active {
            return Some(BLOCK_FRAMES * self.channels);
        }

        // Sin tono, exactamente lo que anuncia la fuente original.
        self.inner.current_span_len()
    }

    fn channels(&self) -> NonZeroU16 {
        self.inner.channels()
    }

    fn sample_rate(&self) -> NonZeroU32 {
        self.inner.sample_rate()
    }

    fn total_duration(&self) -> Option<Duration> {
        self.inner.total_duration()
    }

    fn try_seek(&mut self, pos: Duration) -> Result<(), SeekError> {
        self.inner.try_seek(pos)?;

        // Descarta lo ya procesado y reinicia el procesador.
        self.out.clear();
        self.out_pos = 0;
        self.finished = false;
        self.phase = 0;

        if let Some(stretch) = self.stretch.as_mut() {
            stretch.reset();
        }

        Ok(())
    }
}

// =============================================================
// PRUEBAS
// =============================================================
//
// No necesitan dispositivo de audio: el mezclador de Rodio se
// consume desde un hilo propio, como lo haría la tarjeta de sonido.
// Ejecutar con: cargo test pitch
// =============================================================

#[cfg(test)]
mod tests {
    use std::f32::consts::TAU;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::Mutex;
    use std::thread;

    use rodio::mixer::mixer;
    use rodio::Player;

    use super::*;

    /// Tono senoidal que emula a un decodificador: anuncia spans
    /// finitos (como los paquetes de un MP3).
    struct Tone {
        freq: f32,
        rate: u32,
        channels: u16,
        index: usize,
        frames_left: usize,
        span_left: usize,
    }

    const SPAN: usize = 1152;

    impl Tone {
        fn new(freq: f32, rate: u32, seconds: f32, channels: u16) -> Self {
            Self {
                freq,
                rate,
                channels,
                index: 0,
                frames_left: (rate as f32 * seconds) as usize,
                span_left: SPAN * channels as usize,
            }
        }
    }

    impl Iterator for Tone {
        type Item = f32;

        fn next(&mut self) -> Option<f32> {
            if self.frames_left == 0 {
                return None;
            }

            let channels = self.channels as usize;
            let frame = self.index / channels;

            let value = (TAU * self.freq * frame as f32 / self.rate as f32).sin() * 0.5;

            self.index += 1;

            if self.index % channels == 0 {
                self.frames_left -= 1;
            }

            if self.span_left == 0 {
                self.span_left = SPAN * channels;
            }

            self.span_left -= 1;

            Some(value)
        }
    }

    impl Source for Tone {
        fn current_span_len(&self) -> Option<usize> {
            Some(if self.span_left == 0 {
                SPAN * self.channels as usize
            } else {
                self.span_left
            })
        }

        fn channels(&self) -> NonZeroU16 {
            NonZeroU16::new(self.channels).unwrap()
        }

        fn sample_rate(&self) -> NonZeroU32 {
            NonZeroU32::new(self.rate).unwrap()
        }

        fn total_duration(&self) -> Option<Duration> {
            None
        }

        fn try_seek(&mut self, _pos: Duration) -> Result<(), SeekError> {
            Ok(())
        }
    }

    /// Frecuencia del canal izquierdo por cruces por cero.
    fn hz_left(samples: &[f32], rate: f32) -> f32 {
        let left: Vec<f32> = samples.chunks(2).map(|frame| frame[0]).collect();

        let crossings = left
            .windows(2)
            .filter(|pair| pair[0] <= 0.0 && pair[1] > 0.0)
            .count();

        crossings as f32 / (left.len() as f32 / rate)
    }

    /// Reproduce la pista A (440 Hz), luego `stop()` + pista B (1000 Hz),
    /// igual que `AudioPlayer::play_file`, y devuelve el tono que suena
    /// de B ya remuestreado a la frecuencia del dispositivo.
    fn measure_b(
        state: &Arc<PitchState>,
        a_rate: u32,
        a_channels: u16,
        b_rate: u32,
        b_channels: u16,
    ) -> f32 {
        const DEVICE_RATE: u32 = 48_000;

        let (mixer, mut output) = mixer(
            NonZeroU16::new(2).unwrap(),
            NonZeroU32::new(DEVICE_RATE).unwrap(),
        );

        let player = Player::connect_new(&mixer);

        let produced = Arc::new(Mutex::new(Vec::<f32>::new()));
        let target = Arc::new(AtomicUsize::new(0));
        let quit = Arc::new(AtomicBool::new(false));

        let (samples, goal, stop) = (produced.clone(), target.clone(), quit.clone());

        let worker = thread::spawn(move || {
            while !stop.load(Ordering::Relaxed) {
                if samples.lock().unwrap().len() < goal.load(Ordering::Relaxed) {
                    let sample = output.next().unwrap_or(0.0);
                    samples.lock().unwrap().push(sample);
                } else {
                    thread::sleep(Duration::from_micros(50));
                }
            }
        });

        let wait_for = |count: usize| {
            target.store(count, Ordering::Relaxed);

            while produced.lock().unwrap().len() < count {
                thread::sleep(Duration::from_millis(1));
            }
        };

        let wrap = |tone: Tone| PitchSource::new(tone, state.clone());

        player.append(wrap(Tone::new(440.0, a_rate, 5.0, a_channels)));
        player.play();
        wait_for(DEVICE_RATE as usize * 2);

        // `append` espera a que la cola se vacíe: la salida debe seguir
        // consumiendo mientras tanto.
        target.store(usize::MAX / 2, Ordering::Relaxed);

        player.stop();
        player.append(wrap(Tone::new(1000.0, b_rate, 5.0, b_channels)));
        player.play();

        let start = produced.lock().unwrap().len();
        wait_for(start + DEVICE_RATE as usize * 4);

        quit.store(true, Ordering::Relaxed);
        worker.join().unwrap();

        let all = produced.lock().unwrap();

        hz_left(&all[all.len() - DEVICE_RATE as usize * 2..], DEVICE_RATE as f32)
    }

    fn close(value: f32, expected: f32) {
        assert!(
            (value - expected).abs() < expected * 0.03,
            "se esperaba ~{expected} Hz y sonó a {value} Hz"
        );
    }

    /// Regresión: con `current_span_len() == None` la pista siguiente se
    /// reproducía con la configuración de remuestreo de la anterior
    /// (más rápida y aguda) hasta reiniciar la aplicación.
    #[test]
    fn cambiar_de_pista_con_otra_frecuencia_no_altera_la_velocidad() {
        close(measure_b(&PitchState::new(), 48_000, 2, 44_100, 2), 1000.0);
        close(measure_b(&PitchState::new(), 44_100, 2, 48_000, 2), 1000.0);
    }

    #[test]
    fn cambiar_de_pista_de_mono_a_estereo_funciona() {
        close(measure_b(&PitchState::new(), 44_100, 1, 48_000, 2), 1000.0);
    }

    #[test]
    fn cambiar_de_pista_con_tono_activo_funciona() {
        let state = PitchState::new();
        state.set_semitones(12.0);

        close(measure_b(&state, 48_000, 2, 44_100, 2), 2000.0);
    }

    #[test]
    fn el_tono_puede_cambiar_entre_pistas() {
        let state = PitchState::new();

        for (semitones, expected) in [(0.0, 1000.0), (12.0, 2000.0), (0.0, 1000.0)] {
            state.set_semitones(semitones);
            close(measure_b(&state, 48_000, 2, 44_100, 2), expected);
        }
    }

    #[test]
    fn nunca_anuncia_un_span_infinito() {
        for semitones in [0.0_f32, 7.0] {
            let state = PitchState::new();
            state.set_semitones(semitones);

            let mut source = PitchSource::new(Tone::new(440.0, 44_100, 1.0, 2), state);

            for step in 0..20_000 {
                assert!(
                    source.current_span_len().is_some(),
                    "span infinito en la muestra {step} con {semitones} st"
                );

                if source.next().is_none() {
                    break;
                }
            }
        }
    }

    #[test]
    fn con_cero_semitonos_el_audio_pasa_intacto() {
        let reference: Vec<f32> = Tone::new(440.0, 44_100, 1.0, 2).collect();

        let passed: Vec<f32> =
            PitchSource::new(Tone::new(440.0, 44_100, 1.0, 2), PitchState::new()).collect();

        assert_eq!(reference, passed);
    }

    #[test]
    fn volver_a_cero_en_caliente_mantiene_los_canales_alineados() {
        let state = PitchState::new();
        let mut source = PitchSource::new(Tone::new(440.0, 48_000, 6.0, 2), state.clone());

        let mut out = Vec::new();

        for _ in 0..(48_000 * 2) {
            out.push(source.next().unwrap());
        }

        state.set_semitones(7.0);

        for _ in 0..(48_000 * 4) {
            out.push(source.next().unwrap());
        }

        state.set_semitones(0.0);
        out.extend(source);

        assert_eq!(out.len() % 2, 0);

        close(hz_left(&out[out.len() - 48_000 * 2..], 48_000.0), 440.0);
    }
}
