/* Lyria 4 Studio 2.0 — Serverseitige API-Code-Snippets (Interactions API, Deutsch kommentiert).
 * Classic script. Exposes window.L4.code.
 */
(function () {
  const L4 = (window.L4 = window.L4 || {});

  function pyString(text) {
    const s = String(text);
    if (!s.includes('\n')) return JSON.stringify(s);
    return '"""' + s.replace(/\\/g, '\\\\').replace(/"""/g, '\\"\\"\\"') + '"""';
  }
  function jsString(text) {
    const s = String(text);
    if (!s.includes('\n')) return JSON.stringify(s);
    return '`' + s.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${') + '`';
  }
  function ext(mime) { return mime === 'audio/mpeg' ? 'mp3' : 'wav'; }

  function javascript(o) {
    const lines = [
      'import { GoogleGenAI } from "@google/genai";',
      'import * as fs from "node:fs";',
      '',
      '// Serverseitiger Client (liest process.env.GEMINI_API_KEY)',
      'const ai = new GoogleGenAI({',
      '  apiKey: process.env.GEMINI_API_KEY,',
      '  apiVersion: "v1beta",',
      '  httpOptions: { timeout: 300_000 },',
      '});',
      '',
    ];
    if (o.reference) {
      lines.push('const audioRef = await ai.files.upload({');
      lines.push('  file: new Blob([fs.readFileSync("referenz.' + ext(o.reference.mime) + '")], { type: "' + o.reference.mime + '" }),');
      lines.push('  config: { mimeType: "' + o.reference.mime + '" },');
      lines.push('});');
      lines.push('');
    }
    const fallbackPrompt = o.previous ? 'Beschreibe die gewünschte Bearbeitung' : 'Beschreibe den gewünschten Song';
    const prompt = jsString(o.prompt || fallbackPrompt);
    lines.push('const interaction = await ai.interactions.create({');
    lines.push('  model: "' + o.model + '",');
    if (o.previous) {
      lines.push('  previous_interaction_id: previousInteractionId,');
    }
    if (o.reference) {
      lines.push('  input: [');
      lines.push('    { type: "text", text: ' + prompt + ' },');
      lines.push('    { type: "audio", uri: audioRef.uri, mime_type: "' + o.reference.mime + '" },');
      lines.push('  ],');
    } else {
      lines.push('  input: ' + prompt + ',');
    }
    if (o.format === 'wav') {
      lines.push('  response_format: { type: "audio", mime_type: "audio/wav" },');
    }
    lines.push('});');
    lines.push('');
    lines.push('console.log(interaction.output_text); // Songplan & Songtext');
    lines.push('if (interaction.output_audio?.data) {');
    lines.push('  fs.writeFileSync("song.' + (o.format === 'wav' ? 'wav' : 'mp3') + '", Buffer.from(interaction.output_audio.data, "base64"));');
    lines.push('}');
    return lines.join('\n');
  }

  function python(o) {
    const lines = [
      'from google import genai',
      'import base64',
      '',
      '# Serverseitiger Client (liest GEMINI_API_KEY)',
      'client = genai.Client(http_options={"api_version": "v1beta"})',
      '',
    ];
    const fallbackPrompt = o.previous ? 'Beschreibe die gewünschte Bearbeitung' : 'Beschreibe den gewünschten Song';
    const prompt = pyString(o.prompt || fallbackPrompt);
    lines.push('interaction = client.interactions.create(');
    lines.push('    model="' + o.model + '",');
    if (o.previous) {
      lines.push('    previous_interaction_id=previous_interaction_id,');
    }
    lines.push('    input=' + prompt + ',');
    if (o.format === 'wav') {
      lines.push('    response_format={"type": "audio", "mime_type": "audio/wav"},');
    }
    lines.push(')');
    lines.push('');
    lines.push('print(interaction.output_text)  # Songplan & Songtext');
    lines.push('if interaction.output_audio and interaction.output_audio.data:');
    lines.push('    with open("song.' + (o.format === 'wav' ? 'wav' : 'mp3') + '", "wb") as f:');
    lines.push('        f.write(base64.b64decode(interaction.output_audio.data))');
    return lines.join('\n');
  }

  function rest(o) {
    const payload = {
      model: o.model,
      input: o.prompt || (o.previous ? 'Beschreibe die gewünschte Bearbeitung' : 'Beschreibe den gewünschten Song'),
    };
    if (o.previous) payload.previous_interaction_id = '<PREVIOUS_INTERACTION_ID>';
    if (o.format === 'wav') payload.response_format = { type: 'audio', mime_type: 'audio/wav' };
    const body = JSON.stringify(payload, null, 2).replace(/'/g, "'\\''");
    return [
      'curl "https://generativelanguage.googleapis.com/v1beta/interactions" \\',
      '  -H "x-goog-api-key: $GEMINI_API_KEY" \\',
      '  -H "Content-Type: application/json" \\',
      "  -d '" + body + "'",
    ].join('\n');
  }

  const LANGS = [
    { id: 'javascript', label: 'JavaScript (Server)', build: javascript },
    { id: 'python', label: 'Python', build: python },
    { id: 'rest', label: 'REST', build: rest },
  ];

  L4.code = { LANGS };
})();
