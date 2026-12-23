// The microphone, opened natively — so a take starts the instant the hotkey goes down.
//
// ── Why the webview no longer opens the microphone itself ──────────────────────
// The owner's first words were lost on every hotkey take (2026-10-13: "ilk kelimelerim
// kayboluyor"). The WebKit path could not start sooner than this chain, all of it AFTER the
// key was already down: the Carbon edge reaches the notch, the panel animates open (opening
// the mic in the same tick froze that resize for seconds, so it waited), then `getUserMedia`
// activates WebKit's audio session (1.6 s measured on 2026-09-28), then the graph is wired.
// Only then did the first sample land. Here the stream is opened from the hotkey handler
// itself, before the webview has even heard about the press, and every sample since then is
// kept until the webview claims the take.
//
// Two more things come with it, both measured against the owner's own Handy recordings:
// - The audio is the RAW device. WebKit only gave a usable level with its voice-call chain on
//   (echo cancellation + noise suppression + AGC, one switch on macOS), so that is what
//   whisper was hearing. Handy feeds whisper the raw device at the same low level
//   (peak RMS ~0.015) and transcribes it well.
// - Samples are delivered on CoreAudio's real-time thread, not on the webview's main thread.
//   A ScriptProcessorNode drops input whenever the page is busy rendering — mid-sentence.
//
// Each take has its own thread, which opens the input, replaces it when it dies (`run_take`) and
// drives the live level the listening overlay draws (`mic://level`, ~30 Hz).
//
// ── Lifecycle ──────────────────────────────────────────────────────────────────
// `start_for_hotkey` (Rust, on Pressed) opens an UNCLAIMED take. The composer's `mic_take_begin`
// claims it (or opens a fresh one for a mic-button press). `mic_take_end` stops the stream and
// hands the samples over; `mic_take_cancel` drops them. An unclaimed take is dropped a few
// seconds after the key is released (a tap only opens the panel), and every take is capped,
// so the macOS microphone indicator can never be left lit by a take nobody owns.

use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender, TryRecvError};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use tauri::{AppHandle, Emitter, Runtime};

/// The live level, emitted to every window while a take is open.
pub const LEVEL_EVENT: &str = "mic://level";
/// A take nobody claimed is dropped this long after the key is released.
const UNCLAIMED_GRACE: Duration = Duration::from_secs(4);
/// How long the end of a take waits for its device to close before handing the samples over.
const END_WAIT: Duration = Duration::from_secs(2);
/// Below this RMS a buffer is digital silence (`DEAD_PEAK` in `useVoiceCapture.ts`).
const DEAD_RMS: f32 = 1e-5;
/// `u32::MAX` in the timing atomics means "not yet".
const NOT_YET: u32 = u32::MAX;

/// The take's clocks, as one value so the tests can run them in milliseconds.
#[derive(Clone, Copy)]
struct Timing {
    /// How often the level is published and the input is checked.
    tick: Duration,
    /// No take runs longer than this, owned or not.
    max_take: Duration,
    /// The wait between two tries at opening an input.
    backoff: Duration,
    /// An open input that delivers no samples for this long is dead. (The slowest first sample
    /// in the owner's log of 115 native takes: 1.7 s after the press, opening included.)
    stall: Duration,
    /// An input that gave only digital zeros since it opened is re-opened after this, once a take.
    silence: Duration,
    /// An open that has not answered by now is abandoned and another one tried.
    open: Duration,
    /// How long a dead input may take to close before the next one is opened anyway.
    close: Duration,
}

const TIMING: Timing = Timing {
    tick: Duration::from_millis(33),
    max_take: Duration::from_secs(10 * 60),
    backoff: Duration::from_millis(250),
    stall: Duration::from_secs(2),
    silence: Duration::from_secs(2),
    open: Duration::from_secs(5),
    close: Duration::from_millis(500),
};

struct Active {
    id: u64,
    claimed: bool,
    stop: Sender<()>,
    thread: Option<JoinHandle<()>>,
    tape: Arc<Tape>,
}

impl Active {
    /// Its thread is over (the length cap): it records nothing more, whoever holds it.
    fn finished(&self) -> bool {
        self.thread.as_ref().map_or(true, |t| t.is_finished())
    }
}

static ACTIVE: Mutex<Option<Active>> = Mutex::new(None);
/// A claimed take that ran into the length cap and was still in the slot when the next one
/// opened. Its samples wait here for `mic_take_end`, so a new take never costs an old one.
static SHELVED: Mutex<Option<Active>> = Mutex::new(None);
static SEQ: AtomicU64 = AtomicU64::new(0);

