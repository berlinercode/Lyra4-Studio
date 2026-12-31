/* Lyria 4 Studio 2.0 — Multi-Track-Timeline, Song-Abschnitte & Mixer-/Effekt-Rack.
 * Classic script. Exposes window.L4.daw.
 */
(function () {
  const L4 = (window.L4 = window.L4 || {});
  const { h, icon, clear } = L4.ui;
  const fmt = (s) => L4.plan.formatTime(s);

  const COLOR_BY_SECTION = [
    [/pre[- ]?chorus|build|rise|aufbau/i, 'var(--sec-pre)'],
    [/chorus|hook|drop|refrain|höhepunkt/i, 'var(--sec-chorus)'],
    [/verse|strophe/i, 'var(--sec-verse)'],
    [/bridge|brücke|middle|breakdown|solo|interlude|zwischenspiel/i, 'var(--sec-bridge)'],
    [/intro|opening|vorspiel/i, 'var(--sec-intro)'],
    [/outro|ending|coda|finale|nachspiel/i, 'var(--sec-outro)'],
  ];
  const SECTION_CYCLE = ['var(--sec-verse)', 'var(--sec-chorus)', 'var(--sec-bridge)', 'var(--sec-pre)', 'var(--sec-intro)', 'var(--sec-outro)'];

  function sectionColor(name, idx) {
    for (const [re, c] of COLOR_BY_SECTION) if (re.test(name || '')) return c;
    return SECTION_CYCLE[idx % SECTION_CYCLE.length];
  }

  function resample(peaks, count) {
    if (!peaks || !peaks.length) return new Array(count).fill(0.18);
    const out = new Array(count);
    for (let i = 0; i < count; i++) {
      const a = Math.floor((i * peaks.length) / count);
      const b = Math.max(a + 1, Math.floor(((i + 1) * peaks.length) / count));
      let max = 0;
      for (let j = a; j < b && j < peaks.length; j++) if (peaks[j] > max) max = peaks[j];
      out[i] = max;
    }
    return out;
  }

  function panLabel(p) {
    const v = Math.round((p || 0) * 100);
    if (Math.abs(v) < 3) return 'C';
    return v < 0 ? 'L' + Math.abs(v) : 'R' + v;
  }

  function dbLabel(v) {
    const n = Math.round((v || 0) * 10) / 10;
    return (n > 0 ? '+' : '') + n.toFixed(1) + ' dB';
  }

  function kindSubtitle(kind) {
    switch (kind) {
      case 'master': return 'Master-Spur · Lyria 4';
      case 'vocal': return 'KI-Stem · Gesang';
      case 'drums': return 'KI-Stem · Drums';
      case 'bass': return 'KI-Stem · Bass';
      case 'instrumental': return 'KI-Stem · Instrumente';
      case 'custom': return 'Eigene Audiospur';
      default: return 'Audiospur';
    }
  }

  class DawView {
    constructor(arrangementEl, mixerEl, hooks) {
      this.arrangementEl = arrangementEl;
      this.mixerEl = mixerEl;
      this.hooks = hooks;
      this.playheadEls = [];
      this.vuTrackEls = new Map();
      this.vuMasterL = null;
      this.vuMasterR = null;
      this.sectionMarkerEls = [];
      this.timelinePxPerSec = 14;
      this.timelineWidth = 800;
      this.rulerScrollEl = null;
      this.tracksScrollEl = null;
      this.genTickTimer = null;
      this.dragState = null;
    }

    stopGenTimer() {
      if (this.genTickTimer) {
        clearInterval(this.genTickTimer);
        this.genTickTimer = null;
      }
    }

    /** Berechnet Pixel pro Sekunde anhand von Dauer & Zoom. */
    computeScale(duration, zoom) {
      const baseDur = Math.max(30, duration || 60);
      const viewportW = Math.max(480, (this.arrangementEl.clientWidth || 960) - 240);
      const fitPxPerSec = viewportW / baseDur;
      const pxPerSec = Math.max(4, fitPxPerSec * (zoom || 1));
      const totalWidth = Math.max(viewportW, Math.ceil(baseDur * pxPerSec) + 40);
      this.timelinePxPerSec = pxPerSec;
      this.timelineWidth = totalWidth;
      return { pxPerSec, totalWidth, baseDur };
    }

    // ================================================================== ARRANGEMENT
    renderArrangement(state) {
      this.stopGenTimer();
      this.playheadEls = [];
      this.sectionMarkerEls = [];
      clear(this.arrangementEl);

      if (!state.tracks.length) {
        this.arrangementEl.appendChild(this.renderZeroState());
        return;
      }

      const engine = L4.engine;
      const duration = Math.max(engine.totalDuration(), 30);
      const { pxPerSec, totalWidth, baseDur } = this.computeScale(duration, state.zoom);
      const bpm = state.bpm || 120;
      const beatPx = (60 / bpm) * pxPerSec;
      const barPx = beatPx * 4;

      // 1. Timeline Toolbar + KI-Stem Bar
      this.arrangementEl.appendChild(this.renderToolbar(state));

      // 2. Timeline Viewport (Ruler + Scrollable Tracks)
      const viewport = h('div', { class: 'timeline-viewport' });

      // Ruler row
      const rulerTrack = h('div', { class: 'ruler-track', style: { width: totalWidth + 'px' } });
      const secStep = pxPerSec >= 24 ? 2 : pxPerSec >= 12 ? 5 : pxPerSec >= 6 ? 10 : 15;
      for (let s = 0; s <= baseDur; s += secStep) {
        rulerTrack.appendChild(h('span', { class: 'ruler-tick', style: { left: Math.round(s * pxPerSec) + 'px' }, text: fmt(s) }));
      }
      if (engine.loopEnabled && engine.loopEnd > engine.loopStart) {
        rulerTrack.appendChild(h('div', {
          class: 'ruler-loop',
          style: {
            left: (engine.loopStart * pxPerSec) + 'px',
            width: Math.max(4, (engine.loopEnd - engine.loopStart) * pxPerSec) + 'px',
          },
        }));
      }
      const rulerPlayhead = h('div', { class: 'playhead-line' }, h('div', { class: 'playhead-head' }));
      rulerTrack.appendChild(rulerPlayhead);
      this.playheadEls.push(rulerPlayhead);

      this.rulerScrollEl = h('div', {
        class: 'ruler-scroll',
        title: 'Klicken zum Springen · Ziehen für Loop-Bereich',
        onpointerdown: (e) => this.onRulerPointerDown(e, pxPerSec),
      }, rulerTrack);

      viewport.appendChild(h('div', { class: 'timeline-ruler-row' },
        h('div', { class: 'ruler-corner' },
          h('span', { text: 'Spuren (' + state.tracks.length + ')' }),
          h('span', { class: 'mono', text: fmt(engine.totalDuration()) })),
        this.rulerScrollEl));

      // Tracks scroll container
      const tracksScroll = h('div', { class: 'tracks-scroll' });
      this.tracksScrollEl = tracksScroll;
      tracksScroll.addEventListener('scroll', () => {
        if (this.rulerScrollEl) this.rulerScrollEl.scrollLeft = tracksScroll.scrollLeft;
      });

      // Section strip (from active master song)
      const masterSong = this.hooks.getMasterSong();
      if (masterSong && masterSong.sections && masterSong.sections.length) {
        tracksScroll.appendChild(this.renderSectionStrip(masterSong, duration, pxPerSec, totalWidth, state.selectedSection));
      }

      // Track rows
      const genTimers = [];
      state.tracks.forEach((track) => {
        const row = this.renderTrackRow(track, state, duration, pxPerSec, totalWidth, barPx, genTimers);
        tracksScroll.appendChild(row);
      });

      if (genTimers.length) {
        this.genTickTimer = setInterval(() => {
          genTimers.forEach((fn) => fn());
        }, 1000);
      }

      viewport.appendChild(tracksScroll);
      this.arrangementEl.appendChild(viewport);
      this.updatePlayheadAndMeters(engine, state);
    }

    renderZeroState() {
      const starters = L4.starters;
      const prompts = starters.PROMPTS.map((s) => h('button', {
        class: 'zero-prompt-btn', type: 'button', onclick: () => this.hooks.onApplyStarter(s),
      },
      icon(s.icon || 'music_note', 'sm'),
      h('span', { text: s.label }),
      s.meta ? h('span', { class: 'prompt-meta mono', text: s.meta }) : null));

      const tiles = starters.TILES.map((s) => h('button', {
        class: 'starter-tile', type: 'button', 'aria-label': s.title + ': ' + s.label,
        onclick: () => this.hooks.onApplyStarter(s),
      },
      h('img', { src: s.cover, alt: s.title, draggable: 'false', referrerPolicy: 'no-referrer' }),
      h('div', { class: 'starter-tile-scrim' },
        h('span', { class: 'starter-tile-title', text: s.title }),
        h('span', { class: 'starter-tile-sub', text: s.label }))));

      const quickActions = [
        h('button', { class: 'btn sm', type: 'button', onclick: () => this.hooks.onAddTrackFile() }, icon('upload_file', 'xs'), 'Audiospur importieren'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => this.hooks.onUseSampleTrack() }, icon('graphic_eq', 'xs'), 'Beispiel-Melodie laden'),
      ];
      if (L4.audio.canRecord()) {
        quickActions.push(h('button', { class: 'btn sm', type: 'button', onclick: () => this.hooks.onRecordPrompt() }, icon('mic', 'xs'), 'Mikrofon aufnehmen'));
      }

      return h('div', { class: 'zero-studio' },
        h('div', { class: 'zero-grid' },
          h('div', null,
            h('div', { class: 'zero-kicker', text: 'Lyria 4 Studio 2.0' }),
            h('h1', { class: 'zero-title', text: 'Komponiere, trenne Stems und mische im Browser.' }),
            h('p', { class: 'zero-sub', text: 'Beschreibe unten deine Songidee oder wähle eine Vorlage. Danach kannst du einzelne Abschnitte bearbeiten, KI-Stems per Knopfdruck als eigene Spuren laden und alles mit EQ, Kompressor und Hall als WAV exportieren.' }),
            h('div', { class: 'zero-actions-row' }, quickActions),
            h('div', { class: 'zero-list' }, prompts)),
          h('div', { class: 'zero-tiles' }, tiles)));
    }

    renderToolbar(state) {
      const latest = this.hooks.getLatestSongTurn();
      const busy = !!state.running;
      const canStem = !!(latest && latest.editToken && !busy);
      const song = this.hooks.getMasterSong();

      const stemBtns = L4.actions.QUICK_STEMS.map((preset) => {
        const exists = state.tracks.some((t) => t.kind === preset.id && t.status !== 'error');
        return h('button', {
          class: 'stem-btn', type: 'button', disabled: !canStem,
          title: canStem ? 'KI-Stem „' + preset.label + '“ mit Lyria 4 aus dem aktuellen Song isolieren' : 'Zuerst einen Lyria-Song erzeugen',
          onclick: () => this.hooks.onExtractStem(preset),
        },
        h('span', { class: 'stem-swatch', style: { background: preset.color } }),
        (exists ? '↻ ' : '+ ') + preset.label);
      });

      const metaParts = [];
      if (song && song.bpm) metaParts.push(song.bpm + ' BPM');
      if (song && song.musicalKey) metaParts.push(song.musicalKey);
      if (state.composer.scope) metaParts.push('Auswahl: ' + L4.actions.scopeLabel(state.composer.scope));
      else if (L4.engine.loopEnabled && L4.engine.loopEnd > L4.engine.loopStart) {
        metaParts.push('Loop: ' + fmt(L4.engine.loopStart) + '–' + fmt(L4.engine.loopEnd));
      }

      return h('div', { class: 'timeline-bar' },
        h('div', { class: 'tb-group' },
          h('span', { class: 'tb-label', text: 'KI-Stems:' }),
          stemBtns,
          h('span', { class: 'tb-sep' }),
          h('button', { class: 'stem-btn', type: 'button', onclick: () => this.hooks.onAddTrackFile(), title: 'Eigene WAV/MP3-Datei als neue Spur laden' },
            icon('add', 'xs'), 'Audiospur')),
        h('div', { class: 'tb-group' },
          metaParts.length ? h('span', { class: 'tb-meta mono', text: metaParts.join(' · ') }) : null,
          state.composer.scope ? h('button', { class: 'btn xs borderless', type: 'button', onclick: () => this.hooks.onClearScope() }, 'Auswahl aufheben') : null,
          h('span', { class: 'tb-sep' }),
          h('button', { class: 'btn-icon sm', type: 'button', 'aria-label': 'Herauszoomen', title: 'Herauszoomen', onclick: () => this.hooks.onZoom(-0.25) }, icon('zoom_out', 'sm')),
          h('span', { class: 'tb-meta mono', text: Math.round((state.zoom || 1) * 100) + '%' }),
          h('button', { class: 'btn-icon sm', type: 'button', 'aria-label': 'Hineinzoomen', title: 'Hineinzoomen', onclick: () => this.hooks.onZoom(0.25) }, icon('zoom_in', 'sm'))));
    }

    renderSectionStrip(song, duration, pxPerSec, totalWidth, selectedSection) {
      const lane = h('div', { class: 'section-strip-lane', style: { width: totalWidth + 'px' } });
      const timed = song.isTimed && duration > 0;
      const count = song.sections.length;

      song.sections.forEach((sec, idx) => {
        const start = timed ? Math.min(sec.startSec, duration) : (idx / count) * duration;
        const end = timed ? Math.min(sec.endSec !== undefined ? sec.endSec : duration, duration) : ((idx + 1) / count) * duration;
        const left = start * pxPerSec;
        const width = Math.max(36, (end - start) * pxPerSec - 2);
        const color = sectionColor(sec.name, idx);
        const marker = h('button', {
          class: 'sec-marker' + (selectedSection === idx ? ' selected' : ''),
          type: 'button',
          style: { left: left + 'px', width: width + 'px', '--sec-color': color },
          title: sec.name + (timed ? ' (' + fmt(start) + '–' + fmt(end) + ')' : '') + ' · Klick: fokussieren · Doppelklick: loopen',
          onclick: () => this.hooks.onSelectSection(idx, start, end, color),
          ondblclick: () => this.hooks.onLoopRange(start, end),
        },
        h('span', { class: 'sec-marker-bar' }),
        h('span', { class: 'sec-marker-label', text: sec.name }));
        this.sectionMarkerEls.push({ el: marker, start, end });
        lane.appendChild(marker);
      });

      return h('div', { class: 'section-strip-row' },
        h('div', { class: 'section-strip-corner', text: 'Abschnitte' }),
        lane);
    }

    renderTrackRow(track, state, totalDuration, pxPerSec, totalWidth, barPx, genTimers) {
      const selected = state.selectedTrackId === track.id;
      const audible = L4.engine.isTrackAudible(track);
      const isMaster = track.kind === 'master';

      const renameTrack = (e) => {
        e.stopPropagation();
        this.hooks.onRenameTrack(track);
      };

      const volSlider = h('input', {
        class: 'slider track-mini-vol', type: 'range', min: '0', max: '1.25', step: '0.01',
        value: String(track.volume), 'aria-label': 'Lautstärke ' + track.name,
        style: { '--fill': (track.volume / 1.25) * 100 + '%' },
        onclick: (e) => e.stopPropagation(),
        oninput: (e) => {
          const v = Number(e.target.value);
          e.target.style.setProperty('--fill', (v / 1.25) * 100 + '%');
          this.hooks.onUpdateTrack(track.id, { volume: v }, true);
        },
      });

      const head = h('div', {
        class: 'track-head',
        onclick: () => this.hooks.onSelectTrack(track.id),
      },
      h('div', { class: 'track-head-top' },
        h('span', { class: 'track-color-tag', style: { background: track.color } }),
        h('div', { class: 'track-title-wrap', ondblclick: renameTrack, title: track.name + ' (Doppelklick zum Umbenennen)' },
          h('span', { class: 'track-name', text: track.name }),
          h('span', { class: 'track-sub', text: track.status === 'generating' ? 'Wird erzeugt…' : kindSubtitle(track.kind) })),
        track.status === 'ready' ? h('button', {
          class: 'btn-icon sm', type: 'button', 'aria-label': 'Spur herunterladen', title: 'Einzelspur herunterladen',
          onclick: (e) => { e.stopPropagation(); this.hooks.onDownloadTrack(track); },
        }, icon('download', 'xs')) : null,
        !isMaster ? h('button', {
          class: 'btn-icon sm', type: 'button', 'aria-label': 'Spur entfernen', title: 'Spur entfernen',
          onclick: (e) => { e.stopPropagation(); this.hooks.onDeleteTrack(track.id); },
        }, icon('close', 'xs')) : null),
      h('div', { class: 'track-head-controls' },
        h('button', {
          class: 'ms-btn mute' + (track.mute ? ' on' : ''), type: 'button', title: 'Stummschalten (Mute)',
          'aria-pressed': String(track.mute),
          onclick: (e) => { e.stopPropagation(); this.hooks.onUpdateTrack(track.id, { mute: !track.mute }); },
        }, 'M'),
        h('button', {
          class: 'ms-btn solo' + (track.solo ? ' on' : ''), type: 'button', title: 'Solo schalten',
          'aria-pressed': String(track.solo),
          onclick: (e) => { e.stopPropagation(); this.hooks.onUpdateTrack(track.id, { solo: !track.solo }); },
        }, 'S'),
        h('button', {
          class: 'ms-btn fx' + (selected && state.mixerOpen ? ' on' : ''), type: 'button', title: 'Effekt-Rack öffnen (EQ, Kompressor, Hall)',
          onclick: (e) => { e.stopPropagation(); this.hooks.onOpenTrackFx(track.id); },
        }, 'FX'),
        volSlider));

      const lane = h('div', {
        class: 'clip-lane',
        style: { width: totalWidth + 'px', '--track-color': track.color, '--grid-px': Math.max(24, Math.round(barPx)) + 'px' },
      });

      if (track.status === 'generating') {
        const elapsedEl = h('div', { class: 'gen-status-sub mono', text: '0:00' });
        const started = track.startedAt || Date.now();
        const updateElapsed = () => {
          const secs = Math.floor((Date.now() - started) / 1000);
          elapsedEl.textContent = (track.statusHint || 'Lyria 4 komponiert Audio…') + ' · ' + fmt(secs);
        };
        updateElapsed();
        genTimers.push(updateElapsed);

        const bars = h('div', { class: 'gen-bars', 'aria-hidden': 'true' });
        for (let i = 0; i < 12; i++) bars.appendChild(h('span', { style: { '--i': i } }));

        const widthPx = Math.min(totalWidth - 20, Math.max(320, Math.round(totalDuration * pxPerSec)));
        lane.appendChild(h('div', { class: 'clip-box generating', style: { left: '0px', width: widthPx + 'px' } },
          h('div', { class: 'clip-header' },
            h('span', { class: 'clip-header-title', text: track.name }),
            h('span', { class: 'clip-header-dur', text: 'In Arbeit' })),
          h('div', { class: 'clip-gen-body' },
            bars,
            h('div', null,
              h('div', { class: 'gen-status-text', text: track.generatingLabel || 'Audio wird generiert…' }),
              elapsedEl))));
      } else if (track.status === 'error') {
        const actions = [
          h('button', { class: 'btn sm', type: 'button', onclick: () => this.hooks.onRetryTrack(track) }, icon('refresh', 'xs'), 'Erneut versuchen'),
        ];
        lane.appendChild(h('div', { class: 'clip-box error-box', style: { left: '0px', width: Math.min(totalWidth - 20, 620) + 'px' } },
          h('div', null,
            h('div', { class: 'clip-err-msg', text: (track.error && track.error.message) || 'Fehler bei der Erzeugung.' }),
            track.error && track.error.detail ? h('div', { class: 'clip-err-sub', text: track.error.detail }) : null),
          h('div', { class: 'tb-group' }, actions)));
      } else if (track.status === 'ready') {
        const clipLeft = (track.offsetSec || 0) * pxPerSec;
        const clipWidth = Math.max(48, (track.duration || 1) * pxPerSec);
        const barCount = Math.max(48, Math.min(240, Math.floor(clipWidth / 4)));
        const peaks = resample(track.peaks, barCount);

        const waveEl = h('div', { class: 'clip-wave' });
        peaks.forEach((v) => {
          waveEl.appendChild(h('span', { class: 'wbar', style: { height: Math.max(8, Math.round(v * 94)) + '%' } }));
        });

        // Show changed ranges on master track after edit
        if (isMaster && track.changes && track.changes.length) {
          track.changes.forEach((c) => {
            waveEl.appendChild(h('span', {
              class: 'changed-overlay',
              style: { left: (c.start / track.duration) * 100 + '%', width: ((c.end - c.start) / track.duration) * 100 + '%' },
            }));
          });
        }

        const clipBox = h('div', {
          class: 'clip-box',
          style: { left: clipLeft + 'px', width: clipWidth + 'px' },
          title: isMaster ? 'Klicken zum Abspielen · Ziehen um Zeitbereich für KI-Bearbeitung auszuwählen' : 'Klicken zum Springen',
          onpointerdown: (e) => this.onClipPointerDown(e, track, isMaster, pxPerSec),
        },
        h('div', { class: 'clip-header' },
          h('span', { class: 'clip-header-title', text: track.clipLabel || track.name }),
          h('span', { class: 'clip-header-dur', text: fmt(track.duration) })),
        waveEl);

        lane.appendChild(clipBox);

        // Active edit scope selection overlay on master track
        const scope = state.composer.scope;
        if (isMaster && scope && scope.start !== undefined && scope.end !== undefined) {
          lane.appendChild(h('div', {
            class: 'scope-overlay',
            style: { left: (scope.start * pxPerSec) + 'px', width: Math.max(4, (scope.end - scope.start) * pxPerSec) + 'px' },
          }, h('span', { class: 'scope-tag', text: fmt(scope.start) + '–' + fmt(scope.end) })));
        }
      }

      const playhead = h('div', { class: 'playhead-line' });
      lane.appendChild(playhead);
      this.playheadEls.push(playhead);

      return h('div', { class: 'track-row' + (selected ? ' selected' : '') + (!audible && track.status === 'ready' ? ' muted' : '') }, head, lane);
    }

    onRulerPointerDown(e, pxPerSec) {
      if (e.button !== 0) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const scrollLeft = e.currentTarget.scrollLeft || 0;
      const timeFor = (clientX) => Math.max(0, (clientX - rect.left + scrollLeft) / pxPerSec);
      const t0 = timeFor(e.clientX);
      let dragging = false;

      const onMove = (ev) => {
        if (Math.abs(ev.clientX - e.clientX) > 6) dragging = true;
        if (!dragging) return;
        const t1 = timeFor(ev.clientX);
        const start = Math.min(t0, t1);
        const end = Math.max(t0, t1);
        if (end - start >= 0.5) this.hooks.onLoopRange(start, end, true);
      };
      const onUp = (ev) => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        if (!dragging) {
          this.hooks.onSeek(t0);
        } else {
          const t1 = timeFor(ev.clientX);
          const start = Math.min(t0, t1);
          const end = Math.max(t0, t1);
          if (end - start >= 0.5) this.hooks.onLoopRange(start, end, false);
        }
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    }

    onClipPointerDown(e, track, isMaster, pxPerSec) {
      if (e.button !== 0) return;
      this.hooks.onSelectTrack(track.id);
      const lane = e.currentTarget.parentElement;
      const rect = lane.getBoundingClientRect();
      const timeFor = (clientX) => Math.max(0, Math.min(track.duration, (clientX - rect.left) / pxPerSec));
      const t0 = timeFor(e.clientX);
      let selecting = false;
      let liveOverlay = null;

      const onMove = (ev) => {
        if (!isMaster || !this.hooks.canEditMaster()) return;
        if (!selecting && Math.abs(ev.clientX - e.clientX) > 7) {
          selecting = true;
          liveOverlay = h('div', { class: 'scope-overlay' });
          lane.appendChild(liveOverlay);
        }
        if (selecting && liveOverlay) {
          const t1 = timeFor(ev.clientX);
          const start = Math.min(t0, t1);
          const end = Math.max(t0, t1);
          liveOverlay.style.left = (start * pxPerSec) + 'px';
          liveOverlay.style.width = Math.max(4, (end - start) * pxPerSec) + 'px';
        }
      };
      const onUp = (ev) => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        if (liveOverlay) liveOverlay.remove();
        if (selecting) {
          const t1 = timeFor(ev.clientX);
          const start = Math.round(Math.min(t0, t1));
          const end = Math.round(Math.max(t0, t1));
          if (end - start >= 2) this.hooks.onScopeSelect({ start, end });
          return;
        }
        this.hooks.onSeek(t0);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    }

    // ================================================================== MIXER & FX RACK
    renderMixer(state) {
      clear(this.mixerEl);
      this.vuTrackEls.clear();
      this.vuMasterL = null;
      this.vuMasterR = null;

      const readyTracks = state.tracks.filter((t) => t.status === 'ready');
      const selectedTrack = readyTracks.find((t) => t.id === state.selectedTrackId) || readyTracks[0] || null;
      const collapsed = !state.mixerOpen || !readyTracks.length;
      this.mixerEl.classList.toggle('collapsed', collapsed);

      const bar = h('div', { class: 'mixer-bar' },
        h('div', { class: 'mixer-bar-title' },
          icon('tune', 'xs'),
          h('span', { text: 'Mixer & Effekt-Rack' }),
          selectedTrack ? h('span', { class: 'tb-meta', text: '· ' + selectedTrack.name }) : null),
        h('div', { class: 'tb-group' },
          readyTracks.length ? h('button', {
            class: 'btn xs borderless', type: 'button',
            onclick: () => this.hooks.onToggleMixer(),
          }, icon(state.mixerOpen ? 'keyboard_arrow_down' : 'keyboard_arrow_up', 'xs'), state.mixerOpen ? 'Ausblenden' : 'Einblenden')
            : h('span', { class: 'tb-meta', text: 'Bereit für Spuren' })));

      this.mixerEl.appendChild(bar);
      if (collapsed) return;

      const body = h('div', { class: 'mixer-body' });

      // Channel strips
      const channels = h('div', { class: 'mixer-channels' });
      readyTracks.forEach((track) => {
        const isSel = selectedTrack && selectedTrack.id === track.id;
        const dbEl = h('span', { class: 'ch-db', text: L4.engineUtil.gainToDbText(track.volume) });
        const panValEl = h('span', { class: 'mono', text: panLabel(track.pan) });
        const vuFill = h('div', { class: 'vu-fill' });
        this.vuTrackEls.set(track.id, vuFill);

        const strip = h('div', {
          class: 'ch-strip' + (isSel ? ' selected' : ''),
          onclick: () => this.hooks.onSelectTrack(track.id),
        },
        h('div', { class: 'ch-name', title: track.name },
          h('span', { class: 'stem-swatch', style: { background: track.color } }),
          h('span', { text: track.name })),
        h('div', { class: 'ch-row' },
          h('button', {
            class: 'ms-btn mute' + (track.mute ? ' on' : ''), type: 'button', title: 'Mute',
            onclick: (e) => { e.stopPropagation(); this.hooks.onUpdateTrack(track.id, { mute: !track.mute }); },
          }, 'M'),
          h('button', {
            class: 'ms-btn solo' + (track.solo ? ' on' : ''), type: 'button', title: 'Solo',
            onclick: (e) => { e.stopPropagation(); this.hooks.onUpdateTrack(track.id, { solo: !track.solo }); },
          }, 'S'),
          panValEl),
        h('div', { class: 'ch-pan-row', title: 'Panorama (Links / Mitte / Rechts)' },
          h('span', { text: 'Pan' }),
          h('input', {
            class: 'slider', type: 'range', min: '-1', max: '1', step: '0.02', value: String(track.pan || 0),
            style: { '--fill': (((track.pan || 0) + 1) / 2) * 100 + '%' },
            onclick: (e) => e.stopPropagation(),
            oninput: (e) => {
              const p = Number(e.target.value);
              e.target.style.setProperty('--fill', ((p + 1) / 2) * 100 + '%');
              panValEl.textContent = panLabel(p);
              this.hooks.onUpdateTrack(track.id, { pan: p }, true);
            },
          })),
        h('div', { class: 'ch-fader-area' },
          h('div', { class: 'v-fader-wrap' },
            h('input', {
              class: 'slider v-fader', type: 'range', min: '0', max: '1.25', step: '0.01', value: String(track.volume),
              'aria-label': 'Fader ' + track.name,
              style: { '--fill': (track.volume / 1.25) * 100 + '%' },
              onclick: (e) => e.stopPropagation(),
              oninput: (e) => {
                const v = Number(e.target.value);
                e.target.style.setProperty('--fill', (v / 1.25) * 100 + '%');
                dbEl.textContent = L4.engineUtil.gainToDbText(v);
                this.hooks.onUpdateTrack(track.id, { volume: v }, true);
              },
            })),
          h('div', { class: 'vu-meter' }, vuFill)),
        dbEl);

        channels.appendChild(strip);
      });

      // Master channel strip
      const masterDb = h('span', { class: 'ch-db', text: L4.engineUtil.gainToDbText(L4.engine.masterVolume) });
      this.vuMasterL = h('div', { class: 'vu-fill' });
      this.vuMasterR = h('div', { class: 'vu-fill' });
      const masterStrip = h('div', { class: 'ch-strip master-strip' },
        h('div', { class: 'ch-name' }, h('span', { text: 'MASTER' })),
        h('div', { class: 'ch-row' },
          h('button', {
            class: 'ms-btn fx' + (L4.engine.masterLimiterOn ? ' on' : ''), type: 'button',
            style: { width: 'auto', padding: '0 6px' },
            title: 'Master-Limiter ein-/ausschalten (verhindert Übersteuerung)',
            onclick: () => {
              L4.engine.setMasterLimiter(!L4.engine.masterLimiterOn);
              this.renderMixer(state);
            },
          }, L4.engine.masterLimiterOn ? 'Limiter An' : 'Limiter Aus')),
        h('div', { class: 'ch-fader-area' },
          h('div', { class: 'v-fader-wrap' },
            h('input', {
              class: 'slider v-fader', type: 'range', min: '0', max: '1.25', step: '0.01', value: String(L4.engine.masterVolume),
              'aria-label': 'Master-Lautstärke',
              style: { '--fill': (L4.engine.masterVolume / 1.25) * 100 + '%' },
              oninput: (e) => {
                const v = Number(e.target.value);
                e.target.style.setProperty('--fill', (v / 1.25) * 100 + '%');
                L4.engine.setMasterVolume(v);
                masterDb.textContent = L4.engineUtil.gainToDbText(v);
              },
            })),
          h('div', { class: 'vu-meter stereo', title: 'Master Stereo-Pegel (L/R)' },
            h('div', { class: 'vu-col' }, this.vuMasterL),
            h('div', { class: 'vu-col' }, this.vuMasterR))),
        masterDb);
      channels.appendChild(masterStrip);
      body.appendChild(channels);

      // Selected Track FX Console
      if (selectedTrack) {
        body.appendChild(this.renderFxConsole(selectedTrack, state));
      }

      this.mixerEl.appendChild(body);
    }

    renderFxConsole(track, state) {
      const fxSlider = (label, min, max, step, val, formatFn, onChange) => {
        const valEl = h('span', { class: 'mono', text: formatFn(val) });
        const pct = (x) => ((x - min) / (max - min)) * 100 + '%';
        const input = h('input', {
          class: 'slider', type: 'range', min: String(min), max: String(max), step: String(step), value: String(val),
          'aria-label': label,
          style: { '--fill': pct(val) },
          oninput: (e) => {
            const v = Number(e.target.value);
            e.target.style.setProperty('--fill', pct(v));
            valEl.textContent = formatFn(v);
            onChange(v);
          },
        });
        return h('div', { class: 'fx-param' }, h('span', { text: label }), input, valEl);
      };

      const eqMod = h('div', { class: 'fx-module' },
        h('div', { class: 'fx-mod-head' }, h('span', { text: '3-Band Equalizer' }), h('span', { class: 'mono', text: '100 · 1k · 8k' })),
        fxSlider('Tiefen', -12, 12, 0.5, track.eq.low, dbLabel, (v) => this.hooks.onUpdateTrack(track.id, { eq: Object.assign({}, track.eq, { low: v }) }, true)),
        fxSlider('Mitten', -12, 12, 0.5, track.eq.mid, dbLabel, (v) => this.hooks.onUpdateTrack(track.id, { eq: Object.assign({}, track.eq, { mid: v }) }, true)),
        fxSlider('Höhen', -12, 12, 0.5, track.eq.high, dbLabel, (v) => this.hooks.onUpdateTrack(track.id, { eq: Object.assign({}, track.eq, { high: v }) }, true)));

      const dynMod = h('div', { class: 'fx-module' },
        h('div', { class: 'fx-mod-head' },
          h('span', { text: 'Kompressor & Hall' }),
          h('button', {
            class: 'ms-btn fx' + (track.comp.active ? ' on' : ''), type: 'button',
            style: { width: 'auto', padding: '0 6px' },
            onclick: () => this.hooks.onUpdateTrack(track.id, { comp: Object.assign({}, track.comp, { active: !track.comp.active }) }),
          }, track.comp.active ? 'Komp An' : 'Komp Aus')),
        fxSlider('Schwelle', -40, 0, 1, track.comp.threshold, (v) => v + ' dB', (v) => this.hooks.onUpdateTrack(track.id, { comp: Object.assign({}, track.comp, { threshold: v, active: true }) }, true)),
        fxSlider('Ratio', 1, 12, 0.5, track.comp.ratio, (v) => v.toFixed(1) + ':1', (v) => this.hooks.onUpdateTrack(track.id, { comp: Object.assign({}, track.comp, { ratio: v, active: true }) }, true)),
        fxSlider('Hall', 0, 1, 0.02, track.reverbSend, (v) => Math.round(v * 100) + ' %', (v) => this.hooks.onUpdateTrack(track.id, { reverbSend: v }, true)));

      return h('div', { class: 'fx-console' },
        h('div', { class: 'fx-head' },
          h('span', { class: 'fx-title', text: 'Effektkette: ' + track.name }),
          h('div', { class: 'tb-group' },
            h('button', {
              class: 'btn xs' + (track.fxBypass ? ' primary' : ''), type: 'button',
              onclick: () => this.hooks.onUpdateTrack(track.id, { fxBypass: !track.fxBypass }),
            }, track.fxBypass ? 'Bypass Aktiv' : 'Bypass'),
            h('button', {
              class: 'btn xs borderless', type: 'button',
              onclick: () => {
                const def = L4.engineUtil.defaultTrackFx();
                this.hooks.onUpdateTrack(track.id, { eq: def.eq, comp: def.comp, reverbSend: def.reverbSend, fxBypass: false, pan: 0 });
              },
            }, 'Reset'))),
        h('div', { class: 'fx-grid' }, eqMod, dynMod));
    }

    // ================================================================== 60 FPS LIVE UPDATE
    updatePlayheadAndMeters(engine, state) {
      const t = engine.currentTime || 0;
      const x = Math.round(t * this.timelinePxPerSec);
      for (let i = 0; i < this.playheadEls.length; i++) {
        this.playheadEls[i].style.transform = 'translateX(' + x + 'px)';
      }

      // Highlight active section marker
      for (let i = 0; i < this.sectionMarkerEls.length; i++) {
        const m = this.sectionMarkerEls[i];
        m.el.classList.toggle('current', engine.playing && t >= m.start && t < m.end);
      }

      // Live VU Meters
      const meters = engine.getMeters();
      if (this.vuMasterL) this.vuMasterL.style.height = Math.round(meters.masterL * 100) + '%';
      if (this.vuMasterR) this.vuMasterR.style.height = Math.round(meters.masterR * 100) + '%';
      this.vuTrackEls.forEach((el, id) => {
        el.style.height = Math.round((meters.tracks[id] || 0) * 100) + '%';
      });
    }
  }

  L4.DawView = DawView;
  L4.dawUtil = { sectionColor, kindSubtitle };
})();
