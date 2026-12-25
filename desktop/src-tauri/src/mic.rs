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
//
// A page reads its take while it is spoken (`mic_take_read`) and hands every second to the store;
// what the store confirmed is forgotten here. However the page loses the take, `let_go` writes
// what is left to a rest file, so a recording is never lost.

use std::io::Write;
use std::path::{Path, PathBuf};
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
    /// No take a page never reads runs longer than this, owned or not.
    max_take: Duration,
    /// The same for a take its page reads while it is spoken: the store's own three hours. The
    /// page pauses it a minute earlier; this is the backstop.
    max_read: Duration,
    /// A take its page was reading, and has not read for this long, has lost its page.
    unread: Duration,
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
    max_read: Duration::from_secs(3 * 60 * 60),
    unread: Duration::from_secs(60),
    backoff: Duration::from_millis(250),
    stall: Duration::from_secs(2),
    silence: Duration::from_secs(2),
    open: Duration::from_secs(5),
    close: Duration::from_millis(500),
};

/// Who asked for a take: the window it was called from, the composer and the page load in it.
/// The page never decides whose take it is; these do.
#[derive(Clone, Default, PartialEq)]
struct Holder {
    window: Option<String>,
    owner: Option<String>,
    page: Option<String>,
}

/// Where the first sample a tape still holds belongs in the store: its take, and the byte offset.
#[derive(Clone, PartialEq, Debug)]
struct Place {
    take: String,
    at: u64,
}

struct Active {
    id: u64,
    claimed: bool,
    by: Holder,
    /// Told to stop. It is never handed out as an open take again, whatever its thread still does.
    told: bool,
    place: Option<Place>,
    stop: Sender<()>,
    thread: Option<JoinHandle<()>>,
    tape: Arc<Tape>,
}

impl Active {
    /// Its thread is over (the length cap): it records nothing more, whoever holds it.
    fn finished(&self) -> bool {
        self.thread.as_ref().map_or(true, |t| t.is_finished())
    }

    fn recording(&self) -> bool {
        !self.told && !self.finished()
    }

    /// End the recording here and now: the device closes on the take's own thread, and nothing
    /// more is written. Never waits, so it is safe on the main thread.
    fn shut(&mut self) {
        self.told = true;
        let _ = self.stop.send(());
        self.tape.next_turn();
        self.tape.mark_ended();
    }
}

/// Every take there is: the one that may be recording, and those set aside with their samples
/// (paused, ended by another press or by the length cap), until their page or `let_go` is done
/// with them. A new take never costs an old one.
struct Takes {
    open: Option<Active>,
    shelf: Vec<Active>,
}

static TAKES: Mutex<Takes> = Mutex::new(Takes { open: None, shelf: Vec::new() });
static SEQ: AtomicU64 = AtomicU64::new(0);

impl Takes {
    fn find(&mut self, id: u64) -> Option<&mut Active> {
        self.open.iter_mut().chain(self.shelf.iter_mut()).find(|a| a.id == id)
    }

    /// Take `id` out, wherever it is.
    fn remove(&mut self, id: u64) -> Option<Active> {
        if matches!(&self.open, Some(a) if a.id == id) {
            return self.open.take();
        }
        let i = self.shelf.iter().position(|a| a.id == id)?;
        Some(self.shelf.remove(i))
    }

    /// Set the open take aside, its device released and its samples kept. One nobody claimed is
    /// dropped: there is no page to read it.
    fn set_aside(&mut self) {
        if let Some(mut a) = self.open.take() {
            if a.claimed {
                a.shut();
                self.shelf.push(a);
            }
        }
    }

    /// A composer wants to record. The open take is its own when nobody claimed it (the hotkey
    /// opened it) or it already is; another composer's is set aside, never handed over.
    /// A page from before this has no `owner`: it gets the open take, as it always did.
    fn begin(&mut self, by: Holder, place: Option<Place>, open: impl FnOnce() -> Active) -> (u64, u32) {
        let mine = matches!(&self.open, Some(a) if a.recording()
            && (!a.claimed || by.owner.is_none() || a.by.owner == by.owner));
        if !mine {
            self.set_aside();
            self.open = Some(open());
        }
        let Some(a) = self.open.as_mut() else { return (0, 0) };
        a.claimed = true;
        a.by = by;
        if place.is_some() {
            a.place = place;
        }
        (a.id, if mine { ms_since(a.tape.started) } else { 0 })
    }