fn ms_since(t: Instant) -> u32 {
    t.elapsed().as_millis().min((NOT_YET - 1) as u128) as u32
}

/// Linear rate conversion that carries its phase across callback buffers, so a take whose input
/// was re-opened on a device at another rate still lands on tape at the take's ONE rate (the
/// body has a single rate field, and `wavEncoder.ts` does the careful resampling to 16 kHz after).
/// Linear is enough here: it only ever runs on the segment after a device change.
struct Resampler {
    from: u32,
    to: u32,
    /// Read position in the sequence `[prev] ++ input`, in input samples.
    pos: f64,
    prev: Option<f32>,
}

impl Resampler {
    fn new(from: u32, to: u32) -> Self {
        Self { from, to, pos: 0.0, prev: None }
    }

    fn process(&mut self, input: &[f32], out: &mut Vec<f32>) {
        if input.is_empty() {
            return;
        }
        if self.from == self.to || self.from == 0 || self.to == 0 {
            out.extend_from_slice(input);
            return;
        }
        let lead = usize::from(self.prev.is_some());
        let n = input.len() + lead;
        let at = |i: usize| if i < lead { self.prev.unwrap_or(0.0) } else { input[i - lead] };
        let step = self.from as f64 / self.to as f64;
        while self.pos + 1.0 < n as f64 {
            let i = self.pos.floor() as usize;
            let f = (self.pos - i as f64) as f32;
            out.push(at(i) * (1.0 - f) + at(i + 1) * f);
            self.pos += step;
        }
        // The last sample becomes index 0 of the next buffer.
        self.prev = input.last().copied();
        self.pos -= (n - 1) as f64;
    }
}

/// The samples, and which input may write them.
struct Buf {
    samples: Vec<f32>,
    /// The converter for the input currently open; None when it runs at the take's rate.
    conv: Option<Resampler>,
    /// The input whose samples count. A dead input that is still closing (or one that opens
    /// after it was given up) holds an older number and writes nothing.
    turn: u64,
}

/// One take: its tape and what is known about the input feeding it.
struct Tape {
    started: Instant,
    buf: Mutex<Buf>,
    /// The take's one rate, set by the first input that delivers.
    rate: AtomicU32,
    level: AtomicU32,
    /// ms from `started` to the first stream playing, and to the first delivered sample.
    opened_ms: AtomicU32,
    first_sample_ms: AtomicU32,
    /// ms from `started` to the latest buffer.
    last_sample_ms: AtomicU32,
    /// The latest turn whose input delivered anything but zeros (0 = none).
    sound_turn: AtomicU64,
    /// The turn whose stream reported its device gone (0 = none).
    lost: AtomicU64,
    error: Mutex<Option<String>>,
}

impl Tape {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            started: Instant::now(),
            buf: Mutex::new(Buf { samples: Vec::with_capacity(48_000 * 30), conv: None, turn: 0 }),
            rate: AtomicU32::new(0),
            level: AtomicU32::new(0),
            opened_ms: AtomicU32::new(NOT_YET),
            first_sample_ms: AtomicU32::new(NOT_YET),
            last_sample_ms: AtomicU32::new(0),
            sound_turn: AtomicU64::new(0),
            lost: AtomicU64::new(0),
            error: Mutex::new(None),
        })
    }

    /// Shut out whichever input was writing; the number the next one writes under.
    fn next_turn(&self) -> u64 {
        // The meter must not keep drawing the dead input's last level.
        self.level.store(0f32.to_bits(), Ordering::Relaxed);
        self.buf.lock().map(|mut b| { b.turn += 1; b.turn }).unwrap_or(u64::MAX)
    }

    fn set_error(&self, e: Option<String>) {
        if let Ok(mut slot) = self.error.lock() {
            if let (Some(new), true) = (&e, *slot != e) {
                crate::applog::log(&format!("[mic] {new}"));
            }
            *slot = e;
        }
    }

    /// The samples, for good: nothing is written after this.
    fn take_samples(&self) -> Vec<f32> {
        self.next_turn();
        self.buf.lock().map(|mut b| std::mem::take(&mut b.samples)).unwrap_or_default()
    }
}

/// What one opened input holds: the right to write on the tape for its turn.
#[derive(Clone)]
struct Feed {
    tape: Arc<Tape>,
    turn: u64,
}

