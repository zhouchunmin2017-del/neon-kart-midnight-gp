'use strict';
/* Neon Kart: Midnight Grand Prix — an original pseudo-3D kart racer.
   Everything is drawn and synthesised in code: no assets, no network. */

// ---------- pure helpers (also exercised by the Node sanity check) ----------
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function lerp(a, b, t) { return a + (b - a) * t; }
function easeIn(a, b, t) { return a + (b - a) * t * t; }
function easeInOut(a, b, t) { return a + (b - a) * (-Math.cos(t * Math.PI) / 2 + 0.5); }
function overlap(x1, w1, x2, w2) {
  const h1 = w1 / 2, h2 = w2 / 2;
  return !(x1 + h1 < x2 - h2 || x1 - h1 > x2 + h2);
}
function formatTime(t) {
  if (!isFinite(t) || t == null) return '--:--.---';
  const m = Math.floor(t / 60), s = Math.floor(t % 60), ms = Math.floor((t * 1000) % 1000);
  return m + ':' + String(s).padStart(2, '0') + '.' + String(ms).padStart(3, '0');
}
function rankOf(playerTotal, rivalTotals) {
  let r = 1;
  for (const t of rivalTotals) if (t > playerTotal) r++;
  return r;
}
const ORDINAL = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th'];

// ---------- track construction ----------
const SEG = 200;              // segment length (world units)
const RUMBLE = 3;             // segments per rumble strip
const ROAD_W = 2100;          // road half-width
const LANES = 3;
const CAM_H = 1150;
const CAM_DEPTH = 0.84;
const PLAYER_Z = CAM_H * CAM_DEPTH;
const DRAW_DIST = 150;
const MAX_SPEED = 12400;
const TOTAL_LAPS = 3;

function buildTrack() {
  const segments = [];
  let lastY = 0;
  function lastSegY() { return segments.length === 0 ? 0 : segments[segments.length - 1].p2.world.y; }
  function addSegment(curve, y) {
    const n = segments.length;
    segments.push({
      index: n, curve: curve,
      p1: { world: { y: lastSegY(), z: n * SEG }, camera: {}, screen: {} },
      p2: { world: { y: y, z: (n + 1) * SEG }, camera: {}, screen: {} },
      sprites: [], pickup: null, clip: 0, fog: 0, rendered: false,
      alt: Math.floor(n / RUMBLE) % 2 === 0, start: false
    });
  }
  function addRoad(enter, hold, leave, curve, y) {
    const startY = lastSegY(), endY = startY + (y || 0) * SEG, total = enter + hold + leave;
    let n;
    for (n = 0; n < enter; n++) addSegment(easeIn(0, curve, n / enter), easeInOut(startY, endY, n / total));
    for (n = 0; n < hold; n++) addSegment(curve, easeInOut(startY, endY, (enter + n) / total));
    for (n = 0; n < leave; n++) addSegment(easeInOut(curve, 0, n / leave), easeInOut(startY, endY, (enter + hold + n) / total));
  }
  // The Midnight GP circuit: harbour straight, neon esses, hill climb, hairpins.
  addRoad(25, 35, 25, 0, 0);        // start straight
  addRoad(30, 30, 30, 2, 8);        // gentle right, rising
  addRoad(30, 30, 30, -3, -8);      // left sweeper down
  addRoad(20, 25, 20, 0, 14);       // climb
  addRoad(35, 35, 35, 4, -18);      // fast right over the crest
  addRoad(25, 25, 25, -2, 6);       // esses entry
  addRoad(25, 25, 25, 3, 4);        // esses exit
  addRoad(30, 40, 30, -5, -10);     // harbour hairpin (left)
  addRoad(20, 30, 20, 0, 10);       // back straight climb
  addRoad(30, 30, 30, 5, -14);      // downhill right hairpin
  addRoad(25, 25, 25, -4, 8);       // kink left
  addRoad(30, 35, 30, 2, -8);       // final sweeper onto the straight
  // close the loop smoothly back to y = 0
  const dy = -lastSegY();
  const closeN = 30;
  const y0 = lastSegY();
  for (let n = 0; n < closeN; n++) addSegment(0, easeInOut(y0, y0 + dy, (n + 1) / closeN));

  const trackLength = segments.length * SEG;
  // roadside dressing + nitro canisters (deterministic placement)
  const pickupLanes = [-0.55, 0, 0.55, 0.28, -0.28];
  let pickupCount = 0;
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    if (i % 6 === 0) s.sprites.push({ type: 'pylon', offset: (Math.floor(i / 6) % 2 === 0 ? -1.28 : 1.28) });
    if (i % 41 === 20) s.sprites.push({ type: 'sign', offset: (Math.floor(i / 41) % 2 === 0 ? -2.1 : 2.1), word: ['NEON', 'GP', 'N2O', 'MIDNIGHT'][Math.floor(i / 41) % 4] });
    if (i % 17 === 9) s.sprites.push({ type: 'palm', offset: (Math.floor(i / 17) % 2 === 0 ? 1.75 : -1.75) });
    if (i > 30 && i % 52 === 26) { s.pickup = { offset: pickupLanes[pickupCount++ % pickupLanes.length], takenLap: -1 }; }
  }
  segments[0].sprites.push({ type: 'arch', offset: 0 });
  for (let i = 0; i < RUMBLE; i++) segments[i].start = true;
  return { segments: segments, trackLength: trackLength };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { clamp, lerp, overlap, formatTime, rankOf, buildTrack, SEG, MAX_SPEED, TOTAL_LAPS };
}

