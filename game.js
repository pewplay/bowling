// ================================================================
//  BOWLING — PewPlay
//  @bg #1a1208
//  @accent #ff6a3d
//  @files art.js
//  Dieci frame di bowling su una pista in prospettiva: sposta la
//  palla, trascina verso l'alto per lanciare; una traiettoria curva
//  dà effetto. Birilli con fisica vera, strike e spare.
// ================================================================
(function () {
  'use strict';
  const { clamp, sfx, store, lerp, rand } = PP;
  const A = PP.art;

  const GAME_ID = 'bowling';
  const LANE_W = 1.05, LANE_L = 18.3, BALL_R = 0.109, PIN_R = 0.06, GUTTER = 0.12;
  const PIN_POS = [];
  { const s = 0.3048, z0 = 16.5; let k = 0; for (let r = 0; r < 4; r++) for (let i = 0; i <= r; i++) PIN_POS.push([(i - r / 2) * s, z0 + r * s * 0.866, k++]); }

  let frames, frame, roll, pins, ball, phase, aimX, swipe, camZ, msg, msgT, best, settleT, rollPins;
  let geo = {};

  function newRack() { pins = PIN_POS.map(([x, z]) => ({ x, z, vx: 0, vz: 0, up: true, fall: 0, fx: 0, fz: 0 })); }
  function prep() {
    frames = Array.from({ length: 10 }, () => []); frame = 0; roll = 0; newRack();
    ball = null; phase = 'aim'; aimX = 0; camZ = 0; msg = ''; msgT = 0; best = store.get('best', 0);
  }
  function start() { prep(); store.set('played', store.get('played', 0) + 1); }

  function throwBall(dirX, speed, spin) {
    ball = { x: aimX, z: 0.3, vx: dirX * speed * 0.05, vz: speed, spin, gutter: false, rot: 0 };
    rollPins = pins.filter(p => p.up).length;
    phase = 'roll'; settleT = 0;
    sfx.noise(0.3, 0.05, 300);
  }

  // ── FISICA (piano della pista, metri) ───────────
  function update(dt) {
    if (!pins) return;
    dt = Math.min(dt, 1 / 30);
    msgT -= dt;
    if (phase === 'aim' && auto) { autoT -= dt; if (autoT <= 0) { aimX = rand(-0.15, 0.25); throwBall(rand(-0.6, -0.2), rand(7.5, 9), rand(0.4, 0.9)); } }
    if (phase !== 'roll') return;
    const steps = 6, h = dt / steps;
    for (let s = 0; s < steps; s++) {
      if (ball && ball.z < LANE_L + 1) {
        // gancio: l'effetto agisce dopo i primi metri
        if (!ball.gutter && ball.z > 6) ball.vx += ball.spin * -0.55 * h * (ball.z / LANE_L);
        ball.x += ball.vx * h; ball.z += ball.vz * h; ball.rot += ball.vz * h / BALL_R;
        if (!ball.gutter && Math.abs(ball.x) > LANE_W / 2) { ball.gutter = true; ball.x = Math.sign(ball.x) * (LANE_W / 2 + GUTTER / 2); ball.vx = 0; sfx.noise(0.4, 0.04, 200); }
        if (!ball.gutter) for (const p of pins) collide(ball, p, BALL_R, 7, 1.5);
        if (Math.random() < 0.15 && s === 0) sfx.noise(0.05, 0.015, 180);
      }
      for (const p of pins) {
        if (p.fall > 0 || !p.up) { p.x += p.vx * h; p.z += p.vz * h; p.vx *= 0.985; p.vz *= 0.985; }
        if (!p.up && p.fall < 1) p.fall = Math.min(1, p.fall + h * 4);
      }
      for (let i = 0; i < pins.length; i++) for (let j = i + 1; j < pins.length; j++) { const a = pins[i], b = pins[j]; if (a.z > LANE_L + 0.5 || b.z > LANE_L + 0.5) continue; collide(a, b, PIN_R, 1.5, 1.5, true); }
    }
    for (const p of pins) if (p.up && (Math.hypot(p.vx, p.vz) > 0.35)) { p.up = false; sfx.tone(rand(500, 900), 0.04, 'square', 0.04); }
    if (ball) camZ = lerp(camZ, clamp(ball.z - 3.5, 0, 11.5), Math.min(1, dt * 3));
    const moving = pins.some(p => Math.hypot(p.vx, p.vz) > 0.05);
    if (ball && ball.z > LANE_L + 0.6 && !moving) { settleT += dt; if (settleT > 0.6) finishRoll(); }
  }
  function collide(a, b, ra, ma, mb, pinPin) {
    const rb = PIN_R, dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz), min = ra + rb;
    if (d >= min || d === 0) return;
    if (pinPin && a.up && b.up && Math.hypot(a.vx, a.vz) + Math.hypot(b.vx, b.vz) < 0.1) return;
    const nx = dx / d, nz = dz / d, ov = min - d;
    a.x -= nx * ov * mb / (ma + mb); a.z -= nz * ov * mb / (ma + mb); b.x += nx * ov * ma / (ma + mb); b.z += nz * ov * ma / (ma + mb);
    const rv = (b.vx - a.vx) * nx + (b.vz - a.vz) * nz;
    if (rv > 0) return;
    const j = -(1 + 0.5) * rv / (1 / ma + 1 / mb);
    a.vx -= j * nx / ma; a.vz -= j * nz / ma; b.vx += j * nx / mb; b.vz += j * nz / mb;
    // un po' di dispersione: i birilli volano di lato
    b.vx += (Math.random() - 0.5) * Math.abs(j) * 0.25 / mb;
    if (b.up !== undefined && Math.abs(j) > 0.3) { if (b.up) sfx.tone(rand(400, 800), 0.05, 'square', 0.05); b.up = false; }
    if (a.up !== undefined && pinPin && Math.abs(j) > 0.3) a.up = false;
  }

  function finishRoll() {
    const standing = pins.filter(p => p.up && Math.hypot(p.x - PIN_POS[pins.indexOf(p)][0], p.z - PIN_POS[pins.indexOf(p)][1]) < 0.05).length;
    // i birilli spostati ma in piedi contano come in piedi; quelli caduti no
    pins.forEach(p => { if (!p.up) p.gone = true; });
    const down = rollPins - pins.filter(p => !p.gone).length;
    void standing;
    frames[frame].push(down);
    const f = frames[frame], tenth = frame === 9;
    let next = false, reset = false;
    if (!tenth) {
      if (roll === 0 && down === 10) { say('STRIKE!', '#ffd23f'); next = true; }
      else if (roll === 1) { if (f[0] + f[1] === 10) say('Spare!', '#7cf0a4'); else if (f[0] + f[1] === 0) say('Gutter...', '#ff8a7a'); next = true; }
    } else {
      const sum = f.reduce((a, b) => a + b, 0);
      if (down === 10 && (roll === 0 || (roll === 1 && f[0] === 10) || roll === 2)) { say('STRIKE!', '#ffd23f'); reset = true; }
      else if (roll === 1 && f[0] !== 10 && sum === 10) { say('Spare!', '#7cf0a4'); reset = true; }
      if (roll === 1 && f[0] + f[1] < 10) next = true;
      if (roll === 2) next = true;
    }
    if (down === 10 || reset) sfx.win();
    ball = null; camZ = 0; phase = 'aim'; autoT = 1;
    if (next) {
      frame++; roll = 0; newRack();
      if (frame >= 10) return end();
    } else {
      roll++;
      if (reset) newRack(); else pins = pins.filter(p => !p.gone).map(p => ({ ...p, vx: 0, vz: 0 }));
    }
  }
  function say(t, c) { msg = t; msgT = 1.6; msgCol = c; }
  let msgCol = '#fff';
  function scores() {
    const rolls = frames.flat(), out = []; let i = 0, tot = 0;
    for (let f = 0; f < 10; f++) {
      const fr = frames[f]; if (!fr.length) break;
      if (rolls[i] === 10) { if (rolls[i + 2] === undefined) break; tot += 10 + rolls[i + 1] + rolls[i + 2]; i += 1; }
      else if (rolls[i] + rolls[i + 1] === 10) { if (rolls[i + 2] === undefined) break; tot += 10 + rolls[i + 2]; i += 2; }
      else { if (rolls[i + 1] === undefined) break; tot += rolls[i] + rolls[i + 1]; i += 2; }
      out.push(tot);
    }
    return out;
  }
  function end() {
    phase = 'done';
    const sc = scores(), total = sc[sc.length - 1] || 0, rec = total > best;
    if (rec) store.set('best', total);
    PP.game.overDelay = 900;
    PP.result({ title: total >= 200 ? 'Fantastic game!' : total >= 120 ? 'Nice game!' : 'Game complete', score: total, label: 'pins', record: rec && best > 0, best: Math.max(best, total), stats: [{ label: 'Strikes', value: frames.flat().filter((v, i, a) => v === 10).length }] });
  }

  // ── PROSPETTIVA ─────────────────────────────────
  function layout() {
    const W = PP.W, H = PP.H, sheetH = Math.min(70, H * 0.11);
    geo = { W, H, sheetH, horizon: sheetH + H * 0.08, cx: W / 2, near: H - 20, laneHalfNear: Math.min(W * 0.42, H * 0.34) };
  }
  // z in metri -> scala prospettica
  function proj(x, z) {
    const d = (z - camZ) * 0.42 + 2.2, k = 2.2 / Math.max(0.3, d);
    const y = geo.horizon + (geo.near - geo.horizon) * k;
    return { x: geo.cx + x / (LANE_W / 2) * geo.laneHalfNear * k, y, k };
  }
  function drawLane(ctx) {
    const { W, H } = geo;
    // sala: muro scuro con luci
    const g = ctx.createLinearGradient(0, 0, 0, geo.horizon + 40); g.addColorStop(0, '#120c22'); g.addColorStop(1, '#2a1640');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    for (let k = 0; k < 7; k++) A.glow(ctx, W * (k + 0.5) / 7, geo.horizon - 6, 60, ['#ff3fa8', '#39d7ff', '#ffd23f'][k % 3], 0.25);
    // pavimento della sala: legno scuro con le corsie vicine in ombra
    const fg = ctx.createLinearGradient(0, geo.horizon, 0, H); fg.addColorStop(0, '#1c120a'); fg.addColorStop(1, '#3a2614');
    ctx.fillStyle = fg; ctx.fillRect(0, geo.horizon, W, H - geo.horizon);
    for (const side of [-1, 1]) for (let k = 1; k <= 2; k++) {
      const cx0 = side * k * (LANE_W + GUTTER * 2 + 0.25);
      const a = proj(cx0 - LANE_W / 2, camZ - 1), b = proj(cx0 + LANE_W / 2, camZ - 1), c = proj(cx0 + LANE_W / 2, LANE_L + 0.4), d = proj(cx0 - LANE_W / 2, LANE_L + 0.4);
      const lg = ctx.createLinearGradient(0, c.y, 0, a.y); lg.addColorStop(0, '#5a3c1e'); lg.addColorStop(1, '#7a5430');
      ctx.fillStyle = lg; ctx.globalAlpha = 0.55; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(c.x, c.y); ctx.lineTo(d.x, d.y); ctx.fill(); ctx.globalAlpha = 1;
    }
    // canaline
    for (const side of [-1, 1]) {
      const x0 = side * LANE_W / 2, x1 = side * (LANE_W / 2 + GUTTER);
      const a = proj(x0, camZ - 1), b = proj(x1, camZ - 1), c = proj(x1, LANE_L + 1), d = proj(x0, LANE_L + 1);
      const gg = ctx.createLinearGradient(0, a.y, 0, c.y); gg.addColorStop(0, '#2a2a30'); gg.addColorStop(1, '#55555e');
      ctx.fillStyle = gg; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(c.x, c.y); ctx.lineTo(d.x, d.y); ctx.fill();
    }
    // legno a strisce (assi) con riflesso lucido
    const boards = 20;
    for (let i = 0; i < boards; i++) {
      const x0 = -LANE_W / 2 + i * LANE_W / boards, x1 = x0 + LANE_W / boards;
      const a = proj(x0, camZ - 1), b = proj(x1, camZ - 1), c = proj(x1, LANE_L + 0.4), d = proj(x0, LANE_L + 0.4);
      const tone = 0.04 * Math.sin(i * 7.3) + (i % 2 ? 0.02 : -0.02);
      const lg = ctx.createLinearGradient(0, a.y, 0, c.y); lg.addColorStop(0, A.shade('#d8a565', tone)); lg.addColorStop(1, A.shade('#c48a4a', tone - 0.05));
      ctx.fillStyle = lg; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(c.x, c.y); ctx.lineTo(d.x, d.y); ctx.fill();
    }
    // riflesso delle luci sul legno laccato
    const rl = proj(0, camZ + 8);
    ctx.save(); ctx.globalAlpha = 0.18; const rg = ctx.createRadialGradient(rl.x, rl.y, 0, rl.x, rl.y, geo.laneHalfNear * 0.8); rg.addColorStop(0, '#fff'); rg.addColorStop(1, 'rgba(255,255,255,0)'); ctx.fillStyle = rg; ctx.fillRect(0, 0, W, H); ctx.restore();
    // frecce di mira e punti
    for (let k = -3; k <= 3; k++) { const p = proj(k * LANE_W / 8, 4.6 + Math.abs(k) * 0.25); ctx.fillStyle = 'rgba(90,40,10,.6)'; ctx.beginPath(); ctx.moveTo(p.x, p.y - 8 * p.k); ctx.lineTo(p.x + 5 * p.k, p.y + 6 * p.k); ctx.lineTo(p.x - 5 * p.k, p.y + 6 * p.k); ctx.fill(); }
    const fl = proj(0, 0); ctx.strokeStyle = 'rgba(40,20,5,.7)'; ctx.lineWidth = 2 * fl.k; const fa = proj(-LANE_W / 2, 0), fb = proj(LANE_W / 2, 0); ctx.beginPath(); ctx.moveTo(fa.x, fa.y); ctx.lineTo(fb.x, fb.y); ctx.stroke();
    // fondo pista (buio dietro i birilli)
    const e0 = proj(-LANE_W / 2 - GUTTER, LANE_L + 0.4), e1 = proj(LANE_W / 2 + GUTTER, LANE_L + 0.4), top = proj(0, LANE_L + 4).y;
    ctx.fillStyle = '#0c0812'; ctx.fillRect(e0.x, top - 60 * e0.k, e1.x - e0.x, e0.y - top + 60 * e0.k);
  }
  function drawPin(ctx, p) {
    const q = proj(p.x, p.z), s = q.k * geo.laneHalfNear * 0.42;
    if (p.z > LANE_L + 1.2) return;
    ctx.save(); ctx.translate(q.x, q.y);
    A.shadow(ctx, 0, 0, s * 0.18, s * 0.06, 0.35);
    ctx.rotate((p.fall || 0) * (p.vx >= 0 ? 1.4 : -1.4));
    const h = s * 0.95;
    const g = ctx.createLinearGradient(-s * 0.15, 0, s * 0.15, 0); g.addColorStop(0, '#d8d4cc'); g.addColorStop(0.45, '#ffffff'); g.addColorStop(1, '#b8b4ac');
    ctx.fillStyle = g; ctx.beginPath();
    ctx.moveTo(-s * 0.07, 0); ctx.bezierCurveTo(-s * 0.16, -h * 0.3, -s * 0.13, -h * 0.5, -s * 0.05, -h * 0.68); ctx.bezierCurveTo(-s * 0.1, -h * 0.85, -s * 0.07, -h, 0, -h); ctx.bezierCurveTo(s * 0.07, -h, s * 0.1, -h * 0.85, s * 0.05, -h * 0.68); ctx.bezierCurveTo(s * 0.13, -h * 0.5, s * 0.16, -h * 0.3, s * 0.07, 0); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#d0302a'; ctx.fillRect(-s * 0.055, -h * 0.74, s * 0.11, h * 0.035); ctx.fillRect(-s * 0.05, -h * 0.79, s * 0.1, h * 0.03);
    ctx.restore();
  }
  function drawBall(ctx) {
    const b = ball || { x: aimX, z: 0.3, rot: 0 };
    const q = proj(b.x, b.z), r = BALL_R / (LANE_W / 2) * geo.laneHalfNear * q.k;
    A.shadow(ctx, q.x, q.y + r * 0.1, r * 1.1, r * 0.35, 0.45);
    A.ball(ctx, q.x, q.y - r, r, '#3a2ab0', { light: 0.5 });
    // venature e fori
    ctx.save(); ctx.beginPath(); ctx.arc(q.x, q.y - r, r, 0, 7); ctx.clip();
    for (let k = 0; k < 5; k++) { ctx.strokeStyle = `rgba(${k % 2 ? '140,90,255' : '40,20,120'},.35)`; ctx.lineWidth = r * 0.07; ctx.beginPath(); ctx.ellipse(q.x + Math.cos(k * 2.1 + b.rot * 0.1) * r * 0.4, q.y - r + Math.sin(k * 1.7) * r * 0.3, r * 0.7, r * 0.25, k * 0.9, 0, 4); ctx.stroke(); }
    const ry = Math.cos(b.rot) * r * 0.4;
    if (Math.sin(b.rot) > -0.2) { ctx.fillStyle = '#120a30'; for (const [dx, dy, rr] of [[-0.32, -0.42, 0.075], [-0.1, -0.5, 0.075], [-0.18, -0.08, 0.09]]) { ctx.beginPath(); ctx.ellipse(q.x + dx * r, q.y - r + dy * r + ry * 0.3, r * rr * 0.8, r * rr, 0.3, 0, 7); ctx.fill(); } }
    ctx.restore();
  }
  function drawSheet(ctx) {
    const { W, sheetH } = geo, sc = scores();
    const cw = Math.min(W / 11.2, 84), x0 = W / 2 - cw * 5.25;
    ctx.fillStyle = 'rgba(10,6,20,.85)'; ctx.fillRect(0, 0, W, sheetH + 8);
    for (let f = 0; f < 10; f++) {
      const w = f === 9 ? cw * 1.5 : cw, x = x0 + f * cw;
      ctx.fillStyle = f === frame && phase !== 'done' ? 'rgba(255,106,61,.25)' : 'rgba(255,255,255,.06)';
      ctx.fillRect(x + 1, 6, w - 2, sheetH - 4);
      PP.text(`${f + 1}`, x + w / 2, 14, 9, 'rgba(255,255,255,.5)', 'center', 700);
      const fr = frames[f], marks = [];
      fr.forEach((v, i) => { if (f < 9) marks.push(i === 0 && v === 10 ? 'X' : i === 1 && fr[0] + v === 10 ? '/' : v ? `${v}` : '–'); else { const prev = fr[i - 1]; marks.push(v === 10 && (i === 0 || prev === 10 || (i === 2 && fr[0] + fr[1] === 10)) ? 'X' : i > 0 && prev !== 10 && prev + v === 10 && !(i === 2 && fr[0] + fr[1] !== 10 && fr[1] !== 10) ? '/' : v ? `${v}` : '–'); } });
      marks.forEach((m, i) => PP.text(m, x + w - (marks.length - i) * Math.min(16, w / 3.2) + 6, 28, 12, m === 'X' ? '#ffd23f' : m === '/' ? '#7cf0a4' : '#fff', 'center', 850));
      if (sc[f] !== undefined) PP.text(`${sc[f]}`, x + w / 2, sheetH - 6, 13, '#fff', 'center', 900);
    }
  }
  function draw(ctx, W, H) {
    if (!pins) prep();
    layout();
    drawLane(ctx);
    const items = pins.map(p => ({ z: p.z, f: () => drawPin(ctx, p) }));
    if (phase !== 'done') items.push({ z: ball ? ball.z : 0.3, f: () => drawBall(ctx) });
    items.sort((a, b) => b.z - a.z).forEach(i => i.f());
    // guida di mira mentre si trascina
    if (phase === 'aim' && swipe && swipe.pts.length > 1) {
      ctx.strokeStyle = 'rgba(255,255,255,.6)'; ctx.lineWidth = 3; ctx.setLineDash([6, 8]); ctx.beginPath();
      swipe.pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.stroke(); ctx.setLineDash([]);
    }
    drawSheet(ctx);
    PP.drawFx();
    if (msgT > 0) { const k = 1 + Math.max(0, msgT - 1.3) * 2; PP.text(msg, W / 2, H * 0.42, 40 * k, msgCol, 'center', 900); }
    if (phase === 'aim' && PP.state === 'playing' && !auto) PP.text('Drag sideways to position · swipe up to bowl (curve it for spin)', W / 2, H - 14, 12, 'rgba(255,255,255,.75)', 'center', 700);
    PP.text(`Frame ${Math.min(10, frame + 1)} · ball ${roll + 1}`, 14, geo.sheetH + 26, 13, '#fff', 'left', 800);
  }

  // ── INPUT ───────────────────────────────────────
  function pointerDown(p) { if (phase === 'aim' && !auto) swipe = { pts: [{ x: p.x, y: p.y, t: PP.time }], startAim: aimX }; }
  function pointerMove(p) {
    if (!swipe) return;
    swipe.pts.push({ x: p.x, y: p.y, t: PP.time });
    const d = swipe.pts[0];
    if (Math.abs(p.y - d.y) < 30) aimX = clamp(swipe.startAim + (p.x - d.x) / geo.laneHalfNear * (LANE_W / 2), -LANE_W / 2 + BALL_R, LANE_W / 2 - BALL_R);
  }
  function pointerUp(p) {
    if (!swipe) return;
    const s = swipe; swipe = null;
    const a = s.pts[0], dy = a.y - p.y;
    if (dy < 60) return;
    const tail = s.pts.filter(q => PP.time - q.t < 0.25), t0 = tail[0] || a;
    const dur = Math.max(0.06, PP.time - t0.t), speed = clamp((t0.y - p.y) / dur / geo.H * 6, 5, 11);
    const dirX = clamp((p.x - a.x) / dy, -1, 1);
    // effetto: quanto la traiettoria si piega a metà rispetto alla corda
    const mid = s.pts[Math.floor(s.pts.length / 2)], chordX = (a.x + p.x) / 2;
    const spin = clamp((mid.x - chordX) / 40, -1.4, 1.4);
    throwBall(dirX, speed, spin);
  }
  function keyDown(code) {
    if (phase !== 'aim' || auto) return;
    if (code === 'ArrowLeft') aimX = clamp(aimX - 0.04, -LANE_W / 2 + BALL_R, LANE_W / 2 - BALL_R);
    if (code === 'ArrowRight') aimX = clamp(aimX + 0.04, -LANE_W / 2 + BALL_R, LANE_W / 2 - BALL_R);
    if (code === 'Space' || code === 'Enter' || code === 'ArrowUp') throwBall(-aimX * 0.4, 8.5, 0.4);
  }

  let auto = false, autoT = 1;
  function demo(n) {
    start();
    const sets = { 1: [[10], [7, 3], [9, 0], [10], [8, 1]], 2: [[10], [10], [9, 1], [10], [8, 2], [10], [10], [7, 2]], 3: [[6, 2]] }[n] || [];
    sets.forEach((f, i) => { frames[i] = f.slice(); }); frame = sets.length; roll = 0;
    if (n === 2) { pins.forEach((p, i) => { if (i > 5) { p.up = false; p.fall = 1; p.x += rand(-0.3, 0.3); } }); ball = { x: 0.05, z: 16.4, vx: 0, vz: 0, spin: 0, rot: 2 }; camZ = 11.5; phase = 'roll'; }
    else if (n === 1) { aimX = 0.12; }
    auto = n !== 2 && n !== 0; autoT = 99;
    if (n === 2) auto = true;
  }
  const _start = start;

  function icon(c, S) {
    const g = c.createLinearGradient(0, 0, 0, S); g.addColorStop(0, '#2a1640'); g.addColorStop(1, '#120c22'); c.fillStyle = g; c.fillRect(0, 0, S, S);
    geo = { horizon: S * 0.1, near: S * 1.1, cx: S / 2, laneHalfNear: S * 0.7, W: S, H: S }; camZ = 13.5;
    const saved = pins; newRack();
    const ps = pins.slice().sort((a, b) => b.z - a.z);
    for (const p of ps) drawPin(c, p);
    pins = saved;
    camZ = 0;
    A.ball(c, S * 0.3, S * 0.78, S * 0.17, '#3a2ab0', { light: 0.5 });
  }

  PP.run({
    id: GAME_ID,
    title: 'Bowling',
    intro: 'Ten frames, ten pins. Drag the ball sideways to line it up, then swipe up to bowl.\nCurve your swipe to add spin and hook the ball into the pocket.',
    stats: () => [{ label: 'Best', value: store.get('best', 0), hi: true }, { label: 'Games', value: store.get('played', 0) }],
    playLabel: 'Bowl',
    pauseText: () => `Frame ${frame + 1} · ${(scores().slice(-1)[0]) || 0} pins`,
    start() { auto = false; _start(); }, update, draw, pointerDown, pointerMove, pointerUp, keyDown, demo, icon,
  });
})();