impl Feed {
    /// This input's rate, before its first sample. The first input that delivers fixes the
    /// take's rate; a later one is converted to it.
    fn set_rate(&self, rate: u32) {
        let Ok(mut b) = self.tape.buf.lock() else { return };
        if b.turn != self.turn {
            return;
        }
        if b.samples.is_empty() {
            self.tape.rate.store(rate, Ordering::Relaxed);
        }
        let take_rate = self.tape.rate.load(Ordering::Relaxed);
        b.conv = (take_rate != rate).then(|| Resampler::new(rate, take_rate));
    }

    /// Mix one interleaved callback buffer down to mono and append it at the take's rate.
    fn push(&self, data: &[f32], channels: usize) {
        let ch = channels.max(1);
        let frames = data.len() / ch;
        if frames == 0 {
            return;
        }
        let mut mono = Vec::with_capacity(frames);
        let mut sum_sq = 0.0f32;
        for frame in data.chunks_exact(ch) {
            let v = frame.iter().sum::<f32>() / ch as f32;
            sum_sq += v * v;
            mono.push(v);
        }
        let t = &self.tape;
        let Ok(mut guard) = t.buf.lock() else { return };
        let b = &mut *guard;
        if b.turn != self.turn {
            return;
        }
        match b.conv.as_mut() {
            Some(r) => r.process(&mono, &mut b.samples),
            None => b.samples.extend_from_slice(&mono),
        }
        let now = ms_since(t.started);
        let rms = (sum_sq / frames as f32).sqrt();
        let _ = t.first_sample_ms.compare_exchange(NOT_YET, now, Ordering::Relaxed, Ordering::Relaxed);
        t.last_sample_ms.store(now, Ordering::Relaxed);
        if rms >= DEAD_RMS {
            t.sound_turn.store(self.turn, Ordering::Relaxed);
        }
        t.level.store(rms.to_bits(), Ordering::Relaxed);
    }

    /// The stream reported its device gone or changed under it.
    fn lost(&self) {
        self.tape.lost.fetch_max(self.turn, Ordering::Relaxed);
    }
}

/// Should this stream error make the take re-open its input? A device that went away (headphones
/// unplugged, the Mac slept) or whose rate changed under us (a Bluetooth headset switching
/// profile as its microphone opens). CoreAudio PAUSES the stream on both before it reports them,
/// so a take that ignores them records nothing more for the rest of the hold (2026-11-13).
fn needs_reopen(kind: cpal::ErrorKind) -> bool {
    matches!(kind, cpal::ErrorKind::DeviceNotAvailable | cpal::ErrorKind::StreamInvalidated)
}

/// Open the CURRENT default input (asked fresh every time, never cached) and start it.
fn open_input(feed: Feed) -> Result<(cpal::Stream, String), String> {
    let host = cpal::default_host();
    let device = host.default_input_device().ok_or_else(|| "no input device".to_string())?;
    let name = device.description().map(|d| d.name().to_string()).unwrap_or_default();
    let supported = device.default_input_config().map_err(|e| format!("input config: {e}"))?;
    let config = supported.config();
    let channels = config.channels as usize;
    feed.set_rate(config.sample_rate);
    let on_error = {
        let feed = feed.clone();
        move |e: cpal::Error| {
            eprintln!("[mic] stream error: {e}");
            if needs_reopen(e.kind()) {
                feed.lost();
            }
        }
    };
    let stream = match supported.sample_format() {
        cpal::SampleFormat::F32 => device.build_input_stream::<f32, _, _>(
            config,
            move |data, _| feed.push(data, channels),
            on_error,
            None,
        ),
        cpal::SampleFormat::I16 => device.build_input_stream::<i16, _, _>(
            config,
            move |data, _| {
                let f: Vec<f32> = data.iter().map(|&s| s as f32 / 32768.0).collect();
                feed.push(&f, channels);
            },
            on_error,
            None,
        ),
        cpal::SampleFormat::I32 => device.build_input_stream::<i32, _, _>(
            config,
            move |data, _| {
                let f: Vec<f32> = data.iter().map(|&s| s as f32 / 2_147_483_648.0).collect();
                feed.push(&f, channels);
            },
            on_error,
            None,
        ),
        other => return Err(format!("unsupported sample format {other:?}")),
    }
    .map_err(|e| format!("open input: {e}"))?;
    stream.play().map_err(|e| format!("start input: {e}"))?;
    Ok((stream, name))
}

/// The default input's name, for the page's "the microphone is not getting any sound" line.
/// Off the main thread, like `mic_take_end`: it asks CoreAudio.
#[tauri::command(async)]
pub fn mic_input_name() -> Option<String> {
    let device = cpal::default_host().default_input_device()?;
    device.description().ok().map(|d| d.name().to_string())
}

