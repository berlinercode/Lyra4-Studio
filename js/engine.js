/* Lyria 4 Studio 2.0 — Echte Web-Audio-Multi-Track-DSP-Engine & Offline-WAV-Export.
 * Classic script. Exposes window.L4.engine.
 *
 * Signalfluss pro Spur:
 *   BufferSource -> 3-Band EQ (100Hz / 1kHz / 8kHz) -> Kompressor -> StereoPanner -> TrackGain -> MasterSum
 *                                                                                       |-> TrackAnalyser (VU)
 *                                                                                       |-> ReverbSend -> Convolver -> MasterSum
 * Master-Bus:
 *   MasterSum -> MasterLimiter -> MasterGain -> Stereo Splitter (Analyser L/R) -> Destination
 */
(function () {
  const L4 = (window.L4 = window.L4 || {});

  function createImpulseResponse(ctx, duration, decay) {
    const rate = ctx.sampleRate;
    const length = Math.floor(rate * duration);
    const impulse = ctx.createBuffer(2, length, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        const env = Math.pow(1 - i / length, decay);
        data[i] = (Math.random() * 2 - 1) * env * 0.65;
      }
    }
    return impulse;
  }

  function defaultTrackFx() {
    return {
      volume: 0.88,
      pan: 0,
      mute: false,
      solo: false,
      reverbSend: 0.14,
      fxBypass: false,
      eq: { low: 0, mid: 0, high: 0 },
      comp: { active: false, threshold: -18, ratio: 4 },
    };
  }

  function readLevel(analyser, buf) {
    if (!analyser) return 0;
    analyser.getFloatTimeDomainData(buf);
    let peak = 0;
    for (let i = 0; i < buf.length; i++) {
      const v = Math.abs(buf[i]);
      if (v > peak) peak = v;
    }
    return Math.min(1, Math.pow(peak, 0.72));
  }

  function gainToDbText(gain) {
    if (gain <= 0.001) return '-∞ dB';
    const db = 20 * Math.log10(gain);
    return (db >= 0 ? '+' : '') + db.toFixed(1) + ' dB';
  }

  class StudioEngine {
    constructor() {
      this.ctx = null;
      this.masterSum = null;
      this.reverbConvolver = null;
      this.reverbReturn = null;
      this.masterLimiter = null;
      this.masterGain = null;
      this.analyserL = null;
      this.analyserR = null;
      this.meterBufL = new Float32Array(256);
      this.meterBufR = new Float32Array(256);

      this.tracks = [];
      this.activeNodes = new Map(); // trackId -> { source, eqLow, eqMid, eqHigh, comp, panner, gain, send, analyser, buf }

      this.playing = false;
      this.currentTime = 0;
      this.startCtxTime = 0;
      this.startOffset = 0;
      this.bpm = 120;
      this.loopEnabled = false;
      this.loopStart = 0;
      this.loopEnd = 0;
      this.metronomeEnabled = false;
      this.lastClickBeat = -1;

      this.masterVolume = 0.92;
      this.masterLimiterOn = true;

      this.raf = 0;
      this.listeners = new Set();
    }

    ensureContext() {
      if (this.ctx) {
        if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
        return this.ctx;
      }
      const ctx = L4.audio.audioContext();
      if (!ctx) return null;
      this.ctx = ctx;

      this.masterSum = ctx.createGain();
      this.masterSum.gain.value = 1;

      this.reverbConvolver = ctx.createConvolver();
      this.reverbConvolver.buffer = createImpulseResponse(ctx, 2.1, 2.8);
      this.reverbReturn = ctx.createGain();
      this.reverbReturn.gain.value = 0.42;
      this.reverbConvolver.connect(this.reverbReturn);
      this.reverbReturn.connect(this.masterSum);

      this.masterLimiter = ctx.createDynamicsCompressor();
      this.applyMasterLimiter();

      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = this.masterVolume;

      const splitter = ctx.createChannelSplitter(2);
      this.analyserL = ctx.createAnalyser();
      this.analyserR = ctx.createAnalyser();
      this.analyserL.fftSize = 256;
      this.analyserR.fftSize = 256;
      this.analyserL.smoothingTimeConstant = 0.72;
      this.analyserR.smoothingTimeConstant = 0.72;

      this.masterSum.connect(this.masterLimiter);
      this.masterLimiter.connect(this.masterGain);
      this.masterGain.connect(ctx.destination);
      this.masterGain.connect(splitter);
      splitter.connect(this.analyserL, 0);
      splitter.connect(this.analyserR, 1);

      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      return ctx;
    }

    onTick(fn) {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    }

    emit() {
      this.listeners.forEach((fn) => {
        try { fn(this); } catch (e) { /* ignore */ }
      });
    }

    setTracks(tracks) {
      this.tracks = tracks || [];
      this.syncLiveParams();
      if (this.playing) {
        this.restartSourcesAt(this.currentTime);
      }
    }

    totalDuration() {
      let max = 0;
      for (const t of this.tracks) {
        if (t.status === 'ready' && t.duration > 0) {
          const end = (t.offsetSec || 0) + t.duration;
          if (end > max) max = end;
        }
      }
      return max;
    }

    isTrackAudible(track) {
      if (!track || track.status !== 'ready' || !track.buffer) return false;
      const anySolo = this.tracks.some((t) => t.status === 'ready' && t.solo);
      if (anySolo) return !!track.solo;
      return !track.mute;
    }

    applyMasterLimiter() {
      if (!this.masterLimiter || !this.ctx) return;
      const now = this.ctx.currentTime;
      if (this.masterLimiterOn) {
        this.masterLimiter.threshold.setTargetAtTime(-1.5, now, 0.015);
        this.masterLimiter.knee.setTargetAtTime(6, now, 0.015);
        this.masterLimiter.ratio.setTargetAtTime(12, now, 0.015);
        this.masterLimiter.attack.setTargetAtTime(0.003, now, 0.01);
        this.masterLimiter.release.setTargetAtTime(0.12, now, 0.015);
      } else {
        this.masterLimiter.threshold.setTargetAtTime(0, now, 0.015);
        this.masterLimiter.ratio.setTargetAtTime(1, now, 0.015);
      }
    }

    setMasterVolume(vol) {
      this.masterVolume = Math.max(0, Math.min(1.25, vol));
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.015);
      }
    }

    setMasterLimiter(on) {
      this.masterLimiterOn = !!on;
      this.applyMasterLimiter();
    }

    applyTrackParamsToNodes(track, nodes, now) {
      const bypass = !!track.fxBypass;
      nodes.eqLow.gain.setTargetAtTime(bypass ? 0 : (track.eq.low || 0), now, 0.015);
      nodes.eqMid.gain.setTargetAtTime(bypass ? 0 : (track.eq.mid || 0), now, 0.015);
      nodes.eqHigh.gain.setTargetAtTime(bypass ? 0 : (track.eq.high || 0), now, 0.015);

      const compOn = !bypass && track.comp && track.comp.active;
      nodes.comp.threshold.setTargetAtTime(compOn ? (track.comp.threshold ?? -18) : 0, now, 0.015);
      nodes.comp.ratio.setTargetAtTime(compOn ? (track.comp.ratio ?? 4) : 1, now, 0.015);

      nodes.panner.pan.setTargetAtTime(Math.max(-1, Math.min(1, track.pan || 0)), now, 0.015);
      const audible = this.isTrackAudible(track);
      nodes.gain.gain.setTargetAtTime(audible ? Math.max(0, track.volume ?? 0.88) : 0, now, 0.012);
      nodes.send.gain.setTargetAtTime(audible && !bypass ? Math.max(0, track.reverbSend || 0) : 0, now, 0.015);
    }

    syncLiveParams() {
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      for (const track of this.tracks) {
        const nodes = this.activeNodes.get(track.id);
        if (nodes) this.applyTrackParamsToNodes(track, nodes, now);
      }
    }

    stopAllSources() {
      this.activeNodes.forEach((n) => {
        try { n.source.stop(); } catch (e) { /* already stopped */ }
        try { n.source.disconnect(); } catch (e) { /* ignore */ }
        try { n.gain.disconnect(); } catch (e) { /* ignore */ }
        try { n.send.disconnect(); } catch (e) { /* ignore */ }
      });
      this.activeNodes.clear();
    }

    restartSourcesAt(offsetSec) {
      const ctx = this.ensureContext();
      if (!ctx) return;
      this.stopAllSources();
      const now = ctx.currentTime + 0.015;
      this.startCtxTime = now;
      this.startOffset = Math.max(0, offsetSec);
      this.lastClickBeat = Math.floor(this.startOffset * (this.bpm / 60)) - 1;

      for (const track of this.tracks) {
        if (track.status !== 'ready' || !track.buffer) continue;
        const trackStart = track.offsetSec || 0;
        const trackEnd = trackStart + track.buffer.duration;
        if (offsetSec >= trackEnd) continue;

        const source = ctx.createBufferSource();
        source.buffer = track.buffer;

        const eqLow = ctx.createBiquadFilter();
        eqLow.type = 'lowshelf';
        eqLow.frequency.value = 100;

        const eqMid = ctx.createBiquadFilter();
        eqMid.type = 'peaking';
        eqMid.frequency.value = 1000;
        eqMid.Q.value = 1.0;

        const eqHigh = ctx.createBiquadFilter();
        eqHigh.type = 'highshelf';
        eqHigh.frequency.value = 8000;

        const comp = ctx.createDynamicsCompressor();
        comp.knee.value = 10;
        comp.attack.value = 0.008;
        comp.release.value = 0.15;

        const panner = ctx.createStereoPanner();
        const gain = ctx.createGain();
        const send = ctx.createGain();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 128;
        analyser.smoothingTimeConstant = 0.72;

        source.connect(eqLow);
        eqLow.connect(eqMid);
        eqMid.connect(eqHigh);
        eqHigh.connect(comp);
        comp.connect(panner);
        panner.connect(gain);
        gain.connect(this.masterSum);
        gain.connect(analyser);
        gain.connect(send);
        send.connect(this.reverbConvolver);

        const nodes = { source, eqLow, eqMid, eqHigh, comp, panner, gain, send, analyser, buf: new Float32Array(128) };
        this.applyTrackParamsToNodes(track, nodes, now);
        this.activeNodes.set(track.id, nodes);

        if (offsetSec >= trackStart) {
          source.start(now, offsetSec - trackStart);
        } else {
          source.start(now + (trackStart - offsetSec), 0);
        }
      }
    }

    triggerMetronomeClick(accent) {
      if (!this.ctx || !this.masterGain) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const env = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(accent ? 1320 : 880, now);
      env.gain.setValueAtTime(accent ? 0.22 : 0.12, now);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);
      osc.connect(env);
      env.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.05);
    }

    play() {
      const dur = this.totalDuration();
      if (dur <= 0) return;
      if (this.currentTime >= dur - 0.05) this.currentTime = 0;
      if (this.loopEnabled && this.loopEnd > this.loopStart && (this.currentTime < this.loopStart || this.currentTime >= this.loopEnd)) {
        this.currentTime = this.loopStart;
      }
      this.playing = true;
      this.restartSourcesAt(this.currentTime);
      this.startLoop();
      this.emit();
    }

    pause() {
      if (!this.playing) return;
      if (this.ctx) {
        this.currentTime = Math.max(0, this.startOffset + (this.ctx.currentTime - this.startCtxTime));
      }
      this.playing = false;
      this.stopAllSources();
      cancelAnimationFrame(this.raf);
      this.emit();
    }

    stop() {
      this.playing = false;
      this.stopAllSources();
      cancelAnimationFrame(this.raf);
      this.currentTime = this.loopEnabled && this.loopEnd > this.loopStart ? this.loopStart : 0;
      this.emit();
    }

    togglePlay() {
      if (this.playing) this.pause();
      else this.play();
    }

    seek(seconds, autoPlay) {
      const dur = this.totalDuration();
      const clamped = Math.max(0, Math.min(seconds, Math.max(0, dur - 0.02)));
      this.currentTime = clamped;
      if (this.playing) {
        this.restartSourcesAt(clamped);
      } else if (autoPlay) {
        this.play();
        return;
      }
      this.emit();
    }

    startLoop() {
      cancelAnimationFrame(this.raf);
      const tick = () => {
        if (!this.playing || !this.ctx) return;
        const dur = this.totalDuration();
        const t = Math.max(0, this.startOffset + (this.ctx.currentTime - this.startCtxTime));
        this.currentTime = t;

        if (this.metronomeEnabled && this.bpm >= 40) {
          const beatIdx = Math.floor(t * (this.bpm / 60));
          if (beatIdx > this.lastClickBeat) {
            this.lastClickBeat = beatIdx;
            this.triggerMetronomeClick(beatIdx % 4 === 0);
          }
        }

        if (this.loopEnabled && this.loopEnd > this.loopStart + 0.25 && t >= this.loopEnd) {
          this.currentTime = this.loopStart;
          this.restartSourcesAt(this.loopStart);
        } else if (dur > 0 && t >= dur) {
          if (this.loopEnabled) {
            this.currentTime = 0;
            this.restartSourcesAt(0);
          } else {
            this.playing = false;
            this.stopAllSources();
            this.currentTime = 0;
            this.emit();
            return;
          }
        }
        this.emit();
        this.raf = requestAnimationFrame(tick);
      };
      this.raf = requestAnimationFrame(tick);
    }

    getMeters() {
      const tracks = {};
      if (!this.playing || !this.ctx) {
        return { masterL: 0, masterR: 0, tracks };
      }
      this.activeNodes.forEach((n, id) => {
        tracks[id] = readLevel(n.analyser, n.buf);
      });
      return {
        masterL: readLevel(this.analyserL, this.meterBufL),
        masterR: readLevel(this.analyserR, this.meterBufR),
        tracks,
      };
    }

    /** Rendert alle aktiven Spuren inkl. 3-Band-EQ, Kompressor, Hall, Pan & Master-Limiter offline als 16-Bit WAV. */
    async exportMixdownWav() {
      const dur = this.totalDuration();
      if (dur <= 0) throw new Error('Keine abspielbaren Spuren im Projekt vorhanden.');
      const sampleRate = 48000;
      const tailSecs = 1.6;
      const totalFrames = Math.ceil((dur + tailSecs) * sampleRate);
      const OfflineCtor = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      if (!OfflineCtor) throw new Error('Offline-Audio-Export wird in diesem Browser nicht unterstützt.');

      const offline = new OfflineCtor(2, totalFrames, sampleRate);
      const sum = offline.createGain();
      sum.gain.value = 1;

      const reverb = offline.createConvolver();
      reverb.buffer = createImpulseResponse(offline, 2.1, 2.8);
      const reverbReturn = offline.createGain();
      reverbReturn.gain.value = 0.42;
      reverb.connect(reverbReturn);
      reverbReturn.connect(sum);

      const limiter = offline.createDynamicsCompressor();
      if (this.masterLimiterOn) {
        limiter.threshold.value = -1.5;
        limiter.knee.value = 6;
        limiter.ratio.value = 12;
        limiter.attack.value = 0.003;
        limiter.release.value = 0.12;
      } else {
        limiter.threshold.value = 0;
        limiter.ratio.value = 1;
      }

      const masterGain = offline.createGain();
      masterGain.gain.value = this.masterVolume;

      sum.connect(limiter);
      limiter.connect(masterGain);
      masterGain.connect(offline.destination);

      let audibleCount = 0;
      for (const track of this.tracks) {
        if (!this.isTrackAudible(track)) continue;
        audibleCount++;
        const source = offline.createBufferSource();
        source.buffer = track.buffer;

        const bypass = !!track.fxBypass;
        const eqLow = offline.createBiquadFilter();
        eqLow.type = 'lowshelf';
        eqLow.frequency.value = 100;
        eqLow.gain.value = bypass ? 0 : (track.eq.low || 0);

        const eqMid = offline.createBiquadFilter();
        eqMid.type = 'peaking';
        eqMid.frequency.value = 1000;
        eqMid.Q.value = 1.0;
        eqMid.gain.value = bypass ? 0 : (track.eq.mid || 0);

        const eqHigh = offline.createBiquadFilter();
        eqHigh.type = 'highshelf';
        eqHigh.frequency.value = 8000;
        eqHigh.gain.value = bypass ? 0 : (track.eq.high || 0);

        const comp = offline.createDynamicsCompressor();
        const compOn = !bypass && track.comp && track.comp.active;
        comp.knee.value = 10;
        comp.attack.value = 0.008;
        comp.release.value = 0.15;
        comp.threshold.value = compOn ? (track.comp.threshold ?? -18) : 0;
        comp.ratio.value = compOn ? (track.comp.ratio ?? 4) : 1;

        const panner = offline.createStereoPanner();
        panner.pan.value = Math.max(-1, Math.min(1, track.pan || 0));

        const gain = offline.createGain();
        gain.gain.value = Math.max(0, track.volume ?? 0.88);

        const send = offline.createGain();
        send.gain.value = bypass ? 0 : Math.max(0, track.reverbSend || 0);

        source.connect(eqLow);
        eqLow.connect(eqMid);
        eqMid.connect(eqHigh);
        eqHigh.connect(comp);
        comp.connect(panner);
        panner.connect(gain);
        gain.connect(sum);
        gain.connect(send);
        send.connect(reverb);

        source.start(track.offsetSec || 0);
      }

      if (!audibleCount) throw new Error('Alle Spuren sind stummgeschaltet. Bitte aktiviere mindestens eine Spur.');

      const rendered = await offline.startRendering();
      const wavBytes = L4.audio.encodeWav(rendered);
      return new Blob([wavBytes], { type: 'audio/wav' });
    }
  }

  L4.engine = new StudioEngine();
  L4.engineUtil = { defaultTrackFx, gainToDbText };
})();
