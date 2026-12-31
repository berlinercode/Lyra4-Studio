/* Lyria 4 Studio 2.0 — Songplan-Parser (unterstützt Deutsch & Englisch).
 * Classic script. Exposes window.L4.plan.
 */
(function () {
  const L4 = (window.L4 = window.L4 || {});

  const TIME = '(\\d+):(\\d{2}(?:\\.\\d+)?)';
  const SECTION_HEADING_RE = /^#{2,}\s+(.+)$/;
  const TOP_TITLE_RE = /^#\s+(.+)$/;
  const QUOTE_RE = /^>\s?(.*)$/;
  const RANGE_SUFFIX_RE = new RegExp('\\[' + TIME + '(?:\\s*-\\s*' + TIME + ')?\\]$');
  const LEADING_RANGE_RE = new RegExp('^\\[' + TIME + '(?:\\s*-\\s*' + TIME + ')?\\]\\s*(.*)$');
  const METADATA_RE = /^([a-z][a-z0-9_]*)\s*:\s*(.*)$/i;
  const NUMERIC_OR_BOOL_RE = /^(?:true|false|-?\d+(?:\.\d+)?)$/i;
  const REFERENCE_RE = /^ref(?:[ _]?\d+)?\s*:/i;
  const OUTER_FENCE_START_RE = /^`{3,}[a-zA-Z0-9_-]*[ \t]*(?:\r?\n)?/;
  const PLACEHOLDER_RE = /<(?:silence|instrumental)>|\{\{\d+(?:-\d+)?\}\}/gi;
  const UNCHANGED_LYRICS_RE = /<unchanged_lyrics>/i;
  const SAME_AS_BEFORE_RE =
    /^[\[(<]?\s*(?:same|unchanged|unverändert|no changes?|keine Änderungen?)(?:\s+(?:as\s+)?(?:before|above|previous(?:ly)?|the original|original|the previous (?:version|song)|verse\s*\d*|chorus|strophe\s*\d*|refrain))?\s*[.!]?\s*[\])>]?$/i;
  const KEY_NAMES = new Set(['key', 'musical_key', 'tonart']);
  const INTERNAL_NAMES = new Set(['chunk_mask', 'ref']);

  function toSeconds(m, s) {
    return m === undefined || s === undefined ? undefined : Number(m) * 60 + Number(s);
  }

  const CHANGE_RE = new RegExp('([A-Z_]+)\\s*\\[' + TIME + '\\s*-\\s*' + TIME + '\\]', 'g');

  function readChanges(value) {
    const out = [];
    let m;
    CHANGE_RE.lastIndex = 0;
    while ((m = CHANGE_RE.exec(value)) !== null) {
      if (m[1] === 'COPY') continue;
      out.push({ kind: m[1], start: toSeconds(m[2], m[3]), end: toSeconds(m[4], m[5]) });
    }
    return out;
  }

  function stripCodeFences(markdown) {
    const trimmed = String(markdown || '').trim();
    if (!trimmed.startsWith('```') || !trimmed.endsWith('```')) return trimmed;
    return trimmed.replace(OUTER_FENCE_START_RE, '').replace(/`+$/, '').trim();
  }

  function empty() {
    return {
      title: '', caption: '', bpm: undefined, musicalKey: undefined, durationSecs: undefined,
      isInstrumental: false, hasUnchangedLyrics: false, sections: [], hasLyrics: false, isTimed: false, changes: [],
    };
  }

  function parse(markdown) {
    const text = stripCodeFences(markdown);
    if (!text) return empty();

    let title = '';
    const captionParts = [];
    let bpm, musicalKey, durationSecs;
    let isInstrumental = false;
    let hasUnchangedLyrics = false;
    let changes = [];
    const sections = [];
    let current;

    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;

      const sectionMatch = SECTION_HEADING_RE.exec(line);
      if (sectionMatch) {
        const heading = sectionMatch[1].trim();
        const range = RANGE_SUFFIX_RE.exec(heading);
        current = {
          name: (range ? heading.slice(0, range.index) : heading).trim() || 'Abschnitt ' + (sections.length + 1),
          startSec: range ? toSeconds(range[1], range[2]) : undefined,
          endSec: range ? toSeconds(range[3], range[4]) : undefined,
          captionParts: [], lines: [], unchangedLyrics: false, unchanged: false,
        };
        sections.push(current);
        continue;
      }

      const titleMatch = TOP_TITLE_RE.exec(line);
      if (titleMatch) {
        const candidate = titleMatch[1].trim();
        if (candidate && !/^(?:untitled(?:\s+song)?|unbenannt(?:er\s+song)?)$/i.test(candidate)) title = title || candidate;
        continue;
      }

      const quoteMatch = QUOTE_RE.exec(line);
      if (quoteMatch) {
        const quoted = quoteMatch[1].trim();
        if (REFERENCE_RE.test(quoted)) continue;
        const metadata = METADATA_RE.exec(quoted);
        if (metadata) {
          const name = metadata[1].toLowerCase();
          const value = metadata[2].trim();
          if (!current && KEY_NAMES.has(name) && value) { musicalKey = value; continue; }
          if (NUMERIC_OR_BOOL_RE.test(value) || INTERNAL_NAMES.has(name)) {
            if (!current) {
              const numeric = Number(value);
              if (name === 'bpm' && numeric > 0) bpm = Math.round(numeric);
              else if ((name === 'duration_secs' || name === 'duration') && numeric > 0) durationSecs = numeric;
              else if (name === 'is_instrumental') isInstrumental = value.toLowerCase() === 'true';
              else if (name === 'is_unchanged_lyrics') hasUnchangedLyrics = value.toLowerCase() === 'true';
              else if (name === 'chunk_mask') changes = readChanges(value);
            }
            continue;
          }
        }
        if (quoted && SAME_AS_BEFORE_RE.test(quoted)) { if (current) current.unchanged = true; }
        else if (quoted) (current ? current.captionParts : captionParts).push(quoted);
        continue;
      }

      if (!current) continue;
      if (UNCHANGED_LYRICS_RE.test(line) || SAME_AS_BEFORE_RE.test(line)) {
        hasUnchangedLyrics = true;
        current.unchangedLyrics = true;
        continue;
      }
      const timed = LEADING_RANGE_RE.exec(line);
      const lyricText = (timed ? timed[5] : line).replace(PLACEHOLDER_RE, '').replace(/\s{2,}/g, ' ').trim();
      if (!lyricText) continue;
      current.lines.push({
        text: lyricText,
        startSec: timed ? toSeconds(timed[1], timed[2]) : undefined,
        endSec: timed ? toSeconds(timed[3], timed[4]) : undefined,
      });
    }

    const resolved = sections.map((s, i) => ({
      name: s.name,
      startSec: s.startSec,
      endSec: s.endSec !== undefined ? s.endSec : (sections[i + 1] ? sections[i + 1].startSec : undefined),
      caption: s.captionParts.join(' '),
      lines: s.lines,
      unchangedLyrics: s.unchangedLyrics,
      unchanged: s.unchanged,
    }));

    return {
      title, caption: captionParts.join(' '), bpm, musicalKey, durationSecs, isInstrumental, hasUnchangedLyrics, changes,
      sections: resolved,
      hasLyrics: resolved.some((s) => s.lines.length > 0),
      isTimed: resolved.length > 0 && resolved.every((s) => s.startSec !== undefined),
    };
  }

  const UNSUNG_NAME_RE = /intro|outro|interlude|instrumental|solo|break|coda|ending|vorspiel|nachspiel|zwischenspiel/i;

  function matchByName(next, previous) {
    const seen = new Map();
    const out = [];
    for (const section of next.sections) {
      const key = section.name.toLowerCase();
      const occurrence = seen.get(key) || 0;
      seen.set(key, occurrence + 1);
      const index = previous.sections.map((p, i) => (p.name.toLowerCase() === key ? i : -1)).filter((i) => i >= 0)[occurrence];
      if (index === undefined) return null;
      out.push([index]);
    }
    return out;
  }

  function matchByOrder(next, previous, needs) {
    const sung = previous.sections.map((s, i) => (s.lines.length ? i : -1)).filter((i) => i >= 0);
    const out = next.sections.map(() => []);
    const changed = next.sections.map((s, i) => !needs[i] && (s.lines.length > 0 || (!s.unchanged && !!s.caption)));
    const first = changed.indexOf(true);
    const last = changed.lastIndexOf(true);
    const wanted = needs.map((n, i) => (n ? i : -1)).filter((i) => i >= 0);

    if (first < 0) {
      wanted.forEach((sectionIndex, k) => {
        if (k >= sung.length) return;
        out[sectionIndex] = k === wanted.length - 1 ? sung.slice(k) : [sung[k]];
      });
      return out;
    }
    let lo = 0;
    let hi = sung.length - 1;
    for (let i = 0; i < first; i++) if (needs[i] && lo <= hi) out[i] = [sung[lo++]];
    for (let i = next.sections.length - 1; i > last; i--) if (needs[i] && lo <= hi) out[i] = [sung[hi--]];
    for (let i = first; i <= last; i++) {
      const s = next.sections[i];
      if (needs[i]) { if (lo <= hi) out[i] = [sung[lo++]]; }
      else if (changed[i] && (s.lines.length > 0 || !UNSUNG_NAME_RE.test(s.name))) lo++;
    }
    return out;
  }

  function carryForward(next, previous) {
    if (!previous) return next;
    const details = {
      title: next.title || previous.title,
      caption: next.caption || previous.caption,
      bpm: next.bpm !== undefined ? next.bpm : previous.bpm,
      musicalKey: next.musicalKey !== undefined ? next.musicalKey : previous.musicalKey,
      durationSecs: next.durationSecs !== undefined ? next.durationSecs : previous.durationSecs,
    };
    if (next.sections.length === 0) {
      const keep = !next.isInstrumental;
      const sections = previous.sections.map((s) => Object.assign({}, s, {
        lines: keep ? s.lines : [], unchangedLyrics: keep && s.lines.length > 0,
      }));
      return Object.assign({}, next, details, {
        sections, hasLyrics: sections.some((s) => s.lines.length > 0), isTimed: previous.isTimed,
      });
    }

    const marked = next.sections.some((s) => s.unchangedLyrics);
    const keepAll = !marked && !next.hasLyrics && !next.isInstrumental && previous.hasLyrics;
    const needs = next.sections.map((s) => s.lines.length === 0 &&
      (s.unchangedLyrics || (keepAll && !UNSUNG_NAME_RE.test(s.name))));
    let byName = matchByName(next, previous);
    if (byName && needs.some((n, i) => n && previous.sections[byName[i][0]].lines.length === 0)) byName = null;
    const matches = byName || matchByOrder(next, previous, needs);

    const sections = next.sections.map((section, i) => {
      const sources = matches[i].map((index) => previous.sections[index]);
      const lines = needs[i] ? sources.reduce((all, p) => all.concat(p.lines), []) : [];
      let caption = section.caption;
      if (!caption && sources.length) caption = sources[0].caption;
      if (!caption && !byName && !needs[i] && section.lines.length === 0) {
        const same = previous.sections.find((p) => p.name.toLowerCase() === section.name.toLowerCase() && p.lines.length === 0);
        if (same) caption = same.caption;
      }
      return Object.assign({}, section, {
        caption,
        lines: lines.length ? lines : section.lines,
        unchangedLyrics: needs[i],
      });
    });
    return Object.assign({}, next, details, { sections, hasLyrics: sections.some((s) => s.lines.length > 0) });
  }

  function formatTime(totalSeconds) {
    const safe = Math.max(0, Math.floor(totalSeconds || 0));
    return Math.floor(safe / 60) + ':' + String(safe % 60).padStart(2, '0');
  }

  function formatTimePrecise(totalSeconds) {
    const safe = Math.max(0, Number(totalSeconds) || 0);
    const m = Math.floor(safe / 60);
    const s = Math.floor(safe % 60);
    const tenths = Math.floor((safe - Math.floor(safe)) * 10);
    return m + ':' + String(s).padStart(2, '0') + '.' + tenths;
  }

  function formatBars(totalSeconds, bpm) {
    const safe = Math.max(0, Number(totalSeconds) || 0);
    const tempo = Math.max(40, Number(bpm) || 120);
    const beats = safe * (tempo / 60);
    const bar = Math.floor(beats / 4) + 1;
    const beat = Math.floor(beats % 4) + 1;
    return 'Takt ' + bar + '.' + beat;
  }

  function parseTime(text) {
    const m = /^\s*(\d+):(\d{1,2})\s*$/.exec(String(text));
    if (m) return Number(m[1]) * 60 + Number(m[2]);
    const n = Number(text);
    return Number.isFinite(n) && String(text).trim() !== '' ? n : undefined;
  }

  L4.plan = { parse, carryForward, formatTime, formatTimePrecise, formatBars, parseTime };
})();