/// Run one take until told to stop: keep an input open on its tape, whatever happens to devices.
///
/// ── NOTHING HERE WAITS ON A DEVICE WITHOUT A LIMIT ──────────────────────────────────────────
/// Opening and closing an input are calls into CoreAudio that can take seconds, or never return,
/// on a device that just went away (a Bluetooth headset switched off, a Mac that slept). Each
/// runs on a thread of its own, and this loop goes on without one that does not answer: a
/// late opener's stream is dropped the moment it arrives, a late closer just ends.
///
/// The input is replaced by the CURRENT default one when
/// - its stream reports the device gone or changed (`needs_reopen`), or
/// - no sample arrives for `stall`: after a wake or a headset's profile switch an input can sit
///   there open and mute with no error at all, or
/// - it has delivered nothing but digital zeros since it opened, for `silence`. Once a take: a
///   headset muted by its own switch looks the same, and re-opening that forever would help
///   nobody. An input that gave any sound is working: zeros after that are a pause (some
///   headsets gate the silence between words), and swapping it would cost the next words.
///
/// An open that fails is tried again for as long as the take is held (a Mac that just woke has
/// no input for a moment).
fn run_take<S: Send + 'static>(
    tape: &Arc<Tape>,
    stop: mpsc::Receiver<()>,
    t: Timing,
    open: Arc<dyn Fn(Feed) -> Result<(S, String), String> + Send + Sync>,
    publish: impl Fn(f32),
) {
    let start_open = || {
        let feed = Feed { tape: tape.clone(), turn: tape.next_turn() };
        let (tx, rx) = mpsc::channel();
        let open = open.clone();
        let turn = feed.turn;
        let spawned = std::thread::Builder::new().name("dc-mic-open".into()).spawn(move || {
            let tape = feed.tape.clone();
            let opened = open(feed);
            if opened.is_ok() {
                let _ = tape.opened_ms.compare_exchange(
                    NOT_YET, ms_since(tape.started), Ordering::Relaxed, Ordering::Relaxed,
                );
            }
            // Nobody waiting any more: the stream comes back in the error and is dropped here.
            let _ = tx.send(opened);
        });
        if let Err(e) = spawned {
            eprintln!("[mic] no thread to open the input: {e}");
        }
        (rx, turn, Instant::now())
    };

    let mut opening = Some(start_open());
    let mut live: Option<(S, u64, u32)> = None;
    let mut closing: Option<(JoinHandle<()>, Instant)> = None;
    let mut next_try = Instant::now();
    let mut silence_tried = false;
    let (mut stall, mut patience) = (t.stall, t.open);

    loop {
        match stop.recv_timeout(t.tick) {
            Ok(()) | Err(RecvTimeoutError::Disconnected) => break,
            Err(RecvTimeoutError::Timeout) => {}
        }
        if tape.started.elapsed() > t.max_take {
            break;
        }

        // 1. The input being opened: here, refused, or not answering.
        if let Some((rx, turn, at)) = opening.take() {
            match rx.try_recv() {
                Ok(Ok((stream, name))) => {
                    if turn > 1 {
                        crate::applog::log(&format!("[mic] input re-opened on {name}"));
                    }
                    tape.set_error(None);
                    live = Some((stream, turn, ms_since(tape.started)));
                }
                Ok(Err(e)) => {
                    tape.set_error(Some(e));
                    next_try = Instant::now() + t.backoff;
                }
                Err(TryRecvError::Disconnected) => {
                    tape.set_error(Some("the input could not be opened".into()));
                    next_try = Instant::now() + t.backoff;
                }
                Err(TryRecvError::Empty) if at.elapsed() > patience => {
                    tape.set_error(Some("the input did not answer when it was opened".into()));
                    // Longer each time, so a stuck device does not collect threads.
                    patience *= 2;
                    next_try = Instant::now();
                }
                Err(TryRecvError::Empty) => opening = Some((rx, turn, at)),
            }
        }

        // 2. The open input: still alive?
        let dead = live.as_ref().and_then(|(_, turn, since)| {
            let ms_from = |from: u32| Duration::from_millis(ms_since(tape.started).saturating_sub(from) as u64);
            if tape.lost.load(Ordering::Relaxed) == *turn {
                Some("its device went away or changed")
            } else if ms_from(tape.last_sample_ms.load(Ordering::Relaxed).max(*since)) > stall {
                stall *= 2;
                Some("it delivered no samples")
            } else if !silence_tried
                && tape.sound_turn.load(Ordering::Relaxed) != *turn
                && ms_from(*since) > t.silence
            {
                silence_tried = true;
                Some("it delivered only silence")
            } else {
                None
            }
        });
        if let (Some(why), Some((stream, _, since))) = (dead, if dead.is_some() { live.take() } else { None }) {
            crate::applog::log(&format!("[mic] input closed: {why}"));
            tape.next_turn();
            // An input that dies the moment it opens costs one try a beat, not a burst.
            let open_for = Duration::from_millis(ms_since(tape.started).saturating_sub(since) as u64);
            next_try = Instant::now() + t.backoff.saturating_sub(open_for);
            closing = std::thread::Builder::new()
                .name("dc-mic-close".into())
                .spawn(move || drop(stream))
                .ok()
                .map(|h| (h, Instant::now() + t.close));
        }

        // 3. No input: open the default one, once the dead one is closed or has had its time.
        let closed = closing.as_ref().map_or(true, |(h, by)| h.is_finished() || Instant::now() >= *by);
        if live.is_none() && opening.is_none() && closed && Instant::now() >= next_try {
            closing = None;
            opening = Some(start_open());
        }

        publish(f32::from_bits(tape.level.load(Ordering::Relaxed)));
    }
    // Releases the device: the macOS mic indicator goes out here. Nobody waits on it without a
    // limit (`mic_take_end`).
    drop(live);
}