    /// The hotkey went down. The notch's own open take stays (a toggle's stop press, a key
    /// repeat: the page decides what it means); one another window is recording is set aside, so
    /// the first words after the press are on the hotkey's own tape.
    fn press(&mut self, notch: &str, open: impl FnOnce() -> Active) {
        let stays = matches!(&self.open, Some(a) if a.recording()
            && (!a.claimed || a.by.window.as_deref() == Some(notch)));
        if !stays {
            self.set_aside();
            self.open = Some(open());
        }
    }

    /// Take out every claimed take `lost` says yes to.
    fn drain(&mut self, lost: impl Fn(&Active) -> bool) -> Vec<Active> {
        let mut out = Vec::new();
        if matches!(&self.open, Some(a) if a.claimed && lost(a)) {
            out.extend(self.open.take());
        }
        let (gone, kept) = std::mem::take(&mut self.shelf).into_iter().partition(|a| lost(a));
        self.shelf = kept;
        out.extend::<Vec<Active>>(gone);
        out
    }
}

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
    /// How many samples before these the store has confirmed, and the tape forgot.
    gone: u64,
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
    /// ms from `started` to the page's latest read (never, for a page that does not read).
    read_ms: AtomicU32,
    /// ms from `started` to the end of the recording.
    ended_ms: AtomicU32,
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
            buf: Mutex::new(Buf { samples: Vec::with_capacity(48_000 * 30), gone: 0, conv: None, turn: 0 }),
            rate: AtomicU32::new(0),
            level: AtomicU32::new(0),
            opened_ms: AtomicU32::new(NOT_YET),
            first_sample_ms: AtomicU32::new(NOT_YET),
            last_sample_ms: AtomicU32::new(0),
            read_ms: AtomicU32::new(NOT_YET),
            ended_ms: AtomicU32::new(NOT_YET),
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

    fn mark_ended(&self) {
        let now = ms_since(self.started);
        let _ = self.ended_ms.compare_exchange(NOT_YET, now, Ordering::Relaxed, Ordering::Relaxed);
    }

    /// How long the take lasted on the wall clock (so far, while it records).
    fn wall_ms(&self) -> u32 {
        match self.ended_ms.load(Ordering::Relaxed) {
            NOT_YET => ms_since(self.started),
            ended => ended,
        }
    }

    /// The store holds everything before `ack`: forget it, and nothing else.
    fn forget(&self, ack: u64) {
        if let Ok(mut b) = self.buf.lock() {
            let n = (ack.saturating_sub(b.gone) as usize).min(b.samples.len());
            b.samples.drain(..n);
            b.gone += n as u64;
        }
    }

    fn gone(&self) -> u64 {
        self.buf.lock().map(|b| b.gone).unwrap_or(0)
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
        if b.samples.is_empty() && b.gone == 0 {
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
///
/// True when it ended because its page stopped reading it (`Timing::unread`).
fn run_take<S: Send + 'static>(
    tape: &Arc<Tape>,
    stop: mpsc::Receiver<()>,
    t: Timing,
    open: Arc<dyn Fn(Feed) -> Result<(S, String), String> + Send + Sync>,
    publish: impl Fn(f32),
) -> bool {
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
    let mut unread = false;

    loop {
        match stop.recv_timeout(t.tick) {
            Ok(()) | Err(RecvTimeoutError::Disconnected) => break,
            Err(RecvTimeoutError::Timeout) => {}
        }
        let read = tape.read_ms.load(Ordering::Relaxed);
        if tape.started.elapsed() > if read == NOT_YET { t.max_take } else { t.max_read } {
            break;
        }
        if read != NOT_YET && ms_since(tape.started).saturating_sub(read) as u128 > t.unread.as_millis() {
            crate::applog::log("[mic] the page stopped reading its take: kept and closed");
            unread = true;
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
    tape.mark_ended();
    unread
}

/// Open a take on the default input. Never waits on a device.
fn open<R: Runtime>(app: &AppHandle<R>) -> Active {
    let id = SEQ.fetch_add(1, Ordering::Relaxed) + 1;
    let (tx, rx) = mpsc::channel();
    let tape = Tape::new();
    let thread = {
        let (app, tape) = (app.clone(), tape.clone());
        std::thread::Builder::new().name("dc-mic".into()).spawn(move || {
            let unread = run_take(&tape, rx, TIMING, Arc::new(open_input), |level| {
                let _ = app.emit(LEVEL_EVENT, level);
            });
            if unread {
                page_went_quiet(&TAKES, rest_dir(), id);
            }
        })
    };
    if let Err(e) = &thread {
        tape.set_error(Some(format!("no thread for the take: {e}")));
    }
    Active { id, claimed: false, by: Holder::default(), told: false, place: None, stop: tx, thread: thread.ok(), tape }
}

/// Take `id` out, wherever it is.
fn remove(id: u64) -> Option<Active> {
    TAKES.lock().ok()?.remove(id)
}

// ── Letting go of a take ────────────────────────────────────────────────────────────────────────
//
// A page can lose its take in many ways: the app quits, its window closes, it reloads, the chat is
// closed, it hangs. All of them end HERE: the recording stops, and what the store has not
// confirmed is written to one REST FILE, `~/.dreamcontext/voice-notes/rest/<take>.<at>.f32`.
// That file is the release: the store (`src/lib/voice/longTake.ts` `takeInRest`) offers a take
// only once its rest is taken in, so a take is never offered with its end missing. It is written
// even with nothing left to write. No server has to be alive for any of this.

/// Header of a rest file: u32 rate | u32 0 | u64 at, then the samples as f32, little-endian.
const REST_HEADER: usize = 16;

/// The shape of the store's take refs, checked before one is ever part of a path.
fn valid_take(take: &str) -> bool {
    take.strip_prefix("vt_")
        .is_some_and(|h| h.len() == 32 && h.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
}

fn place_of(take: Option<String>, at: Option<u64>) -> Option<Place> {
    let take = take.filter(|t| valid_take(t))?;
    Some(Place { take, at: at? })
}

fn rest_dir() -> Option<PathBuf> {
    crate::node_runtime::home_dir().map(|h| h.join(".dreamcontext").join("voice-notes").join("rest"))
}

/// The folder, private and real: a link planted in its place is refused, never written through.
fn private_dir(dir: &Path) -> std::io::Result<()> {
    if std::fs::symlink_metadata(dir).is_err() {
        std::fs::create_dir_all(dir)?;
    }
    if !std::fs::symlink_metadata(dir)?.is_dir() {
        return Err(std::io::Error::other("not a folder"));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

fn write_rest(dir: &Path, place: &Place, rate: u32, samples: &[f32]) -> std::io::Result<()> {
    if let Some(notes) = dir.parent() {
        private_dir(notes)?;
    }
    private_dir(dir)?;
    let mut body = Vec::with_capacity(REST_HEADER + samples.len() * 4);
    body.extend_from_slice(&rate.to_le_bytes());
    body.extend_from_slice(&0u32.to_le_bytes());
    body.extend_from_slice(&place.at.to_le_bytes());
    for s in samples {
        body.extend_from_slice(&s.to_le_bytes());
    }
    let name = format!("{}.{}.f32", place.take, place.at);
    // A name of its own, so a half-written file is never read and two writers never meet.
    let tmp = dir.join(format!(".{name}.{}.{}", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed)));
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let written = opts.open(&tmp).and_then(|mut f| {
        f.write_all(&body)?;
        f.sync_all()
    });
    let done = written.and_then(|()| std::fs::rename(&tmp, dir.join(name)));
    if done.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    done
}

/// Let one take go. Never waits on a device. A take that could not be written comes back, its
/// microphone off, so it can be tried again; one the store never named has nowhere to go.
fn let_go(dir: Option<&Path>, mut a: Active) -> Result<(), (Active, String)> {
    a.shut();
    let Some(place) = a.place.clone() else { return Err((a, "the store has no such take yet".into())) };
    let Some(dir) = dir else { return Err((a, "no home folder".into())) };
    let wrote = match a.tape.buf.lock() {
        Ok(b) => write_rest(dir, &place, a.tape.rate.load(Ordering::Relaxed), &b.samples).map_err(|e| e.to_string()),
        Err(_) => Err("mic state poisoned".into()),
    };
    match wrote {
        Ok(()) => Ok(()),
        Err(e) => {
            crate::applog::log(&format!("[mic] the end of a take could not be written: {e}"));
            Err((a, e))
        }
    }
}

/// Let go of every claimed take `lost` says yes to. Nobody is left to ask for the ones with no
/// place in the store yet, so those are dropped; one that could not be written stays for the next
/// way out (the quit).
fn let_go_all(takes: &Mutex<Takes>, dir: Option<PathBuf>, lost: impl Fn(&Active) -> bool) {
    let gone = takes.lock().map(|mut t| t.drain(lost)).unwrap_or_default();
    for a in gone {
        if let Err((back, _)) = let_go(dir.as_deref(), a) {
            if back.place.is_some() {
                if let Ok(mut t) = takes.lock() {
                    t.shelf.push(back);
                }
            }
        }
    }
}

/// The page that was reading take `id` went quiet (it hung). Its microphone is off by now.
fn page_went_quiet(takes: &Mutex<Takes>, dir: Option<PathBuf>, id: u64) {
    if let Ok(mut t) = takes.lock() {
        if let Some(a) = t.find(id) {
            a.shut();
        }
    }
    let_go_all(takes, dir, |a| a.id == id && a.place.is_some());
}

/// The app is quitting: every take. On the main thread, after the server is gone.
pub fn let_go_on_exit() {
    let_go_all(&TAKES, rest_dir(), |_| true);
}

/// A window is gone, and every page in it.
pub fn let_go_of_window(label: &str) {
    let_go_all(&TAKES, rest_dir(), |a| a.by.window.as_deref() == Some(label));
}

/// A page loaded in this window: the takes of the page before it are let go. Answered once their
/// rest files are on disk, so what the page asks the store next is whole.
#[tauri::command(async)]
pub fn mic_page_loaded<R: Runtime>(window: tauri::WebviewWindow<R>, page: String) {
    let label = window.label().to_string();
    let_go_all(&TAKES, rest_dir(), |a| {
        a.by.window.as_deref() == Some(label.as_str()) && a.by.page.as_deref() != Some(page.as_str())
    });
}

/// The composer that recorded take `id` is going away in a living page. Answered once the rest is
/// on disk. With no place in the store the take stays here, its microphone off, for another try.
#[tauri::command(async)]
pub fn mic_take_keep(id: u64, ack: Option<u64>, take_ref: Option<String>, at: Option<u64>) -> Result<(), String> {
    let a = {
        let mut t = TAKES.lock().map_err(|_| "mic state poisoned".to_string())?;
        let mut a = t.remove(id).ok_or("no such take")?;
        note_place(&mut a, ack.unwrap_or(0), place_of(take_ref, at));
        a
    };
    let_go(rest_dir().as_deref(), a).map_err(|(back, e)| {
        if let Ok(mut t) = TAKES.lock() {
            t.shelf.push(back);
        }
        e
    })
}

/// Everything before sample `ack` is in the store, and sample `ack` belongs at `place`. The two
/// move together: an older pair, arriving late, changes nothing.
fn note_place(a: &mut Active, ack: u64, place: Option<Place>) {
    let Some(place) = place else { return };
    if ack < a.tape.gone() {
        return;
    }
    a.tape.forget(ack);
    if a.tape.gone() == ack {
        a.place = Some(place);
    }
}

/// Tell the take to stop and wait for its device to close, but only so long: the samples are
/// already here, and a device that never closes must not keep them (or the app) waiting.
fn stop_and_wait(a: &Active, limit: Duration) -> bool {
    let _ = a.stop.send(());
    a.tape.mark_ended();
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
pub fn start_for_hotkey<R: Runtime>(app: &AppHandle<R>) {
    let Ok(mut t) = TAKES.lock() else { return };
    t.press(crate::assistant::NOTCH_LABEL, || open(app));
}

/// The hotkey came up. If nobody has claimed the take by the end of the grace, it was a tap
/// that only opened the panel: drop it so the microphone is released.
pub fn hotkey_released() {
    let id = match TAKES.lock() {
        Ok(t) => match t.open.as_ref() {
            Some(a) if !a.claimed => a.id,
            _ => return,
        },
        Err(_) => return,
    };
    std::thread::spawn(move || {
        std::thread::sleep(UNCLAIMED_GRACE);
        if let Ok(mut t) = TAKES.lock() {
            if matches!(t.open.as_ref(), Some(a) if a.id == id && !a.claimed) {
                // Dropping it closes its stop channel: its thread lets the device go.
                t.open = None;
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

/// Claim the open take, or open one ([`Takes::begin`]). The composer calls this where it used to
/// call `getUserMedia`. On the main thread, so begins and cancels keep the order the page sent
/// them in; neither ever waits on a device. `take_ref` + `at`: a paused take going on, which
/// already has its place in the store.
#[tauri::command]
pub fn mic_take_begin<R: Runtime>(
    app: AppHandle<R>,
    window: tauri::WebviewWindow<R>,
    owner: Option<String>,
    page: Option<String>,
    take_ref: Option<String>,
    at: Option<u64>,
) -> Result<MicBegin, String> {
    let mut t = TAKES.lock().map_err(|_| "mic state poisoned".to_string())?;
    let by = Holder { window: Some(window.label().to_string()), owner, page };
    let (id, since_ms) = t.begin(by, place_of(take_ref, at), || open(&app));
    Ok(MicBegin { id, since_ms })
}

/// At most this many seconds of samples in one `mic_take_read` answer.
const READ_SECONDS: usize = 10;

/// Read a take while it is recorded (and after). `from`: the first sample wanted. `ack`: the store
/// holds everything before this one, which is forgotten here; `take_ref` + `at` say where sample
/// `ack` belongs in the store, which is all `let_go` needs. `stop` ends the recording first and
/// keeps the samples readable. One binary body:
///   u32 rate | u32 opened ms | u32 first-sample ms | u32 wall ms | u32 ended | u32 0 | u64 from | f32…
#[tauri::command(async)]
pub fn mic_take_read(
    id: u64, from: u64, ack: u64, stop: Option<bool>, take_ref: Option<String>, at: Option<u64>,
) -> Result<tauri::ipc::Response, String> {
    read_take(&TAKES, id, from, ack, stop.unwrap_or(false), place_of(take_ref, at)).map(tauri::ipc::Response::new)
}

fn read_take(
    takes: &Mutex<Takes>, id: u64, from: u64, ack: u64, stop: bool, place: Option<Place>,
) -> Result<Vec<u8>, String> {
    let locked = || takes.lock().map_err(|_| "mic state poisoned".to_string());
    if stop {
        let waiting = {
            let mut t = locked()?;
            let a = t.find(id).ok_or("no such take")?;
            let was = a.recording();
            a.told = true;
            let _ = a.stop.send(());
            a.tape.mark_ended();
            was
        };
        // The last buffer lands while the device closes. The lock is free meanwhile, and the wait
        // has the limit every end of a take has.
        let by = Instant::now() + END_WAIT;
        while waiting && Instant::now() < by {
            if locked()?.find(id).map_or(true, |a| a.finished()) {
                break;
            }
            std::thread::sleep(Duration::from_millis(2));
        }
    }
    let mut t = locked()?;
    let a = t.find(id).ok_or("no such take")?;
    let tape = a.tape.clone();
    tape.read_ms.store(ms_since(tape.started), Ordering::Relaxed);
    if stop {
        tape.next_turn();
    }
    note_place(a, ack, place);
    let ended = !a.recording();
    drop(t);
    let b = tape.buf.lock().map_err(|_| "mic state poisoned".to_string())?;
    if stop && b.samples.is_empty() && b.gone == 0 {
        if let Some(e) = tape.error.lock().ok().and_then(|e| e.clone()) {
            return Err(e);
        }
    }
    let rate = tape.rate.load(Ordering::Relaxed);
    let first = from.max(b.gone);
    let at = ((first - b.gone) as usize).min(b.samples.len());
    let to = (at + rate as usize * READ_SECONDS).min(b.samples.len());
    let mut out = Vec::with_capacity(32 + (to - at) * 4);
    for v in [
        rate,
        tape.opened_ms.load(Ordering::Relaxed),
        tape.first_sample_ms.load(Ordering::Relaxed),
        tape.wall_ms(),
        u32::from(ended),
        0,
    ] {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out.extend_from_slice(&(b.gone + at as u64).to_le_bytes());
    for s in &b.samples[at..to] {
        out.extend_from_slice(&s.to_le_bytes());
    }
    Ok(out)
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
    let wall = a.tape.wall_ms();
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
    } else if let Ok(mut t) = TAKES.lock() {
        // Never one a composer is recording.
        if matches!(t.open.as_ref(), Some(a) if !a.claimed) {
            t.open = None;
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
        max_read: Duration::from_secs(20),
        unread: Duration::from_millis(150),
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

    fn held(id: u64, stop: Sender<()>, thread: Option<JoinHandle<()>>, tape: Arc<Tape>) -> Active {
        Active { id, claimed: true, by: Holder::default(), told: false, place: None, stop, thread, tape }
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
            std::thread::spawn(move || { run_take(&tape, rx, FAST, Arc::new(opener), |_| {}); })
        };
        (held(1, tx, Some(thread), tape), opens)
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
        let stuck = held(2, tx, Some(std::thread::spawn(|| std::thread::sleep(NEVER))), Tape::new());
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

    // ── Whose take, and how it is let go ────────────────────────────────────────────────────

    const REF: &str = "vt_0123456789abcdef0123456789abcdef";

    fn by(window: &str, owner: &str, page: &str) -> Holder {
        Holder { window: Some(window.into()), owner: Some(owner.into()), page: Some(page.into()) }
    }

    /// A take on a fake input that plays `v`, under a number of its own.
    fn playing(id: u64, v: f32) -> Active {
        let script: &'static [Dev] = Box::leak(Box::new([Dev::Plays(v, 1_000)]));
        let mut a = fake_take(script).0;
        a.id = id;
        a.claimed = false;
        a
    }

    fn empty() -> Mutex<Takes> {
        Mutex::new(Takes { open: None, shelf: Vec::new() })
    }

    fn wait_for(what: impl Fn() -> bool) {
        let until = Instant::now() + Duration::from_secs(5);
        while !what() {
            assert!(Instant::now() < until, "never happened");
            std::thread::sleep(Duration::from_millis(2));
        }
    }

    fn on_tape(takes: &Mutex<Takes>, id: u64) -> usize {
        takes.lock().unwrap().find(id).map_or(0, |a| a.tape.buf.lock().unwrap().samples.len())
    }

    fn scratch(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("dc-mic-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d.join("voice-notes").join("rest")
    }

    /// (at, samples) of every rest file in the folder, by ascending `at`.
    fn rests(dir: &Path) -> Vec<(u64, Vec<f32>)> {
        let mut out: Vec<_> = std::fs::read_dir(dir).map(|d| d.flatten().collect()).unwrap_or_else(|_| Vec::new())
            .into_iter()
            .map(|e: std::fs::DirEntry| {
                let name = e.file_name().into_string().unwrap();
                let b = std::fs::read(e.path()).unwrap();
                let at = u64::from_le_bytes(b[8..16].try_into().unwrap());
                assert_eq!(name, format!("{REF}.{at}.f32"));
                (at, b[16..].chunks_exact(4).map(|c| f32::from_le_bytes(c.try_into().unwrap())).collect())
            })
            .collect();
        out.sort_by_key(|(at, _)| *at);
        out
    }

    /// (ended, from, samples) of a read's body.
    fn decode(b: &[u8]) -> (bool, u64, Vec<f32>) {
        (
            b[16..20] != [0; 4],
            u64::from_le_bytes(b[24..32].try_into().unwrap()),
            b[32..].chunks_exact(4).map(|c| f32::from_le_bytes(c.try_into().unwrap())).collect(),
        )
    }

    #[test]
    fn a_take_that_ended_does_not_swallow_the_next_press_and_keeps_its_samples() {
        let t = empty();
        let mut t = t.lock().unwrap();
        // The length cap: its thread is over while it still sits in the open slot.
        let capped = held(90, mpsc::channel().0, None, Tape::new());
        Feed { tape: capped.tape.clone(), turn: 0 }.push(&[0.5; 8], 1);
        t.open = Some(capped);
        t.press("assistant", || playing(91, 0.1));
        assert_eq!(t.open.as_ref().unwrap().id, 91);
        assert_eq!(t.remove(90).expect("set aside").tape.take_samples().len(), 8);
        // Nobody claimed 91: dropped, there is no page to read it.
        t.set_aside();
        assert!(t.remove(91).is_none());
    }

    #[test]
    fn a_press_elsewhere_sets_a_take_aside_and_never_hands_it_over() {
        let takes = empty();
        let (a, _) = takes.lock().unwrap().begin(by("main", "A", "p1"), None, || playing(1, 0.25));
        wait_for(|| on_tape(&takes, a) > 100);
        let (b, since) = takes.lock().unwrap().begin(by("main", "B", "p1"), None, || playing(2, 0.5));
        assert!(a != b && since == 0);
        wait_for(|| on_tape(&takes, b) > 100);
        // A's microphone is off, everything said until then is there, and nothing of it is B's.
        wait_for(|| takes.lock().unwrap().find(a).unwrap().finished());
        let (ended, _, of_a) = decode(&read_take(&takes, a, 0, 0, false, None).unwrap());
        let (going, _, of_b) = decode(&read_take(&takes, b, 0, 0, false, None).unwrap());
        assert!(ended && !going);
        assert!(of_a.len() > 100 && of_a.iter().all(|v| *v == 0.25));
        assert!(of_b.len() > 100 && of_b.iter().all(|v| *v == 0.5));
        // A comes back: a new take, never its own ended one.
        let (again, _) = takes.lock().unwrap().begin(by("main", "A", "p1"), None, || playing(3, 0.25));
        assert_eq!(again, 3);
    }

    #[test]
    fn the_hotkey_opens_its_own_take_beside_another_windows_and_keeps_the_notchs() {
        let takes = empty();
        takes.lock().unwrap().begin(by("main", "A", "p1"), None, || playing(1, 0.25));
        takes.lock().unwrap().press("assistant", || playing(2, 0.5));
        assert_eq!(takes.lock().unwrap().open.as_ref().unwrap().id, 2);
        // The notch's composer claims the hotkey's take, with what was said since the press.
        std::thread::sleep(Duration::from_millis(20));
        let (id, since) = takes.lock().unwrap().begin(by("assistant", "N", "n1"), None, || playing(9, 0.0));
        assert!(id == 2 && since >= 20);
        // Its next press (a toggle's stop) changes nothing.
        takes.lock().unwrap().press("assistant", || playing(3, 0.5));
        assert_eq!(takes.lock().unwrap().open.as_ref().unwrap().id, 2);
        // A page from before this has no owner: it gets the open take, as it always did.
        let old = Holder { window: Some("main".into()), ..Holder::default() };
        assert_eq!(takes.lock().unwrap().begin(old, None, || playing(4, 0.5)).0, 2);
    }

    #[test]
    fn a_read_take_holds_only_what_the_store_has_not_confirmed() {
        let takes = empty();
        takes.lock().unwrap().begin(by("main", "A", "p1"), None, || playing(1, 0.25));
        wait_for(|| on_tape(&takes, 1) > 500);
        let place = |at| place_of(Some(REF.into()), Some(at));
        let (_, from, got) = decode(&read_take(&takes, 1, 0, 0, false, place(0)).unwrap());
        assert!(from == 0 && got.len() > 500);
        // Confirmed up to 500: those go, nothing else does, and the place moves with them.
        let (_, from, rest) = decode(&read_take(&takes, 1, 500, 500, false, place(16_000)).unwrap());
        assert_eq!((from, takes.lock().unwrap().find(1).unwrap().tape.gone()), (500, 500));
        assert!(rest.len() >= got.len() - 500);
        assert_eq!(takes.lock().unwrap().find(1).unwrap().place, place(16_000));
        // An older pair arriving late changes nothing.
        read_take(&takes, 1, 500, 100, false, place(3_200)).unwrap();
        assert_eq!(takes.lock().unwrap().find(1).unwrap().place, place(16_000));
        // Stop: the recording is over and what it holds stays readable.
        let (ended, _, last) = decode(&read_take(&takes, 1, 500, 500, true, None).unwrap());
        assert!(ended && last.len() >= rest.len());
        std::thread::sleep(Duration::from_millis(20));
        assert_eq!(decode(&read_take(&takes, 1, 500, 500, false, None).unwrap()).2.len(), last.len());
        assert!(read_take(&takes, 77, 0, 0, false, None).is_err());
    }

    /// Every way out, on a recording take and on a paused one with nothing left in it.
    #[test]
    fn letting_go_writes_every_sample_once_and_closes_the_microphone() {
        type Way = fn(&Mutex<Takes>, Option<PathBuf>);
        let ways: [(&str, Way); 4] = [
            ("quit", |t, d| let_go_all(t, d, |_| true)),
            ("window", |t, d| let_go_all(t, d, |a| a.by.window.as_deref() == Some("main"))),
            ("reload", |t, d| let_go_all(t, d, |a| a.by.window.as_deref() == Some("main") && a.by.page.as_deref() != Some("p2"))),
            ("quiet", |t, d| page_went_quiet(t, d, 1)),
        ];
        for (tag, way) in ways {
            let dir = scratch(tag);
            let takes = empty();
            takes.lock().unwrap().begin(by("main", "A", "p1"), None, || playing(1, 0.25));
            wait_for(|| on_tape(&takes, 1) > 300);
            read_take(&takes, 1, 200, 200, false, place_of(Some(REF.into()), Some(6_400))).unwrap();
            let tape = takes.lock().unwrap().find(1).unwrap().tape.clone();
            way(&takes, Some(dir.clone()));
            let got = rests(&dir);
            assert_eq!(got.len(), 1, "{tag}");
            assert_eq!(got[0].0, 6_400, "{tag}");
            assert_eq!(got[0].1, *tape.buf.lock().unwrap().samples, "{tag}");
            assert!(got[0].1.len() >= 100 && takes.lock().unwrap().find(1).is_none(), "{tag}");
            // Nothing is written on the tape once it was let go.
            let n = tape.buf.lock().unwrap().samples.len();
            std::thread::sleep(Duration::from_millis(20));
            assert_eq!(tape.buf.lock().unwrap().samples.len(), n, "{tag}");

            // Paused, all of it confirmed: the entry is still there, and its empty rest is the release.
            let (id, _) = takes.lock().unwrap().begin(by("main", "A", "p1"), None, || playing(1, 0.25));
            wait_for(|| on_tape(&takes, id) > 50);
            let (_, _, all) = decode(&read_take(&takes, id, 0, 0, true, None).unwrap());
            let n = all.len() as u64;
            read_take(&takes, id, n, n, false, place_of(Some(REF.into()), Some(64_000))).unwrap();
            assert_eq!(on_tape(&takes, id), 0);
            way(&takes, Some(dir.clone()));
            assert_eq!(rests(&dir).last().unwrap(), &(64_000, vec![]), "{tag}");
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
                assert_eq!(mode(&dir), 0o700);
                assert_eq!(mode(&dir.join(format!("{REF}.6400.f32"))), 0o600);
            }
            let _ = std::fs::remove_dir_all(dir.parent().unwrap().parent().unwrap());
        }
    }

    #[test]
    fn another_page_or_window_going_away_leaves_a_take_alone() {
        let dir = scratch("alone");
        let takes = empty();
        takes.lock().unwrap().begin(by("main", "A", "p1"), place_of(Some(REF.into()), Some(0)), || playing(1, 0.25));
        let_go_all(&takes, Some(dir.clone()), |a| a.by.window.as_deref() == Some("other"));
        let_go_all(&takes, Some(dir.clone()), |a| a.by.page.as_deref() != Some("p1"));
        assert!(takes.lock().unwrap().find(1).unwrap().recording() && !dir.exists());
    }

    #[test]
    fn a_take_nobody_reads_any_more_ends_by_itself_and_one_never_read_does_not() {
        let (a, _) = fake_take(&[Dev::Plays(0.5, 1_000)]);
        a.tape.read_ms.store(0, Ordering::Relaxed);
        wait_for(|| a.finished());
        assert!(a.tape.started.elapsed() < FAST.max_take);
        let (b, _) = fake_take(&[Dev::Plays(0.5, 1_000)]);
        std::thread::sleep(FAST.unread * 2);
        assert!(!b.finished());
    }

    #[test]
    fn a_rest_that_cannot_be_written_is_kept_and_a_bad_ref_or_a_link_is_never_followed() {
        assert!(valid_take(REF));
        for bad in ["", "vt_", "vt_../../../etc/passwd", "vt_0123456789ABCDEF0123456789abcdef", &REF[1..]] {
            assert!(!valid_take(bad), "{bad}");
        }
        let takes = empty();
        takes.lock().unwrap().begin(by("main", "A", "p1"), place_of(Some(REF.into()), Some(0)), || playing(1, 0.25));
        wait_for(|| on_tape(&takes, 1) > 50);
        #[cfg(unix)]
        {
            let dir = scratch("link");
            let elsewhere = dir.parent().unwrap().parent().unwrap().join("elsewhere");
            std::fs::create_dir_all(&elsewhere).unwrap();
            std::fs::create_dir_all(dir.parent().unwrap()).unwrap();
            std::os::unix::fs::symlink(&elsewhere, &dir).unwrap();
            let_go_all(&takes, Some(dir.clone()), |_| true);
            assert_eq!(std::fs::read_dir(&elsewhere).unwrap().count(), 0);
            // Still here, with its samples and its microphone off, for the next way out.
            assert!(on_tape(&takes, 1) > 50);
            assert!(!takes.lock().unwrap().find(1).unwrap().recording());
            let _ = std::fs::remove_dir_all(dir.parent().unwrap().parent().unwrap());
        }
    }

    #[test]
    fn the_take_keeps_its_rate_after_its_first_samples_were_forgotten() {
        let tape = Tape::new();
        let first = Feed { tape: tape.clone(), turn: tape.next_turn() };
        first.set_rate(48_000);
        first.push(&[0.5; 48], 1);
        tape.forget(48);
        let second = Feed { tape: tape.clone(), turn: tape.next_turn() };
        second.set_rate(16_000);
        assert_eq!(tape.rate.load(Ordering::Relaxed), 48_000);
    }
}
