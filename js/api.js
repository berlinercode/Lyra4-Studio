/* Lyria 4 Studio 2.0 — Client für serverseitige Lyria-4-API-Routen (/api/lyria/*).
 * Classic script. Exposes window.L4.api.
 */
(function () {
  const L4 = (window.L4 = window.L4 || {});

  const DEFAULT_MODEL = 'lyria-4';
  const cfg = { model: DEFAULT_MODEL };

  class ApiError extends Error {
    constructor(o) {
      super(o.message || 'Anfrage fehlgeschlagen.');
      Object.assign(this, o);
      this.name = 'ApiError';
    }
  }

  function abortError() {
    return new ApiError({ kind: 'aborted', status: 0, message: 'Vorgang gestoppt.' });
  }

  function networkError() {
    return new ApiError({
      kind: 'network',
      status: 0,
      message: 'Der Studio-Server konnte nicht erreicht werden. Prüfe bitte deine Verbindung.',
    });
  }

  function buildBody(o) {
    return {
      model: cfg.model,
      prompt: o.prompt,
      format: o.format === 'wav' ? 'wav' : 'mp3',
      editToken: o.editToken || null,
      reference: o.reference ? { mime: o.reference.mime, b64: o.reference.b64 } : null,
    };
  }

  /**
   * Ruft POST /api/lyria/generate auf dem Server auf und lädt das generierte Audio binär
   * über GET /api/lyria/audio/:id.
   */
  async function generate(body, opts) {
    const { signal, onUpdate } = opts || {};
    let res;
    try {
      res = await fetch('/api/lyria/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
    } catch (e) {
      if (signal && signal.aborted) throw abortError();
      throw networkError();
    }

    let json = null;
    try {
      json = await res.json();
    } catch (e) {
      json = null;
    }

    if (!res.ok) {
      const err = (json && json.error) || {};
      throw new ApiError({
        kind: err.kind || 'server',
        reason: err.reason || '',
        status: res.status,
        detail: err.detail || '',
        message: err.message || 'Die Anfrage ist fehlgeschlagen (' + res.status + ').',
      });
    }

    if (!json || !json.audioUrl) {
      throw new ApiError({
        kind: 'no_audio',
        status: res.status,
        message: 'Der Server hat keine Audiodatei zurückgegeben. Bitte erneut versuchen.',
      });
    }

    if (onUpdate && json.text) {
      onUpdate({ text: json.text });
    }

    let audioRes;
    try {
      audioRes = await fetch(json.audioUrl, { signal });
    } catch (e) {
      if (signal && signal.aborted) throw abortError();
      throw networkError();
    }

    if (!audioRes.ok) {
      throw new ApiError({
        kind: 'server',
        status: audioRes.status,
        message: 'Die erzeugte Audiodatei konnte nicht geladen werden. Bitte erneut versuchen.',
      });
    }

    const bytes = new Uint8Array(await audioRes.arrayBuffer());
    return {
      bytes,
      audioMime: json.audioMime || audioRes.headers.get('content-type') || 'audio/mpeg',
      text: json.text || '',
      editToken: json.editToken || null,
      modelVersion: json.modelVersion || cfg.model,
      latencyMs: json.latencyMs || 0,
      tokens: json.tokens || 0,
      formatFallback: !!json.formatFallback,
    };
  }

  L4.api = { cfg, ApiError, buildBody, generate, DEFAULT_MODEL };
})();
