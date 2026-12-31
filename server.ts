import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Request, Response } from 'express';
import { GoogleGenAI } from '@google/genai';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

const ALLOWED_MODELS = new Set(['lyria-4']);
const MAX_PROMPT_LENGTH = 12_000;
const MAX_AUDIO_BYTES = 30 * 1024 * 1024;
const AUDIO_CACHE_MAX = 40;
const AUDIO_CACHE_TTL_MS = 2 * 60 * 60 * 1000;
const EDIT_CACHE_MAX = 200;
const EDIT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

interface CachedAudio {
  buffer: Buffer;
  mimeType: string;
  createdAt: number;
}

interface CachedEdit {
  interactionId: string;
  createdAt: number;
}

const audioStore = new Map<string, CachedAudio>();
const editStore = new Map<string, CachedEdit>();

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey = '';

class ServerApiError extends Error {
  status: number;
  kind: string;
  reason: string;
  detail: string;

  constructor(status: number, kind: string, message: string, reason = '', detail = '') {
    super(message);
    this.status = status;
    this.kind = kind;
    this.reason = reason;
    this.detail = detail;
  }
}

function getMediaBetaAi(): GoogleGenAI {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new ServerApiError(
      503,
      'no_key',
      'Der serverseitige API-Schlüssel ist noch nicht konfiguriert. Bitte prüfe die Einstellungen unter Settings > Secrets.'
    );
  }
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedApiKey = apiKey;
    cachedClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        timeout: 300_000,
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });
  }
  return cachedClient;
}

function pruneMap<T extends { createdAt: number }>(map: Map<string, T>, maxEntries: number, ttlMs: number): void {
  const now = Date.now();
  for (const [k, v] of map.entries()) {
    if (now - v.createdAt > ttlMs) map.delete(k);
  }
  while (map.size > maxEntries) {
    const oldestKey = map.keys().next().value;
    if (!oldestKey) break;
    map.delete(oldestKey);
  }
}

function storeAudio(buffer: Buffer, mimeType: string): string {
  pruneMap(audioStore, AUDIO_CACHE_MAX - 1, AUDIO_CACHE_TTL_MS);
  const id = crypto.randomBytes(16).toString('hex');
  audioStore.set(id, { buffer, mimeType, createdAt: Date.now() });
  return id;
}

function storeEditToken(interactionId: string): string {
  pruneMap(editStore, EDIT_CACHE_MAX - 1, EDIT_CACHE_TTL_MS);
  const token = crypto.randomBytes(24).toString('hex');
  editStore.set(token, { interactionId, createdAt: Date.now() });
  return token;
}

function resolveEditToken(token: string): string | null {
  if (!/^[a-f0-9]{48}$/.test(token)) return null;
  const entry = editStore.get(token);
  if (!entry) return null;
  if (Date.now() - entry.createdAt > EDIT_CACHE_TTL_MS) {
    editStore.delete(token);
    return null;
  }
  return entry.interactionId;
}

function normalizeAudioMime(rawMime: unknown): 'audio/wav' | 'audio/mpeg' | null {
  if (typeof rawMime !== 'string') return null;
  const lower = rawMime.trim().toLowerCase();
  if (lower === 'audio/wav' || lower === 'audio/x-wav' || lower === 'audio/wave') return 'audio/wav';
  if (lower === 'audio/mpeg' || lower === 'audio/mp3') return 'audio/mpeg';
  return null;
}

function sniffAudioBuffer(buf: Buffer): 'audio/wav' | 'audio/mpeg' | null {
  if (buf.length < 12) return null;
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WAVE') {
    return 'audio/wav';
  }
  if (buf.subarray(0, 3).toString('ascii') === 'ID3') return 'audio/mpeg';
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0 && (buf[1] & 0x06) !== 0) return 'audio/mpeg';
  return null;
}

