/* Lyria 4 Studio 2.0 — Deutsche Studio-Vorlagen & Beispiel-Melodie.
 * Classic script. Exposes window.L4.starters.
 */
(function () {
  const L4 = (window.L4 = window.L4 || {});

  const TILES = [
    {
      id: 'golden',
      title: 'Goldene Stunde',
      label: 'Indie-Folk mit deutschem Gesang',
      cover: 'assets/covers/golden_hour_cover.webp',
      prompt: 'Goldene Stunde: Warmer deutschsprachiger Indie-Folk-Song mit weiblichem Gesang, gezupfter Akustikgitarre, sanften Besen-Drums und warmen Harmonien. Strophe, Refrain, Bridge. Etwa 60 Sekunden.',
    },
    {
      id: 'city',
      title: 'Lichter der Nacht',
      label: 'Moderner Synth-Pop-Track',
      cover: 'assets/covers/city_lights_cover.webp',
      prompt: 'Lichter der Nacht: Ein energiegeladener moderner Synth-Pop- und Dance-Track auf Deutsch über eine nächtliche Fahrt durch Berlin. Weibliche Lead-Stimme, glänzende Analog-Synths, treibender Slap-Bass, druckvolle Four-on-the-Floor-Drums. 122 BPM. Etwa 60 Sekunden.',
    },
  ];

  const PROMPTS = [
    {
      id: 'duet',
      icon: 'music_note',
      label: 'Soul-Duett mit Gospel-Chor & Hammond-Orgel',
      meta: '75 Sek · Soul',
      prompt: 'Heimkommen: Ein gefühlvolles deutsches Soul-Duett zwischen einem Sänger und einer Sängerin, die sich zeilenweise abwechseln, begleitet von einem Gospel-Chor, warmem Piano, Hammond-Orgel, Handclaps und einer groovigen Rhythmusgruppe. Etwa 75 Sekunden.',
    },
    {
      id: 'northbound',
      icon: 'movie',
      label: 'Filmmusik Takt für Takt arrangieren',
      meta: '60 Sek · Score',
      prompt: 'Nordwärts: Instrumentale Filmmusik für einen Nachtzug durch verschneite Berge. Kein Gesang.\nBPM: 84. Tonart: d-Moll.\n[0:00-0:12] Intro: Einsames Filzpiano-Motiv mit weichem Raumklang.\n[0:12-0:30] Aufbau: Tiefe Streicher und pulsierendes Ostinato kommen zum Piano hinzu.\n[0:30-0:48] Höhepunkt: Volles Orchester, Waldhörner tragen das Thema, kräftige Pauken.\n[0:48-1:00] Outro: Streicher ziehen sich zurück, das Piano-Motiv bleibt allein zurück.',
    },
    {
      id: 'melody',
      icon: 'graphic_eq',
      label: 'Beispiel-Melodie in eine volle Band verwandeln',
      meta: 'Audio-Input',
      reference: true,
      prompt: 'Verwandle diese Melodie in ein vollwertiges Indie-Rock-Band-Arrangement mit druckvollen Drums, E-Bass, E-Gitarren und männlichem deutschem Gesang über Aufbruch und Freiheit. Behalte die Melodie klar erkennbar bei. Etwa 60 Sekunden.',
    },
  ];

  const SAMPLE = { src: 'assets/sample-melody.mp3', name: 'Beispiel-Melodie.mp3', mime: 'audio/mpeg' };
  let samplePromise = null;

  function sampleMelody() {
    if (!samplePromise) {
      samplePromise = (async () => {
        const res = await fetch(SAMPLE.src);
        if (!res.ok) throw new Error('Beispiel-Melodie nicht verfügbar');
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (L4.audio.sniff(bytes) !== SAMPLE.mime) throw new Error('Beispiel-Melodie unlesbar');
        const info = await L4.audio.analyse(bytes, L4.audio.PEAK_BUCKETS);
        return {
          name: SAMPLE.name, mime: SAMPLE.mime, b64: L4.audio.bytesToB64(bytes),
          duration: info.duration, peaks: info.peaks, buffer: info.buffer,
          url: SAMPLE.src, builtIn: true,
        };
      })();
      samplePromise.catch(() => { samplePromise = null; });
    }
    return samplePromise;
  }

  L4.starters = { TILES, PROMPTS, sampleMelody };
})();
