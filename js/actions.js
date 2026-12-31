/* Lyria 4 Studio 2.0 — Bearbeitungs-Prompts, Stem-Vorlagen & Song-Einstellungen (Deutsch).
 * Classic script. Exposes window.L4.actions and window.L4.settings.
 */
(function () {
  const L4 = (window.L4 = window.L4 || {});
  const fmt = (s) => L4.plan.formatTime(s);

  const LIST = [
    { id: 'edit', label: 'Bearbeiten', icon: 'edit' },
    { id: 'extend', label: 'Erweitern', icon: 'arrow_range' },
    { id: 'restyle', label: 'Stil ändern', icon: 'palette' },
    { id: 'lyrics', label: 'Songtext', icon: 'lyrics' },
    { id: 'translate', label: 'Übersetzen', icon: 'translate' },
    { id: 'stems', label: 'Stems', icon: 'instant_mix', variants: [
      { id: 'isolate', label: 'Spur isolieren (als Stem laden)' },
      { id: 'remove', label: 'Instrument / Spur entfernen' },
      { id: 'add', label: 'Instrument hinzufügen' },
      { id: 'swap', label: 'Instrument ersetzen' },
    ] },
  ];

  /** Ein-Klick-Stem-Presets für die DAW-Spurleiste. */
  const QUICK_STEMS = [
    { id: 'vocal', label: 'Gesang', color: 'var(--trk-vocal)',
      prompt: 'Isolate only the lead and backing vocals from this song and return them completely dry/clean with no instruments or drums. Keep exact timing and phrasing.' },
    { id: 'drums', label: 'Drums', color: 'var(--trk-drums)',
      prompt: 'Isolate only the drums and percussion from this song and return them with nothing else. Keep exact tempo and timing.' },
    { id: 'bass', label: 'Bass', color: 'var(--trk-bass)',
      prompt: 'Isolate only the bass line from this song and return it with nothing else. Keep exact tempo and timing.' },
    { id: 'instrumental', label: 'Instrumente', color: 'var(--trk-inst)',
      prompt: 'Isolate the melodic instruments (guitars, keys, synths, strings) without vocals or drums. Keep exact tempo and timing.' },
  ];

  const SCOPED = new Set(['edit', 'restyle', 'lyrics']);

  function scopeLabel(scope) {
    if (!scope) return '';
    if (scope.sectionName) return 'Abschnitt „' + scope.sectionName + '“';
    return fmt(scope.start) + ' bis ' + fmt(scope.end);
  }

  function anchor(scope) {
    if (!scope || !scope.sectionName) return '';
    const line = String(scope.firstLine || '').replace(/["\u201c\u201d]/g, "'").replace(/\s+/g, ' ').trim().slice(0, 80);
    if (line) return ' (Beginn: „' + line + '“)';
    if (scope.start !== undefined && scope.end !== undefined && scope.end > scope.start) return ' (' + fmt(scope.start) + ' bis ' + fmt(scope.end) + ')';
    return '';
  }

  function sentence(text) {
    const t = String(text || '').trim();
    if (!t) return '';
    return /[.!?…]$/.test(t) ? t : t + '.';
  }

  function template(action, scope, variant) {
    const where = SCOPED.has(action) && scope ? scopeLabel(scope) + anchor(scope) : '';
    switch (action) {
      case 'edit':
        if (!where) return null;
        return { before: 'Ändere nur ' + where + ': ', value: 'ruhiger, intimer und mit weniger Schlagzeug', after: '. Lasse den Rest des Songs unverändert.' };
      case 'extend':
        return { before: 'Erweitere den Song am Ende um ca. ', value: '30 Sekunden', after: '. Füge einen finalen Refrain und ein sanftes Outro hinzu. Lasse alles davor unverändert.' };
      case 'restyle':
        if (where) return { before: 'Ändere den Musikstil nur in ' + where + ' zu ', value: 'Lo-Fi Hip-Hop', after: '. Lasse den Rest des Songs unverändert.' };
        return { before: 'Arrangiere den gesamten Song neu im Stil ', value: 'Lo-Fi Hip-Hop', after: '. Behalte Melodie und Songtext bei.' };
      case 'lyrics': {
        const value = 'ein nächtlicher Spaziergang am Meer';
        if (scope && scope.sectionName) {
          return { before: 'Schreibe den Songtext in ' + scopeLabel(scope) + anchor(scope) + ' neu, sodass er handelt von: ', value, after: '. Behalte Melodie und alle anderen Abschnitte unverändert bei.' };
        }
        if (where) return { before: 'Schreibe den Songtext von ' + where + ' neu, sodass er handelt von: ', value, after: '. Behalte Melodie und den Rest des Songs unverändert bei.' };
        return { before: 'Schreibe den gesamten Songtext neu über ', value, after: '. Behalte Melodie und Arrangement bei.' };
      }
      case 'translate':
        return { before: 'Übersetze den Songtext ins ', value: 'Englische', after: ' und singe den gesamten Song in dieser Sprache. Behalte Melodie, Stimme und Arrangement bei.' };
      case 'stems':
        if (variant === 'remove') return { before: 'Entferne ', value: 'das Schlagzeug', after: ' aus dem Song. Lasse alle anderen Spuren unverändert.' };
        if (variant === 'add') return { before: 'Füge ', value: 'warme Streicher', after: ' zum Song hinzu. Lasse alles andere unverändert.' };
        if (variant === 'swap') return { before: 'Ersetze ', value: 'den Bass durch einen analogen Synth-Bass', after: '. Lasse alles andere unverändert.' };
        return { before: 'Isoliere ausschließlich ', value: 'den Gesang', after: ' und gib nur diese Einzelspur zurück, mit exaktem Timing.' };
      default:
        return null;
    }
  }

  function valueIn(t, text) {
    if (!t) return null;
    const s = String(text || '').trim();
    if (!s.startsWith(t.before)) return null;
    const end = s.indexOf(t.after, t.before.length);
    if (end < 0) return null;
    const value = s.slice(t.before.length, end).trim();
    return value || null;
  }

  const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const short = (s) => (s && s.length <= 24 ? s : '');

  function tag(action, variant, value) {
    const v = short(value);
    switch (action) {
      case 'edit': return 'Bearbeitet';
      case 'extend': return 'Erweitert';
      case 'restyle': return v ? capital(v) : 'Neuer Stil';
      case 'lyrics': return 'Neuer Text';
      case 'translate': return v ? capital(v) : 'Übersetzt';
      case 'stems':
        if (!v || variant === 'swap') return 'Stems';
        if (variant === 'remove') return 'Ohne ' + v;
        if (variant === 'add') return '+ ' + capital(v);
        return 'Stem: ' + capital(v);
      default: return '';
    }
  }

  L4.actions = { LIST, QUICK_STEMS, SCOPED, template, valueIn, tag, scopeLabel, sentence };

  // ------------------------------------------------------------------ Song-Einstellungen
  const VOCALS = [
    { id: 'auto', label: 'Automatisch' },
    { id: 'female', label: 'Weiblicher Gesang', prompt: 'Female lead vocal.' },
    { id: 'male', label: 'Männlicher Gesang', prompt: 'Male lead vocal.' },
    { id: 'duet', label: 'Duett', prompt: 'A duet between two singers who trade lines.' },
    { id: 'instrumental', label: 'Instrumental', prompt: 'Instrumental, no vocals.' },
  ];

  const LYRIC_LANGUAGES = [
    { id: 'German', label: 'Deutsch' },
    { id: 'English', label: 'Englisch' },
    { id: 'Spanish', label: 'Spanisch' },
    { id: 'French', label: 'Französisch' },
    { id: 'Italian', label: 'Italienisch' },
    { id: 'Portuguese', label: 'Portugiesisch' },
    { id: 'Japanese', label: 'Japanisch' },
    { id: 'Korean', label: 'Koreanisch' },
    { id: 'Hindi', label: 'Hindi' },
    { id: 'Arabic', label: 'Arabisch' },
  ];

  const NOTES = ['C', 'Cis', 'D', 'Es', 'E', 'F', 'Fis', 'G', 'As', 'A', 'B', 'H'];
  const NOTES_EN = ['C', 'C sharp', 'D', 'E flat', 'E', 'F', 'F sharp', 'G', 'A flat', 'A', 'B flat', 'B'];
  const KEYS = NOTES.map((n, i) => ({ id: NOTES_EN[i] + ' major', label: n + '-Dur' }))
    .concat(NOTES.map((n, i) => ({ id: NOTES_EN[i] + ' minor', label: n.toLowerCase() + '-Moll' })));

  const LENGTH = { min: 45, max: 300, step: 15, initial: 120 };
  const TEMPO = { min: 40, max: 200, step: 1, initial: 118 };

  function initial() {
    return { length: 'auto', vocals: 'auto', language: 'German', tempo: 'auto', key: 'auto', format: 'mp3' };
  }

  function isDefault(s) {
    const d = initial();
    return Object.keys(d).every((k) => s[k] === d[k]);
  }

  function lengthWords(secs) {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    const parts = [];
    if (m) parts.push(m + (m === 1 ? ' minute' : ' minutes'));
    if (s) parts.push(s + ' seconds');
    return parts.join(' ');
  }

  function toPrompt(s) {
    const out = [];
    if (s.length !== 'auto') out.push('About ' + lengthWords(s.length) + ' long.');
    const vocal = VOCALS.find((v) => v.id === s.vocals);
    if (vocal && vocal.prompt) out.push(vocal.prompt);
    if (s.language !== 'auto' && s.vocals !== 'instrumental') out.push('Lyrics in ' + s.language + '.');
    if (s.tempo !== 'auto') out.push(s.tempo + ' BPM.');
    if (s.key !== 'auto') out.push('In ' + s.key + '.');
    return out.join(' ');
  }

  function toLabels(s) {
    const out = [];
    if (s.length !== 'auto') out.push(fmt(s.length));
    const vocal = VOCALS.find((v) => v.id === s.vocals);
    if (vocal && vocal.id !== 'auto') out.push(vocal.label);
    if (s.language !== 'auto' && s.vocals !== 'instrumental') {
      const lang = LYRIC_LANGUAGES.find((l) => l.id === s.language);
      out.push(lang ? lang.label : s.language);
    }
    if (s.tempo !== 'auto') out.push(s.tempo + ' BPM');
    if (s.key !== 'auto') {
      const k = KEYS.find((x) => x.id === s.key);
      out.push(k ? k.label : s.key);
    }
    return out;
  }

  const FORMATS = [{ id: 'mp3', label: 'MP3' }, { id: 'wav', label: 'WAV' }];

  L4.settings = { VOCALS, LYRIC_LANGUAGES, KEYS, LENGTH, TEMPO, FORMATS, initial, isDefault, toPrompt, toLabels };
})();