// ---------- browser game ----------
if (typeof document !== 'undefined') (function () {
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  const overlay = document.getElementById('overlay');
  const panel = document.getElementById('panel');

  const track = buildTrack();
  const segments = track.segments, trackLength = track.trackLength;
  function findSegment(z) { return segments[Math.floor(z / SEG) % segments.length]; }

  const RIVAL_DEFS = [
    { name: 'Vex',   color: '#ff2d95', suit: '#3a0a24', speed: 10550 },
    { name: 'Mira',  color: '#00e5ff', suit: '#06303a', speed: 10300 },
    { name: 'Kaito', color: '#ffe93d', suit: '#3a3405', speed: 10050 },
    { name: 'Rune',  color: '#7CFC9B', suit: '#0c3318', speed: 9850 },
    { name: 'Onyx',  color: '#b388ff', suit: '#241040', speed: 9600 },
    { name: 'Sable', color: '#ff8a3d', suit: '#3a1c05', speed: 9350 },
    { name: 'Ivy',   color: '#ff5d5d', suit: '#3a0d0d', speed: 9050 }
  ];

  let state = 'title'; // title | countdown | racing | paused | finished
  let player, rivals, raceTime, lapStart, lapTimes, bestLap, nitro, boosting;
  let countdownT, lastCount, message, messageT, shake, crashCd, skyOff, hillOff, prevRank;
  let attractT = 0;

  function resetRace() {
    player = { total: 0, x: 0, speed: 0, steerVis: 0 };
    rivals = RIVAL_DEFS.map(function (d, i) {
      return {
        name: d.name, color: d.color, suit: d.suit, base: d.speed,
        total: 620 + i * 640,                       // grid slots ahead of you: you start 8th
        lane: (i % 2 === 0 ? -0.52 : 0.52), offset: (i % 2 === 0 ? -0.52 : 0.52),
        speed: 0, phase: i * 1.7, number: i + 1
      };
    });
    raceTime = 0; lapStart = 0; lapTimes = []; bestLap = null;
    nitro = 45; boosting = false; message = ''; messageT = 0;
    shake = 0; crashCd = 0; skyOff = 0; hillOff = 0; prevRank = 8;
    for (const s of segments) if (s.pickup) s.pickup.takenLap = -1;
  }
  resetRace();

  // ---------- audio (synthesised, no assets) ----------
  let audio = null, muted = false;
  function ensureAudio() {
    if (audio) { if (audio.ctx.state === 'suspended') audio.ctx.resume(); return; }
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ac = new AC();
      const master = ac.createGain(); master.gain.value = muted ? 0 : 0.9; master.connect(ac.destination);
      const eng = ac.createOscillator(); eng.type = 'sawtooth'; eng.frequency.value = 55;
      const engFilter = ac.createBiquadFilter(); engFilter.type = 'lowpass'; engFilter.frequency.value = 420;
      const engGain = ac.createGain(); engGain.gain.value = 0;
      eng.connect(engFilter); engFilter.connect(engGain); engGain.connect(master); eng.start();
      audio = { ctx: ac, master: master, eng: eng, engGain: engGain, engFilter: engFilter };
    } catch (e) { audio = null; }
  }
  function beep(freq, dur, type, vol, when) {
    if (!audio || muted) return;
    const t0 = audio.ctx.currentTime + (when || 0);
    const o = audio.ctx.createOscillator(), g = audio.ctx.createGain();
    o.type = type || 'square'; o.frequency.setValueAtTime(freq, t0);
    g.gain.setValueAtTime(vol || 0.12, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    o.connect(g); g.connect(audio.master); o.start(t0); o.stop(t0 + dur + 0.02);
  }
  function crashSound() {
    if (!audio || muted) return;
    const ac = audio.ctx, len = ac.sampleRate * 0.18;
    const buf = ac.createBuffer(1, len, ac.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ac.createBufferSource(); src.buffer = buf;
    const g = ac.createGain(); g.gain.value = 0.25;
    const f = ac.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 900;
    src.connect(f); f.connect(g); g.connect(audio.master); src.start();
  }
  const sfx = {
    count: function () { beep(440, 0.16, 'square', 0.14); },
    go: function () { beep(880, 0.45, 'square', 0.16); },
    pickup: function () { beep(990, 0.09, 'sine', 0.16); beep(1320, 0.12, 'sine', 0.16, 0.07); beep(1760, 0.16, 'sine', 0.14, 0.14); },
    lap: function () { beep(784, 0.12, 'triangle', 0.16); beep(1047, 0.2, 'triangle', 0.16, 0.11); },
    overtake: function () { beep(1175, 0.08, 'sine', 0.1); },
    finish: function () { [523, 659, 784, 1047].forEach(function (f, i) { beep(f, 0.28, 'triangle', 0.16, i * 0.14); }); }
  };

  // ---------- input ----------
  const keys = { left: false, right: false, gas: false, brake: false, nitro: false };
  const KEYMAP = {
    ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right',
    ArrowUp: 'gas', KeyW: 'gas', ArrowDown: 'brake', KeyS: 'brake',
    ShiftLeft: 'nitro', ShiftRight: 'nitro', Space: 'nitro'
  };
  window.addEventListener('keydown', function (e) {
    if (KEYMAP[e.code]) { keys[KEYMAP[e.code]] = true; e.preventDefault(); }
    if (e.repeat) return;
    if (e.code === 'KeyM') toggleMute();
    if (e.code === 'KeyP' || e.code === 'Escape') togglePause();
    if (e.code === 'KeyR' && state !== 'title') startRace();
    if ((e.code === 'Enter' || e.code === 'Space') && (state === 'title' || state === 'finished')) startRace();
  });
  window.addEventListener('keyup', function (e) { if (KEYMAP[e.code]) keys[KEYMAP[e.code]] = false; });
  document.querySelectorAll('#touch button').forEach(function (btn) {
    const k = btn.getAttribute('data-key');
    function on(e) { e.preventDefault(); keys[k] = true; btn.classList.add('on'); ensureAudio(); }
    function off(e) { e.preventDefault(); keys[k] = false; btn.classList.remove('on'); }
    btn.addEventListener('pointerdown', on);
    btn.addEventListener('pointerup', off);
    btn.addEventListener('pointerleave', off);
    btn.addEventListener('pointercancel', off);
    btn.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  });
  const muteBtn = document.getElementById('muteBtn');
  function toggleMute() {
    muted = !muted;
    muteBtn.textContent = muted ? '🔇' : '🔊';
    if (audio) audio.master.gain.value = muted ? 0 : 0.9;
  }
  muteBtn.addEventListener('click', function () { ensureAudio(); toggleMute(); });
  document.getElementById('pauseBtn').addEventListener('click', togglePause);
  function togglePause() {
    if (state === 'racing' || state === 'countdown') { state = 'paused'; }
    else if (state === 'paused') { state = raceTime > 0 || countdownT <= 0 ? 'racing' : 'countdown'; }
  }
  function startRace() {
    ensureAudio();
    resetRace();
    overlay.classList.add('hidden');
    state = 'countdown'; countdownT = 3.4; lastCount = 4;
  }
  document.getElementById('startBtn').addEventListener('click', startRace);
  panel.addEventListener('click', function (e) {
    if (e.target && e.target.id === 'againBtn') startRace();
  });

  function showMessage(text, dur) { message = text; messageT = dur || 1.6; }

  // ---------- simulation ----------
  function updateRivals(dt, racing) {
    for (const r of rivals) {
      const seg = findSegment(r.total % trackLength);
      let target = r.base * (1 - Math.min(0.34, Math.abs(seg.curve) * 0.055));
      if (racing) { // gentle rubber-banding keeps the pack honest but beatable
        const gap = r.total - player.total;
        if (gap > 9000) target *= 0.94;
        else if (gap < -9000) target *= 1.05;
      }
      const accel = r.speed < target ? 5200 : 9000;
      r.speed += clamp(target - r.speed, -accel * dt, accel * dt);
      r.total += r.speed * dt;
      // wander between lanes, but settle before sharp curves
      const wander = Math.sin(r.total / 8500 + r.phase) * 0.34;
      r.offset = clamp(r.lane * 0.55 + wander, -0.78, 0.78);
    }
  }

  function update(dt) {
    if (messageT > 0) messageT -= dt;
    if (shake > 0) shake = Math.max(0, shake - dt * 1.6);
    if (crashCd > 0) crashCd -= dt;

    if (state === 'title') { // attract mode behind the panel
      attractT += dt;
      player.speed = 7600;
      player.total += player.speed * dt;
      player.x = Math.sin(attractT * 0.35) * 0.45;
      updateRivals(dt, false);
      return;
    }
    if (state === 'paused') return;
    if (state === 'finished') {
      player.speed = Math.max(0, player.speed - 2600 * dt);
      player.total += player.speed * dt;
      updateRivals(dt, false);
      return;
    }
    if (state === 'countdown') {
      countdownT -= dt;
      const c = Math.ceil(countdownT - 0.4);
      if (c !== lastCount && c >= 1 && c <= 3) { lastCount = c; sfx.count(); }
      if (countdownT <= 0.4) {
        state = 'racing'; raceTime = 0; lapStart = 0;
        showMessage('GO!', 0.9); sfx.go();
      }
      return;
    }
    // racing
    raceTime += dt;
    const posBefore = player.total;
    const playerSeg = findSegment((player.total + PLAYER_Z) % trackLength);
    const speedPct = player.speed / MAX_SPEED;
    const dx = dt * 2.35 * (0.25 + 0.75 * speedPct);
    const startX = player.x;
    if (keys.left) player.x -= dx;
    if (keys.right) player.x += dx;
    player.x -= dx * speedPct * playerSeg.curve * 0.31; // centrifugal push
    player.x = clamp(player.x, -2.5, 2.5);
    player.steerVis = lerp(player.steerVis, clamp((player.x - startX) / Math.max(dx, 0.001), -1, 1), 0.35);

    const offRoad = Math.abs(player.x) > 1;
    boosting = keys.nitro && nitro > 0 && player.speed > 800;
    if (boosting) nitro = Math.max(0, nitro - 36 * dt);
    let top = MAX_SPEED * (boosting ? 1.42 : 1);
    if (offRoad && !boosting) top = 3200;
    if (keys.gas || boosting) player.speed += (boosting ? 10500 : 7600) * dt;
    else if (keys.brake) player.speed -= 11500 * dt;
    else player.speed -= 2100 * dt;
    if (player.speed > top) player.speed = Math.max(top, player.speed - (offRoad ? 8200 : 4200) * dt);
    player.speed = clamp(player.speed, 0, MAX_SPEED * 1.45);
    if (offRoad && player.speed > 3200) shake = Math.max(shake, 0.12);

    player.total += player.speed * dt;
    updateRivals(dt, true);

    // nitro pickups
    const lapIndex = Math.floor(player.total / trackLength);
    for (let i = 0; i < 3; i++) {
      const s = segments[(playerSeg.index + i) % segments.length];
      if (s.pickup && s.pickup.takenLap !== lapIndex &&
          overlap(player.x, 0.5, s.pickup.offset, 0.42) && player.speed > 1200) {
        s.pickup.takenLap = lapIndex;
        nitro = Math.min(100, nitro + 38);
        showMessage('NITRO +38', 1.0); sfx.pickup();
      }
    }
    // rival contact: bump = big slowdown, tailgating = capped speed
    for (const r of rivals) {
      const dz = r.total - player.total;
      if (dz > -160 && dz < 460 && overlap(player.x, 0.4, r.offset, 0.4)) {
        if (player.speed > r.speed + 500 && crashCd <= 0) {
          player.speed = r.speed * 0.52;
          shake = 0.45; crashCd = 0.9;
          nitro = Math.max(0, nitro - 8);
          showMessage('BUMP! 💥', 0.9); crashSound();
        } else if (dz > 0 && player.speed > r.speed) {
          player.speed = r.speed;
        }
      }
    }
    // lap / finish crossings
    const lapBefore = Math.floor(posBefore / trackLength);
    const lapAfter = Math.floor(player.total / trackLength);
    if (lapAfter > lapBefore) {
      const lapTime = raceTime - lapStart;
      lapTimes.push(lapTime);
      if (bestLap == null || lapTime < bestLap) bestLap = lapTime;
      lapStart = raceTime;
      if (lapAfter >= TOTAL_LAPS) { finishRace(); return; }
      showMessage(lapAfter === TOTAL_LAPS - 1 ? 'FINAL LAP! 🏁' : 'LAP ' + (lapAfter + 1), 1.8);
      sfx.lap();
    }
    const rank = rankOf(player.total, rivals.map(function (r) { return r.total; }));
    if (rank < prevRank) { showMessage(ORDINAL[rank - 1].toUpperCase() + '!', 1.1); sfx.overtake(); }
    prevRank = rank;

    // engine note follows speed
    if (audio) {
      const sp = player.speed / MAX_SPEED;
      audio.eng.frequency.value = 52 + sp * 215 + (boosting ? 38 : 0);
      audio.engFilter.frequency.value = 380 + sp * 900;
      audio.engGain.gain.value = muted ? 0 : 0.016 + sp * 0.02;
    }
  }

  function finishRace() {
    state = 'finished';
    const rank = rankOf(player.total, rivals.map(function (r) { return r.total; }));
    sfx.finish();
    if (audio) audio.engGain.gain.value = 0;
    const medal = rank === 1 ? '🏆 CHAMPION OF THE MIDNIGHT GP!' :
      rank <= 3 ? '🥉 On the podium — superb drive!' :
      rank <= 5 ? 'Solid points finish. The podium is in reach.' :
      'The pack got away this time. Run it back!';
    panel.innerHTML =
      '<p class="kicker">FINISH · ' + ORDINAL[rank - 1].toUpperCase() + ' OF 8</p>' +
      '<h1>' + ORDINAL[rank - 1].toUpperCase() + '</h1>' +
      '<p class="result">' + medal + '</p>' +
      '<div class="stats">' +
      '<div><b>' + formatTime(raceTime) + '</b><small>TOTAL TIME</small></div>' +
      '<div><b>' + formatTime(bestLap) + '</b><small>BEST LAP</small></div>' +
      '<div><b>' + lapTimes.map(formatTime).join(' · ') + '</b><small>LAPS</small></div>' +
      '</div>' +
      '<button id="againBtn" type="button" style="' +
      'font:inherit;font-size:19px;font-weight:800;font-style:italic;cursor:pointer;color:#12041f;' +
      'border:0;border-radius:999px;padding:13px 38px;background:linear-gradient(90deg,#00e5ff,#7CFC9B 55%,#ffe93d);' +
      'box-shadow:0 6px 26px rgba(0,229,255,.45)">↻ Race again</button>' +
      '<p class="tip">Press R or Enter to restart instantly.</p>';
    overlay.classList.remove('hidden');
  }

  // ---------- drawing ----------
  const stars = [];
  for (let i = 0; i < 130; i++) stars.push({ x: (i * 137.5) % W, y: (i * 61.3) % 210, r: (i % 3) * 0.6 + 0.7, tw: i * 0.7 });

  function poly(points, color) {
    ctx.fillStyle = color; ctx.beginPath();
    ctx.moveTo(points[0], points[1]);
    for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
    ctx.closePath(); ctx.fill();
  }
  function rr(x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function project(p, camX, camY, camZ) {
    p.camera.x = (p.world.x || 0) - camX;
    p.camera.y = p.world.y - camY;
    p.camera.z = p.world.z - camZ;
    p.screen.scale = CAM_DEPTH / p.camera.z;
    p.screen.x = Math.round(W / 2 + p.screen.scale * p.camera.x * W / 2);
    p.screen.y = Math.round(H / 2 - p.screen.scale * p.camera.y * H / 2);
    p.screen.w = Math.round(p.screen.scale * ROAD_W * W / 2);
  }

  function drawSky(now) {
    const g = ctx.createLinearGradient(0, 0, 0, H * 0.62);
    g.addColorStop(0, '#070218'); g.addColorStop(0.45, '#1b0f3a');
    g.addColorStop(0.8, '#3d1160'); g.addColorStop(1, '#7a1e63');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    for (const s of stars) {
      const x = ((s.x - skyOff * 6) % W + W) % W;
      ctx.globalAlpha = 0.45 + 0.4 * Math.sin(now / 700 + s.tw);
      ctx.fillStyle = '#cfe9ff'; ctx.beginPath(); ctx.arc(x, s.y, s.r, 0, 7); ctx.fill();
    }
    ctx.globalAlpha = 1;
    // moon with neon halo
    const mx = W * 0.8 - (skyOff * 10 % 60), my = 74;
    const halo = ctx.createRadialGradient(mx, my, 8, mx, my, 86);
    halo.addColorStop(0, 'rgba(255,240,200,0.5)'); halo.addColorStop(1, 'rgba(255,240,200,0)');
    ctx.fillStyle = halo; ctx.fillRect(mx - 90, my - 90, 180, 180);
    ctx.fillStyle = '#fdf3d8'; ctx.beginPath(); ctx.arc(mx, my, 30, 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(210,190,150,0.55)';
    ctx.beginPath(); ctx.arc(mx - 9, my - 6, 6, 0, 7); ctx.arc(mx + 11, my + 9, 4.5, 0, 7); ctx.fill();
    // skyline silhouette (two parallax layers of lit towers)
    drawSkyline(hillOff * 14, H * 0.545, '#160a33', 1);
    drawSkyline(hillOff * 30 + 300, H * 0.565, '#0d0622', 1.35);
    // horizon glow strip
    const hg = ctx.createLinearGradient(0, H * 0.5, 0, H * 0.62);
    hg.addColorStop(0, 'rgba(255,45,149,0)'); hg.addColorStop(1, 'rgba(255,45,149,0.28)');
    ctx.fillStyle = hg; ctx.fillRect(0, H * 0.5, W, H * 0.12);
  }
  function drawSkyline(off, baseY, color, scale) {
    ctx.fillStyle = color;
    const bw = 46 * scale;
    for (let i = -1; i < W / bw + 2; i++) {
      const idx = i + Math.floor(off / bw);
      const hgt = (38 + ((idx * 53) % 74 + 74) % 74) * scale;
      const x = i * bw - (off % bw);
      ctx.fillRect(x, baseY - hgt, bw - 5, hgt);
      ctx.fillStyle = 'rgba(255,233,61,0.75)';
      for (let wy = 0; wy < 4; wy++) for (let wx = 0; wx < 3; wx++) {
        if (((idx * 7 + wy * 3 + wx * 11) % 5) < 2)
          ctx.fillRect(x + 6 + wx * 12 * scale, baseY - hgt + 8 + wy * 16 * scale, 4, 6);
      }
      ctx.fillStyle = color;
    }
  }

  function drawSegment(seg) {
    const p1 = seg.p1.screen, p2 = seg.p2.screen;
    const grass = seg.alt ? '#101c42' : '#0c1736';
    ctx.fillStyle = grass; ctx.fillRect(0, p2.y, W, p1.y - p2.y);
    // subtle ground sparkle bands
    if (seg.alt) { ctx.fillStyle = 'rgba(0,229,255,0.05)'; ctx.fillRect(0, p2.y, W, Math.max(1, (p1.y - p2.y) / 3)); }
    const r1 = p1.w / 7, r2 = p2.w / 7;
    const rumble = seg.alt ? '#ff2d95' : '#eaf6ff';
    poly([p1.x - p1.w - r1, p1.y, p1.x - p1.w, p1.y, p2.x - p2.w, p2.y, p2.x - p2.w - r2, p2.y], rumble);
    poly([p1.x + p1.w + r1, p1.y, p1.x + p1.w, p1.y, p2.x + p2.w, p2.y, p2.x + p2.w + r2, p2.y], rumble);
    if (seg.start) { // chequered start line
      const cols = 8;
      for (let c = 0; c < cols; c++) {
        const xa1 = p1.x - p1.w + (2 * p1.w * c) / cols, xa2 = p1.x - p1.w + (2 * p1.w * (c + 1)) / cols;
        const xb1 = p2.x - p2.w + (2 * p2.w * c) / cols, xb2 = p2.x - p2.w + (2 * p2.w * (c + 1)) / cols;
        poly([xa1, p1.y, xa2, p1.y, xb2, p2.y, xb1, p2.y], c % 2 ? '#0b0b18' : '#f4f8ff');
      }
    } else {
      poly([p1.x - p1.w, p1.y, p1.x + p1.w, p1.y, p2.x + p2.w, p2.y, p2.x - p2.w, p2.y],
        seg.alt ? '#26264a' : '#202040');
      if (seg.alt) { // glowing lane lines
        const lw1 = Math.max(1, p1.w * 0.012), lw2 = Math.max(1, p2.w * 0.012);
        for (let lane = 1; lane < LANES; lane++) {
          const lx1 = p1.x - p1.w + (2 * p1.w * lane) / LANES;
          const lx2 = p2.x - p2.w + (2 * p2.w * lane) / LANES;
          poly([lx1 - lw1, p1.y, lx1 + lw1, p1.y, lx2 + lw2, p2.y, lx2 - lw2, p2.y], 'rgba(0,229,255,0.8)');
        }
      }
    }
    if (seg.fog > 0) {
      ctx.fillStyle = 'rgba(43,16,84,' + (seg.fog * 0.85).toFixed(3) + ')';
      ctx.fillRect(0, p2.y, W, p1.y - p2.y);
    }
  }

  function drawKart(cx, bottomY, w, color, suit, number, steer, flame, now) {
    const h = w * 0.66;
    ctx.save();
    ctx.translate(cx, bottomY);
    ctx.rotate(steer * 0.045);
    // shadow
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.beginPath(); ctx.ellipse(0, -h * 0.02, w * 0.52, h * 0.09, 0, 0, 7); ctx.fill();
    // nitro flames
    if (flame) {
      for (const sgn of [-1, 1]) {
        const fx = sgn * w * 0.17, fl = h * (0.42 + Math.random() * 0.3);
        poly([fx - w * 0.055, -h * 0.1, fx + w * 0.055, -h * 0.1, fx, -h * 0.1 + fl], '#00e5ff');
        poly([fx - w * 0.03, -h * 0.1, fx + w * 0.03, -h * 0.1, fx, -h * 0.1 + fl * 0.62], '#ffffff');
      }
    }
    // rear wheels
    for (const sgn of [-1, 1]) {
      ctx.fillStyle = '#0a0a14';
      rr(sgn * w * 0.5 - w * 0.13, -h * 0.42, w * 0.26, h * 0.42, w * 0.06); ctx.fill();
      ctx.fillStyle = color;
      rr(sgn * w * 0.5 - w * 0.13, -h * 0.42, w * 0.26, h * 0.09, w * 0.04); ctx.fill();
      ctx.fillStyle = '#2c2c48';
      ctx.beginPath(); ctx.arc(sgn * w * 0.5, -h * 0.2, w * 0.055, 0, 7); ctx.fill();
    }
    // body
    poly([-w * 0.42, -h * 0.08, -w * 0.34, -h * 0.46, w * 0.34, -h * 0.46, w * 0.42, -h * 0.08], color);
    poly([-w * 0.42, -h * 0.08, -w * 0.34, -h * 0.46, -w * 0.12, -h * 0.46, -w * 0.14, -h * 0.08], 'rgba(255,255,255,0.22)');
    // exhausts
    ctx.fillStyle = '#c9d4e8';
    for (const sgn of [-1, 1]) { rr(sgn * w * 0.17 - w * 0.045, -h * 0.16, w * 0.09, h * 0.09, w * 0.03); ctx.fill(); }
    // spoiler
    ctx.fillStyle = '#14142a';
    rr(-w * 0.46, -h * 0.86, w * 0.92, h * 0.09, w * 0.03); ctx.fill();
    ctx.fillStyle = color; rr(-w * 0.46, -h * 0.86, w * 0.92, h * 0.035, w * 0.02); ctx.fill();
    ctx.fillStyle = '#14142a';
    ctx.fillRect(-w * 0.3, -h * 0.78, w * 0.05, h * 0.2);
    ctx.fillRect(w * 0.25, -h * 0.78, w * 0.05, h * 0.2);
    // driver torso + arms
    ctx.fillStyle = suit;
    rr(-w * 0.19, -h * 0.78, w * 0.38, h * 0.4, w * 0.1); ctx.fill();
    ctx.strokeStyle = suit; ctx.lineWidth = Math.max(2, w * 0.075); ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-w * 0.17, -h * 0.66); ctx.lineTo(-w * 0.3 + steer * w * 0.05, -h * 0.5);
    ctx.moveTo(w * 0.17, -h * 0.66); ctx.lineTo(w * 0.3 + steer * w * 0.05, -h * 0.5);
    ctx.stroke();
    // seat back
    ctx.fillStyle = '#14142a'; rr(-w * 0.22, -h * 0.62, w * 0.44, h * 0.3, w * 0.07); ctx.fill();
    ctx.fillStyle = color; rr(-w * 0.22, -h * 0.62, w * 0.44, h * 0.07, w * 0.03); ctx.fill();
    // helmet
    const hy = -h * 0.92, hr = w * 0.185;
    ctx.fillStyle = color; ctx.beginPath(); ctx.arc(steer * w * 0.04, hy, hr, 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.beginPath(); ctx.arc(steer * w * 0.04, hy, hr, Math.PI * 1.08, Math.PI * 1.42); ctx.lineTo(steer * w * 0.04, hy); ctx.fill();
    ctx.fillStyle = '#101024';
    rr(steer * w * 0.04 - hr * 0.95, hy - hr * 0.12, hr * 1.9, hr * 0.34, hr * 0.16); ctx.fill();
    // number plate
    if (w > 46) {
      ctx.fillStyle = '#f4f8ff'; ctx.beginPath(); ctx.arc(0, -h * 0.27, w * 0.105, 0, 7); ctx.fill();
      ctx.fillStyle = '#14142a'; ctx.font = '900 ' + Math.round(w * 0.14) + 'px Arial';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(number), 0, -h * 0.26);
    }
    ctx.restore();
  }

  function drawSprite(seg, spr, now) {
    const p = seg.p1.screen;
    const scale = p.scale;
    const destX = p.x + scale * spr.offset * ROAD_W * W / 2;
    const destY = p.y;
    if (spr.type === 'arch') {
      const aw = p.w * 2.5, ah = p.w * 1.15;
      ctx.fillStyle = '#14142a';
      ctx.fillRect(destX - aw / 2, destY - ah, Math.max(2, p.w * 0.07), ah);
      ctx.fillRect(destX + aw / 2 - Math.max(2, p.w * 0.07), destY - ah, Math.max(2, p.w * 0.07), ah);
      const bh = Math.max(3, ah * 0.2);
      ctx.fillStyle = '#1b0f3a'; ctx.fillRect(destX - aw / 2, destY - ah, aw, bh);
      const cols = 16;
      for (let c = 0; c < cols; c++) {
        ctx.fillStyle = c % 2 ? '#f4f8ff' : '#0b0b18';
        ctx.fillRect(destX - aw / 2 + (aw * c) / cols, destY - ah, aw / cols, bh / 2);
        ctx.fillStyle = c % 2 ? '#0b0b18' : '#f4f8ff';
        ctx.fillRect(destX - aw / 2 + (aw * c) / cols, destY - ah + bh / 2, aw / cols, bh / 2);
      }
      if (aw > 240) {
        ctx.fillStyle = '#00e5ff'; ctx.font = '900 italic ' + Math.round(bh * 0.62) + 'px Arial';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.shadowColor = '#ff2d95'; ctx.shadowBlur = 12;
        ctx.fillText('MIDNIGHT GP', destX, destY - ah - bh * 0.55);
        ctx.shadowBlur = 0;
      }
      return;
    }
    if (spr.type === 'pylon') {
      const hgt = scale * 1500 * H / 2, wid = Math.max(1.5, scale * 200 * W / 2);
      const col = spr.offset < 0 ? '#ff2d95' : '#00e5ff';
      ctx.fillStyle = 'rgba(10,8,28,0.9)'; ctx.fillRect(destX - wid / 2, destY - hgt, wid, hgt);
      ctx.fillStyle = col; ctx.shadowColor = col; ctx.shadowBlur = wid > 3 ? 14 : 0;
      ctx.fillRect(destX - wid / 2, destY - hgt, wid, hgt * 0.16);
      ctx.fillRect(destX - wid * 0.18, destY - hgt * 0.82, wid * 0.36, hgt * 0.82);
      ctx.shadowBlur = 0;
      return;
    }
    if (spr.type === 'sign') {
      const hgt = scale * 1950 * H / 2, wid = scale * 1350 * W / 2;
      if (wid < 4) return;
      ctx.fillStyle = '#14142a'; ctx.fillRect(destX - wid * 0.03, destY - hgt * 0.72, wid * 0.06, hgt * 0.72);
      ctx.fillStyle = '#12082e'; rr(destX - wid / 2, destY - hgt, wid, hgt * 0.34, wid * 0.04); ctx.fill();
      ctx.strokeStyle = '#ff2d95'; ctx.lineWidth = Math.max(1, wid * 0.02); ctx.stroke();
      if (wid > 44) {
        ctx.fillStyle = '#ffe93d'; ctx.font = '900 italic ' + Math.round(hgt * 0.2) + 'px Arial';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.shadowColor = '#ff2d95'; ctx.shadowBlur = 10;
        ctx.fillText(spr.word, destX, destY - hgt * 0.83);
        ctx.shadowBlur = 0;
      }
      return;
    }
    if (spr.type === 'palm') {
      const hgt = scale * 2250 * H / 2;
      if (hgt < 6) return;
      const lean = spr.offset < 0 ? 1 : -1;
      ctx.strokeStyle = '#0e2a3a'; ctx.lineWidth = Math.max(1.5, hgt * 0.035); ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(destX, destY);
      ctx.quadraticCurveTo(destX + lean * hgt * 0.06, destY - hgt * 0.6, destX + lean * hgt * 0.2, destY - hgt);
      ctx.stroke();
      const tx = destX + lean * hgt * 0.2, ty = destY - hgt;
      ctx.strokeStyle = '#0f766e'; ctx.lineWidth = Math.max(1.2, hgt * 0.028);
      for (let i = 0; i < 6; i++) {
        const a = Math.PI * (0.08 + i * 0.17);
        ctx.beginPath(); ctx.moveTo(tx, ty);
        ctx.quadraticCurveTo(tx + Math.cos(a) * hgt * 0.3, ty - Math.sin(a) * hgt * 0.22,
          tx + Math.cos(a) * hgt * 0.44, ty - Math.sin(a) * hgt * 0.1 + hgt * 0.1);
        ctx.stroke();
      }
      ctx.fillStyle = '#00e5ff'; ctx.shadowColor = '#00e5ff'; ctx.shadowBlur = 8;
      ctx.beginPath(); ctx.arc(tx, ty + hgt * 0.03, Math.max(1.2, hgt * 0.022), 0, 7); ctx.fill();
      ctx.shadowBlur = 0;
    }
  }

  function drawPickup(seg, now) {
    const lapIndex = Math.floor(player.total / trackLength);
    if (!seg.pickup || seg.pickup.takenLap === lapIndex) return;
    const p = seg.p1.screen, scale = p.scale;
    const destX = p.x + scale * seg.pickup.offset * ROAD_W * W / 2;
    const bob = Math.sin(now / 260 + seg.index) * scale * 260 * H / 2;
    const destY = p.y - scale * 620 * H / 2 + bob;
    const w = scale * 520 * W / 2, h = w * 1.5;
    if (w < 3) return;
    ctx.save();
    ctx.shadowColor = '#00e5ff'; ctx.shadowBlur = 18;
    const g = ctx.createLinearGradient(destX, destY - h, destX, destY);
    g.addColorStop(0, '#a5f3fc'); g.addColorStop(0.5, '#00e5ff'); g.addColorStop(1, '#0369a1');
    ctx.fillStyle = g; rr(destX - w / 2, destY - h, w, h, w * 0.42); ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#082f49'; rr(destX - w * 0.2, destY - h * 1.12, w * 0.4, h * 0.16, w * 0.08); ctx.fill();
    if (w > 26) {
      ctx.fillStyle = '#ffffff'; ctx.font = '900 ' + Math.round(w * 0.42) + 'px Arial';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('N₂', destX, destY - h * 0.52);
    }
    ctx.strokeStyle = 'rgba(0,229,255,0.65)'; ctx.lineWidth = Math.max(1, w * 0.05);
    ctx.beginPath(); ctx.ellipse(destX, p.y - 2, w * 0.85, w * 0.22, 0, 0, 7); ctx.stroke();
    ctx.restore();
  }

  function render(now) {
    const position = ((player.total % trackLength) + trackLength) % trackLength;
    const baseSeg = findSegment(position);
    const basePct = (position % SEG) / SEG;
    const playerSeg = findSegment(position + PLAYER_Z);
    const playerPct = ((position + PLAYER_Z) % SEG) / SEG;
    const playerY = lerp(playerSeg.p1.world.y, playerSeg.p2.world.y, playerPct);
    skyOff += playerSeg.curve * (player.speed / MAX_SPEED) * 0.012;
    hillOff += playerSeg.curve * (player.speed / MAX_SPEED) * 0.03;

    ctx.save();
    if (shake > 0) ctx.translate((Math.random() - 0.5) * shake * 16, (Math.random() - 0.5) * shake * 12);
    drawSky(now);

    let maxy = H, x = 0, dx = -(baseSeg.curve * basePct);
    for (let n = 0; n < DRAW_DIST; n++) {
      const seg = segments[(baseSeg.index + n) % segments.length];
      seg.looped = seg.index < baseSeg.index;
      seg.fog = Math.pow(n / DRAW_DIST, 2.4) * 0.92;
      seg.clip = maxy; seg.rendered = false;
      project(seg.p1, player.x * ROAD_W - x, playerY + CAM_H, position - (seg.looped ? trackLength : 0));
      project(seg.p2, player.x * ROAD_W - x - dx, playerY + CAM_H, position - (seg.looped ? trackLength : 0));
      x += dx; dx += seg.curve;
      if (seg.p1.camera.z <= CAM_DEPTH || seg.p2.screen.y >= seg.p1.screen.y || seg.p2.screen.y >= maxy) continue;
      drawSegment(seg);
      seg.rendered = true;
      maxy = seg.p1.screen.y;
    }
    // sprites, pickups and rivals, far to near
    for (let n = DRAW_DIST - 1; n >= 0; n--) {
      const seg = segments[(baseSeg.index + n) % segments.length];
      if (!seg.rendered) continue;
      ctx.save();
      ctx.beginPath(); ctx.rect(0, 0, W, seg.clip); ctx.clip();
      for (const spr of seg.sprites) drawSprite(seg, spr, now);
      drawPickup(seg, now);
      for (const r of rivals) {
        const rz = ((r.total % trackLength) + trackLength) % trackLength;
        if (findSegment(rz) !== seg) continue;
        const dz = r.total - player.total;
        if (dz < -700 || dz > DRAW_DIST * SEG) continue;
        const pct = (rz % SEG) / SEG;
        const sx = lerp(seg.p1.screen.x, seg.p2.screen.x, pct);
        const sy = lerp(seg.p1.screen.y, seg.p2.screen.y, pct);
        const scale = lerp(seg.p1.screen.scale, seg.p2.screen.scale, pct);
        const destX = sx + scale * r.offset * ROAD_W * W / 2;
        const kartW = scale * 730 * W / 2;
        if (kartW < 4) continue;
        drawKart(destX, sy, kartW, r.color, r.suit, r.number,
          clamp(seg.curve * 0.16, -1, 1), false, now);
      }
      ctx.restore();
    }
    // player kart
    const speedPct = player.speed / MAX_SPEED;
    const bounce = Math.sin(now / 38) * speedPct * (Math.abs(player.x) > 1 ? 5 : 1.6);
    const kartW = 268;
    const kartX = W / 2 - player.steerVis * 14;
    const kartY = H - 26 + bounce;
    drawKart(kartX, kartY, kartW, '#00e5ff', '#0b2a4a', 7, player.steerVis, boosting, now);
    // boost speed lines
    if (boosting) {
      ctx.strokeStyle = 'rgba(165,243,252,0.55)'; ctx.lineWidth = 2;
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * Math.PI * 2 + now / 900;
        const r0 = 240 + (i * 47) % 130, r1 = r0 + 46 + Math.random() * 40;
        ctx.beginPath();
        ctx.moveTo(W / 2 + Math.cos(a) * r0, H / 2 + Math.sin(a) * r0 * 0.62);
        ctx.lineTo(W / 2 + Math.cos(a) * r1, H / 2 + Math.sin(a) * r1 * 0.62);
        ctx.stroke();
      }
    }
    ctx.restore();
    drawHUD(now);
  }

  function hudText(text, x, y, size, color, align, glow) {
    ctx.font = '900 italic ' + size + 'px Arial';
    ctx.textAlign = align || 'left'; ctx.textBaseline = 'top';
    if (glow) { ctx.shadowColor = glow; ctx.shadowBlur = 12; }
    ctx.fillStyle = 'rgba(5,3,18,0.55)';
    ctx.fillText(text, x + 2, y + 2);
    ctx.fillStyle = color; ctx.fillText(text, x, y);
    ctx.shadowBlur = 0;
  }

  function drawHUD(now) {
    if (state === 'title') return;
    const lap = clamp(Math.floor(player.total / trackLength) + 1, 1, TOTAL_LAPS);
    const rank = rankOf(player.total, rivals.map(function (r) { return r.total; }));
    // top-left: lap + times
    hudText('LAP ' + lap + '/' + TOTAL_LAPS, 20, 14, 30, '#ffffff', 'left', '#00e5ff');
    hudText(formatTime(raceTime), 20, 50, 21, '#ffe93d');
    hudText('BEST ' + formatTime(bestLap), 20, 76, 15, '#9fd8ff');
    // top-right: position
    hudText(ORDINAL[rank - 1].toUpperCase(), W - 20, 10, 46, rank === 1 ? '#ffe93d' : '#ffffff', 'right', '#ff2d95');
    hudText('of 8', W - 20, 60, 16, '#9fd8ff', 'right');
    // progress bar with every kart
    const bx = W / 2 - 190, bw = 380, by = 26;
    ctx.fillStyle = 'rgba(8,6,32,0.62)'; rr(bx - 12, by - 12, bw + 24, 34, 12); ctx.fill();
    ctx.strokeStyle = 'rgba(0,229,255,0.5)'; ctx.lineWidth = 1; ctx.stroke();
    ctx.fillStyle = 'rgba(234,246,255,0.35)'; ctx.fillRect(bx, by + 3, bw, 4);
    for (let i = 0; i <= TOTAL_LAPS; i++) {
      ctx.fillStyle = '#eaf6ff'; ctx.fillRect(bx + (bw * i) / TOTAL_LAPS - 1, by - 2, 2, 14);
    }
    function dot(total, color, r, ring) {
      const t = clamp(total / (TOTAL_LAPS * trackLength), 0, 1);
      ctx.fillStyle = color; ctx.beginPath(); ctx.arc(bx + bw * t, by + 5, r, 0, 7); ctx.fill();
      if (ring) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke(); }
    }
    for (const r of rivals) dot(r.total, r.color, 5, false);
    dot(player.total, '#ffffff', 7, true);
    hudText('PROGRESS', W / 2, by + 13, 10, '#7e93c4', 'center');
    // bottom-right speedometer
    const hudLift = (window.matchMedia && window.matchMedia('(pointer:coarse)').matches) ? 92 : 0;
    const kmh = Math.round(player.speed / MAX_SPEED * 186);
    hudText(String(kmh), W - 86, H - 74 - hudLift, 52, boosting ? '#00e5ff' : '#ffffff', 'right', boosting ? '#00e5ff' : null);
    hudText('km/h', W - 20, H - 40 - hudLift, 17, '#9fd8ff', 'right');
    // bottom-left nitro meter
    const nx = 20, ny = H - 46 - hudLift, nw = 210;
    hudText('NITRO', nx, ny - 24, 15, '#ffd7ec', 'left', '#ff2d95');
    ctx.fillStyle = 'rgba(8,6,32,0.65)'; rr(nx, ny, nw, 17, 8); ctx.fill();
    ctx.strokeStyle = 'rgba(255,45,149,0.7)'; ctx.lineWidth = 1.5; ctx.stroke();
    if (nitro > 0) {
      const g = ctx.createLinearGradient(nx, 0, nx + nw, 0);
      g.addColorStop(0, '#ff2d95'); g.addColorStop(0.6, '#00e5ff'); g.addColorStop(1, '#a5f3fc');
      ctx.fillStyle = g; rr(nx + 2, ny + 2, (nw - 4) * nitro / 100, 13, 6); ctx.fill();
    }
    if (nitro >= 99) hudText('FULL — BURN IT!', nx + nw + 12, ny - 2, 14, '#ffe93d');
    // centre message / countdown / pause
    if (state === 'countdown') {
      const c = Math.ceil(countdownT - 0.4);
      const label = c >= 1 ? String(c) : 'GO!';
      const scalePulse = 1 + Math.max(0, (countdownT % 1) - 0.75) * 1.4;
      ctx.save(); ctx.translate(W / 2, H * 0.36); ctx.scale(scalePulse, scalePulse);
      hudText(label, 0, -52, 104, c >= 1 ? '#ffe93d' : '#7CFC9B', 'center', '#ff2d95');
      ctx.restore();
      hudText('Get ready…', W / 2, H * 0.36 + 66, 20, '#c9d8ff', 'center');
    } else if (messageT > 0 && message) {
      ctx.globalAlpha = clamp(messageT / 0.35, 0, 1);
      hudText(message, W / 2, H * 0.3, 44, '#ffffff', 'center', '#ff2d95');
      ctx.globalAlpha = 1;
    }
    if (state === 'paused') {
      ctx.fillStyle = 'rgba(5,3,18,0.55)'; ctx.fillRect(0, 0, W, H);
      hudText('⏸ PAUSED', W / 2, H * 0.4, 52, '#ffffff', 'center', '#00e5ff');
      hudText('P / Esc to resume · R to restart · M to mute', W / 2, H * 0.4 + 66, 18, '#c9d8ff', 'center');
    }
  }

  // ---------- main loop ----------
  let last = performance.now();
  function frame(now) {
    const dt = clamp((now - last) / 1000, 0, 0.05);
    last = now;
    update(dt);
    render(now);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();