/// Open a take. The caller holds the lock.
fn open<R: Runtime>(app: &AppHandle<R>, slot: &mut Option<Active>, claimed: bool) -> u64 {
    let id = SEQ.fetch_add(1, Ordering::Relaxed) + 1;
    let (tx, rx) = mpsc::channel();
    let tape = Tape::new();
    let thread = {
        let (app, tape) = (app.clone(), tape.clone());
        std::thread::Builder::new().name("dc-mic".into()).spawn(move || {
            run_take(&tape, rx, TIMING, Arc::new(open_input), |level| {
                let _ = app.emit(LEVEL_EVENT, level);
            })
        })
    };
    if let Err(e) = &thread {
        tape.set_error(Some(format!("no thread for the take: {e}")));
    }
    *slot = Some(Active { id, claimed, stop: tx, thread: thread.ok(), tape });
    id
}

/// Is there a take in the slot that still records? One that ran into the length cap does not,
/// and must not swallow the next press: it is moved to the shelf if somebody claimed it.
fn occupied(slot: &mut Option<Active>) -> bool {
    match slot.as_ref() {
        None => false,
        Some(a) if !a.finished() => true,
        Some(_) => {
            if let (Some(done), Ok(mut shelf)) = (slot.take().filter(|a| a.claimed), SHELVED.lock()) {
                *shelf = Some(done);
            }
            false
        }
    }
}

/// Take `id` out of the slot or off the shelf.
fn remove(id: u64) -> Option<Active> {
    for place in [&ACTIVE, &SHELVED] {
        if let Ok(mut slot) = place.lock() {
            if matches!(slot.as_ref(), Some(a) if a.id == id) {
                return slot.take();
            }
        }
    }
    None
}

/// Tell the take to stop and wait for its device to close, but only so long: the samples are
/// already here, and a device that never closes must not keep them (or the app) waiting.
fn stop_and_wait(a: &Active, limit: Duration) -> bool {
    let _ = a.stop.send(());
    let by = Instant::now() + limit;
    while !a.finished() {
        if Instant::now() >= by {
            crate::applog::log("[mic] the input did not close in time; the take goes on without it");
            return false;
        }
        std::thread::sleep(Duration::from_millis(2));
    }
    true
}

/// The hotkey went down: start listening NOW, before the webview has heard of the press.
/// A press while a take is already open (the toggle-mode stop press, a key repeat) changes
/// nothing — the webview decides what that press means.
pub fn start_for_hotkey<R: Runtime>(app: &AppHandle<R>) {
    let Ok(mut slot) = ACTIVE.lock() else { return };
    if occupied(&mut slot) {
        return;
    }
    open(app, &mut slot, false);
}

