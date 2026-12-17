/* Bowling by PewPlay — original PewPlay game, revised.
   Ten frames on a perspective lane: drag to position, swipe up to bowl,
   curve the swipe for spin. Physics and scoring kept from the original;
   shell rebuilt on the common PewPlay UI with vs Computer (3 levels),
   2 players on one device and Online (common lobby, host arbitrates).
   Bowling is turn-based (players alternate frames), so there is no
   pewplay-net.js / latency rule 4a: each throw is sent as parameters
   plus a seed and simulated identically on both screens with a fixed
   physics step; the host then broadcasts the authoritative score.
   Zero-bar HUD (Tank Duel standard, adapted): mode panel top-left, big
   scoreboard + scoresheet panel top-centre, red fullscreen + pause/sound
   top-right (also in the menu), mini ping bottom-left online only.
   Panels barely rounded, never pills; drag/swipe only, no touch buttons. */
(function () {
  'use strict';

  var GAME_ID = 'bowling';
  var LANE_W = 1.05, LANE_L = 18.3, BALL_R = 0.109, PIN_R = 0.06, GUTTER = 0.12;
  var PIN_POS = [];
  (function () {
    var s = 0.3048, z0 = 16.5;
    for (var r = 0; r < 4; r++) for (var i = 0; i <= r; i++) PIN_POS.push([(i - r / 2) * s, z0 + r * s * 0.866]);
  })();
  var ALL_PINS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function store(k, v) {
    try {
      if (v === undefined) return localStorage.getItem(GAME_ID + ':' + k);
      localStorage.setItem(GAME_ID + ':' + k, v);
    } catch (e) { return null; }
  }
  /* deterministic rng so an online throw plays out identically everywhere */
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- sound (WebAudio, from code) ---------- */
  var muted = store('muted') === '1';
  var AC = null;
  function audio() {
    if (!AC) { try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { AC = null; } }
    if (AC && AC.state === 'suspended') AC.resume();
    return AC;
  }
  function tone(freq, dur, type, vol, slide) {
    if (muted) return;
    var ac = audio(); if (!ac) return;
    var o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime;
    o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, slide), t + dur);
    g.gain.setValueAtTime(vol || 0.05, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(ac.destination); o.start(t); o.stop(t + dur);
  }
  function noise(dur, vol, freq) {
    if (muted) return;
    var ac = audio(); if (!ac) return;
    var n = Math.floor(ac.sampleRate * dur), buf = ac.createBuffer(1, n, ac.sampleRate), d = buf.getChannelData(0);
    for (var i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
    var src = ac.createBufferSource(); src.buffer = buf;
    var f = ac.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = freq || 400;
    var g = ac.createGain(); g.gain.value = vol || 0.05;
    src.connect(f); f.connect(g); g.connect(ac.destination); src.start();
  }
  function sClick() { tone(660, 0.07, 'triangle', 0.04); }
  function sPin() { tone(420 + Math.random() * 380, 0.05, 'square', 0.03); noise(0.06, 0.03, 2400); }
  function sStrike() { [523, 659, 784, 1046].forEach(function (f, i) { setTimeout(function () { tone(f, 0.16, 'triangle', 0.06); }, i * 90); }); }
  function sSpare() { [523, 784].forEach(function (f, i) { setTimeout(function () { tone(f, 0.14, 'triangle', 0.05); }, i * 100); }); }
  function sWin() { [392, 523, 659, 784, 1046].forEach(function (f, i) { setTimeout(function () { tone(f, 0.2, 'triangle', 0.06); }, i * 110); }); }
  function sLose() { tone(330, 0.25, 'triangle', 0.05, 196); }

  /* ---------- DOM ---------- */
  var startEl = document.getElementById('start');
  var stageEl = document.getElementById('stage');
  var hudModeEl = document.getElementById('hud-mode');
  var hudModeName = document.getElementById('hud-mode-name');
  var hudModeSub = document.getElementById('hud-mode-sub');
  var scoreboardEl = document.getElementById('scoreboard');
  var sheetEl = document.getElementById('sheet');
  var pingEl = document.getElementById('ping');
  var pingMs = document.getElementById('ping-ms');
  var btnPause = document.getElementById('btn-pause');
  var btnFs = document.getElementById('btn-fullscreen');
  var pingRtt = null;
  var overlayEl = document.getElementById('overlay');
  var resultEl = document.getElementById('result');
  var hintEl = document.getElementById('hint');
  var hudTurn = document.getElementById('hud-turn');
  var hudScore = document.getElementById('hud-score');
  var hudFrame = document.getElementById('hud-frame');
  var recordEl = document.getElementById('record');
  var canvas = document.getElementById('game');
  var ctx = canvas.getContext('2d');

  /* ---------- state ---------- */
  var mode = 'cpu';            // cpu | duo | online
  var level = clamp(parseInt(store('level') || '1', 10) || 0, 0, 2);
  var playing = false, paused = false, panelOpen = false, counted = false;
  var room = null, mySlot = 0;
  var stateSeq = 0, appliedSeq = 0, pendingSnap = null;
  var againMe = false, againPeer = false;
  var lastPeerSeen = 0, lastPeerBeat = 0, beatTimer = 0, waitingShown = false, hiddenSince = 0;
  var timers = [];
  function after(sec, fn) { timers.push({ t: sec, fn: fn }); }

  var S = null;                // match state
  var pins = [], ball = null, aimX = 0, swipe = null, camZ = 0;
  var msg = '', msgT = 0, msgCol = '#fff';
  var settleT = 0, rollT = 0, rollStartPins = 10, rng = Math.random;
  var cpuAim = null;

  function emptyFrames() {
    return [0, 1].map(function () {
      return Array.from({ length: 10 }, function () { return []; });
    });
  }
  function resetMatch(first) {
    S = {
      frames: emptyFrames(), first: first, cur: first, frame: 0, roll: 0,
      standing: ALL_PINS.slice(), phase: 'aim', over: false, winner: -1, lastDown: -1
    };
    ball = null; aimX = 0; camZ = 0; msg = ''; msgT = 0; cpuAim = null;
    newRack(S.standing);
  }
  function newRack(standing) {
    pins = standing.map(function (i) {
      return { idx: i, x: PIN_POS[i][0], z: PIN_POS[i][1], vx: 0, vz: 0, up: true, fall: 0 };
    });
  }
  function names() {
    if (mode === 'cpu') return ['You', 'CPU'];
    if (mode === 'duo') return ['Player 1', 'Player 2'];
    return mySlot === 0 ? ['You', 'Rival'] : ['Rival', 'You'];
  }
  function marks() { return ['●', '■']; }   // round vs square, besides colour
  function myTurn() {
    if (!playing || !S || S.over || S.phase !== 'aim' || panelOpen) return false;
    if (mode === 'duo') return true;
    if (mode === 'cpu') return S.cur === 0;
    return S.cur === mySlot;
  }

  /* ---------- scoring (kept from the original) ---------- */
  function scoresOf(p) {
    var frames = S.frames[p], rolls = [];
    frames.forEach(function (f) { f.forEach(function (v) { rolls.push(v); }); });
    var out = [], i = 0, tot = 0;
    for (var f = 0; f < 10; f++) {
      if (!frames[f].length) break;
      if (rolls[i] === 10) {
        if (rolls[i + 2] === undefined) break;
        tot += 10 + rolls[i + 1] + rolls[i + 2]; i += 1;
      } else if (rolls[i] + rolls[i + 1] === 10) {
        if (rolls[i + 2] === undefined) break;
        tot += 10 + rolls[i + 2]; i += 2;
      } else {
        if (rolls[i + 1] === undefined) break;
        tot += rolls[i] + rolls[i + 1]; i += 2;
      }
      out.push(tot);
    }
    return out;
  }
  function totalOf(p) {
    var sc = scoresOf(p);
    if (sc.length) return sc[sc.length - 1];
    var sum = 0;
    S.frames[p].forEach(function (f) { f.forEach(function (v) { sum += v; }); });
    return sum;
  }
  function finalTotal(p) { var sc = scoresOf(p); return sc.length ? sc[sc.length - 1] : 0; }

  /* ---------- throw + physics (kept, fixed step + seeded rng) ---------- */
  function startThrow(params) {
    aimX = params.aimX;
    rng = mulberry32(params.seed || 1);
    ball = {
      x: params.aimX, z: 0.3, vx: params.dirX * params.speed * 0.05,
      vz: params.speed, spin: params.spin, gutter: false, rot: 0, slot: S.cur
    };
    rollStartPins = S.standing.length;
    S.phase = 'roll'; settleT = 0; rollT = 0; cpuAim = null;
    noise(0.3, 0.04, 300);
    updateUI();
  }
  function collide(a, b, ra, ma, mb, pinPin) {
    var dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz), min = ra + PIN_R;
    if (d >= min || d === 0) return;
    if (pinPin && a.up && b.up && Math.hypot(a.vx, a.vz) + Math.hypot(b.vx, b.vz) < 0.1) return;
    var nx = dx / d, nz = dz / d, ov = min - d;
    a.x -= nx * ov * mb / (ma + mb); a.z -= nz * ov * mb / (ma + mb);
    b.x += nx * ov * ma / (ma + mb); b.z += nz * ov * ma / (ma + mb);
    var rv = (b.vx - a.vx) * nx + (b.vz - a.vz) * nz;
    if (rv > 0) return;
    var j = -(1 + 0.5) * rv / (1 / ma + 1 / mb);
    a.vx -= j * nx / ma; a.vz -= j * nz / ma; b.vx += j * nx / mb; b.vz += j * nz / mb;
    b.vx += (rng() - 0.5) * Math.abs(j) * 0.25 / mb;   // seeded scatter
    if (b.up !== undefined && Math.abs(j) > 0.3) { if (b.up) sPin(); b.up = false; }
    if (a.up !== undefined && pinPin && Math.abs(j) > 0.3) a.up = false;
  }
  function stepPhysics(h) {
    if (S.phase !== 'roll' || !ball) return;
    rollT += h;
    if (ball.z < LANE_L + 1) {
      if (!ball.gutter && ball.z > 6) ball.vx += ball.spin * -0.55 * h * (ball.z / LANE_L);
      ball.x += ball.vx * h; ball.z += ball.vz * h; ball.rot += ball.vz * h / BALL_R;
      if (!ball.gutter && Math.abs(ball.x) > LANE_W / 2) {
        ball.gutter = true;
        ball.x = Math.sign(ball.x) * (LANE_W / 2 + GUTTER / 2); ball.vx = 0;
        noise(0.4, 0.035, 200);
      }
      if (!ball.gutter) for (var i = 0; i < pins.length; i++) collide(ball, pins[i], BALL_R, 7, 1.5, false);
    }
    pins.forEach(function (p) {
      if (!p.up) {
        p.x += p.vx * h; p.z += p.vz * h; p.vx *= 0.985; p.vz *= 0.985;
        if (p.fall < 1) p.fall = Math.min(1, p.fall + h * 4);
      }
    });
    for (var a = 0; a < pins.length; a++) for (var b = a + 1; b < pins.length; b++) {
      if (pins[a].z > LANE_L + 0.5 || pins[b].z > LANE_L + 0.5) continue;
      collide(pins[a], pins[b], PIN_R, 1.5, 1.5, true);
    }
    pins.forEach(function (p) {
      if (p.up && Math.hypot(p.vx, p.vz) > 0.35) { p.up = false; sPin(); }
    });
    var moving = pins.some(function (p) { return Math.hypot(p.vx, p.vz) > 0.05; });
    if ((ball.z > LANE_L + 0.6 && !moving) || rollT > 9) {
      settleT += h;
      if (settleT > 0.5 || rollT > 9) finishRoll();
    }
  }
  function say(t, c) { msg = t; msgT = 1.6; msgCol = c; }

  function finishRoll() {
    var standingNow = pins.filter(function (p) { return p.up; }).map(function (p) { return p.idx; });
    var down = rollStartPins - standingNow.length;
    S.lastDown = down;
    var f = S.frames[S.cur][S.frame];
    f.push(down);
    var tenth = S.frame === 9, frameDone = false, reset = false;
    if (!tenth) {
      if (S.roll === 0 && down === 10) { say('STRIKE!', '#ffd23f'); sStrike(); frameDone = true; }
      else if (S.roll === 1) {
        if (f[0] + f[1] === 10) { say('Spare!', '#7cf0a4'); sSpare(); }
        else if (f[0] + f[1] === 0) say('Gutter…', '#ff8a7a');
        frameDone = true;
      } else if (down === 0) say('Gutter…', '#ff8a7a');
    } else {
      var sum = f.reduce(function (x, y) { return x + y; }, 0);
      if (down === 10 && (S.roll === 0 || (S.roll === 1 && f[0] === 10) || S.roll === 2)) {
        say('STRIKE!', '#ffd23f'); sStrike(); reset = true;
      } else if (S.roll === 1 && f[0] !== 10 && sum === 10) {
        say('Spare!', '#7cf0a4'); sSpare(); reset = true;
      } else if (down === 0) say('Gutter…', '#ff8a7a');
      if (S.roll === 1 && f[0] + f[1] < 10) frameDone = true;
      if (S.roll === 2) frameDone = true;
    }
    var who = names()[S.cur];
    ball = null; camZ = 0; aimX = 0;
    if (frameDone) {
      S.roll = 0;
      if (S.cur === S.first) {
        S.cur = 1 - S.first;
      } else {
        S.frame++; S.cur = S.first;
      }
      S.standing = ALL_PINS.slice();
      if (S.frame >= 10) {
        S.phase = 'done'; S.over = true;
        var t0 = finalTotal(0), t1 = finalTotal(1);
        S.winner = t0 === t1 ? -1 : (t0 > t1 ? 0 : 1);
      } else {
        S.phase = 'aim';
      }
    } else {
      S.roll++;
      S.standing = reset ? ALL_PINS.slice() : standingNow;
      S.phase = 'aim';
    }
    newRack(S.standing);
    resultEl.textContent = who + (down === 10 ? ' — strike!' : (who === 'You' ? ' knock down ' : ' knocks down ') + down + '.') +
      (S.over ? '' : ' ' + names()[S.cur] + ', frame ' + (S.frame + 1) + ', ball ' + (S.roll + 1) + '.');
    updateUI();
    if (mode === 'online' && room && room.isHost) broadcast();
    if (pendingSnap) { var s = pendingSnap; pendingSnap = null; applySnapshot(s); }
    if (S.over) after(1.1, matchOver);
    else maybeCpu();
  }

  /* ---------- computer bowler (calibrated by simulation) ---------- */
  function gauss() {
    var u = 0, v = 0;
    while (!u) u = Math.random();
    while (!v) v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  function cpuParams() {
    /* noise sigmas: aim, direction, spin, speed — simulated averages
       over 60 games: Easy ~94, Normal ~110, Hard ~129 */
    var sig = [[0.10, 0.22, 0.30, 0.50], [0.05, 0.12, 0.16, 0.25], [0.02, 0.05, 0.07, 0.12]][level];
    var aim, dirX, spin;
    if (S.standing.length === 10) {
      aim = 0.15; dirX = 0; spin = 0.4;            // hook into the pocket
    } else {
      var cx = 0;
      S.standing.forEach(function (i) { cx += PIN_POS[i][0]; });
      cx /= S.standing.length;
      aim = clamp(cx, -0.4, 0.4); dirX = 0; spin = 0;   // straight at the spare
    }
    return {
      aimX: clamp(aim + gauss() * sig[0], -0.42, 0.42),
      dirX: clamp(dirX + gauss() * sig[1], -1, 1),
      speed: clamp(8.5 + gauss() * sig[3], 5, 11),
      spin: clamp(spin + gauss() * sig[2], -1.4, 1.4),
      seed: (Math.random() * 1e9) | 0
    };
  }
  function maybeCpu() {
    if (mode !== 'cpu' || !playing || S.over || S.cur !== 1 || S.phase !== 'aim') return;
    var params = cpuParams();
    cpuAim = params.aimX;
    after(reduced ? 0.4 : 1.0, function () {
      if (mode === 'cpu' && playing && !S.over && S.cur === 1 && S.phase === 'aim') startThrow(params);
    });
  }

  /* ---------- drawing (lane kept from the original, helpers inlined) ---------- */
  var geo = { W: 0, H: 0, horizon: 0, cx: 0, near: 0, laneHalfNear: 0 };
  function shade(hex, amt) {
    var n = parseInt(hex.slice(1), 16);
    var r = clamp(((n >> 16) & 255) + amt * 255, 0, 255) | 0;
    var g = clamp(((n >> 8) & 255) + amt * 255, 0, 255) | 0;
    var b = clamp((n & 255) + amt * 255, 0, 255) | 0;
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }
  function glow(c, x, y, r, col, alpha) {
    var g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, col); g.addColorStop(1, 'rgba(0,0,0,0)');
    c.save(); c.globalAlpha = alpha; c.fillStyle = g;
    c.fillRect(x - r, y - r, r * 2, r * 2); c.restore();
  }
  function shadow(c, x, y, rx, ry, alpha) {
    c.save(); c.globalAlpha = alpha; c.fillStyle = '#000';
    c.beginPath(); c.ellipse(x, y, rx, ry, 0, 0, 7); c.fill(); c.restore();
  }
  function layout() {
    var W = canvas.clientWidth, H = canvas.clientHeight;
    // the lane starts below the scoreboard panel: measured, never overlapped
    var panelBottom = scoreboardEl.classList.contains('hidden')
      ? 90 : scoreboardEl.getBoundingClientRect().bottom;
    var horizon = panelBottom + Math.max(14, H * 0.035);
    var near = H - 26;
    geo = {
      W: W, H: H, horizon: horizon,
      cx: W / 2, near: near,
      laneHalfNear: Math.min(W * 0.42, (near - horizon) * 0.58)
    };
  }
  function proj(x, z) {
    var d = (z - camZ) * 0.42 + 2.2, k = 2.2 / Math.max(0.3, d);
    var y = geo.horizon + (geo.near - geo.horizon) * k;
    return { x: geo.cx + x / (LANE_W / 2) * geo.laneHalfNear * k, y: y, k: k };
  }
  function quad(c, a, b, cc, d, fill) {
    c.fillStyle = fill; c.beginPath();
    c.moveTo(a.x, a.y); c.lineTo(b.x, b.y); c.lineTo(cc.x, cc.y); c.lineTo(d.x, d.y);
    c.closePath(); c.fill();
  }
  function drawLane(c) {
    var W = geo.W, H = geo.H;
    var light = document.documentElement.getAttribute('data-theme') === 'light';
    var wallKey = W + 'x' + H + 'x' + Math.round(geo.horizon) + (light ? 'L' : 'D');
    if (drawLane.wallKey !== wallKey) {
      drawLane.wallKey = wallKey;
      var wc = document.createElement('canvas'); wc.width = W; wc.height = H;
      var wctx = wc.getContext('2d');
      // retro alley wall: teal band over burgundy panels, cream trim
      var hz = geo.horizon;
      wctx.fillStyle = light ? '#177e7a' : '#0f4f4c';
      wctx.fillRect(0, 0, W, hz * 0.42);
      wctx.fillStyle = light ? '#f3ddba' : '#c9a86a';
      wctx.fillRect(0, hz * 0.42, W, 5);
      var g = wctx.createLinearGradient(0, hz * 0.42, 0, hz + 40);
      g.addColorStop(0, light ? '#8a3547' : '#4a1a24');
      g.addColorStop(1, light ? '#6e2434' : '#38121b');
      wctx.fillStyle = g; wctx.fillRect(0, hz * 0.42 + 5, W, hz - hz * 0.42 + 40);
      // wall panels + round alley signs either side of the lane
      var pw = Math.max(90, W / 9);
      wctx.strokeStyle = light ? 'rgba(243,221,186,.35)' : 'rgba(243,221,186,.18)';
      wctx.lineWidth = 2;
      for (var px = pw; px < W; px += pw) {
        wctx.beginPath(); wctx.moveTo(px, hz * 0.42 + 14); wctx.lineTo(px, hz + 30); wctx.stroke();
      }
      [0.09, 0.91].forEach(function (fx) {
        var sx = W * fx, sy = hz * 0.62, sr = Math.min(34, hz * 0.16);
        if (sr < 10) return;
        wctx.fillStyle = light ? '#f7ead2' : '#e8d5ae';
        wctx.beginPath(); wctx.arc(sx, sy, sr, 0, 7); wctx.fill();
        wctx.strokeStyle = '#c22f2f'; wctx.lineWidth = 3;
        wctx.beginPath(); wctx.arc(sx, sy, sr - 3, 0, 7); wctx.stroke();
        // pin silhouette in the middle of the sign
        wctx.fillStyle = '#fff8ec';
        wctx.beginPath();
        wctx.moveTo(sx - sr * 0.16, sy + sr * 0.52);
        wctx.bezierCurveTo(sx - sr * 0.34, sy + sr * 0.1, sx - sr * 0.2, sy - sr * 0.05, sx - sr * 0.1, sy - sr * 0.3);
        wctx.bezierCurveTo(sx - sr * 0.16, sy - sr * 0.52, sx - sr * 0.08, sy - sr * 0.62, sx, sy - sr * 0.62);
        wctx.bezierCurveTo(sx + sr * 0.08, sy - sr * 0.62, sx + sr * 0.16, sy - sr * 0.52, sx + sr * 0.1, sy - sr * 0.3);
        wctx.bezierCurveTo(sx + sr * 0.2, sy - sr * 0.05, sx + sr * 0.34, sy + sr * 0.1, sx + sr * 0.16, sy + sr * 0.52);
        wctx.closePath(); wctx.fill();
        wctx.fillStyle = '#c22f2f';
        wctx.fillRect(sx - sr * 0.13, sy - sr * 0.34, sr * 0.26, sr * 0.09);
        wctx.fillRect(sx - sr * 0.12, sy - sr * 0.22, sr * 0.24, sr * 0.08);
      });
      // hanging cone lamps with warm pools of light
      var lamps = Math.max(3, Math.round(W / 260));
      for (var k = 0; k < lamps; k++) {
        var lx = W * (k + 0.5) / lamps, ly = Math.max(26, hz * 0.2);
        glow(wctx, lx, ly + 16, 74, '#ffd98a', 0.32);
        wctx.strokeStyle = 'rgba(30,18,10,.65)'; wctx.lineWidth = 2.5;
        wctx.beginPath(); wctx.moveTo(lx, 0); wctx.lineTo(lx, ly - 12); wctx.stroke();
        wctx.fillStyle = light ? '#5f1f2c' : '#2c1410';
        wctx.beginPath();
        wctx.moveTo(lx - 20, ly + 10); wctx.lineTo(lx + 20, ly + 10);
        wctx.lineTo(lx + 8, ly - 12); wctx.lineTo(lx - 8, ly - 12);
        wctx.closePath(); wctx.fill();
        wctx.fillStyle = '#ffe9b0';
        wctx.beginPath(); wctx.ellipse(lx, ly + 11, 17, 4.5, 0, 0, 7); wctx.fill();
      }
      // approach carpet either side of the lanes
      var fg = wctx.createLinearGradient(0, hz, 0, H);
      fg.addColorStop(0, light ? '#54402c' : '#2c1a12');
      fg.addColorStop(1, light ? '#3d2c1d' : '#1d110a');
      wctx.fillStyle = fg; wctx.fillRect(0, hz, W, H - hz);
      wctx.fillStyle = 'rgba(243,221,186,.16)';
      for (var dy = hz + 26; dy < H; dy += 44) {
        for (var dx = 22; dx < W; dx += 52) {
          wctx.beginPath(); wctx.arc(dx + ((dy / 44 | 0) % 2) * 26, dy, 3, 0, 7); wctx.fill();
        }
      }
      drawLane.wall = wc;
    }
    c.drawImage(drawLane.wall, 0, 0, W, H);
    [-1, 1].forEach(function (side) {
      for (var k2 = 1; k2 <= 2; k2++) {
        var cx0 = side * k2 * (LANE_W + GUTTER * 2 + 0.25);
        var a = proj(cx0 - LANE_W / 2, camZ - 1), b = proj(cx0 + LANE_W / 2, camZ - 1);
        var cc = proj(cx0 + LANE_W / 2, LANE_L + 0.4), d = proj(cx0 - LANE_W / 2, LANE_L + 0.4);
        c.save(); c.globalAlpha = 0.55; quad(c, a, b, cc, d, '#6b4a28'); c.restore();
      }
      var x0 = side * LANE_W / 2, x1 = side * (LANE_W / 2 + GUTTER);
      var ga = proj(x0, camZ - 1), gb = proj(x1, camZ - 1), gc = proj(x1, LANE_L + 1), gd = proj(x0, LANE_L + 1);
      quad(c, ga, gb, gc, gd, '#3d3d47');
    });
    var boards = 20;
    for (var i = 0; i < boards; i++) {
      var bx0 = -LANE_W / 2 + i * LANE_W / boards, bx1 = bx0 + LANE_W / boards;
      var ba = proj(bx0, camZ - 1), bb = proj(bx1, camZ - 1), bc = proj(bx1, LANE_L + 0.4), bd = proj(bx0, LANE_L + 0.4);
      var tone = 0.04 * Math.sin(i * 7.3) + (i % 2 ? 0.02 : -0.02);
      quad(c, ba, bb, bc, bd, shade('#cf9a58', tone));
    }
    var rl = proj(0, camZ + 8);
    c.save(); c.globalAlpha = 0.18;
    var rg = c.createRadialGradient(rl.x, rl.y, 0, rl.x, rl.y, geo.laneHalfNear * 0.8);
    rg.addColorStop(0, '#fff'); rg.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = rg; c.fillRect(0, 0, W, H); c.restore();
    for (var m = -3; m <= 3; m++) {
      var p = proj(m * LANE_W / 8, 4.6 + Math.abs(m) * 0.25);
      c.fillStyle = 'rgba(90,40,10,.6)'; c.beginPath();
      c.moveTo(p.x, p.y - 8 * p.k); c.lineTo(p.x + 5 * p.k, p.y + 6 * p.k); c.lineTo(p.x - 5 * p.k, p.y + 6 * p.k);
      c.fill();
    }
    var fa = proj(-LANE_W / 2, 0), fb = proj(LANE_W / 2, 0);
    c.strokeStyle = 'rgba(40,20,5,.7)'; c.lineWidth = 2 * fa.k;
    c.beginPath(); c.moveTo(fa.x, fa.y); c.lineTo(fb.x, fb.y); c.stroke();
    var e0 = proj(-LANE_W / 2 - GUTTER, LANE_L + 0.4), e1 = proj(LANE_W / 2 + GUTTER, LANE_L + 0.4);
    var top = proj(0, LANE_L + 4).y;
    // pin-deck masking unit: deep teal with a cream arch and gold stripe
    c.fillStyle = '#123c3a';
    c.fillRect(e0.x, top - 64 * e0.k, e1.x - e0.x, e0.y - top + 64 * e0.k);
    c.fillStyle = '#e9a13b';
    c.fillRect(e0.x, top - 64 * e0.k, e1.x - e0.x, Math.max(2, 7 * e0.k));
    c.strokeStyle = 'rgba(243,221,186,.75)';
    c.lineWidth = Math.max(1.5, 4 * e0.k);
    c.beginPath();
    c.ellipse((e0.x + e1.x) / 2, e0.y, (e1.x - e0.x) * 0.42, (e0.y - top + 46 * e0.k), 0, Math.PI, 2 * Math.PI);
    c.stroke();
  }
  function drawPin(c, p) {
    var q = proj(p.x, p.z), s = q.k * geo.laneHalfNear * 0.42;
    if (p.z > LANE_L + 1.2) return;
    c.save(); c.translate(q.x, q.y);
    shadow(c, 0, 0, s * 0.18, s * 0.06, 0.35);
    c.rotate((p.fall || 0) * (p.vx >= 0 ? 1.4 : -1.4));
    var h = s * 0.95;
    var g = c.createLinearGradient(-s * 0.15, 0, s * 0.15, 0);
    g.addColorStop(0, '#d8d4cc'); g.addColorStop(0.45, '#ffffff'); g.addColorStop(1, '#b8b4ac');
    c.fillStyle = g; c.beginPath();
    c.moveTo(-s * 0.07, 0);
    c.bezierCurveTo(-s * 0.16, -h * 0.3, -s * 0.13, -h * 0.5, -s * 0.05, -h * 0.68);
    c.bezierCurveTo(-s * 0.1, -h * 0.85, -s * 0.07, -h, 0, -h);
    c.bezierCurveTo(s * 0.07, -h, s * 0.1, -h * 0.85, s * 0.05, -h * 0.68);
    c.bezierCurveTo(s * 0.13, -h * 0.5, s * 0.16, -h * 0.3, s * 0.07, 0);
    c.closePath(); c.fill();
    c.fillStyle = '#d0302a';
    c.fillRect(-s * 0.055, -h * 0.74, s * 0.11, h * 0.035);
    c.fillRect(-s * 0.05, -h * 0.79, s * 0.1, h * 0.03);
    c.restore();
  }
  function drawBall(c) {
    var slot = ball ? ball.slot : S.cur;
    var b = ball || { x: (cpuAim !== null && mode === 'cpu' && S.cur === 1) ? cpuAim : aimX, z: 0.3, rot: 0 };
    var q = proj(b.x, b.z), r = BALL_R / (LANE_W / 2) * geo.laneHalfNear * q.k;
    var base = slot === 0 ? '#ef5b3a' : '#2ea8a0';
    shadow(c, q.x, q.y + r * 0.1, r * 1.1, r * 0.35, 0.45);
    var g = c.createRadialGradient(q.x - r * 0.35, q.y - r * 1.35, r * 0.15, q.x, q.y - r, r * 1.15);
    g.addColorStop(0, shade(base, 0.28)); g.addColorStop(0.55, base); g.addColorStop(1, shade(base, -0.22));
    c.fillStyle = g; c.beginPath(); c.arc(q.x, q.y - r, r, 0, 7); c.fill();
    c.save(); c.beginPath(); c.arc(q.x, q.y - r, r, 0, 7); c.clip();
    if (slot === 1) {   // square-badge player: striped ball, not colour alone
      c.strokeStyle = 'rgba(255,255,255,.55)'; c.lineWidth = r * 0.16;
      for (var k = -2; k <= 2; k++) {
        c.beginPath();
        c.moveTo(q.x - r, q.y - r + k * r * 0.45 + Math.sin(b.rot) * r * 0.12);
        c.lineTo(q.x + r, q.y - r + k * r * 0.45 - Math.sin(b.rot) * r * 0.12);
        c.stroke();
      }
    } else {
      for (var k2 = 0; k2 < 5; k2++) {
        c.strokeStyle = k2 % 2 ? 'rgba(255,200,160,.4)' : 'rgba(120,30,5,.35)';
        c.lineWidth = r * 0.07; c.beginPath();
        c.ellipse(q.x + Math.cos(k2 * 2.1 + b.rot * 0.1) * r * 0.4, q.y - r + Math.sin(k2 * 1.7) * r * 0.3, r * 0.7, r * 0.25, k2 * 0.9, 0, 4);
        c.stroke();
      }
    }
    var ry = Math.cos(b.rot) * r * 0.4;
    if (Math.sin(b.rot) > -0.2) {
      c.fillStyle = 'rgba(10,5,20,.85)';
      [[-0.32, -0.42, 0.075], [-0.1, -0.5, 0.075], [-0.18, -0.08, 0.09]].forEach(function (hole) {
        c.beginPath();
        c.ellipse(q.x + hole[0] * r, q.y - r + hole[1] * r + ry * 0.3, r * hole[2] * 0.8, r * hole[2], 0.3, 0, 7);
        c.fill();
      });
    }
    c.restore();
  }
  function markText(fr, f) {
    var out = [];
    fr.forEach(function (v, i) {
      if (f < 9) out.push(i === 0 && v === 10 ? 'X' : i === 1 && fr[0] + v === 10 ? '/' : v ? String(v) : '–');
      else {
        var prev = fr[i - 1];
        out.push(v === 10 && (i === 0 || prev === 10 || (i === 2 && fr[0] + fr[1] === 10)) ? 'X'
          : i > 0 && prev !== 10 && prev + v === 10 && !(i === 2 && fr[0] + fr[1] !== 10 && fr[1] !== 10) ? '/'
          : v ? String(v) : '–');
      }
    });
    return out;
  }
  // scoresheet in the DOM panel: built once, cells updated by updateUI
  var sheetRows = [];
  (function buildSheet() {
    for (var p = 0; p < 2; p++) {
      var row = document.createElement('div');
      row.className = 'sh-row';
      var name = document.createElement('div');
      name.className = 'sh-name';
      name.innerHTML = '<span class="dot ' + (p === 0 ? 'round' : 'square') + '"></span><span></span>';
      row.appendChild(name);
      var cells = [];
      for (var f = 0; f < 10; f++) {
        var cell = document.createElement('div');
        cell.className = 'sh-cell' + (f === 9 ? ' tenth' : '');
        cell.innerHTML = '<span class="sh-marks"></span><span class="sh-total"></span>';
        row.appendChild(cell);
        cells.push(cell);
      }
      sheetEl.appendChild(row);
      sheetRows.push({ row: row, name: name.lastChild, cells: cells });
    }
  })();
  function updateSheet() {
    var n = names();
    for (var p = 0; p < 2; p++) {
      var sc = scoresOf(p), sr = sheetRows[p];
      sr.name.textContent = n[p];
      sr.row.classList.toggle('turn', p === S.cur && !S.over);
      for (var f = 0; f < 10; f++) {
        var cell = sr.cells[f];
        cell.classList.toggle('active', p === S.cur && f === S.frame && !S.over);
        var marksHtml = markText(S.frames[p][f], f).map(function (m) {
          return m === 'X' ? '<span class="x">X</span>' : m === '/' ? '<span class="sp">/</span>' : m;
        }).join('');
        if (cell.firstChild.innerHTML !== marksHtml) cell.firstChild.innerHTML = marksHtml;
        var tot = sc[f] !== undefined ? String(sc[f]) : '';
        if (cell.lastChild.textContent !== tot) cell.lastChild.textContent = tot;
      }
    }
  }
  function draw() {
    if (!S) return;
    layout();
    drawLane(ctx);
    var items = pins.map(function (p) { return { z: p.z, f: function () { drawPin(ctx, p); } }; });
    if (!S.over) items.push({ z: ball ? ball.z : 0.3, f: function () { drawBall(ctx); } });
    items.sort(function (a, b) { return b.z - a.z; }).forEach(function (i) { i.f(); });
    if (S.phase === 'aim' && myTurn() && !swipe) {
      /* dashed aim guide down the lane from the ball */
      var ax = aimX;
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,.55)'; ctx.lineWidth = 2.5; ctx.setLineDash([2, 10]);
      ctx.lineCap = 'round'; ctx.beginPath();
      for (var z = 1.2; z <= 15; z += 1.4) {
        var q = proj(ax, z);
        if (z === 1.2) ctx.moveTo(q.x, q.y); else ctx.lineTo(q.x, q.y);
      }
      ctx.stroke(); ctx.restore();
    }
    if (S.phase === 'aim' && swipe && swipe.pts.length > 1) {
      ctx.strokeStyle = 'rgba(255,255,255,.6)'; ctx.lineWidth = 3; ctx.setLineDash([6, 8]);
      ctx.beginPath();
      swipe.pts.forEach(function (p, i) { if (i) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y); });
      ctx.stroke(); ctx.setLineDash([]);
    }
    if (msgT > 0) {
      var k = reduced ? 1 : 1 + Math.max(0, msgT - 1.3) * 2;
      ctx.fillStyle = msgCol; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = '900 ' + Math.round(40 * k) + 'px system-ui, sans-serif';
      ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 14;
      ctx.fillText(msg, geo.W / 2, geo.H * 0.42);
      ctx.shadowBlur = 0;
    }
  }
  function resize() {
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(canvas.clientWidth * dpr);
    canvas.height = Math.round(canvas.clientHeight * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  window.addEventListener('resize', resize);

  /* ---------- UI ---------- */
  var LEVEL_NAMES = ['Easy', 'Normal', 'Hard'];
  function updateUI() {
    if (!S) return;
    var n = names(), mk = marks();
    hudModeName.textContent = mode === 'cpu' ? 'vs Computer' : mode === 'duo' ? '2 Players' : 'Online';
    hudModeSub.textContent = mode === 'cpu'
      ? LEVEL_NAMES[level] + ' · ten frames'
      : mode === 'duo' ? 'Alternate frames' : 'Ten frames';
    document.getElementById('sb-name-0').textContent = n[0];
    document.getElementById('sb-name-1').textContent = n[1];
    document.getElementById('sb-score-0').textContent = totalOf(0);
    document.getElementById('sb-score-1').textContent = totalOf(1);
    updateSheet();
    syncPing();
    hudTurn.textContent = S.over ? 'Game over'
      : mk[S.cur] + ' ' + n[S.cur] + (S.phase === 'aim' && (myTurn() || mode === 'duo') ? ' to bowl' : ' bowling…');
    hudScore.textContent = mk[0] + ' ' + n[0] + ' ' + totalOf(0) + ' · ' + mk[1] + ' ' + n[1] + ' ' + totalOf(1);
    hudFrame.textContent = S.over ? 'Final' : 'Frame ' + (S.frame + 1) + ' · ball ' + (S.roll + 1);
    hintEl.textContent = S.over ? ''
      : mode === 'cpu' && S.cur === 1 ? 'CPU is bowling…'
      : mode === 'online' && S.cur !== mySlot ? 'Waiting for your rival…'
      : 'Drag sideways to position · swipe up to bowl (curve it for spin)';
  }
  function syncPing() {
    var show = playing && mode === 'online' && pingRtt !== null && pingRtt !== undefined;
    pingEl.classList.toggle('hidden', !show);
    if (show) {
      var ms = Math.round(pingRtt);
      pingMs.textContent = ms + ' ms';
      pingEl.className = ms <= 100 ? '' : ms <= 200 ? 'warn' : 'bad';
    }
  }
  function pollPing() {
    if (!room || !room.netStats) { pingRtt = null; syncPing(); return; }
    var r = room;
    r.netStats().then(function (st) {
      if (room !== r) return;
      pingRtt = st && st.rtt !== null && st.rtt !== undefined ? st.rtt : null;
      syncPing();
    }).catch(function () { pingRtt = null; syncPing(); });
  }
  function setHudVisible(v) {
    hudModeEl.classList.toggle('hidden', !v);
    scoreboardEl.classList.toggle('hidden', !v);
    btnPause.classList.toggle('hidden', !v);
    if (!v) pingEl.classList.add('hidden');
  }
  function updateRecord() {
    var best = parseInt(store('best') || '0', 10) || 0;
    var w = parseInt(store('wins') || '0', 10) || 0;
    var l = parseInt(store('losses') || '0', 10) || 0;
    recordEl.textContent = (best || w || l)
      ? 'Your best game: ' + best + (w || l ? ' · vs Computer: ' + w + ' win' + (w === 1 ? '' : 's') + ' · ' + l + ' loss' + (l === 1 ? '' : 'es') : '')
      : '';
  }
  function matchOver() {
    if (!S.over || panelOpen) return;
    var n = names(), t0 = finalTotal(0), t1 = finalTotal(1);
    var myScore = mode === 'duo' ? Math.max(t0, t1) : finalTotal(mode === 'cpu' ? 0 : mySlot);
    var best = parseInt(store('best') || '0', 10) || 0;
    if (myScore > best) store('best', String(myScore));
    var youWon = mode === 'duo' ? null : (mode === 'cpu' ? S.winner === 0 : S.winner === mySlot);
    if (mode === 'cpu' && !counted && S.winner >= 0) {
      counted = true;
      var k = youWon ? 'wins' : 'losses';
      store(k, String((parseInt(store(k) || '0', 10) || 0) + 1));
    }
    updateRecord();
    if (youWon) sWin(); else if (youWon === false) sLose();
    var title = S.winner < 0 ? 'A drawn game!'
      : mode === 'duo' ? n[S.winner] + ' wins!'
      : youWon ? 'You win!' : (mode === 'cpu' ? 'CPU wins' : 'Rival wins');
    var strikes = 0;
    S.frames.forEach(function (pf) { pf.forEach(function (f) { f.forEach(function (v) { if (v === 10) strikes++; }); }); });
    showPanel('Game over',
      title + '  ' + n[0] + ' ' + t0 + ' — ' + t1 + ' ' + n[1] +
      '\n' + strikes + ' strike' + (strikes === 1 ? '' : 's') + ' in the game' +
      (myScore > best && best > 0 ? ' · new personal best ★' : '') +
      (mode === 'online' ? '\nPlay again if your rival agrees too — bowling order swaps.' : ''),
      'Play again', function () {
        hidePanel();
        if (mode === 'online') requestRematch(); else startLocal(mode);
      },
      'Main menu', openMenu);
  }

  /* ---------- human throw ---------- */
  function humanThrow(params) {
    if (!myTurn()) return;
    params.seed = (Math.random() * 1e9) | 0;
    if (mode === 'online') {
      if (room.isHost) {
        broadcastThrow(params);
        startThrow(params);
      } else {
        sendToHost({ k: 'intent', p: params });
        resultEl.textContent = 'Ball away…';
        S.phase = 'wait';   // until the host echoes the throw back
        updateUI();
      }
      return;
    }
    startThrow(params);
  }
  function cleanParams(p) {
    if (!p) return null;
    var out = {
      aimX: clamp(+p.aimX || 0, -0.42, 0.42),
      dirX: clamp(+p.dirX || 0, -1, 1),
      speed: clamp(+p.speed || 8.5, 5, 11),
      spin: clamp(+p.spin || 0, -1.4, 1.4),
      seed: (p.seed | 0) || 1
    };
    return out;
  }

  /* ---------- online: host arbitrates (turn-based) ---------- */
  function sendToHost(m) {
    if (!room.sendDirect(m, { reliable: true })) room.send(m.k, m);
  }
  function broadcastThrow(params) {
    var m = { k: 'throw', p: params };
    if (!room.sendDirect(m, { reliable: true })) room.send('throw', m);
  }
  function snapshot() {
    return {
      seq: ++stateSeq, frames: S.frames, first: S.first, cur: S.cur,
      frame: S.frame, roll: S.roll, standing: S.standing,
      over: S.over, winner: S.winner, lastDown: S.lastDown
    };
  }
  function broadcast() { if (room) room.replaceState(snapshot()); }
  function hostReceiveIntent(p) {
    if (!room || !room.isHost || S.over || S.phase !== 'aim' || S.cur !== 1) return;
    var params = cleanParams(p);
    if (!params) return;
    params.seed = (Math.random() * 1e9) | 0;
    broadcastThrow(params);
    startThrow(params);
  }
  /* Firebase RTDB deletes null/empty arrays and stores arrays as
     numeric-keyed objects: frames starts as 2x10 empty arrays, so in
     relay it vanishes entirely (later it arrives sparse). Normalize
     every snapshot on receipt, indices preserved. */
  function asArray(v) {
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object') {
      var out = [];
      Object.keys(v).forEach(function (k) { if (/^\d+$/.test(k)) out[+k] = v[k]; });
      return out;
    }
    return [];
  }
  function asFrames(v) {
    var players = asArray(v);
    return [0, 1].map(function (p) {
      var frames = asArray(players[p]);
      var out = [];
      for (var f = 0; f < 10; f++) {
        out.push(asArray(frames[f]).slice(0, 3).map(function (n) {
          return clamp(Math.round(+n) || 0, 0, 10);
        }));
      }
      return out;
    });
  }
  function normalizeSnapshot(snap) {
    var standing = asArray(snap.standing).map(function (n) { return Math.round(+n); })
      .filter(function (n, i, a) { return n >= 0 && n <= 9 && a.indexOf(n) === i; });
    return {
      seq: +snap.seq || 0,
      frames: asFrames(snap.frames),
      first: snap.first === 1 ? 1 : 0,
      cur: snap.cur === 1 ? 1 : 0,
      frame: clamp(Math.round(+snap.frame) || 0, 0, 10),
      roll: clamp(Math.round(+snap.roll) || 0, 0, 2),
      standing: standing,
      over: !!snap.over,
      winner: snap.winner === 0 || snap.winner === 1 ? snap.winner : -1,
      lastDown: snap.lastDown === undefined || snap.lastDown === null
        ? -1 : clamp(Math.round(+snap.lastDown) || 0, 0, 10)
    };
  }
  function applySnapshot(rawSnap) {
    if (!rawSnap || typeof rawSnap !== 'object') return;
    var snap = normalizeSnapshot(rawSnap);
    if (snap.seq <= appliedSeq) return;
    if (room && room.isHost) { appliedSeq = snap.seq; return; }  // host is authoritative
    if (S.phase === 'roll') { pendingSnap = snap; return; }      // let the ball finish
    appliedSeq = snap.seq;
    var wasOver = S.over;
    S.frames = snap.frames; S.first = snap.first; S.cur = snap.cur;
    S.frame = snap.frame; S.roll = snap.roll; S.standing = snap.standing;
    S.over = snap.over; S.winner = snap.winner; S.lastDown = snap.lastDown;
    S.phase = S.over ? 'done' : 'aim';
    ball = null; camZ = 0; aimX = 0;
    newRack(S.standing);
    if (!S.over && panelOpen && againMe) hidePanel();   // rematch started
    updateUI();
    if (S.over && !wasOver) after(1.1, matchOver);
    if (!S.over) { againMe = false; againPeer = false; }
  }
  function requestRematch() {
    againMe = true;
    if (room) { if (!room.sendDirect({ k: 'again' }, { reliable: true })) room.send('again', { k: 'again' }); }
    showPanel('Game over', 'Waiting for your rival to accept the rematch…', 'Waiting…', function () {}, 'Leave match', openMenu);
    checkRematch();
  }
  function checkRematch() {
    if (!room || !room.isHost || !againMe || !againPeer) return;
    againMe = false; againPeer = false;
    hidePanel();
    counted = false;
    resetMatch(1 - S.first);            // bowling order swaps
    resultEl.textContent = '';
    broadcast();
    updateUI();
  }
  function startOnline(r) {
    room = r; mode = 'online'; mySlot = r.isHost ? 0 : 1;
    playing = true; paused = false; counted = false;
    againMe = false; againPeer = false;
    stateSeq = 0; appliedSeq = 0; pendingSnap = null; waitingShown = false;
    lastPeerSeen = performance.now(); lastPeerBeat = 0; beatTimer = 0;
    startEl.classList.add('hidden');
    stageEl.classList.remove('hidden'); setHudVisible(true);
    pingRtt = null;
    hidePanel(); resize();
    resetMatch(0);                      // host bowls first in the first game
    resultEl.textContent = r.isHost ? 'You bowl first. Good luck!' : 'Your rival bowls first.';
    updateUI();
    if (r.isHost) broadcast();
    r.on('state', function (s) { lastPeerSeen = performance.now(); if (s) applySnapshot(s); });
    function onMsg(m) {
      if (!m || m.mine) return;
      lastPeerSeen = performance.now();
      var d = m.d || m;
      if (d.k === 'intent') hostReceiveIntent(d.p);
      else if (d.k === 'throw') {
        if (!room.isHost && (S.phase === 'aim' || S.phase === 'wait') && S.cur === 0) {
          var params = cleanParams(d.p);
          if (params) startThrow(params);
        }
      } else if (d.k === 'again') { againPeer = true; checkRematch(); }
    }
    r.on('event', onMsg);
    r.on('direct-message', onMsg);
    r.on('players-data', function (all) {
      Object.keys(all || {}).forEach(function (uid) {
        if (uid !== r.uid && all[uid] && all[uid].t && all[uid].t !== lastPeerBeat) {
          lastPeerBeat = all[uid].t; lastPeerSeen = performance.now();
        }
      });
    });
    r.on('player-left', function () { leftAlone('Your rival left the game.'); });
    r.on('closed', function (ev) { if (ev && ev.reason !== 'left') leftAlone('The game was closed.'); });
  }
  function leftAlone(text) {
    if (!playing || mode !== 'online') return;
    showPanel('Online', text, 'Main menu', openMenu, 'Main menu', openMenu);
  }
  function leaveOnline() {
    if (room) { var r = room; room = null; try { r.leave(); } catch (e) {} }
  }

  /* ---------- screens ---------- */
  var primaryFn = null, secondaryFn = null;
  function showPanel(eyebrow, text, primary, pf, secondary, sf) {
    document.getElementById('ov-title').textContent = eyebrow;
    document.getElementById('ov-text').textContent = text;
    var p = document.getElementById('ov-primary'), s = document.getElementById('ov-secondary');
    p.textContent = primary; s.textContent = secondary;
    primaryFn = pf; secondaryFn = sf;
    /* pp-sec-dup: niente secondo pulsante uguale al primo */
    document.getElementById('ov-secondary').style.display = (!secondary || secondary === primary) ? 'none' : '';
    overlayEl.classList.remove('hidden'); panelOpen = true;
    p.focus();
  }
  function hidePanel() { overlayEl.classList.add('hidden'); panelOpen = false; paused = false; }
  document.getElementById('ov-primary').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); if (primaryFn) primaryFn(); });
  document.getElementById('ov-secondary').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); if (secondaryFn) secondaryFn(); });

  function startLocal(m) {
    leaveOnline();
    mode = m; playing = true; paused = false; counted = false; timers = [];
    startEl.classList.add('hidden');
    stageEl.classList.remove('hidden'); setHudVisible(true);
    pingRtt = null;
    hidePanel(); resize();
    resetMatch(0);
    resultEl.textContent = m === 'cpu' ? 'You bowl first. Good luck!' : 'Player 1 bowls first.';
    updateUI();
  }
  function openMenu() {
    leaveOnline();
    playing = false; paused = false; timers = [];
    hidePanel();
    stageEl.classList.add('hidden'); setHudVisible(false);
    pingRtt = null;
    startEl.classList.remove('hidden');
    updateRecord();
  }
  function pauseGame() {
    if (!playing || panelOpen || (S && S.over)) return;
    if (mode === 'online') {
      showPanel('Paused', 'Online games keep going — your rival can still bowl.', 'Resume', hidePanel, 'Leave game', openMenu);
    } else {
      paused = true;
      showPanel('Paused', hudScore.textContent + ' · Frame ' + (S.frame + 1),
        'Resume', hidePanel, 'Main menu', openMenu);
    }
  }

  /* ---------- input (drag to position, swipe up to bowl) ---------- */
  function canvasPos(e) {
    var r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, t: performance.now() / 1000 };
  }
  canvas.addEventListener('pointerdown', function (e) {
    if (!myTurn()) return;
    e.preventDefault();
    try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
    var p = canvasPos(e);
    swipe = { pts: [p], startAim: aimX };
  });
  canvas.addEventListener('pointermove', function (e) {
    if (!swipe) return;
    var p = canvasPos(e);
    swipe.pts.push(p);
    var d = swipe.pts[0];
    if (Math.abs(p.y - d.y) < 30) {
      aimX = clamp(swipe.startAim + (p.x - d.x) / geo.laneHalfNear * (LANE_W / 2), -LANE_W / 2 + BALL_R, LANE_W / 2 - BALL_R);
    }
  });
  function endSwipe(e) {
    if (!swipe) return;
    var s = swipe; swipe = null;
    if (!myTurn()) return;
    var p = canvasPos(e), a = s.pts[0], dy = a.y - p.y;
    if (dy < 60) return;               // just repositioning the ball
    var now = performance.now() / 1000;
    var tail = s.pts.filter(function (q) { return now - q.t < 0.25; });
    var t0 = tail[0] || a;
    var dur = Math.max(0.06, now - t0.t);
    var speed = clamp((t0.y - p.y) / dur / geo.H * 6, 5, 11);
    var dirX = clamp((p.x - a.x) / dy, -1, 1);
    var mid = s.pts[Math.floor(s.pts.length / 2)], chordX = (a.x + p.x) / 2;
    var spin = clamp((mid.x - chordX) / 40, -1.4, 1.4);
    humanThrow({ aimX: aimX, dirX: dirX, speed: speed, spin: spin });
  }
  canvas.addEventListener('pointerup', endSwipe);
  canvas.addEventListener('pointercancel', function () { swipe = null; });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && fsElement()) return; // Esc exits fullscreen, no pause
    if (e.key === 'Escape' || e.key === 'p' || e.key === 'P') {
      if (panelOpen && paused) { hidePanel(); e.preventDefault(); return; }
      if (playing && !panelOpen) { pauseGame(); e.preventDefault(); }
      return;
    }
    if (!myTurn()) return;
    if (e.key === 'ArrowLeft') { aimX = clamp(aimX - 0.04, -LANE_W / 2 + BALL_R, LANE_W / 2 - BALL_R); e.preventDefault(); }
    else if (e.key === 'ArrowRight') { aimX = clamp(aimX + 0.04, -LANE_W / 2 + BALL_R, LANE_W / 2 - BALL_R); e.preventDefault(); }
    else if (e.key === ' ' || e.key === 'Enter' || e.key === 'ArrowUp') {
      if (e.target && e.target.tagName === 'BUTTON') return;
      e.preventDefault();
      /* straight throw with a gentle hook back towards the pocket */
      humanThrow({ aimX: aimX, dirX: 0, speed: 8.5, spin: aimX > 0.02 ? 0.4 : aimX < -0.02 ? -0.4 : 0 });
    }
  });

  function segGroup(selector, current, apply) {
    document.querySelectorAll(selector).forEach(function (b) {
      var val = +b.dataset.level;
      b.setAttribute('aria-pressed', String(val === current));
      b.classList.toggle('on', val === current);
      b.addEventListener('click', function () {
        apply(val); sClick();
        document.querySelectorAll(selector).forEach(function (x) {
          var xv = +x.dataset.level;
          x.classList.toggle('on', xv === val);
          x.setAttribute('aria-pressed', String(xv === val));
        });
        b.blur();
      });
    });
  }
  segGroup('.seg-btn.lvl', level, function (v) { level = v; store('level', String(v)); });
  document.getElementById('btn-cpu').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); startLocal('cpu'); });
  document.getElementById('btn-duo').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); startLocal('duo'); });
  document.getElementById('btn-online').addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick();
    if (!window.PewPlayLobby) return;
    window.PewPlayLobby.open({ game: GAME_ID, max: 2, title: 'Play online', gameTitle: 'Bowling', onReady: startOnline, onCancel: openMenu });
  });
  btnPause.addEventListener('click', function (e) { e.currentTarget.blur(); pauseGame(); });
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    var el = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  function syncFs() { btnFs.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
  if (!fsSupported()) btnFs.classList.add('hidden');
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
  btnFs.addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick();
    try {
      var pr;
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        var el = document.documentElement;
        pr = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      }
      if (pr && pr.catch) pr.catch(function () { btnFs.classList.add('hidden'); });
    } catch (err) { btnFs.classList.add('hidden'); }
  });
  [btnPause, btnFs].forEach(function (b) {
    b.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
  });
  var soundBtn = document.getElementById('btn-sound');
  function syncSound() { soundBtn.setAttribute('aria-pressed', String(!muted)); soundBtn.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on'); }
  soundBtn.addEventListener('click', function (e) { e.currentTarget.blur(); muted = !muted; store('muted', muted ? '1' : '0'); syncSound(); if (!muted) sClick(); });
  syncSound(); updateRecord();

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      hiddenSince = performance.now();
      if (playing && mode !== 'online' && !panelOpen && !(S && S.over)) pauseGame();
    } else hiddenSince = 0;
  });
  window.addEventListener('pagehide', leaveOnline);

  /* ---------- main loop: fixed-step physics, timers, heartbeat ---------- */
  var last = performance.now(), acc = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.1, (now - last) / 1000); last = now;
    if (playing && (!paused || mode === 'online')) {
      for (var i = timers.length - 1; i >= 0; i--) {
        timers[i].t -= dt;
        if (timers[i].t <= 0) { var fn = timers[i].fn; timers.splice(i, 1); fn(); }
      }
      if (msgT > 0) msgT -= dt;
      if (ball && !reduced) camZ = lerp(camZ, clamp(ball.z - 3.5, 0, 11.5), Math.min(1, dt * 3));
      acc += dt;
      var h = 1 / 120, guard = 0;
      while (acc >= h && guard++ < 24) { stepPhysics(h); acc -= h; }
      if (guard >= 24) acc = 0;
      if (playing) draw();
    }
    if (mode === 'online' && room && playing) {
      beatTimer -= dt;
      if (beatTimer <= 0) { beatTimer = 2; try { room.setMine({ t: Date.now() }); } catch (e) {} pollPing(); }
      var silent = (now - lastPeerSeen) / 1000;
      if (silent > 30 && S && !S.over) { leftAlone('Your rival lost the connection or closed the game.'); lastPeerSeen = now; }
      else if (silent > 9 && !panelOpen && S && !S.over && !waitingShown) {
        waitingShown = true;
        showPanel('Online', 'Waiting for your rival…', 'Keep waiting', hidePanel, 'Leave game', openMenu);
      }
      if (silent <= 9) waitingShown = false;
      if (hiddenSince && now - hiddenSince > 15000) openMenu();
    }
  }
  resetMatch(0);
  playing = false;
  resize();
  requestAnimationFrame(frame);
})();