function classifyUpstreamError(err: unknown, hasReference: boolean): ServerApiError {
  if (err instanceof ServerApiError) return err;
  const rec = (err && typeof err === 'object' ? err : {}) as Record<string, unknown>;
  const status = typeof rec.status === 'number' ? rec.status : 500;
  const rawMsg = typeof rec.message === 'string' ? rec.message : String(err || '');
  const cleanDetail = rawMsg.replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED]').slice(0, 320);

  if (status === 401 || /API_KEY_INVALID|API key not valid|API key expired/i.test(rawMsg)) {
    return new ServerApiError(401, 'invalid_key', 'Der konfigurierte API-Schlüssel wurde nicht akzeptiert. Bitte prüfe ihn unter Settings > Secrets.');
  }
  if (status === 403 || /PERMISSION_DENIED/i.test(rawMsg)) {
    return new ServerApiError(403, 'no_access', 'Der konfigurierte API-Schlüssel hat keinen Zugriff auf Lyria 4. Bitte prüfe die Abrechnung unter Settings > Secrets.');
  }
  if (status === 404 || /NOT_FOUND/i.test(rawMsg)) {
    return new ServerApiError(404, 'not_found', 'Das Modell Lyria 4 wurde mit diesem API-Schlüssel nicht gefunden.');
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(rawMsg)) {
    return new ServerApiError(429, 'quota', 'Das Kontingent dieses API-Schlüssels ist vorübergehend erreicht. Bitte versuche es gleich erneut.');
  }
  if (/PROHIBITED_CONTENT/i.test(rawMsg) && hasReference) {
    return new ServerApiError(
      400,
      'no_audio',
      'Diese Anfrage wurde blockiert. Audio-Referenzen mit Gesang werden noch nicht unterstützt – bitte nutze einen rein instrumentalen Clip.',
      'PROHIBITED_CONTENT'
    );
  }
  if (/SAFETY|PROHIBITED_CONTENT|BLOCKLIST/i.test(rawMsg)) {
    return new ServerApiError(400, 'no_audio', 'Diese Anfrage wurde von den Sicherheitsfiltern blockiert. Formuliere die Songbeschreibung bitte etwas anders.');
  }
  if (/RECITATION/i.test(rawMsg)) {
    return new ServerApiError(400, 'no_audio', 'Das Ergebnis war bestehender Musik zu ähnlich. Beschreibe deine Idee bitte eigenständiger.');
  }
  if (status === 400) {
    return new ServerApiError(400, 'bad_request', 'Die Anfrage konnte vom Modell nicht verarbeitet werden.', '', cleanDetail);
  }
  if (status === 503 || status === 504) {
    return new ServerApiError(503, 'unavailable', 'Das Modell ist gerade ausgelastet. Bitte versuche es in einem Moment noch einmal.');
  }
  return new ServerApiError(status >= 400 && status < 600 ? status : 500, 'server', 'Auf dem Server ist ein Fehler aufgetreten. Bitte erneut versuchen.');
}

async function runLyriaInteraction(params: {
  ai: GoogleGenAI;
  model: string;
  prompt: string;
  format: 'mp3' | 'wav';
  previousInteractionId?: string;
  reference?: { buffer: Buffer; mimeType: 'audio/wav' | 'audio/mpeg' } | null;
  signal: AbortSignal;
}) {
  const { ai, model, prompt, format, previousInteractionId, reference, signal } = params;

  let input: string | Array<Record<string, unknown>> = prompt;
  if (reference) {
    const uploaded = await ai.files.upload({
      file: new Blob([new Uint8Array(reference.buffer)], { type: reference.mimeType }),
      config: { mimeType: reference.mimeType },
    });
    if (!uploaded.uri) {
      throw new ServerApiError(502, 'server', 'Audio-Referenz konnte nicht an die Gemini API übergeben werden.');
    }
    const refMime =
      uploaded.mimeType === 'audio/mpeg' || uploaded.mimeType === 'audio/wav'
        ? uploaded.mimeType
        : reference.mimeType;
    input = [
      { type: 'text', text: prompt },
      { type: 'audio', uri: uploaded.uri, mime_type: refMime },
    ];
  }

  let wantWav = format === 'wav';
  let formatFallback = false;

  for (;;) {
    const payload: Record<string, unknown> = {
      model,
      input,
      store: true,
    };
    if (previousInteractionId) {
      payload.previous_interaction_id = previousInteractionId;
    }
    if (wantWav) {
      payload.response_format = { type: 'audio', mime_type: 'audio/wav' };
    }

    try {
      const interaction = await ai.interactions.create(
        payload as unknown as Parameters<GoogleGenAI['interactions']['create']>[0],
        { signal, timeout: 300_000 }
      );
      return { interaction, formatFallback };
    } catch (err) {
      if (signal.aborted) {
        throw new ServerApiError(499, 'aborted', 'Vorgang gestoppt.');
      }
      const msg = err && typeof err === 'object' && 'message' in err ? String((err as { message: unknown }).message) : '';
      if (wantWav && /response_?format|mime_?type/i.test(msg)) {
        wantWav = false;
        formatFallback = true;
        continue;
      }
      throw err;
    }
  }
}