/// The hotkey came up. If nobody has claimed the take by the end of the grace, it was a tap
/// that only opened the panel: drop it so the microphone is released.
pub fn hotkey_released() {
    let id = match ACTIVE.lock() {
        Ok(slot) => match slot.as_ref() {
            Some(a) if !a.claimed => a.id,
            _ => return,
        },
        Err(_) => return,
    };
    std::thread::spawn(move || {
        std::thread::sleep(UNCLAIMED_GRACE);
        if let Ok(mut slot) = ACTIVE.lock() {
            if matches!(slot.as_ref(), Some(a) if a.id == id && !a.claimed) {
                // Dropping it closes its stop channel: its thread lets the device go.
                *slot = None;
            }
        }
    });
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MicBegin {
    id: u64,
    /// How long this take has already been listening (a hotkey take started at the press).
    since_ms: u32,
}

/// Claim the open take, or open one. The composer calls this where it used to call
/// `getUserMedia`. On the main thread, so begins and cancels keep the order the page sent them
/// in; neither ever waits on a device.
#[tauri::command]
pub fn mic_take_begin<R: Runtime>(app: AppHandle<R>) -> Result<MicBegin, String> {
    let mut slot = ACTIVE.lock().map_err(|_| "mic state poisoned".to_string())?;
    if occupied(&mut slot) {
        if let Some(a) = slot.as_mut() {
            a.claimed = true;
            return Ok(MicBegin { id: a.id, since_ms: ms_since(a.tape.started) });
        }
    }
    let id = open(&app, &mut slot, true);
    Ok(MicBegin { id, since_ms: 0 })
}

/// Stop the take and hand its samples over, as ONE binary body (no base64, no JSON array):
///   u32 sample rate | u32 opened ms | u32 first-sample ms | u32 wall ms | f32 samples…
/// all little-endian; `opened`/`first-sample` are u32::MAX when they never happened.
///
/// `(async)`: a plain command runs on the MAIN thread, and this one waits for the device to
/// close. Until 2026-12-23 that wait had no limit there, so one headset that never finished
/// closing froze the hotkey and every later take until the app was quit.
#[tauri::command(async)]
pub fn mic_take_end(id: u64) -> Result<tauri::ipc::Response, String> {
    let Some(a) = remove(id) else { return Err("no such take".into()) };
    let wall = ms_since(a.tape.started);
    stop_and_wait(&a, END_WAIT);
    let samples = a.tape.take_samples();
    if samples.is_empty() {
        if let Some(e) = a.tape.error.lock().ok().and_then(|e| e.clone()) {
            return Err(e);
        }
    }
    let mut out = Vec::with_capacity(16 + samples.len() * 4);
    for v in [
        a.tape.rate.load(Ordering::Relaxed),
        a.tape.opened_ms.load(Ordering::Relaxed),
        a.tape.first_sample_ms.load(Ordering::Relaxed),
        wall,
    ] {
        out.extend_from_slice(&v.to_le_bytes());
    }
    for s in samples {
        out.extend_from_slice(&s.to_le_bytes());
    }
    Ok(tauri::ipc::Response::new(out))
}

/// Drop a take without handing anything over: the given id, or (no id) the hotkey's take
/// nobody has claimed. Dropping it closes its stop channel, which ends its thread; not waited for.
#[tauri::command]
pub fn mic_take_cancel(id: Option<u64>) {
    if let Some(id) = id {
        drop(remove(id));
    } else if let Ok(mut slot) = ACTIVE.lock() {
        // Never one a composer is recording.
        if matches!(slot.as_ref(), Some(a) if !a.claimed) {
            *slot = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_lost_or_invalidated_input_reopens_and_an_xrun_does_not() {
        assert!(needs_reopen(cpal::ErrorKind::DeviceNotAvailable));
        assert!(needs_reopen(cpal::ErrorKind::StreamInvalidated));
        assert!(!needs_reopen(cpal::ErrorKind::Xrun));
    }

    #[test]
    fn the_same_rate_passes_through_untouched() {
        let mut r = Resampler::new(48_000, 48_000);
        let mut out = Vec::new();
        r.process(&[0.1, 0.2, 0.3], &mut out);
        assert_eq!(out, vec![0.1, 0.2, 0.3]);
    }

    #[test]
    fn a_segment_at_another_rate_lands_at_the_take_rate_across_buffers() {
        // A headset re-opened at 16 kHz into a take that started at 48 kHz: 1 s in, ~3 s out of
        // samples, fed in callback-sized buffers so the carried phase is exercised.
        let mut r = Resampler::new(16_000, 48_000);
        let mut out = Vec::new();
        let input: Vec<f32> = (0..16_000).map(|i| i as f32 / 16_000.0).collect();
        for chunk in input.chunks(256) {
            r.process(chunk, &mut out);
        }
        assert!((out.len() as i64 - 48_000).abs() <= 3, "got {}", out.len());
        // A ramp stays a ramp: monotone, no glitch at a buffer seam.
        assert!(out.windows(2).all(|w| w[1] >= w[0] - 1e-6));
        let mut down = Resampler::new(48_000, 16_000);
        let mut d = Vec::new();
        for chunk in vec![0.5f32; 48_000].chunks(512) {
            down.process(chunk, &mut d);
        }
        assert!((d.len() as i64 - 16_000).abs() <= 3, "got {}", d.len());
        assert!(d.iter().all(|&v| (v - 0.5).abs() < 1e-6));
    }

    // ── The take loop against fake devices: no real microphone is opened ────────────────────

    const FAST: Timing = Timing {
        tick: Duration::from_millis(2),
        max_take: Duration::from_secs(20),
        backoff: Duration::from_millis(5),
        stall: Duration::from_millis(80),
        silence: Duration::from_millis(80),
        open: Duration::from_millis(80),
        close: Duration::from_millis(40),
    };

    /// What the nth opened input does (the last entry repeats).
    #[derive(Clone, Copy, PartialEq)]
    enum Dev {
        /// Delivers this value at this rate until closed.
        Plays(f32, u32),
        /// Opens, reports nothing, delivers nothing (after a wake or a profile switch).
        Mute,
        /// Speaks, pauses in digital zeros for far longer than `silence`, speaks again (0.75).
        Pauses(f32),
        /// Delivers a little, then reports its device gone; closing it never returns.
        DiesAndHangsClosing(f32),
        /// The open call itself never returns.
        HangsOpening,
        Refuses,
    }

    /// "Never", for a test: far past every limit above, short enough for the process to end.
    const NEVER: Duration = Duration::from_secs(15);

    struct FakeStream {
        off: Arc<std::sync::atomic::AtomicBool>,
        hang: bool,
    }
    impl Drop for FakeStream {
        fn drop(&mut self) {
            if self.hang {
                std::thread::sleep(NEVER);
            }
            self.off.store(true, Ordering::Relaxed);
        }
    }

    fn fake_take(script: &'static [Dev]) -> (Active, Arc<AtomicU32>) {
        let opens = Arc::new(AtomicU32::new(0));
        let n = opens.clone();
        let opener = move |feed: Feed| -> Result<(FakeStream, String), String> {
            let dev = script[(n.fetch_add(1, Ordering::Relaxed) as usize).min(script.len() - 1)];
            let off = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let play = |v: f32, buffers: usize, dies: bool| {
                let (off, feed) = (off.clone(), feed.clone());
                std::thread::spawn(move || {
                    for _ in 0..buffers {
                        if off.load(Ordering::Relaxed) { return; }
                        feed.push(&[v; 48], 1);
                        std::thread::sleep(Duration::from_millis(1));
                    }
                    if dies { feed.lost(); }
                });
            };
            match dev {
                Dev::Plays(v, rate) => { feed.set_rate(rate); play(v, usize::MAX, false); }
                Dev::DiesAndHangsClosing(v) => { feed.set_rate(48_000); play(v, 5, true); }
                Dev::Mute => feed.set_rate(16_000),
                Dev::Pauses(v) => {
                    feed.set_rate(48_000);
                    let feed = feed.clone();
                    std::thread::spawn(move || {
                        feed.push(&[v; 48], 1);
                        let t = Instant::now();
                        while t.elapsed() < FAST.silence * 4 {
                            feed.push(&[0.0; 48], 1);
                            std::thread::sleep(Duration::from_millis(1));
                        }
                        feed.push(&[0.75; 48], 1);
                    });
                }
                Dev::HangsOpening => std::thread::sleep(NEVER),
                Dev::Refuses => return Err("no input device".into()),
            }
            Ok((FakeStream { off, hang: matches!(dev, Dev::DiesAndHangsClosing(_)) }, "fake".into()))
        };
        let (tx, rx) = mpsc::channel();
        let tape = Tape::new();
        let thread = {
            let tape = tape.clone();
            std::thread::spawn(move || run_take(&tape, rx, FAST, Arc::new(opener), |_| {}))
        };
        (Active { id: 1, claimed: true, stop: tx, thread: Some(thread), tape }, opens)
    }

    /// Hold the take until `v` is on its tape (or the test's patience ends), then end it.
    fn hold_until(a: &Active, v: f32) -> Vec<f32> {
        let by = Instant::now() + Duration::from_secs(5);
        while Instant::now() < by && !a.tape.buf.lock().unwrap().samples.contains(&v) {
            std::thread::sleep(Duration::from_millis(2));
        }
        stop_and_wait(a, Duration::from_millis(200));
        a.tape.take_samples()
    }

    #[test]
    fn an_input_that_opens_mute_with_no_error_is_reopened() {
        let (a, opens) = fake_take(&[Dev::Mute, Dev::Plays(0.5, 48_000)]);
        assert!(hold_until(&a, 0.5).contains(&0.5));
        assert_eq!(opens.load(Ordering::Relaxed), 2);
        // Nothing was on tape yet, so the take runs at the working input's own rate.
        assert_eq!(a.tape.rate.load(Ordering::Relaxed), 48_000);
    }

    #[test]
    fn an_input_of_only_zeros_is_reopened_once_and_only_once() {
        let (a, _) = fake_take(&[Dev::Plays(0.0, 48_000), Dev::Plays(0.5, 48_000)]);
        assert!(hold_until(&a, 0.5).contains(&0.5));

        let (b, opens) = fake_take(&[Dev::Plays(0.0, 48_000)]);
        std::thread::sleep(FAST.silence * 6);
        stop_and_wait(&b, END_WAIT);
        assert_eq!(opens.load(Ordering::Relaxed), 2);
    }

    #[test]
    fn a_working_input_is_kept_through_a_pause_of_digital_zeros() {
        let (a, opens) = fake_take(&[Dev::Pauses(0.5), Dev::Plays(0.1, 48_000)]);
        let got = hold_until(&a, 0.75);
        assert!(got.contains(&0.5) && got.contains(&0.75));
        assert_eq!(opens.load(Ordering::Relaxed), 1);
    }

    #[test]
    fn a_dead_device_that_never_closes_blocks_neither_this_take_nor_its_end() {
        let (a, _) = fake_take(&[Dev::DiesAndHangsClosing(0.25), Dev::Plays(0.5, 48_000)]);
        let got = hold_until(&a, 0.5);
        // What was said before the device went away is still there.
        assert!(got.contains(&0.25) && got.contains(&0.5));

        // The same device closing at the END of a take: the samples come over anyway.
        let (tx, _rx) = mpsc::channel();
        let stuck = Active {
            id: 2, claimed: true, stop: tx, tape: Tape::new(),
            thread: Some(std::thread::spawn(|| std::thread::sleep(NEVER))),
        };
        Feed { tape: stuck.tape.clone(), turn: 0 }.push(&[0.5; 8], 1);
        let t = Instant::now();
        assert!(!stop_and_wait(&stuck, Duration::from_millis(50)));
        assert!(t.elapsed() < Duration::from_secs(5));
        assert_eq!(stuck.tape.take_samples().len(), 8);
    }

    #[test]
    fn an_open_that_never_returns_is_given_up_and_a_refused_one_is_tried_again() {
        let (a, _) = fake_take(&[Dev::HangsOpening, Dev::Plays(0.5, 48_000)]);
        assert!(hold_until(&a, 0.5).contains(&0.5));
        let (b, _) = fake_take(&[Dev::Refuses, Dev::Refuses, Dev::Plays(0.5, 48_000)]);
        assert!(hold_until(&b, 0.5).contains(&0.5));
    }

    #[test]
    fn an_input_given_up_writes_nothing_more() {
        let tape = Tape::new();
        let old = Feed { tape: tape.clone(), turn: tape.next_turn() };
        old.push(&[0.1; 4], 1);
        let new = Feed { tape: tape.clone(), turn: tape.next_turn() };
        old.push(&[0.9; 4], 1);
        old.lost();
        new.push(&[0.2; 4], 1);
        assert_ne!(tape.lost.load(Ordering::Relaxed), new.turn);
        assert_eq!(tape.take_samples(), [[0.1; 4], [0.2; 4]].concat());
        new.push(&[0.3; 4], 1);
        assert!(tape.take_samples().is_empty());
    }

    #[test]
    fn a_take_at_the_length_cap_does_not_swallow_the_next_press_and_keeps_its_samples() {
        let finished = |id, claimed| Active {
            id, claimed, stop: mpsc::channel().0, thread: None, tape: Tape::new(),
        };
        let mut slot = Some(finished(u64::MAX - 1, true));
        Feed { tape: slot.as_ref().unwrap().tape.clone(), turn: 0 }.push(&[0.5; 8], 1);
        assert!(!occupied(&mut slot) && slot.is_none());
        assert_eq!(remove(u64::MAX - 1).expect("shelved").tape.take_samples().len(), 8);
        let mut nobody = Some(finished(u64::MAX - 2, false));
        assert!(!occupied(&mut nobody));
        assert!(remove(u64::MAX - 2).is_none());
    }
}
