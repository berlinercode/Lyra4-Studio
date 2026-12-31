/* Lyria 4 Studio 2.0 — Haupt-Controller (Deutsch).
 * Classic script, loaded last.
 *
 * Verbindet die Lyria-4-API (Song-Erzeugung, Bereichs-Editing, KI-Stem-Isolation) mit der
 * Web-Audio-Multi-Track-Engine, der DAW-Timeline, dem Mixer-/Effekt-Rack und dem Studio-Inspector.
 */
(function () {
  const L4 = window.L4;
  const { h, icon, clear, openMenu, openSelect, openDialog, toast } = L4.ui;
  const A = L4.actions;
  const S = L4.settings;
  const engine = L4.engine;
  const fmt = (s) => L4.plan.formatTime(s);
  const $ = (id) => document.getElementById(id);

  const els = {
    projectTitle: $('projectTitle'),
    btnRewind: $('btnRewind'),
    btnStop: $('btnStop'),
    btnPlay: $('btnPlay'),
    btnLoop: $('btnLoop'),
    clockTime: $('clockTime'),
    clockBar: $('clockBar'),
    bpmInput: $('bpmInput'),
    btnMetronome: $('btnMetronome'),
    exportMixBtn: $('exportMixBtn'),
    getCode: $('getCodeBtn'),
    newBtn: $('newBtn'),
    themeBtn: $('themeBtn'),
    settingsBtn: $('settingsBtn'),
    arrangementStage: $('arrangementStage'),
    mixerRack: $('mixerRack'),
    promptBox: $('promptBox'),
    dockNote: $('dockNote'),
    inspector: $('inspector'),
    settingsScrim: $('settingsScrim'),
    filePicker: $('filePicker'),
    trackFilePicker: $('trackFilePicker'),
  };

  els.input = h('textarea', { id: 'promptInput', rows: '1', 'aria-label': 'Song-Prompt', spellcheck: 'true' });

  const small = window.matchMedia('(max-width: 900px)');
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || '');

  const state = {
    projectTitle: 'Unbenanntes Projekt',
    bpm: 120,
    zoom: 1,
    tracks: [],
    selectedTrackId: null,
    selectedSection: null,
    mixerOpen: true,
    inspectorOpen: window.innerWidth >= 1120,
    inspectorTab: 'settings', // 'settings' | 'lyrics' | 'history'
    turns: [],
    activeTurnId: null,
    running: null, // { controller, kind, trackId }
    composer: { action: null, variant: null, template: null, scope: null, reference: null, lyrics: '' },
    recording: null,
    micConsented: false,
    settings: S.initial(),
    exporting: false,
  };

  let uid = 0;
  const nextId = (prefix) => (prefix || 'id') + '_' + (++uid);

  // ================================================================== Hilfsfunktionen
  function activeMasterTurn() {
    if (state.activeTurnId) {
      const found = state.turns.find((t) => t.id === state.activeTurnId && t.status === 'done');
      if (found) return found;
    }
    for (let i = state.turns.length - 1; i >= 0; i--) {
      if (state.turns[i].role === 'model' && state.turns[i].status === 'done') return state.turns[i];
    }
    return null;
  }

  function latestEditableTurn() {
    for (let i = state.turns.length - 1; i >= 0; i--) {
      const t = state.turns[i];
      if (t.role === 'model' && t.status === 'done' && t.editToken) return t;
    }
    return activeMasterTurn();
  }

  function slug(text) {
    return String(text || 'lyria-studio-song').toLowerCase()
      .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'song';
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: filename, class: 'sr-only' });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function downloadUrl(url, filename) {
    const a = h('a', { href: url, download: filename, class: 'sr-only' });
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function lyricLineCount(text) {
    return String(text || '').split(/\r?\n/).filter((l) => l.trim() && !/^\[[^\]]*\]$/.test(l.trim())).length;
  }

  function autosize() {
    els.input.style.height = 'auto';
    els.input.style.height = Math.min(120, els.input.scrollHeight) + 'px';
  }

  function pulsePrompt() {
    els.promptBox.classList.remove('prompt-pulse');
    void els.promptBox.offsetWidth;
    els.promptBox.classList.add('prompt-pulse');
  }

  function extLink(href, text) {
    return h('a', { href, target: '_blank', rel: 'noopener noreferrer', text });
  }

  function uploadDisclaimerEl(cls) {
    return h('div', { class: 'upload-disclaimer' + (cls ? ' ' + cls : '') },
      h('p', null,
        'Mit der Nutzung dieser Funktion bestätigst du, dass du über die erforderlichen Rechte an hochgeladenen Inhalten verfügst. ',
        'Erzeuge keine Inhalte, die Urheber- oder Persönlichkeitsrechte verletzen. Es gilt die ',
        extLink('https://policies.google.com/terms/generative-ai/use-policy', 'Richtlinie zur unzulässigen Nutzung'),
        ' sowie die ',
        extLink('https://ai.google.dev/gemini-api/terms', 'Gemini-API-Bedingungen'),
        '.'));
  }

  // Referenz-Clip-Vorschau (kleiner Einzelplayer im Composer)
  const preview = { audio: new Audio(), button: null };
  preview.audio.addEventListener('ended', () => setPreviewButton(null));
  preview.audio.addEventListener('pause', () => { if (preview.audio.paused) setPreviewButton(null); });
  function setPreviewButton(button) {
    if (preview.button && preview.button.firstChild) preview.button.firstChild.textContent = 'play_arrow';
    preview.button = button;
    if (button && button.firstChild) button.firstChild.textContent = 'pause';
  }
  function togglePreview(button, url) {
    if (preview.button === button) { preview.audio.pause(); return; }
    engine.pause();
    preview.audio.pause();
    preview.audio.src = url;
    const p = preview.audio.play();
    if (p && p.catch) p.catch(() => setPreviewButton(null));
    setPreviewButton(button);
  }

  function referenceChip(ref, onRemove) {
    const play = h('button', { class: 'mini', type: 'button', 'aria-label': ref.name + ' anhören', onclick: (e) => togglePreview(e.currentTarget, ref.url) }, icon('play_arrow'));
    return h('span', { class: 'attachment' }, play,
      h('span', { class: 'name', text: ref.name }),
      ref.duration ? h('span', { class: 'dur', text: fmt(ref.duration) }) : null,
      onRemove ? h('button', { class: 'mini', type: 'button', 'aria-label': ref.name + ' entfernen', onclick: onRemove }, icon('close')) : null);
  }

  // ================================================================== DAW VIEW & TRANSPORT
  const daw = new L4.DawView(els.arrangementStage, els.mixerRack, {
    getMasterSong: () => {
      const m = activeMasterTurn();
      return m ? m.song : null;
    },
    getLatestSongTurn: () => latestEditableTurn(),
    canEditMaster: () => !!(latestEditableTurn() && !state.running),
    onApplyStarter: (s) => applyStarter(s),
    onAddTrackFile: () => els.trackFilePicker.click(),
    onUseSampleTrack: () => addSampleTrackToTimeline(),
    onRecordPrompt: () => confirmAndRecord(),
    onExtractStem: (preset) => triggerStemExtraction(preset),
    onSelectTrack: (trackId) => {
      state.selectedTrackId = trackId;
      renderAllViews();
    },
    onOpenTrackFx: (trackId) => {
      state.selectedTrackId = trackId;
      state.mixerOpen = true;
      renderAllViews();
    },
    onToggleMixer: () => {
      state.mixerOpen = !state.mixerOpen;
      daw.renderMixer(state);
    },
    onUpdateTrack: (trackId, patch, liveOnly) => {
      const track = state.tracks.find((t) => t.id === trackId);
      if (!track) return;
      Object.assign(track, patch);
      engine.syncLiveParams();
      if (!liveOnly) {
        daw.renderArrangement(state);
        daw.renderMixer(state);
      }
    },
    onDeleteTrack: (trackId) => {
      const idx = state.tracks.findIndex((t) => t.id === trackId);
      if (idx < 0) return;
      const [removed] = state.tracks.splice(idx, 1);
      if (removed.revoke && removed.audioUrl) URL.revokeObjectURL(removed.audioUrl);
      if (state.selectedTrackId === trackId) {
        state.selectedTrackId = state.tracks[0] ? state.tracks[0].id : null;
      }
      engine.setTracks(state.tracks);
      if (!state.tracks.some((t) => t.status === 'ready')) engine.stop();
      renderAllViews();
      toast('Spur „' + removed.name + '“ entfernt.');
    },
    onRenameTrack: (track) => openRenameTrackDialog(track),
    onDownloadTrack: (track) => {
      if (!track.audioUrl) return;
      const filename = slug(state.projectTitle + '-' + track.name) + '.' + (track.ext || 'wav');
      downloadUrl(track.audioUrl, filename);
    },
    onRetryTrack: (track) => {
      if (track.retryFn) track.retryFn();
    },
    onSeek: (sec) => {
      preview.audio.pause();
      engine.seek(sec, false);
      updateTransportUi();
    },
    onLoopRange: (start, end, dragging) => {
      engine.loopEnabled = true;
      engine.loopStart = start;
      engine.loopEnd = end;
      updateTransportUi();
      if (!dragging) {
        daw.renderArrangement(state);
        toast('Loop gesetzt: ' + fmt(start) + ' – ' + fmt(end));
      }
    },
    onSelectSection: (idx, start, end, color) => {
      state.selectedSection = state.selectedSection === idx ? null : idx;
      if (state.selectedSection !== null) {
        state.inspectorTab = 'lyrics';
        if (!state.inspectorOpen && !small.matches) setInspectorOpen(true);
      }
      renderAllViews();
    },
    onScopeSelect: (range) => {
      const c = state.composer;
      const action = A.SCOPED.has(c.action) ? c.action : 'edit';
      const val = action === c.action ? A.valueIn(c.template, els.input.value) : null;
      setPrompt(action, { scope: range, value: val });
      daw.renderArrangement(state);
    },
    onClearScope: () => {
      state.composer.scope = null;
      daw.renderArrangement(state);
      renderComposer();
    },
    onZoom: (delta) => {
      state.zoom = Math.max(0.5, Math.min(4, Math.round((state.zoom + delta) * 100) / 100));
      daw.renderArrangement(state);
    },
  });

  function updateTransportUi() {
    const hasAudio = engine.totalDuration() > 0;
    els.projectTitle.textContent = state.projectTitle || 'Unbenanntes Projekt';
    els.btnPlay.disabled = !hasAudio;
    els.btnStop.disabled = !hasAudio;
    els.btnRewind.disabled = !hasAudio;
    els.exportMixBtn.disabled = !hasAudio || state.exporting;

    els.btnPlay.classList.toggle('active', engine.playing);
    els.btnPlay.querySelector('.icon').textContent = engine.playing ? 'pause' : 'play_arrow';
    els.btnLoop.classList.toggle('active', engine.loopEnabled);
    els.btnLoop.setAttribute('aria-pressed', String(engine.loopEnabled));
    els.btnMetronome.classList.toggle('active', engine.metronomeEnabled);
    els.btnMetronome.setAttribute('aria-pressed', String(engine.metronomeEnabled));

    els.clockTime.textContent = L4.plan.formatTimePrecise(engine.currentTime);
    els.clockBar.textContent = L4.plan.formatBars(engine.currentTime, state.bpm);
    if (document.activeElement !== els.bpmInput) {
      els.bpmInput.value = String(state.bpm);
    }

    daw.updatePlayheadAndMeters(engine, state);
    syncLiveLyricsHighlight();
  }

  engine.onTick(() => updateTransportUi());

  // Live lyric line highlight while playing
  let lyricLineBindings = [];
  function syncLiveLyricsHighlight() {
    if (!lyricLineBindings.length) return;
    const t = engine.currentTime;
    const active = engine.playing || t > 0;
    for (let i = 0; i < lyricLineBindings.length; i++) {
      const { el, line } = lyricLineBindings[i];
      const next = lyricLineBindings[i + 1];
      const end = line.endSec !== undefined ? line.endSec
        : (next && next.line.startSec > line.startSec ? next.line.startSec : line.startSec + 5);
      el.classList.toggle('current', active && t >= line.startSec && t < end);
    }
  }

  function renderAllViews() {
    daw.renderArrangement(state);
    daw.renderMixer(state);
    renderInspector();
    renderComposer();
    updateTransportUi();
  }

  // ================================================================== SPUR-VERWALTUNG
  function createTrackObject(opts) {
    return Object.assign({
      id: nextId('trk'),
      name: opts.name || 'Audiospur',
      clipLabel: opts.clipLabel || opts.name || 'Clip',
      kind: opts.kind || 'custom',
      color: opts.color || 'var(--trk-custom)',
      status: opts.status || 'ready',
      buffer: opts.buffer || null,
      peaks: opts.peaks || [],
      duration: opts.duration || 0,
      offsetSec: opts.offsetSec || 0,
      audioUrl: opts.audioUrl || '',
      ext: opts.ext || 'wav',
      revoke: !!opts.revoke,
      changes: opts.changes || [],
      startedAt: opts.startedAt || Date.now(),
      generatingLabel: opts.generatingLabel || '',
      statusHint: opts.statusHint || '',
      error: null,
      retryFn: null,
    }, L4.engineUtil.defaultTrackFx(), opts.fx || {});
  }

  function upsertMasterTrackFromTurn(turn) {
    let master = state.tracks.find((t) => t.kind === 'master');
    const changes = (turn.song && turn.song.changes) || [];
    if (master) {
      if (master.revoke && master.audioUrl && master.audioUrl !== turn.audio.url) {
        // Alte URL bleibt im Turn erhalten für die Versions-Historie
      }
      Object.assign(master, {
        name: turn.title || 'Master-Song',
        clipLabel: (turn.title || 'Master-Song') + (turn.tag ? ' · ' + turn.tag : ''),
        status: 'ready',
        buffer: turn.buffer,
        peaks: turn.peaks,
        duration: turn.duration,
        audioUrl: turn.audio.url,
        ext: turn.audio.ext,
        revoke: false,
        changes,
        error: null,
      });
    } else {
      master = createTrackObject({
        name: turn.title || 'Master-Song',
        clipLabel: turn.title || 'Master-Song',
        kind: 'master',
        color: 'var(--trk-master)',
        status: 'ready',
        buffer: turn.buffer,
        peaks: turn.peaks,
        duration: turn.duration,
        audioUrl: turn.audio.url,
        ext: turn.audio.ext,
        revoke: false,
        changes,
      });
      state.tracks.unshift(master);
    }
    state.selectedTrackId = master.id;
    state.activeTurnId = turn.id;
    state.projectTitle = turn.title || state.projectTitle;
    if (turn.song && turn.song.bpm) {
      state.bpm = turn.song.bpm;
      engine.bpm = turn.song.bpm;
    }
    engine.setTracks(state.tracks);
  }

  async function addLocalAudioAsTrack(file, displayName) {
    try {
      const ref = await L4.audio.prepareReference(file, L4.audio.PEAK_BUCKETS);
      if (!ref.buffer) throw new Error('Audio konnte nicht dekodiert werden.');
      const blob = new Blob([ref.bytes], { type: ref.mime });
      const url = URL.createObjectURL(blob);
      const cleanName = String(displayName || file.name || 'Audiospur').replace(/\.[^.]+$/, '').slice(0, 40);
      const track = createTrackObject({
        name: cleanName,
        clipLabel: cleanName,
        kind: 'custom',
        color: 'var(--trk-custom)',
        status: 'ready',
        buffer: ref.buffer,
        peaks: ref.peaks,
        duration: ref.duration,
        audioUrl: url,
        ext: /mpeg|mp3/.test(ref.mime) ? 'mp3' : 'wav',
        revoke: true,
      });
      state.tracks.push(track);
      state.selectedTrackId = track.id;
      if (state.projectTitle === 'Unbenanntes Projekt') state.projectTitle = cleanName;
      engine.setTracks(state.tracks);
      renderAllViews();
      toast('Audiospur „' + cleanName + '“ in die Timeline geladen.');
    } catch (e) {
      toast(e && e.message ? e.message : 'Audiodatei konnte nicht geladen werden.');
    }
  }

  async function addSampleTrackToTimeline() {
    try {
      const melody = await L4.starters.sampleMelody();
      if (!melody.buffer) throw new Error('Beispiel-Melodie konnte nicht dekodiert werden.');
      const track = createTrackObject({
        name: 'Beispiel-Melodie',
        clipLabel: 'Beispiel-Melodie.mp3',
        kind: 'custom',
        color: 'var(--trk-inst)',
        status: 'ready',
        buffer: melody.buffer,
        peaks: melody.peaks,
        duration: melody.duration,
        audioUrl: melody.url,
        ext: 'mp3',
        revoke: false,
      });
      state.tracks.push(track);
      state.selectedTrackId = track.id;
      if (state.projectTitle === 'Unbenanntes Projekt') state.projectTitle = 'Beispiel-Session';
      engine.setTracks(state.tracks);
      renderAllViews();
      toast('Beispiel-Melodie als Spur geladen. Drücke Leertaste zum Abspielen!');
    } catch (e) {
      toast('Beispiel-Melodie konnte nicht geladen werden.');
    }
  }

  function openRenameTrackDialog(track) {
    const input = h('input', { class: 'input', type: 'text', value: track.name, maxlength: '48', 'aria-label': 'Spurname' });
    const save = () => {
      const val = input.value.trim();
      if (val) {
        track.name = val;
        if (track.kind === 'master') state.projectTitle = val;
        renderAllViews();
      }
      dlg.close();
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
    const dlg = openDialog({
      title: 'Spur umbenennen',
      body: [input],
      foot: [
        h('button', { class: 'btn borderless', type: 'button', onclick: () => dlg.close() }, 'Abbrechen'),
        h('button', { class: 'btn primary', type: 'button', onclick: save }, 'Speichern'),
      ],
    });
  }

  // ================================================================== LYRIA 4 AUSFÜHRUNG (SONG / EDIT / STEM)
  function applyPlanToTurn(turn, text, base) {
    if (!text || text === turn.planText) return;
    turn.planText = text;
    const parsed = L4.plan.parse(text);
    const song = base ? L4.plan.carryForward(parsed, base.song) : parsed;
    turn.song = song;
    turn.title = song.title || (base && base.title) || '';
    if (turn.title) state.projectTitle = turn.title;
    if (song.bpm) { state.bpm = song.bpm; engine.bpm = song.bpm; }
    if (state.inspectorTab === 'lyrics') renderInspector();
  }

  async function executeSongRequest(request) {
    if (state.running || state.recording) return;
    const userTurn = {
      id: nextId('u'), role: 'user', text: request.display, labels: request.labels,
      reference: request.reference ? { name: request.reference.name, url: request.reference.url, duration: request.reference.duration } : null,
      lyricLines: request.lyrics ? lyricLineCount(request.lyrics) : 0,
    };
    const modelTurn = {
      id: nextId('m'), role: 'model', status: 'running', startedAt: Date.now(),
      request, tag: request.tag, song: null, title: '', planText: '',
    };
    state.turns.push(userTurn, modelTurn);

    // Master-Spur in Status "generating" setzen oder anlegen
    let masterTrack = state.tracks.find((t) => t.kind === 'master');
    const prevMasterSnapshot = masterTrack ? Object.assign({}, masterTrack) : null;
    if (!masterTrack) {
      masterTrack = createTrackObject({
        name: request.kind === 'edit' ? (request.base.title || 'Master-Song') : 'Neuer Song',
        kind: 'master',
        color: 'var(--trk-master)',
        status: 'generating',
        startedAt: Date.now(),
        generatingLabel: request.kind === 'edit' ? 'Bearbeite Song mit Lyria 4…' : 'Komponiere Song mit Lyria 4…',
        statusHint: 'Songs mit Gesang dauern ca. 30–90 Sekunden',
      });
      state.tracks.unshift(masterTrack);
    } else {
      masterTrack.status = 'generating';
      masterTrack.startedAt = Date.now();
      masterTrack.generatingLabel = request.kind === 'edit' ? 'Wende Bearbeitung an…' : 'Komponiere neuen Song…';
      masterTrack.statusHint = 'Lyria 4 komponiert Songplan & Audio';
      masterTrack.error = null;
    }

    const controller = new AbortController();
    state.running = { controller, kind: 'song', trackId: masterTrack.id };
    state.selectedTrackId = masterTrack.id;
    state.inspectorTab = 'lyrics';
    engine.pause();
    renderAllViews();

    const base = request.kind === 'edit' ? request.base : null;
    try {
      const body = L4.api.buildBody({
        prompt: request.prompt,
        reference: request.reference ? { mime: request.reference.mime, b64: request.reference.b64 } : null,
        editToken: base && base.editToken ? base.editToken : null,
        format: state.settings.format,
      });
      const agg = await L4.api.generate(body, {
        signal: controller.signal,
        onUpdate: (a) => {
          applyPlanToTurn(modelTurn, a.text, base);
          if (modelTurn.title) {
            masterTrack.name = modelTurn.title;
            masterTrack.generatingLabel = 'Komponiere „' + modelTurn.title + '“…';
          }
        },
      });
      applyPlanToTurn(modelTurn, agg.text, base);
      const bytes = agg.bytes;
      const info = await L4.audio.analyse(bytes, L4.audio.PEAK_BUCKETS);
      const wav = L4.audio.readWav(bytes);
      const isMp3 = /mpeg|mp3/.test(agg.audioMime);
      modelTurn.audio = {
        url: URL.createObjectURL(new Blob([bytes], { type: agg.audioMime })),
        revoke: true,
        ext: isMp3 ? 'mp3' : 'wav',
        format: isMp3 ? 'MP3 · 48 kHz Stereo' : 'WAV' + (wav ? ' · ' + Math.round(wav.sampleRate / 1000) + ' kHz ' + (wav.channels === 2 ? 'Stereo' : 'Mono') : ''),
      };
      modelTurn.buffer = info.buffer;
      modelTurn.peaks = info.peaks;
      modelTurn.duration = info.duration;
      modelTurn.editToken = agg.editToken;
      modelTurn.userText = request.prompt;
      modelTurn.latencyMs = agg.latencyMs;
      modelTurn.modelVersion = agg.modelVersion;
      modelTurn.tokens = agg.tokens;
      modelTurn.status = 'done';
      if (!modelTurn.title) modelTurn.title = (base && base.title) || 'Unbenannter Song';
      if (agg.formatFallback) toast('WAV ist derzeit nicht aktiv – Song wurde als MP3 geladen.', 4500);

      upsertMasterTrackFromTurn(modelTurn);
      toast('„' + modelTurn.title + '“ ist fertig in der Timeline!');
    } catch (e) {
      const errObj = formatApiError(e, request);
      modelTurn.status = 'error';
      modelTurn.error = errObj;
      if (prevMasterSnapshot && prevMasterSnapshot.status === 'ready') {
        Object.assign(masterTrack, prevMasterSnapshot);
        toast(errObj.message, 4500);
      } else {
        masterTrack.status = 'error';
        masterTrack.error = errObj;
        masterTrack.retryFn = () => executeSongRequest(request);
      }
    } finally {
      state.running = null;
      Object.assign(state.composer, { action: latestEditableTurn() ? 'edit' : null, variant: null, template: null, scope: null });
      renderAllViews();
    }
  }

  /** Erzeugt einen KI-Stem über Lyria 4 und lädt ihn direkt als neue, synchronisierte Spur in die Timeline! */
  async function triggerStemExtraction(preset, customPrompt) {
    if (state.running || state.recording) return;
    const base = latestEditableTurn();
    if (!base || !base.editToken) {
      toast('Erzeuge zuerst einen Song mit Lyria 4, um Stems zu extrahieren.');
      return;
    }

    const stemKind = preset.id || 'custom';
    const stemName = preset.label || 'KI-Stem';
    const stemColor = preset.color || 'var(--trk-custom)';
    const prompt = customPrompt || preset.prompt;

    let track = state.tracks.find((t) => t.kind === stemKind && stemKind !== 'custom');
    if (!track) {
      track = createTrackObject({
        name: stemName,
        clipLabel: stemName + ' (KI-Stem)',
        kind: stemKind,
        color: stemColor,
        status: 'generating',
        startedAt: Date.now(),
        generatingLabel: 'Isoliere KI-Stem „' + stemName + '“…',
        statusHint: 'Lyria 4 trennt die Einzelspur',
      });
      state.tracks.push(track);
    } else {
      track.status = 'generating';
      track.startedAt = Date.now();
      track.generatingLabel = 'Aktualisiere KI-Stem „' + stemName + '“…';
      track.error = null;
    }

    const controller = new AbortController();
    state.running = { controller, kind: 'stem', trackId: track.id };
    state.selectedTrackId = track.id;
    engine.pause();
    renderAllViews();

    try {
      const body = L4.api.buildBody({
        prompt,
        reference: null,
        editToken: base.editToken,
        format: state.settings.format,
      });
      const agg = await L4.api.generate(body, { signal: controller.signal });
      const bytes = agg.bytes;
      const info = await L4.audio.analyse(bytes, L4.audio.PEAK_BUCKETS);
      const isMp3 = /mpeg|mp3/.test(agg.audioMime);
      const url = URL.createObjectURL(new Blob([bytes], { type: agg.audioMime }));

      Object.assign(track, {
        status: 'ready',
        buffer: info.buffer,
        peaks: info.peaks,
        duration: info.duration,
        audioUrl: url,
        ext: isMp3 ? 'mp3' : 'wav',
        revoke: true,
        error: null,
      });

      const readyStems = state.tracks.filter((t) => t.kind !== 'master' && t.kind !== 'custom' && t.status === 'ready');
      const master = state.tracks.find((t) => t.kind === 'master');
      if (readyStems.length === 1 && master && !master.mute) {
        master.mute = true;
        toast('KI-Stem „' + stemName + '“ geladen! Master-Spur wurde stummgeschaltet (M zum Vergleichen).', 4500);
      } else {
        toast('KI-Stem „' + stemName + '“ erfolgreich als Spur geladen!');
      }

      engine.setTracks(state.tracks);
    } catch (e) {
      const errObj = formatApiError(e, {});
      track.status = 'error';
      track.error = errObj;
      track.retryFn = () => triggerStemExtraction(preset, customPrompt);
      toast(errObj.message, 4000);
    } finally {
      state.running = null;
      renderAllViews();
    }
  }

  function formatApiError(e, request) {
    const known = e instanceof L4.api.ApiError;
    if (!known) return { kind: 'unknown', message: 'Etwas ist schiefgelaufen. Bitte versuche es erneut.' };
    if (e.kind === 'aborted') return { kind: 'aborted', message: 'Vorgang gestoppt.' };
    let message = e.message;
    if (e.kind === 'no_audio' && e.reason === 'PROHIBITED_CONTENT' && request.reference) {
      message = 'Diese Anfrage wurde blockiert. Audio-Referenzen mit Gesang werden noch nicht unterstützt – bitte nutze einen rein instrumentalen Clip.';
    }
    return { kind: e.kind, message, detail: e.kind === 'bad_request' ? e.detail : '' };
  }

  // ================================================================== COMPOSER DOCK
  function promptText() { return els.input.value.trim(); }
  function isComposerReady() {
    const c = state.composer;
    return !!(promptText() || (!c.action && c.lyrics));
  }

  function setPrompt(action, opts) {
    const o = opts || {};
    const c = state.composer;
    c.action = action;
    c.variant = o.variant || null;
    c.scope = action && A.SCOPED.has(action) && o.scope ? o.scope : null;
    c.template = action ? A.template(action, c.scope, c.variant) : null;
    let select = null;
    if (c.template) {
      const value = o.value || c.template.value;
      els.input.value = c.template.before + value + c.template.after;
      select = [c.template.before.length, c.template.before.length + value.length];
    } else if (!o.keepText) {
      els.input.value = '';
    }
    renderComposer();
    daw.renderArrangement(state);
    if (c.template || c.scope) pulsePrompt();
    if (!small.matches) {
      els.input.focus();
      if (select) els.input.setSelectionRange(select[0], select[1]);
    }
  }

  function onActionChip(a, anchor) {
    const c = state.composer;
    if (a.variants) {
      openMenu(anchor, a.variants.map((v) => ({
        label: v.label,
        onSelect: () => setPrompt(a.id, { variant: v.id }),
      })), { prefer: 'above' });
      return;
    }
    const own = !!promptText() && A.valueIn(c.template, els.input.value) === null;
    if (c.action === a.id && !c.scope) setPrompt(null, { keepText: own });
    else setPrompt(a.id, { keepText: own, value: c.action === a.id ? A.valueIn(c.template, els.input.value) : null });
  }

  function updateRunBtn() {
    if (!els.run) return;
    const running = !!state.running;
    const ready = !running && !state.recording && isComposerReady();
    els.run.disabled = !running && !ready;
  }

  function renderComposer() {
    const c = state.composer;
    const latest = latestEditableTurn();
    const running = !!state.running;
    if (!latest) { c.action = null; c.variant = null; c.template = null; c.scope = null; }

    const hadFocus = document.activeElement === els.input;
    clear(els.promptBox);

    if (state.recording) {
      const time = h('span', { class: 'mono', text: '0:00' });
      state.recording.onTick = (secs) => { time.textContent = fmt(secs); };
      els.promptBox.appendChild(h('div', { class: 'options-row' },
        h('span', { class: 'rec-dot' }),
        h('span', { text: 'Mikrofonaufnahme läuft' }),
        time,
        h('span', { class: 'grow' }),
        h('button', { class: 'btn xs borderless', type: 'button', onclick: () => stopRecording(false) }, 'Abbrechen'),
        h('button', { class: 'btn xs primary', type: 'button', onclick: () => stopRecording(true) }, icon('stop', 'xs'), 'Aufnahme übernehmen')));
    }

    if (!c.action && (c.reference || c.lyrics)) {
      const row = h('div', { class: 'attachments' });
      if (c.reference) {
        row.appendChild(referenceChip(c.reference, () => {
          preview.audio.pause();
          c.reference = null;
          renderComposer();
        }));
      }
      if (c.lyrics) {
        const n = lyricLineCount(c.lyrics);
        row.appendChild(h('span', { class: 'attachment plain' },
          icon('lyrics', 'xs'),
          h('button', { class: 'name', type: 'button', onclick: openLyricsDialog },
            'Songtext · ' + n + (n === 1 ? ' Zeile' : ' Zeilen')),
          h('button', { class: 'mini', type: 'button', 'aria-label': 'Songtext entfernen', onclick: () => { c.lyrics = ''; renderComposer(); } }, icon('close'))));
      }
      els.promptBox.appendChild(row);
    }

    els.input.placeholder = !latest
      ? 'Beschreibe deinen Song (Genre, Stimmung, Instrumente, Gesang, Thema)…'
      : !c.action
        ? 'Neuen Song beschreiben…'
        : c.action === 'edit'
          ? 'Änderung beschreiben (oder ziehe auf der Master-Wellenform einen Zeitbereich auf)…'
          : 'Wie soll „' + (latest.title || 'der Song') + '“ verändert werden?';
    els.promptBox.appendChild(els.input);

    const ownText = () => !!promptText() && A.valueIn(c.template, els.input.value) === null;
    const chips = latest ? h('div', { class: 'chip-row', role: 'group', 'aria-label': 'Modus und Bearbeitung' },
      h('button', {
        class: 'chip' + (!c.action ? ' on' : ''), type: 'button', disabled: running,
        onclick: () => { if (c.action) setPrompt(null, { keepText: ownText() }); },
      }, icon('music_note', 'xs'), 'Neuer Song'),
      h('span', { class: 'chip-sep', 'aria-hidden': 'true' }),
      A.LIST.map((a) => h('button', {
        class: 'chip' + (c.action === a.id ? ' on' : ''), type: 'button', disabled: running,
        'aria-haspopup': a.variants ? 'menu' : null,
        onclick: (e) => onActionChip(a, e.currentTarget),
      }, icon(a.icon, 'xs'), a.label, a.variants ? icon('keyboard_arrow_down', 'xs') : null))) : h('span', { class: 'grow' });

    const bar = h('div', { class: 'prompt-bar' },
      h('button', {
        class: 'btn-icon add-btn', type: 'button', 'aria-label': 'Audio oder Songtext hinzufügen',
        title: 'Audio, Mikrofon oder Songtext hinzufügen', 'aria-haspopup': 'menu',
        disabled: running || !!state.recording,
        onclick: (e) => openAddMenu(e.currentTarget),
      }, icon('add', 'sm')),
      chips);

    const isIsolateStem = latest && c.action === 'stems' && c.variant === 'isolate';
    const runLabel = running ? 'Stopp' : isIsolateStem ? 'Als Spur isolieren' : (latest && c.action) ? 'Anwenden' : 'Erzeugen';
    els.run = h('button', {
      class: 'run-btn' + (running ? ' stopping' : ''), type: 'button',
      onclick: () => (running ? stopActiveRun() : handleRunClick()),
    },
    running
      ? [icon('stop', 'xs fill'), h('span', { text: 'Stopp' })]
      : [h('span', { text: runLabel }), h('span', { class: 'kbd', 'aria-hidden': 'true' }, isMac ? '⌘↵' : 'Strg+↵')]);

    bar.appendChild(els.run);
    els.promptBox.appendChild(bar);
    els.promptBox.appendChild(h('div', { class: 'drop-overlay', 'aria-hidden': 'true' },
      h('div', { class: 'drop-title' }, icon('upload'), 'Instrumentalen Audio-Clip hier ablegen (WAV, MP3, M4A, OGG, FLAC)'),
      uploadDisclaimerEl()));

    updateRunBtn();
    autosize();
    if (hadFocus) els.input.focus();
    renderDockNote();
  }

  function renderDockNote() {
    clear(els.dockNote);
    els.dockNote.append('Songs enthalten ein SynthID-Wasserzeichen. Keine persönlichen oder sensiblen Daten eingeben.');
  }

  function handleRunClick() {
    if (state.running || state.recording || !isComposerReady()) return;
    const c = state.composer;
    const latest = latestEditableTurn();
    const details = promptText();

    // Spezialfall: "Stems -> Spur isolieren" fügt direkt eine neue Synchron-Spur hinzu!
    if (latest && c.action === 'stems' && c.variant === 'isolate') {
      const stemLabel = A.valueIn(c.template, details) || 'Isolierter Stem';
      const cap = stemLabel.charAt(0).toUpperCase() + stemLabel.slice(1);
      resetComposer();
      triggerStemExtraction({ id: 'custom', label: cap, color: 'var(--trk-custom)' }, details);
      return;
    }

    let request;
    if (latest && c.action) {
      if (!details) return;
      request = {
        kind: 'edit', prompt: details, display: details, base: latest,
        tag: A.tag(c.action, c.variant, A.valueIn(c.template, details)), labels: [],
      };
    } else {
      if (!details && !c.lyrics) return;
      const suffix = S.toPrompt(state.settings);
      const head = [suffix ? A.sentence(details) : details, suffix].filter(Boolean).join(' ');
      request = {
        kind: 'new',
        prompt: [head, c.lyrics ? 'Lyrics:\n' + c.lyrics : ''].filter(Boolean).join('\n\n'),
        display: details || 'Ein Song mit eigenem Songtext',
        labels: S.toLabels(state.settings),
        reference: c.reference,
        lyrics: c.lyrics,
        tag: '',
      };
    }
    resetComposer();
    executeSongRequest(request);
  }

  function stopActiveRun() {
    if (state.running) state.running.controller.abort();
  }

  function resetComposer() {
    preview.audio.pause();
    els.input.value = '';
    Object.assign(state.composer, { reference: null, lyrics: '', template: null, scope: null });
  }

  function applyStarter(starter) {
    Object.assign(state.composer, { action: null, variant: null, template: null, scope: null, lyrics: '', reference: null });
    els.input.value = starter.prompt;
    renderComposer();
    autosize();
    pulsePrompt();
    if (!small.matches) {
      els.input.focus();
      els.input.setSelectionRange(els.input.value.length, els.input.value.length);
    }
    if (starter.reference) useSampleMelodyAsReference();
  }

  // ================================================================== PLUS-MENÜ, UPLOAD, MIKROFON, SONGTEXT
  function openAddMenu(anchor) {
    const items = [
      { label: 'Referenz-Audio für KI hochladen', sub: 'Instrumentale Melodie oder Groove (ohne Gesang)', icon: 'upload', onSelect: () => els.filePicker.click() },
      { label: 'Audiospur in Timeline importieren', sub: 'WAV/MP3 direkt als eigene DAW-Spur laden', icon: 'library_music', onSelect: () => els.trackFilePicker.click() },
    ];
    if (L4.audio.canRecord()) {
      items.push({ label: 'Mikrofon aufnehmen', sub: 'Instrument oder Rhythmus einspielen (ohne Gesang)', icon: 'mic', onSelect: confirmAndRecord });
    }
    items.push({ label: 'Beispiel-Melodie als Referenz', sub: 'Kurze Melodie zum Ausprobieren anhängen', icon: 'graphic_eq', onSelect: useSampleMelodyAsReference });
    items.push({ label: state.composer.lyrics ? 'Songtext bearbeiten' : 'Eigenen Songtext schreiben', sub: 'Exakte Zeilen für den Gesang vorgeben', icon: 'lyrics', onSelect: openLyricsDialog });
    openMenu(anchor, items, { prefer: 'above', footer: uploadDisclaimerEl('menu-disclaimer') });
  }

  async function useSampleMelodyAsReference() {
    try {
      const melody = await L4.starters.sampleMelody();
      state.composer.reference = Object.assign({}, melody);
      Object.assign(state.composer, { action: null, variant: null, template: null, scope: null });
      renderComposer();
      pulsePrompt();
    } catch (e) {
      toast('Beispiel-Melodie konnte nicht geladen werden.');
    }
  }

  async function attachReferenceFile(file, name) {
    try {
      const ref = await L4.audio.prepareReference(file, L4.audio.PEAK_BUCKETS);
      const old = state.composer.reference;
      if (old && old.revoke) URL.revokeObjectURL(old.url);
      const blob = new Blob([ref.bytes], { type: ref.mime });
      const display = String(name || file.name || 'Audio-Clip').split(/[\\/]/).pop().slice(0, 64);
      state.composer.reference = {
        name: display, mime: ref.mime, b64: L4.audio.bytesToB64(ref.bytes),
        duration: ref.duration, peaks: ref.peaks, url: URL.createObjectURL(blob), revoke: true,
      };
      Object.assign(state.composer, { action: null, variant: null, template: null, scope: null });
      renderComposer();
      pulsePrompt();
    } catch (e) {
      toast(e && e.message ? e.message : 'Datei konnte nicht gelesen werden.');
    }
  }

  function confirmAndRecord() {
    if (state.micConsented) { startRecording(); return; }
    const dlg = openDialog({
      title: 'Mikrofon verwenden',
      body: [
        h('p', { text: 'Die Aufnahme erfolgt lokal im Browser und wird erst beim Klick auf „Erzeugen“ an die Gemini API gesendet.' }),
        h('p', { text: 'Bitte nimm instrumentale Melodien oder Rhythmen auf – Audio-Referenzen mit Gesang werden derzeit nicht unterstützt.' }),
        uploadDisclaimerEl(),
      ],
      foot: [
        h('button', { class: 'btn borderless', type: 'button', onclick: () => dlg.close() }, 'Abbrechen'),
        h('button', { class: 'btn primary', type: 'button', 'data-autofocus': true, onclick: () => { state.micConsented = true; dlg.close(); startRecording(); } }, 'Mikrofon erlauben'),
      ],
    });
  }

  async function startRecording() {
    try {
      const take = await L4.audio.startRecording();
      const rec = { take, startedAt: Date.now(), onTick: null };
      rec.timer = setInterval(() => {
        const secs = Math.floor((Date.now() - rec.startedAt) / 1000);
        if (rec.onTick) rec.onTick(secs);
        if (secs >= 120) stopRecording(true);
      }, 500);
      state.recording = rec;
      renderComposer();
    } catch (e) {
      toast('Mikrofon konnte nicht gestartet werden. Lade alternativ eine Audiodatei hoch.');
    }
  }

  async function stopRecording(keep) {
    const rec = state.recording;
    if (!rec) return;
    state.recording = null;
    clearInterval(rec.timer);
    if (!keep) { rec.take.cancel(); renderComposer(); return; }
    const blob = await rec.take.stop();
    renderComposer();
    await attachReferenceFile(blob, 'Mikrofon-Aufnahme');
  }

  function openLyricsDialog() {
    const area = h('textarea', {
      class: 'textarea', 'aria-label': 'Songtext', spellcheck: 'true', maxlength: '6000',
      placeholder: '[Strophe 1]\nStraßenlichter spiegeln sich im Regen\n\n[Refrain]\nWir fahren durch die Nacht, dem Morgen entgegen',
    });
    area.value = state.composer.lyrics;
    const save = () => {
      state.composer.lyrics = area.value.trim();
      if (state.composer.lyrics && state.composer.action) {
        Object.assign(state.composer, { action: null, variant: null, template: null, scope: null });
      }
      dlg.close();
      renderComposer();
      if (state.composer.lyrics) pulsePrompt();
      els.input.focus();
    };
    const dlg = openDialog({
      title: 'Eigenen Songtext vorgeben',
      body: [
        area,
        h('div', { class: 'field-help', text: 'Markiere Abschnitte mit [Strophe], [Refrain] oder [Bridge]. Mit [0:30] vor einer Zeile kannst du den Einsatz zeitlich platzieren.' }),
      ],
      foot: [
        h('button', { class: 'btn borderless', type: 'button', onclick: () => dlg.close() }, 'Abbrechen'),
        h('button', { class: 'btn primary', type: 'button', onclick: save }, state.composer.lyrics ? 'Speichern' : 'Songtext übernehmen'),
      ],
    });
  }

  // ================================================================== STUDIO-INSPECTOR (3 TABS)
  function setInspectorOpen(open) {
    state.inspectorOpen = open;
    els.inspector.classList.toggle('closed', !open);
    els.settingsScrim.classList.toggle('hidden', !(open && small.matches));
    els.settingsBtn.classList.toggle('on', open);
    els.settingsBtn.setAttribute('aria-expanded', String(open));
    if (open) els.inspector.removeAttribute('inert');
    else els.inspector.setAttribute('inert', '');
  }

  function renderInspector() {
    lyricLineBindings = [];
    clear(els.inspector);

    const tabs = h('div', { class: 'inspector-tabs', role: 'tablist' },
      [
        { id: 'settings', label: 'Parameter' },
        { id: 'lyrics', label: 'Songtext' },
        { id: 'history', label: 'Versionen' },
      ].map((tab) => h('button', {
        class: 'inspector-tab' + (state.inspectorTab === tab.id ? ' on' : ''),
        type: 'button', role: 'tab', 'aria-selected': String(state.inspectorTab === tab.id),
        onclick: () => { state.inspectorTab = tab.id; renderInspector(); },
      }, tab.label)));

    const head = h('div', { class: 'inspector-head' },
      tabs,
      h('button', { class: 'btn-icon sm', type: 'button', 'aria-label': 'Inspector schließen', title: 'Schließen', onclick: () => setInspectorOpen(false) }, icon('close', 'sm')));

    const body = h('div', { class: 'inspector-body' });
    if (state.inspectorTab === 'settings') renderSettingsTab(body);
    else if (state.inspectorTab === 'lyrics') renderLyricsTab(body);
    else renderHistoryTab(body);

    els.inspector.append(head, body);
  }

  function renderSettingsTab(body) {
    const s = state.settings;
    const update = (patch) => { Object.assign(s, patch); renderInspector(); };

    const seg = (items, val, onSel, label) => h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label },
      items.map((it) => h('button', {
        type: 'button', role: 'radio', class: it.id === val ? 'on' : '', 'aria-checked': String(it.id === val),
        onclick: () => onSel(it.id),
      }, it.label)));

    const select = (id, labelId, val, options, onChange) => {
      const cur = options.find((o) => o.id === val) || options[0];
      return h('button', {
        class: 'select-btn', id, type: 'button', role: 'combobox', 'aria-haspopup': 'listbox', 'aria-expanded': 'false', 'aria-labelledby': labelId,
        onclick: (e) => openSelect(e.currentTarget, options, val, onChange),
      }, h('span', { class: 'select-btn-label', text: cur ? cur.label : '' }), icon('expand_more', 'sm select-arrow'));
    };

    const sliderRow = (cfg, value, formatFn, onInput, label) => {
      const box = h('span', { class: 'value-box', text: formatFn(value) });
      const pct = (v) => ((v - cfg.min) / (cfg.max - cfg.min)) * 100 + '%';
      const input = h('input', {
        class: 'slider', type: 'range', min: String(cfg.min), max: String(cfg.max), step: String(cfg.step), value: String(value), 'aria-label': label,
        style: { '--fill': pct(value) },
        oninput: (e) => {
          const v = Number(e.target.value);
          e.target.style.setProperty('--fill', pct(v));
          box.textContent = formatFn(v);
          onInput(v);
        },
      });
      return h('div', { class: 'set-slider' }, input, box);
    };

    const autoOpt = [{ id: 'auto', label: 'Automatisch' }];

    body.append(
      h('div', { class: 'set' },
        h('div', { class: 'set-row' },
          h('span', { class: 'label', text: 'Songlänge' }),
          seg([{ id: 'auto', label: 'Auto' }, { id: 'custom', label: 'Manuell' }], s.length === 'auto' ? 'auto' : 'custom', (id) => update({ length: id === 'auto' ? 'auto' : S.LENGTH.initial }), 'Songlänge')),
        s.length !== 'auto' ? sliderRow(S.LENGTH, s.length, fmt, (v) => { s.length = v; }, 'Songlänge') : null),
      h('div', { class: 'set-divider' }),
      h('div', { class: 'set' },
        h('div', { class: 'set-row' },
          h('span', { class: 'label', id: 'lblVocals', text: 'Gesang' }),
          select('setVocals', 'lblVocals', s.vocals, S.VOCALS, (v) => update({ vocals: v })))),
      s.vocals !== 'instrumental' ? h('div', { class: 'set-divider' }) : null,
      s.vocals !== 'instrumental' ? h('div', { class: 'set' },
        h('div', { class: 'set-row' },
          h('span', { class: 'label', id: 'lblLang', text: 'Sprache' }),
          select('setLang', 'lblLang', s.language, autoOpt.concat(S.LYRIC_LANGUAGES), (v) => update({ language: v })))) : null,
      h('div', { class: 'set-divider' }),
      h('div', { class: 'set' },
        h('div', { class: 'set-row' },
          h('span', { class: 'label', text: 'Tempo (BPM)' }),
          seg([{ id: 'auto', label: 'Auto' }, { id: 'custom', label: 'Manuell' }], s.tempo === 'auto' ? 'auto' : 'custom', (id) => update({ tempo: id === 'auto' ? 'auto' : S.TEMPO.initial }), 'Tempo')),
        s.tempo !== 'auto' ? sliderRow(S.TEMPO, s.tempo, (v) => v + ' BPM', (v) => { s.tempo = v; state.bpm = v; engine.bpm = v; updateTransportUi(); }, 'Tempo in BPM') : null),
      h('div', { class: 'set-divider' }),
      h('div', { class: 'set' },
        h('div', { class: 'set-row' },
          h('span', { class: 'label', id: 'lblKey', text: 'Tonart' }),
          select('setKey', 'lblKey', s.key, autoOpt.concat(S.KEYS), (v) => update({ key: v }))),
        h('p', { class: 'set-help', text: 'Diese Parameter werden bei neuen Songs automatisch an deinen Prompt für Lyria 4 übergeben.' })),
      h('div', { class: 'set-divider' }),
      h('div', { class: 'set' },
        h('div', { class: 'set-row' },
          h('span', { class: 'label', text: 'KI-Ausgabeformat' }),
          seg(S.FORMATS, s.format, (id) => update({ format: id }), 'Ausgabeformat')),
        h('p', { class: 'set-help', text: 'MP3 lädt schneller. WAV liefert unkomprimiertes 48-kHz-Stereo-Audio. Der Studio-Mixdown exportiert immer als 48-kHz-WAV.' })),
      h('div', { class: 'set-divider' }),
      h('button', {
        class: 'btn sm', type: 'button', disabled: S.isDefault(s),
        onclick: () => { state.settings = S.initial(); renderInspector(); },
      }, icon('restart_alt', 'xs'), 'Standardwerte wiederherstellen'));
  }

  function renderLyricsTab(body) {
    const turn = activeMasterTurn();
    const song = turn && turn.song;
    if (!song || !song.sections.length) {
      body.appendChild(h('div', { class: 'insp-empty' },
        icon('lyrics'),
        h('span', { text: 'Noch kein Songplan vorhanden.' }),
        h('span', { class: 'set-help', text: 'Sobald Lyria 4 einen Song komponiert, erscheinen hier alle Abschnitte und synchronisierten Songtexte.' })));
      return;
    }

    const canEdit = !!(turn === latestEditableTurn() && !state.running);
    const dur = turn.duration || engine.totalDuration() || 0;

    if (song.caption) {
      body.appendChild(h('p', { class: 'set-help', text: song.caption }));
    }

    song.sections.forEach((sec, idx) => {
      const color = L4.dawUtil.sectionColor(sec.name, idx);
      const start = sec.startSec !== undefined ? sec.startSec : undefined;
      const end = sec.endSec !== undefined ? sec.endSec : (start !== undefined ? dur : undefined);
      const isFocused = state.selectedSection === idx;

      const block = h('div', { class: 'lyric-block' });
      block.appendChild(h('div', { class: 'lyric-sec-head' },
        h('button', {
          class: 'lyric-sec-btn', type: 'button',
          onclick: () => {
            if (start !== undefined) engine.seek(start, true);
            state.selectedSection = isFocused ? null : idx;
            renderAllViews();
          },
        },
        h('span', { class: 'stem-swatch', style: { background: color } }),
        h('span', { text: sec.name })),
        start !== undefined ? h('span', { class: 'lyric-sec-time', text: fmt(start) + (end ? '–' + fmt(end) : '') }) : null));

      if (sec.caption) block.appendChild(h('div', { class: 'lyric-caption', text: sec.caption }));

      if (sec.lines.length) {
        sec.lines.forEach((line) => {
          const timed = line.startSec !== undefined;
          const lineEl = timed
            ? h('button', { class: 'lyric-line timed', type: 'button', text: line.text, onclick: () => engine.seek(line.startSec, true) })
            : h('span', { class: 'lyric-line', text: line.text });
          if (timed) lyricLineBindings.push({ el: lineEl, line });
          block.appendChild(lineEl);
        });
      } else {
        block.appendChild(h('span', { class: 'set-help', text: 'Instrumental-Abschnitt' }));
      }

      if (canEdit) {
        const scopeObj = {
          sectionName: sec.name, sectionIndex: idx, start, end, color,
          firstLine: sec.lines.length ? sec.lines[0].text : '',
        };
        const act = (action) => () => {
          setPrompt(action, { scope: scopeObj });
        };
        block.appendChild(h('div', { class: 'lyric-actions' },
          h('button', { class: 'btn xs', type: 'button', onclick: act('edit') }, 'Bearbeiten'),
          sec.lines.length ? h('button', { class: 'btn xs', type: 'button', onclick: act('lyrics') }, 'Text neu') : null,
          h('button', { class: 'btn xs', type: 'button', onclick: act('restyle') }, 'Stil ändern'),
          start !== undefined && end > start ? h('button', {
            class: 'btn xs borderless', type: 'button',
            onclick: () => {
              engine.loopEnabled = true;
              engine.loopStart = start;
              engine.loopEnd = end;
              engine.seek(start, true);
              daw.renderArrangement(state);
            },
          }, icon('repeat', 'xs'), 'Loop') : null));
      }

      body.appendChild(block);
    });
    syncLiveLyricsHighlight();
  }

  function renderHistoryTab(body) {
    const modelTurns = state.turns.filter((t) => t.role === 'model' && t.status === 'done').slice().reverse();
    if (!modelTurns.length) {
      body.appendChild(h('div', { class: 'insp-empty' },
        icon('history'),
        h('span', { text: 'Noch keine Song-Versionen.' }),
        h('span', { class: 'set-help', text: 'Alle mit Lyria 4 erzeugten Takes und Bearbeitungen werden hier gesammelt und lassen sich jederzeit wieder als Master-Spur laden.' })));
      return;
    }

    modelTurns.forEach((turn, revIdx) => {
      const versionNum = modelTurns.length - revIdx;
      const isActive = state.activeTurnId === turn.id;
      const meta = ['V' + versionNum];
      if (turn.tag) meta.push(turn.tag);
      if (turn.duration) meta.push(fmt(turn.duration));
      if (turn.song && turn.song.bpm) meta.push(turn.song.bpm + ' BPM');

      const item = h('div', { class: 'version-item' + (isActive ? ' active' : '') },
        h('div', { class: 'version-head' },
          h('span', { class: 'version-title', text: turn.title || 'Unbenannter Song' }),
          h('span', { class: 'version-meta mono', text: isActive ? 'Aktiv' : 'V' + versionNum })),
        h('div', { class: 'version-meta', text: meta.join(' · ') }),
        turn.request && turn.request.display ? h('div', { class: 'version-prompt', text: turn.request.display }) : null,
        h('div', { class: 'version-actions' },
          !isActive ? h('button', {
            class: 'btn xs primary', type: 'button',
            onclick: () => {
              upsertMasterTrackFromTurn(turn);
              engine.seek(0, false);
              renderAllViews();
              toast('Version V' + versionNum + ' als aktive Master-Spur geladen.');
            },
          }, 'Als Master laden') : null,
          h('button', {
            class: 'btn xs', type: 'button',
            onclick: () => downloadUrl(turn.audio.url, slug(turn.title + '-v' + versionNum) + '.' + turn.audio.ext),
          }, icon('download', 'xs'), turn.audio.ext.toUpperCase()),
          h('button', {
            class: 'btn-icon sm', type: 'button', 'aria-label': 'Details', title: 'Technische Details',
            onclick: (e) => showTurnDetails(e.currentTarget, turn),
          }, icon('info', 'xs'))));
      body.appendChild(item);
    });
  }

  function showTurnDetails(anchor, turn) {
    const rows = [];
    const add = (k, v) => { if (v) rows.push(h('dt', { text: k }), h('dd', { text: v })); };
    add('Modell', turn.modelVersion || L4.api.cfg.model);
    add('Länge', turn.duration ? fmt(turn.duration) : '');
    add('Format', turn.audio && turn.audio.format);
    add('Dauer', turn.latencyMs ? Math.round(turn.latencyMs / 1000) + ' Sek.' : '');
    add('Tokens', turn.tokens ? turn.tokens.toLocaleString('de-DE') : '');
    add('Wasserzeichen', 'SynthID');
    L4.ui.openPopover(anchor, h('dl', { class: 'details' }, rows), { prefer: 'end' });
  }

  // ================================================================== MIXDOWN EXPORT, CODE, NEUES PROJEKT, THEME
  async function handleExportMixdown() {
    if (state.exporting || engine.totalDuration() <= 0) return;
    state.exporting = true;
    updateTransportUi();
    toast('Rendere Multi-Track-Mixdown (48 kHz Stereo WAV inkl. Effekte)…');
    try {
      const wavBlob = await engine.exportMixdownWav();
      downloadBlob(wavBlob, slug(state.projectTitle) + '-studio-mix.wav');
      toast('Studio-Mixdown erfolgreich als WAV exportiert!');
    } catch (e) {
      toast(e && e.message ? e.message : 'Export fehlgeschlagen.');
    } finally {
      state.exporting = false;
      updateTransportUi();
    }
  }

  function openCodeDialog() {
    const c = state.composer;
    const latest = latestEditableTurn();
    const editing = !!(latest && c.action);
    let prompt;
    if (editing) prompt = promptText();
    else {
      const suffix = S.toPrompt(state.settings);
      const head = [suffix ? A.sentence(els.input.value) : els.input.value.trim(), suffix].filter(Boolean).join(' ');
      prompt = [head, c.lyrics ? 'Lyrics:\n' + c.lyrics : ''].filter(Boolean).join('\n\n');
    }
    const input = {
      model: L4.api.cfg.model, format: state.settings.format, prompt,
      reference: !editing && c.reference ? { mime: c.reference.mime } : null,
      previous: editing ? { userText: latest.userText || 'Ursprünglicher Song-Prompt' } : null,
    };
    let lang = L4.code.LANGS[0];
    const codeEl = h('pre', { class: 'code', tabindex: '0' });
    const copyBtn = h('button', {
      class: 'btn sm code-copy', type: 'button',
      onclick: async () => {
        const ok = await L4.ui.copyText(codeEl.textContent);
        toast(ok ? 'Code in die Zwischenablage kopiert.' : 'Bitte markierten Code mit Strg/⌘+C kopieren.');
      },
    }, icon('content_copy', 'xs'), 'Kopieren');
    const tabs = h('div', { class: 'tabs', role: 'tablist' });
    const paint = () => {
      codeEl.textContent = lang.build(input);
      Array.from(tabs.children).forEach((t) => {
        const on = t.dataset.key === lang.id;
        t.classList.toggle('on', on);
        t.setAttribute('aria-selected', String(on));
      });
    };
    L4.code.LANGS.forEach((l) => tabs.appendChild(h('button', {
      class: 'tab', type: 'button', role: 'tab', dataset: { key: l.id },
      onclick: () => { lang = l; paint(); },
    }, l.label)));
    paint();

    openDialog({
      title: 'API-Code anzeigen', wide: true, extra: tabs,
      body: [
        h('p', {
          text: editing
            ? 'Diese Bearbeitung als direkter Lyria-4-API-Aufruf inklusive Übergabe des vorherigen Songs.'
            : 'Dein aktueller Prompt und die Song-Einstellungen als Lyria-4-API-Aufruf.',
        }),
        h('div', { class: 'code-wrap' }, codeEl, copyBtn),
      ],
    });
  }

  function resetProject() {
    if (state.running) state.running.controller.abort();
    engine.stop();
    state.tracks.forEach((t) => { if (t.revoke && t.audioUrl) URL.revokeObjectURL(t.audioUrl); });
    state.turns.forEach((t) => { if (t.audio && t.audio.revoke) URL.revokeObjectURL(t.audio.url); });
    state.tracks = [];
    state.turns = [];
    state.activeTurnId = null;
    state.selectedTrackId = null;
    state.selectedSection = null;
    state.projectTitle = 'Unbenanntes Projekt';
    state.bpm = 120;
    engine.bpm = 120;
    engine.loopEnabled = false;
    engine.loopStart = 0;
    engine.loopEnd = 0;
    engine.setTracks([]);
    resetComposer();
    Object.assign(state.composer, { action: null, variant: null, template: null, scope: null });
    renderAllViews();
  }

  function confirmNewProject() {
    if (!state.tracks.length) { resetProject(); return; }
    const dlg = openDialog({
      title: 'Neues Studio-Projekt starten?',
      body: [h('p', { text: 'Alle aktuellen Spuren, Stems und Song-Versionen werden geleert. Exportiere vorher deinen Mixdown, wenn du ihn behalten möchtest.' })],
      foot: [
        h('button', { class: 'btn borderless', type: 'button', onclick: () => dlg.close() }, 'Abbrechen'),
        h('button', { class: 'btn primary', type: 'button', 'data-autofocus': true, onclick: () => { dlg.close(); resetProject(); } }, 'Neues Projekt'),
      ],
    });
  }

  function applyTheme(nextTheme) {
    const t = nextTheme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', t);
    try { localStorage.setItem('l4_studio_theme', t); } catch (e) { /* ignore */ }
    const isDark = t === 'dark';
    els.themeBtn.querySelector('.icon').textContent = isDark ? 'light_mode' : 'dark_mode';
    els.themeBtn.setAttribute('aria-label', isDark ? 'Hellen Studio-Modus aktivieren' : 'Dunklen Studio-Modus aktivieren');
    els.themeBtn.setAttribute('title', isDark ? 'Heller Modus' : 'Dunkler Modus');
    return t;
  }

  // ================================================================== EVENT-VERKABELUNG
  els.btnPlay.addEventListener('click', () => { preview.audio.pause(); engine.togglePlay(); });
  els.btnStop.addEventListener('click', () => { engine.stop(); });
  els.btnRewind.addEventListener('click', () => { engine.seek(0, false); });
  els.btnLoop.addEventListener('click', () => {
    engine.loopEnabled = !engine.loopEnabled;
    if (engine.loopEnabled && engine.loopEnd <= engine.loopStart) {
      const dur = engine.totalDuration();
      if (dur > 0) { engine.loopStart = 0; engine.loopEnd = dur; }
    }
    daw.renderArrangement(state);
    updateTransportUi();
  });
  els.btnMetronome.addEventListener('click', () => {
    engine.metronomeEnabled = !engine.metronomeEnabled;
    updateTransportUi();
    toast(engine.metronomeEnabled ? 'Metronom aktiviert (' + state.bpm + ' BPM)' : 'Metronom deaktiviert');
  });
  els.bpmInput.addEventListener('change', () => {
    const v = Math.max(40, Math.min(220, Math.round(Number(els.bpmInput.value) || 120)));
    state.bpm = v;
    engine.bpm = v;
    els.bpmInput.value = String(v);
    daw.renderArrangement(state);
    updateTransportUi();
  });

  els.exportMixBtn.addEventListener('click', handleExportMixdown);
  els.getCode.addEventListener('click', openCodeDialog);
  els.newBtn.addEventListener('click', confirmNewProject);
  els.settingsBtn.addEventListener('click', () => setInspectorOpen(!state.inspectorOpen));
  els.settingsScrim.addEventListener('click', () => setInspectorOpen(false));

  let currentTheme = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  applyTheme(currentTheme);
  els.themeBtn.addEventListener('click', () => {
    currentTheme = applyTheme(currentTheme === 'dark' ? 'light' : 'dark');
  });

  els.input.addEventListener('input', () => {
    autosize();
    updateRunBtn();
    const c = state.composer;
    if (c.scope && !els.input.value.includes(A.scopeLabel(c.scope))) {
      c.scope = null;
      daw.renderArrangement(state);
    }
  });
  els.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (!state.running) handleRunClick();
    }
  });

  els.filePicker.addEventListener('change', () => {
    const file = els.filePicker.files && els.filePicker.files[0];
    els.filePicker.value = '';
    if (file) attachReferenceFile(file);
  });
  els.trackFilePicker.addEventListener('change', () => {
    const file = els.trackFilePicker.files && els.trackFilePicker.files[0];
    els.trackFilePicker.value = '';
    if (file) addLocalAudioAsTrack(file);
  });

  // Drag & Drop auf Composer
  let dragDepth = 0;
  els.promptBox.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault(); dragDepth++; els.promptBox.classList.add('dragging');
  });
  els.promptBox.addEventListener('dragover', (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault(); els.promptBox.classList.add('dragging');
  });
  els.promptBox.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) els.promptBox.classList.remove('dragging');
  });
  els.promptBox.addEventListener('drop', (e) => {
    dragDepth = 0;
    els.promptBox.classList.remove('dragging');
    if (!e.dataTransfer || !e.dataTransfer.files.length) return;
    e.preventDefault();
    if (!state.running) attachReferenceFile(e.dataTransfer.files[0]);
  });

  // Globale DAW-Tastenkürzel
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.inspectorOpen && small.matches) { setInspectorOpen(false); return; }
    const tag = (e.target && e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || (e.target && e.target.isContentEditable)) return;
    if (e.code === 'Space') {
      if (engine.totalDuration() > 0) { e.preventDefault(); preview.audio.pause(); engine.togglePlay(); }
    } else if (e.key === 'Home') {
      if (engine.totalDuration() > 0) { e.preventDefault(); engine.seek(0, false); }
    } else if (e.key === 'l' || e.key === 'L') {
      e.preventDefault(); els.btnLoop.click();
    } else if (e.key === 'm' || e.key === 'M') {
      e.preventDefault(); els.btnMetronome.click();
    }
  });

  window.addEventListener('resize', () => {
    if (state.tracks.length) daw.renderArrangement(state);
  });
  small.addEventListener('change', () => {
    setInspectorOpen(small.matches ? false : state.inspectorOpen);
  });

  // Initialisierung
  if (small.matches) state.inspectorOpen = false;
  setInspectorOpen(state.inspectorOpen);
  renderAllViews();

  L4.app = { state, engine, applyStarter, resetProject };
})();