async function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '45mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.post('/api/lyria/generate', async (req: Request, res: Response) => {
    const started = Date.now();
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;

    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    if (!prompt || prompt.length > MAX_PROMPT_LENGTH) {
      res.status(400).json({
        error: { kind: 'bad_request', message: 'Bitte gib eine gültige Songbeschreibung ein (max. 12.000 Zeichen).' },
      });
      return;
    }

    const requestedModel = typeof body.model === 'string' ? body.model.trim() : 'lyria-4';
    const model = ALLOWED_MODELS.has(requestedModel) ? requestedModel : 'lyria-4';
    const format: 'mp3' | 'wav' = body.format === 'wav' ? 'wav' : 'mp3';

    let previousInteractionId: string | undefined;
    if (typeof body.editToken === 'string' && body.editToken.trim()) {
      const resolved = resolveEditToken(body.editToken.trim());
      if (!resolved) {
        res.status(400).json({
          error: {
            kind: 'bad_request',
            message: 'Die vorherige Song-Sitzung ist abgelaufen. Bitte erzeuge einen neuen Song als Basis.',
          },
        });
        return;
      }
      previousInteractionId = resolved;
    }

    let reference: { buffer: Buffer; mimeType: 'audio/wav' | 'audio/mpeg' } | null = null;
    if (body.reference && typeof body.reference === 'object') {
      const refObj = body.reference as Record<string, unknown>;
      const declaredMime = normalizeAudioMime(refObj.mime);
      const b64 = typeof refObj.b64 === 'string' ? refObj.b64 : '';
      if (!declaredMime || !b64) {
        res.status(400).json({
          error: { kind: 'bad_request', message: 'Ungültige Audio-Referenz. Bitte nutze WAV oder MP3.' },
        });
        return;
      }
      const refBuffer = Buffer.from(b64, 'base64');
      if (refBuffer.length === 0 || refBuffer.length > MAX_AUDIO_BYTES) {
        res.status(400).json({
          error: { kind: 'bad_request', message: 'Die Audio-Referenz darf maximal 30 MB groß sein.' },
        });
        return;
      }
      const sniffed = sniffAudioBuffer(refBuffer);
      if (!sniffed) {
        res.status(400).json({
          error: { kind: 'bad_request', message: 'Die hochgeladene Datei ist kein gültiges WAV- oder MP3-Audio.' },
        });
        return;
      }
      reference = { buffer: refBuffer, mimeType: sniffed };
    }

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    try {
      const ai = getMediaBetaAi();
      const { interaction, formatFallback } = await runLyriaInteraction({
        ai,
        model,
        prompt,
        format,
        previousInteractionId,
        reference,
        signal: controller.signal,
      });

      const intRec = interaction as unknown as {
        id?: string;
        status?: string;
        output_text?: string;
        output_audio?: { data?: string; mime_type?: string };
        usage?: { total_tokens?: number };
        steps?: Array<{ type?: string; content?: Array<{ type?: string; data?: string; mime_type?: string; text?: string }> }>;
      };

      let audioData = intRec.output_audio?.data;
      let audioMime = intRec.output_audio?.mime_type || '';
      let text = typeof intRec.output_text === 'string' ? intRec.output_text : '';

      if (!audioData && Array.isArray(intRec.steps)) {
        for (const step of intRec.steps) {
          if (step.type !== 'model_output' || !Array.isArray(step.content)) continue;
          for (const block of step.content) {
            if (block.type === 'audio' && block.data && !audioData) {
              audioData = block.data;
              audioMime = block.mime_type || audioMime;
            } else if (block.type === 'text' && block.text && !text) {
              text += block.text;
            }
          }
        }
      }

      if (!audioData) {
        const pushback = text.trim();
        if (pushback) {
          const shortText = pushback.length > 400 ? pushback.slice(0, 397).trimEnd() + '…' : pushback;
          res.status(422).json({ error: { kind: 'pushback', message: shortText } });
          return;
        }
        const statusStr = String(intRec.status || '');
        if (/PROHIBITED_CONTENT/i.test(statusStr) && reference) {
          res.status(422).json({
            error: {
              kind: 'no_audio',
              reason: 'PROHIBITED_CONTENT',
              message: 'Diese Anfrage wurde blockiert. Audio-Referenzen mit Gesang werden noch nicht unterstützt – bitte nutze einen rein instrumentalen Clip.',
            },
          });
          return;
        }
        res.status(422).json({
          error: {
            kind: 'no_audio',
            reason: statusStr,
            message: 'Das Modell hat kein Audio zurückgegeben. Formuliere deine Beschreibung bitte etwas anders.',
          },
        });
        return;
      }

      const audioBuffer = Buffer.from(audioData, 'base64');
      const finalMime =
        normalizeAudioMime(audioMime) || sniffAudioBuffer(audioBuffer) || (format === 'wav' ? 'audio/wav' : 'audio/mpeg');
      const audioId = storeAudio(audioBuffer, finalMime);
      const editToken = intRec.id ? storeEditToken(intRec.id) : null;

      res.json({
        audioUrl: '/api/lyria/audio/' + audioId,
        audioMime: finalMime,
        text,
        editToken,
        modelVersion: model,
        latencyMs: Date.now() - started,
        tokens: intRec.usage?.total_tokens || 0,
        formatFallback,
      });
    } catch (err) {
      if (controller.signal.aborted) {
        if (!res.headersSent) res.status(499).json({ error: { kind: 'aborted', message: 'Vorgang gestoppt.' } });
        return;
      }
      const mapped = classifyUpstreamError(err, !!reference);
      if (!res.headersSent) {
        res.status(mapped.status).json({
          error: {
            kind: mapped.kind,
            reason: mapped.reason,
            message: mapped.message,
            detail: mapped.detail,
          },
        });
      }
    }
  });

  app.get('/api/lyria/audio/:audioId', (req: Request, res: Response) => {
    const audioId = String(req.params.audioId || '');
    if (!/^[a-f0-9]{32}$/.test(audioId)) {
      res.status(400).json({ error: { message: 'Ungültige Audio-ID.' } });
      return;
    }
    const entry = audioStore.get(audioId);
    if (!entry || Date.now() - entry.createdAt > AUDIO_CACHE_TTL_MS) {
      if (entry) audioStore.delete(audioId);
      res.status(404).json({ error: { message: 'Audio nicht gefunden oder abgelaufen.' } });
      return;
    }
    res.setHeader('Content-Type', entry.mimeType);
    res.setHeader('Content-Length', String(entry.buffer.length));
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(entry.buffer);
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      root: rootDir,
      server: { middlewareMode: true },
      appType: 'mpa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(rootDir, 'dist');
    app.use(express.static(distDir));
    app.use((_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Lyria 4 Studio server running on http://0.0.0.0:${PORT}`);
  });
}

createApp().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
