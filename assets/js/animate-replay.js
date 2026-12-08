// Animate the Inanimate: the replay player and the "same question" answers.
// The replay keeps two recordings of the same take running together (what the AirPods played, and the same voices
// without spatial processing) and shows one of them; the 3D room (animate-room3d.js) follows its clock. The right panel draws
// the take from inside the listener's head: nose up, each figurine at the direction and distance the phone logged,
// and each ear lit by the level it actually received in the recording.
(() => {
  const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const fmt = t => { t = Math.max(0, t); return Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0'); };
  const NAMES = { alexander: 'Alexander', guitarist: 'The Guitarist', aris: 'Me' };
  // Who speaks, in the transcript: each speaker's model from the room scene standing beside the line (me from the belt up).
  const WHO = id => `<img class="who" src="/assets/images/animate-the-inanimate/figure-${id}.webp" alt="${NAMES[id]}" height="28">`;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

  function bisect(rows, t) {
    let lo = 0, hi = rows.length - 1;
    if (t <= rows[0][0]) return 0;
    if (t >= rows[hi][0]) return hi;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (rows[m][0] <= t) lo = m; else hi = m; }
    return lo;
  }
  const angleLerp = (a, b, f) => a + ((((b - a) % 360) + 540) % 360 - 180) * f;

  // Setting currentTime before a media element knows its duration is ignored, so wait for the metadata first.
  const ready = m => (m.readyState >= 1 ? Promise.resolve() : new Promise(r => m.addEventListener('loadedmetadata', r, { once: true })));

  function fitCanvas(canvas) {
    const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const ctx = canvas.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w: r.width, h: r.height };
  }

  function setupReplay(root) {
    const audio = {}; root.querySelectorAll('audio').forEach(a => { audio[a.dataset.mode] = a; });
    const headCanvas = root.querySelector('.replay__head canvas');
    const timeline = root.querySelector('.replay__timeline');
    const transcript = root.querySelector('.replay__transcript');
    const timeEl = root.querySelector('.replay__time');
    const playButton = root.querySelector('.replay__play');
    // The moments sit as small marks on the waveform; a mark shows its name when pointed at, and while it is playing.
    const marks = root.querySelector('.replay__marks'), chapters = [...root.querySelectorAll('.replay__marks button')];
    chapters.forEach(b => {
      b.classList.toggle('is-late', +b.dataset.t / +marks.dataset.duration > 0.72);
      b.setAttribute('aria-label', b.textContent + ', at ' + fmt(+b.dataset.t));
    });
    const placeMarks = () => {        // at their times, but never closer than 14 px, so two near moments stay two dots
      const w = marks.clientWidth; let last = -Infinity;
      for (const b of chapters) { const x = Math.max(+b.dataset.t / +marks.dataset.duration * w, last + 14); b.style.left = x.toFixed(1) + 'px'; last = x; }
    };
    new ResizeObserver(placeMarks).observe(marks); placeMarks();
    let mode = 'spatial', data = null, loading = null, playing = false, lastKey = '', envelope = null;
    let scrubT = 0;


    function prep(d) {
      const ears = d.ears.map(([l, r]) => Math.max(l, r));
      const top = Math.max(...ears), dryTop = Math.max(...d.dry);
      d.norm = { floor: top - 42, top, dryFloor: dryTop - 42, dryTop };
      d.figLines = d.lines.filter(l => l[2] !== 'aris');
      return d;
    }

    function loadData() {
      if (!loading) loading = fetch(root.dataset.src).then(r => r.json()).then(d => { data = prep(d); envelope = null; draw(0); });
      return loading;
    }
    function loadMedia() {
      for (const a of Object.values(audio)) if (a.preload !== 'auto') { a.preload = 'auto'; a.load(); }
    }

    const now = () => (playing ? audio.spatial.currentTime : scrubT);

    function pose(t) {
      const P = data.poses, i = bisect(P, t), a = P[i], b = P[Math.min(i + 1, P.length - 1)];
      const f = b[0] > a[0] ? clamp((t - a[0]) / (b[0] - a[0])) : 0;
      return data.figurines.map((id, k) => ({
        id, az: angleLerp(a[1 + 2 * k], b[1 + 2 * k], f), d: a[2 + 2 * k] + (b[2 + 2 * k] - a[2 + 2 * k]) * f
      }));
    }
    function speakingAt(t) {
      const s = new Set();
      for (const l of data.figLines) { if (l[0] <= t && t <= l[1]) s.add(l[2]); if (l[0] > t) break; }
      return s;
    }
    function level(t) {
      const n = data.norm;
      if (mode === 'spatial') {
        const i = Math.floor((t - data.earsStart) / data.earsStep);
        let l = -120, r = -120, c = 0;
        for (let k = i - 1; k <= i + 1; k++) { const e = data.ears[k]; if (e) { l = Math.max(l, e[0]); r = Math.max(r, e[1]); c++; } }
        if (!c) return [0, 0];
        return [clamp((l - n.floor) / (n.top - n.floor)), clamp((r - n.floor) / (n.top - n.floor))];
      }
      const i = Math.floor((t - data.dryStart) / data.earsStep);
      let v = -120;
      for (let k = i - 1; k <= i + 1; k++) if (data.dry[k] !== undefined) v = Math.max(v, data.dry[k]);
      const x = clamp((v - n.dryFloor) / (n.dryTop - n.dryFloor));
      return [x, x];
    }

    // ---------- around my head ----------
    // Drawn on the page's own background, so the neutral marks flip with the theme and the accent follows --accent.
    // Direction is shown the way the ears got it: the recording's interaural time difference (which ear the voice
    // reached first, and by how much) marks a direction on the arc round the head. The loudness difference between
    // the ears was small in this take (median 0.7 dB per line), so it is not drawn.
    const FONT = '"Open Sans", Arial, sans-serif', INK = '#18181b', MUTED = '#71717a';
    let ACC = [62, 99, 221], LINE = [24, 24, 27];
    const isDark = () => { const t = document.documentElement.dataset.theme; return t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches; };
    const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
    const AVATAR = {};
    for (const id of ['alexander', 'guitarist']) {
      const im = new Image(); im.src = `/assets/images/animate-the-inanimate/avatar-${id}.jpg`;
      im.onload = () => { if (!playing) drawHead(now()); }; AVATAR[id] = im;
    }
    // Each figurine as a small 3D model (the room scene's, made from photos of the real ones): 32 frames of one
    // turn side by side (iPhone/Tools/blender_figurine_spin.py). It turns while it speaks; the photo is the fallback.
    const SPIN = {}, SPIN_N = 32;
    for (const id of ['alexander', 'guitarist']) {
      const im = new Image(); im.src = `/assets/images/animate-the-inanimate/spin-${id}.webp`;
      im.onload = () => { if (!playing) drawHead(now()); }; SPIN[id] = im;
    }
    const spinFrame = {};
    function itdAt(t) {                     // microseconds, positive when the voice reached the right ear first
      if (!data || !data.itd || mode !== 'spatial') return null;
      const i = Math.round((t - data.itdStart) / data.earsStep), v = [];
      for (let k = i - 3; k <= i + 3; k++) { const x = data.itd[k]; if (x !== null && x !== undefined) v.push(x); }
      if (v.length < 3) return null;
      v.sort((p, q) => p - q); return v[v.length >> 1];
    }
    function drawHead(t) {
      const { ctx, w, h } = fitCanvas(headCanvas);
      ctx.clearRect(0, 0, w, h);
      const dark = isDark(); ACC = dark ? [123, 147, 255] : [62, 99, 221]; LINE = dark ? [250, 250, 250] : [24, 24, 27];
      const cx = w / 2, cy = h * 0.5, R = Math.min(w, h) * 0.4, TAU = Math.PI * 2;
      const rOf = d => R * Math.sqrt(clamp(d, 0, 6) / 6);
      const hr = Math.max(16, R * 0.15), ra = Math.max(14, R * 0.1);
      ctx.lineWidth = 1; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
      for (const d of [1, 2, 4]) {
        ctx.strokeStyle = rgba(LINE, dark ? 0.1 : 0.07); ctx.beginPath(); ctx.arc(cx, cy, rOf(d), 0, TAU); ctx.stroke();
        ctx.font = `600 9px ${FONT}`; ctx.fillStyle = 'rgba(113,113,122,0.7)'; ctx.fillText(d + ' m', cx, cy + rOf(d) - 4);
      }
      const P = data ? pose(t) : [], speaking = data ? speakingAt(t) : new Set(), [lv, rv] = data ? level(t) : [0, 0];
      const spatial = mode === 'spatial', still = reduced.matches, loud = Math.max(lv, rv);
      const at = p => { const a = p.az * Math.PI / 180, r = rOf(p.d); return [cx + r * Math.sin(a), cy - r * Math.cos(a)]; };
      // sound travelling from a speaking figurine to the head
      for (const p of P) {
        if (!spatial || !speaking.has(p.id)) continue;
        const [x, y] = at(p), dist = Math.hypot(cx - x, cy - y);
        if (dist < hr * 2) continue;
        const ang = Math.atan2(cy - y, cx - x), half = Math.atan2(hr * 1.1, dist), k0 = 0.35 + 0.65 * loud;
        const beam = ctx.createLinearGradient(x, y, cx, cy);
        beam.addColorStop(0, rgba(ACC, 0.22 * k0)); beam.addColorStop(1, rgba(ACC, 0.04));
        ctx.fillStyle = beam; ctx.beginPath(); ctx.moveTo(x, y); ctx.arc(x, y, dist - hr * 0.5, ang - half, ang + half); ctx.closePath(); ctx.fill();
        ctx.lineCap = 'round'; ctx.lineWidth = 2;
        for (let k = 0; k < 3; k++) {
          const ph = still ? (k + 1) / 4 : (t * 0.85 + k / 3) % 1, rr = ra + 2 + ph * (dist - hr * 0.7 - ra - 2);
          ctx.strokeStyle = rgba(ACC, Math.sin(Math.PI * ph) * 0.8 * k0);
          ctx.beginPath(); ctx.arc(x, y, rr, ang - half * 0.85, ang + half * 0.85); ctx.stroke();
        }
      }
      // the arc of directions round the head, and the one the ears got (with its front-back mirror, which timing alone can't tell apart)
      const itd = itdAt(t), arcR = hr * 1.75;
      ctx.strokeStyle = rgba(LINE, dark ? 0.09 : 0.06); ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(cx, cy, arcR, 0, TAU); ctx.stroke();
      if (itd !== null && speaking.size) {
        const s = Math.asin(clamp(itd / 650, -1, 1));            // 0 ahead, +90° right
        for (const [th, alpha] of [[s, 0.95], [Math.PI - s, 0.25]]) {
          const a = th - Math.PI / 2;
          ctx.strokeStyle = rgba(ACC, alpha); ctx.lineWidth = 3; ctx.lineCap = 'round';
          ctx.beginPath(); ctx.arc(cx, cy, arcR, a - 0.2, a + 0.2); ctx.stroke();
        }
      }
      // the figurines, as themselves
      for (const p of P) {
        const [x, y] = at(p), talking = speaking.has(p.id);
        ctx.globalAlpha = spatial ? 1 : 0.35;
        if (talking && spatial) {
          const pulse = still ? 0.5 : 0.5 + 0.5 * Math.sin(t * 5);
          const halo = ctx.createRadialGradient(x, y, ra, x, y, ra * (1.7 + 0.25 * pulse));
          halo.addColorStop(0, rgba(ACC, 0.3)); halo.addColorStop(1, rgba(ACC, 0));
          ctx.fillStyle = halo; ctx.beginPath(); ctx.arc(x, y, ra * 2, 0, TAU); ctx.fill();
        }
        const sp = SPIN[p.id];
        if (sp && sp.complete && sp.naturalWidth) {
          // standing on its spot: a soft shadow (accent while it speaks), the model above it, turning while it talks
          if (talking && !still) spinFrame[p.id] = Math.floor(performance.now() / 1000 * 8) % SPIN_N;
          else if (!talking) spinFrame[p.id] = 0;
          const fs = sp.naturalHeight, size = ra * 3.6, k = spinFrame[p.id] || 0;
          ctx.fillStyle = talking ? rgba(ACC, 0.35) : rgba(LINE, dark ? 0.16 : 0.12);
          ctx.beginPath(); ctx.ellipse(x, y + ra * 0.55, ra * 0.85, ra * 0.3, 0, 0, TAU); ctx.fill();
          ctx.drawImage(sp, k * fs, 0, fs, fs, x - size / 2, y + ra * 0.55 - size * 0.9, size, size);
        } else {
          ctx.save(); ctx.shadowColor = 'rgba(0,0,0,0.22)'; ctx.shadowBlur = 8; ctx.shadowOffsetY = 2;
          ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(x, y, ra + 2, 0, TAU); ctx.fill(); ctx.restore();
          ctx.save(); ctx.beginPath(); ctx.arc(x, y, ra, 0, TAU); ctx.clip();
          const im = AVATAR[p.id];
          if (im && im.complete && im.naturalWidth) ctx.drawImage(im, x - ra, y - ra, ra * 2, ra * 2);
          else { ctx.fillStyle = '#d4d4d8'; ctx.fillRect(x - ra, y - ra, ra * 2, ra * 2); }
          ctx.restore();
          if (talking) { ctx.strokeStyle = rgba(ACC, 1); ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, y, ra + 3.5, 0, TAU); ctx.stroke(); }
        }
        ctx.globalAlpha = 1;
      }
      // my head from above: hair at the back, eyes and nose at the front, an AirPod in each ear
      const SKIN = '#efd5c0', SKIN2 = '#e2c0a6', HAIR = '#1c1c1e';
      const firstEar = itd !== null && speaking.size && Math.abs(itd) >= 60 ? (itd > 0 ? 1 : -1) : 0;
      for (const sgn of [-1, 1]) {           // ears
        ctx.fillStyle = SKIN2; ctx.beginPath(); ctx.ellipse(cx + sgn * hr * 0.86, cy - hr * 0.05, hr * 0.14, hr * 0.26, 0, 0, TAU); ctx.fill();
      }
      ctx.save(); ctx.shadowColor = 'rgba(0,0,0,0.16)'; ctx.shadowBlur = 16; ctx.shadowOffsetY = 4;
      ctx.fillStyle = SKIN; ctx.beginPath(); ctx.ellipse(cx, cy, hr * 0.82, hr, 0, 0, TAU); ctx.fill(); ctx.restore();
      ctx.fillStyle = SKIN; ctx.beginPath(); ctx.ellipse(cx, cy - hr * 0.98, hr * 0.11, hr * 0.14, 0, 0, TAU); ctx.fill();   // nose
      ctx.save(); ctx.beginPath(); ctx.ellipse(cx, cy, hr * 0.82, hr, 0, 0, TAU); ctx.clip();
      ctx.fillStyle = HAIR; ctx.beginPath(); ctx.ellipse(cx, cy + hr * 0.4, hr * 0.9, hr * 0.98, 0, 0, TAU); ctx.fill();   // buzz cut
      ctx.restore();
      for (const sgn of [-1, 1]) {           // eyes
        ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.ellipse(cx + sgn * hr * 0.3, cy - hr * 0.6, hr * 0.15, hr * 0.1, 0, 0, TAU); ctx.fill();
        ctx.fillStyle = INK; ctx.beginPath(); ctx.arc(cx + sgn * hr * 0.3, cy - hr * 0.63, hr * 0.075, 0, TAU); ctx.fill();
      }
      if (!spatial && speaking.size) {       // ordinary playback: the voices sit inside the head
        const inner = ctx.createRadialGradient(cx, cy, 0, cx, cy, hr * 0.75);
        inner.addColorStop(0, rgba(ACC, 0.25 + 0.5 * loud)); inner.addColorStop(1, rgba(ACC, 0));
        ctx.fillStyle = inner; ctx.beginPath(); ctx.arc(cx, cy, hr * 0.75, 0, TAU); ctx.fill();
      }
      for (const sgn of [-1, 1]) {           // AirPods; the one that heard the voice first is lit
        const ex = cx + sgn * hr * 0.9, lit = firstEar === sgn;
        if (lit) {
          const g = ctx.createRadialGradient(ex, cy, 0, ex, cy, hr * 0.9);
          g.addColorStop(0, rgba(ACC, 0.55)); g.addColorStop(1, rgba(ACC, 0));
          ctx.fillStyle = g; ctx.beginPath(); ctx.arc(ex, cy, hr * 0.9, 0, TAU); ctx.fill();
        }
        ctx.save(); ctx.shadowColor = 'rgba(0,0,0,0.25)'; ctx.shadowBlur = 4; ctx.shadowOffsetY = 1;
        ctx.fillStyle = lit ? rgba(ACC, 1) : '#fff'; ctx.beginPath(); ctx.ellipse(ex, cy - hr * 0.05, hr * 0.17, hr * 0.27, 0, 0, TAU); ctx.fill(); ctx.restore();
      }
      // what the ears got, in words
      let note = '';
      if (speaking.size) {
        if (!spatial) note = 'Both ears get the same sound';
        else if (itd !== null) note = Math.abs(itd) < 60 ? 'Both ears at once' : `${itd > 0 ? 'Right' : 'Left'} ear first, by ${(Math.abs(itd) / 1000).toFixed(2)} ms`;
      }
      if (note) { ctx.font = `600 11px ${FONT}`; ctx.fillStyle = MUTED; ctx.fillText(note, cx, h - 12); }
      ctx.textAlign = 'left';
    }

    // ---------- timeline ----------
    function buildEnvelope(w) {
      const cols = Math.max(1, Math.floor(w)), out = [];
      const n = data.norm, step = data.earsStep;
      for (let x = 0; x < cols; x++) {
        const t0 = x / cols * data.duration, t1 = (x + 1) / cols * data.duration;
        let m = -120;
        for (let i = Math.floor((t0 - data.earsStart) / step); i <= (t1 - data.earsStart) / step; i++) {
          const e = data.ears[i]; if (e) m = Math.max(m, e[0], e[1]);
        }
        const s = speakingAt((t0 + t1) / 2);
        out.push([clamp((m - n.floor) / (n.top - n.floor)), s.size > 1 ? 'both' : s.size ? [...s][0] : null]);
      }
      return { w: cols, cols: out };
    }
    function drawTimeline(t) {
      const { ctx, w, h } = fitCanvas(timeline);
      ctx.clearRect(0, 0, w, h);
      if (!data) return;
      if (!envelope || envelope.w !== Math.floor(w)) envelope = buildEnvelope(w);
      const C = { voice: css('--accent'), wave: css('--wave'), ink: css('--ink'), muted: css('--muted') };
      const mid = h * 0.45, amp = h * 0.36, px = t / data.duration * w;
      envelope.cols.forEach(([v, who], x) => {
        const bh = Math.max(0.6, v * amp);
        ctx.globalAlpha = x <= px ? 1 : 0.45;
        ctx.fillStyle = who ? C.voice : C.wave; ctx.fillRect(x, mid - bh, 1, bh * 2);
      });
      ctx.globalAlpha = 0.8; ctx.fillStyle = C.muted;
      for (const l of data.lines) if (l[2] === 'aris') ctx.fillRect(l[0] / data.duration * w, h - 4, Math.max(1.5, (l[1] - l[0]) / data.duration * w), 3);
      ctx.globalAlpha = 1; ctx.fillStyle = C.ink; ctx.fillRect(Math.round(px) - 0.75, 1, 1.5, h - 2);
    }

    // ---------- words ----------
    function drawTranscript(t) {
      if (!data) return;
      const now = data.lines.filter(l => l[0] <= t && t <= l[1] + 0.25);
      let key, html;
      if (now.length) {
        html = now.slice(-2).map(l => {
          const words = l[3].split(' '), total = l[3].length, f = clamp((t - l[0]) / Math.max(0.2, l[1] - l[0]));
          let used = 0; const spoken = [], later = [];
          for (const w of words) { (used / total <= f ? spoken : later).push(w); used += w.length + 1; }
          return `<p class="replay__line">${WHO(l[2])}<span class="replay__text">${spoken.join(' ')} <span class="later">${later.join(' ')}</span></span></p>`;
        }).join('');
        key = html;
      } else {
        // between lines the space stays empty: a finished line is not kept
        html = '';
        key = html;
      }
      if (key !== lastKey) { transcript.innerHTML = html; lastKey = key; }
    }

    function draw(t) {
      drawHead(t); drawTimeline(t); drawTranscript(t);
      timeEl.textContent = fmt(t) + ' / ' + fmt(data ? data.duration : 0);
      let cur = null; for (const b of chapters) if (+b.dataset.t <= t + 0.5) cur = b;
      chapters.forEach(b => b.classList.toggle('is-current', b === cur));
    }

    function frame() {
      if (!playing) return;
      const t = audio.spatial.currentTime;
      if (Math.abs(audio.ordinary.currentTime - t) > 0.08) audio.ordinary.currentTime = t;
      if (data) draw(t);
      requestAnimationFrame(frame);
    }

    function applyMode() {
      audio.spatial.muted = mode !== 'spatial'; audio.ordinary.muted = mode !== 'ordinary';
      root.querySelectorAll('.replay__mode button').forEach(b => b.setAttribute('aria-checked', String(b.dataset.mode === mode)));
      if (data) draw(now());
    }

    async function play() {
      loadMedia(); await loadData();
      applyMode();
      const t = now();
      await Promise.all(Object.values(audio).map(ready));
      for (const a of Object.values(audio)) { if (Math.abs(a.currentTime - t) > 0.05) a.currentTime = t; }
      try { await Promise.all(Object.values(audio).map(a => a.play())); } catch (e) { return; }
      playing = true; root.setAttribute('data-playing', ''); playButton.setAttribute('aria-label', 'Pause');
      requestAnimationFrame(frame);
    }
    function pause() {
      playing = false; root.removeAttribute('data-playing'); playButton.setAttribute('aria-label', 'Play');
      for (const a of Object.values(audio)) a.pause();
      scrubT = audio.spatial.currentTime;
    }
    function seek(t) {
      t = clamp(t, 0, data ? data.duration : 400); scrubT = t;
      loadMedia();
      for (const m of Object.values(audio)) ready(m).then(() => { try { m.currentTime = t; } catch (e) {} });
      if (data) draw(t);
    }

    // For the 3D room (animate-room3d.js), which follows this clock.
    root.replay = {
      now, speakingAt: t => (data ? speakingAt(t) : new Set()), level: t => (data ? level(t) : [0, 0]),
      get mode() { return mode; }, get playing() { return playing; }
    };
    playButton.addEventListener('click', () => (playing ? pause() : play()));
    audio.spatial.addEventListener('ended', pause);
    root.querySelectorAll('.replay__mode button').forEach(b => b.addEventListener('click', () => { mode = b.dataset.mode; applyMode(); }));
    chapters.forEach(b => b.addEventListener('click', async () => { await loadData(); seek(+b.dataset.t); if (!playing) play(); }));
    let dragging = false;
    const scrub = e => { if (!data) return; const r = timeline.getBoundingClientRect(); seek((e.clientX - r.left) / r.width * data.duration); };
    timeline.addEventListener('pointerdown', e => { dragging = true; timeline.setPointerCapture(e.pointerId); loadData().then(() => scrub(e)); });
    timeline.addEventListener('pointermove', e => { if (dragging) scrub(e); });
    timeline.addEventListener('pointerup', () => { dragging = false; });
    new ResizeObserver(() => { envelope = null; if (data) draw(now()); else drawHead(0); }).observe(root);
    new MutationObserver(() => { if (data) draw(now()); else drawHead(0); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (data) draw(now()); else drawHead(0); });
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { loadData(); io.disconnect(); } }, { rootMargin: '400px' });
      io.observe(root);
    } else loadData();
    drawHead(0);
  }

  // Words compared by stem, so "lessons" and "lesson" count as the same word.
  const stem = w => {
    w = w.toLowerCase().replace(/[’']s$/, '').replace(/[^a-zà-ÿ]/g, '');
    if (w.length > 4 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
    return w;
  };
  const words = t => t.split(/([A-Za-zÀ-ÿ’']+)/);
  // Which words of b are new against a (longest common run of words, compared by stem).
  function changed(a, b) {
    const A = words(a).filter((_, i) => i % 2).map(stem), B = words(b).filter((_, i) => i % 2).map(stem);
    const L = Array.from({ length: A.length + 1 }, () => new Uint16Array(B.length + 1));
    for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--)
      L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const fresh = new Set();
    for (let i = 0, j = 0; j < B.length;) {
      if (i < A.length && A[i] === B[j]) { i++; j++; }
      else if (i < A.length && L[i + 1][j] >= L[i][j + 1]) i++;
      else fresh.add(j++);
    }
    return fresh;
  }

  // One question and one take at a time. Clicking the question brings up the next one, and the takes are
  // switched like the room's views. On a switch the words kept from the take before come back quickly, leaving gaps;
  // then the new words fill the gaps all at once in the accent, which fades slowly back to ink.
  const KEPT_MS = 14, GAP_MS = 900, HOLD_MS = 3000, FADE_MS = 6000;
  function setupAnswers(root) {
    const bar = root.querySelector('.answers__questions'), list = root.querySelector('.answers__list');
    bar.removeAttribute('role'); bar.className = 'answers__bar';
    const takes = document.createElement('div'); takes.className = 'answers__takes'; takes.setAttribute('role', 'tablist'); takes.setAttribute('aria-label', 'Takes');
    const nav = document.createElement('div'); nav.className = 'answers__nav';
    const qEl = document.createElement('button');                  // the question itself: click for the next one
    qEl.type = 'button'; qEl.className = 'answers__q'; qEl.setAttribute('aria-live', 'polite');
    nav.append(qEl); bar.append(nav, takes);                        // the question, then its takes
    const reduce = matchMedia('(prefers-reduced-motion: reduce)');
    fetch(root.dataset.src).then(r => r.json()).then(qs => {
      let shown = null, qi = 0;
      const showTake = (q, run, animate) => {
        takes.querySelectorAll('button').forEach(b => b.setAttribute('aria-selected', String(+b.dataset.run === run)));
        const before = shown && shown.q === q ? shown.run : null, slow = animate && !reduce.matches;
        list.innerHTML = '';
        const rows = q.answers.filter(a => a.run === run);
        let n = 0;                                                     // words written so far, across the answer and any reply
        const total = rows.reduce((c, a) => c + words(a.text).filter((_, k) => k % 2).length, 0);
        const fillAt = total * KEPT_MS + GAP_MS;                       // when the new words fill their gaps
        for (const a of rows) {
          const li = document.createElement('li');
          li.innerHTML = WHO(a.who);
          const prev = before === null ? null : q.answers.find(x => x.run === before && x.who === a.who && !!x.comeback === !!a.comeback);
          const fresh = slow && prev ? changed(prev.text, a.text) : new Set();
          const p = document.createElement('div'), parts = words(a.text);
          if (parts[0]) p.append(document.createTextNode(parts[0]));
          let w = 0;
          for (let k = 1; k < parts.length; k += 2) {
            const m = document.createElement('span'); m.textContent = parts[k] + (parts[k + 1] || '');
            if (slow) {
              m.className = 'answers__w' + (fresh.has(w) ? ' is-new' : '');
              m.style.animationDelay = fresh.has(w) ? `${fillAt}ms, ${fillAt + HOLD_MS}ms` : `${n * KEPT_MS}ms`;
              m.style.setProperty('--fade', FADE_MS + 'ms');
            }
            p.append(m); w++; n++;
          }
          li.append(p); list.append(li);
        }
        shown = { q, run };
      };
      const show = i => {
        qi = (i + qs.length) % qs.length;
        const q = qs[qi], runs = [...new Set(q.answers.map(a => a.run))];
        qEl.textContent = q.question; qEl.title = 'Next question';
        takes.innerHTML = '';
        for (const run of runs) {
          const b = document.createElement('button'); b.type = 'button'; b.setAttribute('role', 'tab'); b.dataset.run = run;
          b.textContent = run; b.setAttribute('aria-label', 'Take ' + run);
          b.addEventListener('click', () => showTake(q, run, true)); takes.append(b);
        }
        showTake(q, runs[runs.length - 1], false);
      };
      qEl.addEventListener('click', () => show(qi + 1));
      show(0);
    });
  }

  document.querySelectorAll('[data-replay]').forEach(setupReplay);
  document.querySelectorAll('[data-answers]').forEach(setupAnswers);
})();
