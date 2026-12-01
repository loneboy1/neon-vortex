// NEON VORTEX — a fast neon wave-survival arena shooter.
// Original game written for the make.fun best-arcade-game competition.
// Pilot a ship inside a glowing vortex arena. Waves of geometric enemies
// spiral in from the edges; shoot them, chain kills into a combo, dash
// through danger, grab star shards, survive the elites every 5th wave.
// Canvas 2D, WebAudio bleeps generated in code, no external assets, no
// network requests. Keyboard + mouse, desktop Chrome.

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const W = 1280, H = 720;
const CX = W / 2, CY = H / 2;
const TAU = Math.PI * 2;

const params = new URLSearchParams(location.search);

// ---------------------------------------------------------------- state
const Game = {
  state: 'title',          // 'title' | 'playing' | 'paused' | 'gameover'
  score: 0,
  best: 0,
  lives: 3,
  wave: 1,
  combo: 0,
  comboTimer: 0,           // seconds left on the combo chain
  comboBest: 0,
  kills: 0,
  shards: 0,
  time: 0,                 // total seconds in this run
  waveTime: 0,             // seconds in the current wave
  spawnQueue: 0,           // enemies left to spawn this wave
  spawnTimer: 0,
  waveBanner: 0,           // seconds the "WAVE N" banner shows
  waveClearTimer: 0,       // pause between waves
  shake: 0,                // screen shake magnitude
  flash: 0,                // red damage flash 0..1
  slowmo: 0,
  over: false,
  finalScore: 0,
  demo: params.get('demo') || '',
  autoFire: false,         // demo / screenshot helper: ship fires itself
};

const player = {
  x: CX, y: CY + 120, vx: 0, vy: 0, angle: -Math.PI / 2,
  r: 14, speed: 340, fireCd: 0, fireRate: 0.14,
  dashCd: 0, dashMax: 1.6, dashTime: 0, invuln: 0,
  alive: true, respawnTimer: 0, trail: [],
};

const bullets = [];        // player shots
const ebullets = [];       // enemy shots
const enemies = [];
const particles = [];
const shards = [];         // star-shard pickups
const floaters = [];       // floating score/combo text
const stars = [];          // background starfield

for (let i = 0; i < 130; i++) {
  stars.push({
    x: Math.random() * W, y: Math.random() * H,
    z: 0.25 + Math.random() * 0.75, tw: Math.random() * TAU,
  });
}

// ---------------------------------------------------------------- input
const keys = {};
const mouse = { x: CX, y: CY - 200, down: false };

addEventListener('keydown', (e) => {
  keys[e.code] = true;
  if (e.code === 'Space') e.preventDefault();
  if (e.code === 'KeyP' && (Game.state === 'playing' || Game.state === 'paused')) {
    Game.state = Game.state === 'playing' ? 'paused' : 'playing';
  }
  if (e.code === 'Enter' && Game.state === 'title') startGame();
  if (e.code === 'KeyR' && (Game.state === 'gameover' || Game.state === 'paused')) startGame();
  if (e.code === 'Enter' && Game.state === 'gameover') startGame();
});
addEventListener('keyup', (e) => { keys[e.code] = false; });
canvas.addEventListener('mousemove', (e) => {
  const r = canvas.getBoundingClientRect();
  mouse.x = (e.clientX - r.left) * (W / r.width);
  mouse.y = (e.clientY - r.top) * (H / r.height);
});
canvas.addEventListener('mousedown', (e) => {
  mouse.down = true;
  if (Game.state === 'title') startGame();
  else if (Game.state === 'gameover') startGame();
});
addEventListener('mouseup', () => { mouse.down = false; });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

// ---------------------------------------------------------------- audio
let actx = null;
function audio() {
  if (!actx) {
    try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return null; }
  }
  if (actx && actx.state === 'suspended') actx.resume();
  return actx;
}
function beep(freq, dur, type, vol, slideTo) {
  const a = audio(); if (!a) return;
  const o = a.createOscillator(), g = a.createGain();
  const t = a.currentTime;
  o.type = type || 'square';
  o.frequency.setValueAtTime(freq, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t + dur);
  g.gain.setValueAtTime(vol || 0.08, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); g.connect(a.destination);
  o.start(t); o.stop(t + dur + 0.02);
}
const sfx = {
  shoot() { beep(880 + Math.random() * 120, 0.07, 'square', 0.045, 320); },
  boom() { beep(160, 0.28, 'sawtooth', 0.12, 40); beep(90, 0.35, 'triangle', 0.10, 30); },
  hit() { beep(220, 0.06, 'square', 0.05, 140); },
  shard() { beep(1180, 0.12, 'sine', 0.09, 1900); },
  dash() { beep(300, 0.16, 'sine', 0.08, 900); },
  hurt() { beep(200, 0.4, 'sawtooth', 0.14, 55); },
  wave() { beep(440, 0.12, 'triangle', 0.09); setTimeout(() => beep(660, 0.14, 'triangle', 0.09), 110); },
  elite() { beep(110, 0.5, 'sawtooth', 0.12, 55); },
  over() { [392, 311, 233, 155].forEach((f, i) => setTimeout(() => beep(f, 0.35, 'triangle', 0.10), i * 170)); },
};

// ---------------------------------------------------------------- helpers
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const dist2 = (ax, ay, bx, by) => { const dx = ax - bx, dy = ay - by; return dx * dx + dy * dy; };
function glow(color, blur) { ctx.shadowColor = color; ctx.shadowBlur = blur; }

function spawnParticles(x, y, color, n, speed, life, size) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * TAU, s = rand(0.2, 1) * (speed || 260);
    particles.push({
      x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s,
      life: rand(0.3, 1) * (life || 0.7), maxLife: (life || 0.7),
      size: rand(1.5, 1) * (size || 3.2) + 1, color,
      drag: 0.92, spark: Math.random() < 0.35,
    });
  }
}
function addFloater(x, y, text, color, size) {
  floaters.push({ x, y, text, color, size: size || 18, life: 1, maxLife: 1 });
}
function explode(x, y, color, big) {
  spawnParticles(x, y, color, big ? 46 : 22, big ? 420 : 300, big ? 1.0 : 0.7, big ? 4.5 : 3.2);
  spawnParticles(x, y, '#ffffff', big ? 10 : 5, 180, 0.35, 2.5);
  Game.shake = Math.min(18, Game.shake + (big ? 10 : 4));
  sfx.boom();
}

// ---------------------------------------------------------------- enemies
// Four enemy families, all drawn as glowing neon geometry:
//   chaser  — magenta triangle, hunts the ship
//   spinner — cyan hexagon, fast, orbits the vortex
//   shooter — orange square, keeps range, fires aimed bolts
//   elite   — huge gold pentagon, every 5th wave, bullet rings, lots of HP
const ENEMY_TYPES = {
  chaser:  { hp: 1, r: 15, speed: 150, score: 100, color: '#ff2fd6', sides: 3 },
  spinner: { hp: 1, r: 13, speed: 235, score: 150, color: '#22e6ff', sides: 6 },
  shooter: { hp: 2, r: 16, speed: 105, score: 200, color: '#ff9a1f', sides: 4 },
  elite:   { hp: 34, r: 44, speed: 62, score: 2000, color: '#ffd700', sides: 5 },
};

function edgeSpawnPos() {
  const side = Math.floor(Math.random() * 4);
  const m = 30;
  if (side === 0) return { x: rand(m, W - m), y: -m };
  if (side === 1) return { x: W + m, y: rand(m, H - m) };
  if (side === 2) return { x: rand(m, W - m), y: H + m };
  return { x: -m, y: rand(m, H - m) };
}

function spawnEnemy(type, x, y) {
  const t = ENEMY_TYPES[type];
  const p = (x === undefined) ? edgeSpawnPos() : { x, y };
  const hpScale = 1 + Math.floor((Game.wave - 1) / 4) * 0.5;
  enemies.push({
    type, x: p.x, y: p.y, r: t.r,
    hp: Math.round(t.hp * hpScale), maxHp: Math.round(t.hp * hpScale),
    speed: t.speed * rand(0.9, 1.15) * (1 + Game.wave * 0.02),
    angle: Math.random() * TAU, spin: rand(-2.4, 2.4),
    fireCd: rand(1.2, 2.4), ringCd: 3.5,
    vx: 0, vy: 0, flash: 0, orbit: rand(0, TAU),
    score: t.score, color: t.color, sides: t.sides,
  });
}

// Wave composition: escalating mix; every 5th wave is an elite wave.
function waveComposition(wave) {
  const list = [];
  const base = 6 + wave * 3;
  const nChaser = Math.round(base * 0.55);
  const nSpinner = Math.round(base * 0.25);
  const nShooter = Math.round(base * 0.20);
  for (let i = 0; i < nChaser; i++) list.push('chaser');
  for (let i = 0; i < nSpinner; i++) list.push('spinner');
  for (let i = 0; i < nShooter; i++) list.push('shooter');
  if (wave % 5 === 0) list.push('elite');
  if (wave % 5 === 0 && wave >= 10) list.push('elite');
  // shuffle
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

let waveList = [];
function startWave(n) {
  Game.wave = n;
  waveList = waveComposition(n);
  Game.spawnQueue = waveList.length;
  Game.spawnTimer = 0.4;
  Game.waveBanner = 2.4;
  Game.waveTime = 0;
  if (n % 5 === 0) sfx.elite(); else sfx.wave();
}

function startGame() {
  Object.assign(Game, {
    state: 'playing', score: 0, lives: 3, wave: 1, combo: 0, comboTimer: 0,
    comboBest: 0, kills: 0, shards: 0, time: 0, shake: 0, flash: 0, over: false,
  });
  Object.assign(player, {
    x: CX, y: CY + 120, vx: 0, vy: 0, angle: -Math.PI / 2,
    fireCd: 0, dashCd: 0, dashTime: 0, invuln: 1.5, alive: true, trail: [],
  });
  bullets.length = 0; ebullets.length = 0; enemies.length = 0;
  particles.length = 0; shards.length = 0; floaters.length = 0;
  startWave(1);
}

function gameOver() {
  Game.state = 'gameover';
  Game.over = true;
  Game.finalScore = Game.score;
  Game.best = Math.max(Game.best, Game.score);
  Game.waveBanner = 0; // never let the wave banner bleed through the panel
  explode(player.x, player.y, '#39ff6a', true);
  Game.shake = 22;
  sfx.over();
}

// ---------------------------------------------------------------- combat
function fireBullet() {
  const a = player.angle;
  const spread = 0.05;
  bullets.push({
    x: player.x + Math.cos(a) * 20, y: player.y + Math.sin(a) * 20,
    vx: Math.cos(a + rand(-spread, spread)) * 720, vy: Math.sin(a + rand(-spread, spread)) * 720,
    life: 1.1, r: 4,
  });
  sfx.shoot();
}

function enemyShoot(e) {
  const a = Math.atan2(player.y - e.y, player.x - e.x);
  ebullets.push({
    x: e.x + Math.cos(a) * (e.r + 6), y: e.y + Math.sin(a) * (e.r + 6),
    vx: Math.cos(a) * 235, vy: Math.sin(a) * 235, life: 4, r: 6, color: '#ff5a3c',
  });
  beep(300, 0.1, 'square', 0.04, 180);
}

function eliteRing(e) {
  const n = 12 + Math.min(8, Game.wave);
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU + e.angle * 0.3;
    ebullets.push({
      x: e.x + Math.cos(a) * (e.r + 4), y: e.y + Math.sin(a) * (e.r + 4),
      vx: Math.cos(a) * 165, vy: Math.sin(a) * 165, life: 5, r: 6, color: '#ffd700',
    });
  }
  beep(140, 0.3, 'sawtooth', 0.09, 60);
}

function killEnemy(e, idx) {
  enemies.splice(idx, 1);
  Game.kills++;
  Game.combo++;
  Game.comboTimer = 2.5;
  Game.comboBest = Math.max(Game.comboBest, Game.combo);
  const mult = 1 + Math.min(7, Math.floor(Game.combo / 4));
  const pts = e.score * mult;
  Game.score += pts;
  addFloater(e.x, e.y, `+${pts}`, e.color, e.type === 'elite' ? 30 : 17);
  if (Game.combo >= 4 && Game.combo % 4 === 0) {
    addFloater(e.x, e.y - 26, `COMBO x${mult}`, '#ffffff', 22);
  }
  explode(e.x, e.y, e.color, e.type === 'elite');
  // star shards: elites drop a burst, others a chance
  const nShards = e.type === 'elite' ? 6 : (Math.random() < 0.45 ? 1 : 0);
  for (let i = 0; i < nShards; i++) {
    const a = Math.random() * TAU;
    shards.push({
      x: e.x, y: e.y, vx: Math.cos(a) * rand(60, 160), vy: Math.sin(a) * rand(60, 160),
      life: 9, r: 7, spin: rand(-3, 3), angle: 0,
    });
  }
  if (e.type === 'elite') {
    addFloater(CX, CY - 60, 'ELITE DESTROYED!', '#ffd700', 34);
    Game.shake = 20;
  }
}

function hurtPlayer() {
  if (player.invuln > 0 || player.dashTime > 0 || !player.alive) return;
  Game.lives--;
  Game.combo = 0; Game.comboTimer = 0;
  Game.flash = 1;
  Game.shake = 16;
  explode(player.x, player.y, '#39ff6a', false);
  sfx.hurt();
  if (Game.lives <= 0) {
    player.alive = false;
    gameOver();
  } else {
    player.invuln = 2.2;
    player.x = CX; player.y = CY + 120; player.vx = 0; player.vy = 0;
  }
}

// ---------------------------------------------------------------- update
function update(dt) {
  Game.time += dt;
  Game.shake = Math.max(0, Game.shake - dt * 26);
  Game.flash = Math.max(0, Game.flash - dt * 1.8);
  if (Game.comboTimer > 0) {
    Game.comboTimer -= dt;
    if (Game.comboTimer <= 0) Game.combo = 0;
  }

  // --- player ---
  if (player.alive && Game.state === 'playing') {
    let mx = 0, my = 0;
    if (keys['KeyW'] || keys['ArrowUp']) my -= 1;
    if (keys['KeyS'] || keys['ArrowDown']) my += 1;
    if (keys['KeyA'] || keys['ArrowLeft']) mx -= 1;
    if (keys['KeyD'] || keys['ArrowRight']) mx += 1;
    const len = Math.hypot(mx, my) || 1;
    const dashing = player.dashTime > 0;
    const sp = player.speed * (dashing ? 3.1 : 1);
    player.vx += (mx / len) * sp * 4 * dt;
    player.vy += (my / len) * sp * 4 * dt;
    player.vx *= Math.pow(0.0015, dt); player.vy *= Math.pow(0.0015, dt);
    const vlen = Math.hypot(player.vx, player.vy);
    if (vlen > sp) { player.vx *= sp / vlen; player.vy *= sp / vlen; }
    player.x = clamp(player.x + player.vx * dt, 24, W - 24);
    player.y = clamp(player.y + player.vy * dt, 24, H - 24);
    player.angle = Math.atan2(mouse.y - player.y, mouse.x - player.x);
    player.invuln = Math.max(0, player.invuln - dt);
    player.dashCd = Math.max(0, player.dashCd - dt);
    player.dashTime = Math.max(0, player.dashTime - dt);
    if ((keys['ShiftLeft'] || keys['ShiftRight']) && player.dashCd <= 0 && vlen > 40) {
      player.dashTime = 0.22; player.dashCd = player.dashMax; player.invuln = Math.max(player.invuln, 0.3);
      spawnParticles(player.x, player.y, '#39ff6a', 16, 300, 0.5, 3);
      sfx.dash();
    }
    player.trail.push({ x: player.x, y: player.y, life: 0.28 });
    if (player.trail.length > 22) player.trail.shift();

    player.fireCd -= dt;
    const wantFire = mouse.down || keys['Space'] || Game.autoFire;
    if (wantFire && player.fireCd <= 0) {
      player.fireCd = player.fireRate;
      fireBullet();
      player.vx -= Math.cos(player.angle) * 14;
      player.vy -= Math.sin(player.angle) * 14;
    }
  }
  for (const t of player.trail) t.life -= dt;

  // --- spawning ---
  if (Game.state === 'playing') {
    Game.waveTime += dt;
    if (Game.spawnQueue > 0) {
      Game.spawnTimer -= dt;
      if (Game.spawnTimer <= 0) {
        const type = waveList[waveList.length - Game.spawnQueue];
        spawnEnemy(type);
        Game.spawnQueue--;
        Game.spawnTimer = Math.max(0.16, 0.85 - Game.wave * 0.045);
      }
    } else if (enemies.length === 0 && Game.waveClearTimer <= 0) {
      // wave cleared
      const bonus = 250 * Game.wave;
      Game.score += bonus;
      addFloater(CX, CY - 40, `WAVE ${Game.wave} CLEAR  +${bonus}`, '#7dffb0', 26);
      sfx.wave();
      Game.waveClearTimer = 2.2;
    }
    if (Game.waveClearTimer > 0) {
      Game.waveClearTimer -= dt;
      if (Game.waveClearTimer <= 0) startWave(Game.wave + 1);
    }
  }
  if (Game.waveBanner > 0) Game.waveBanner -= dt;

  // --- enemies ---
  for (let i = enemies.length - 1; i >= 0; i--) {
    const e = enemies[i];
    e.angle += e.spin * dt;
    e.flash = Math.max(0, e.flash - dt * 6);
    const dx = player.x - e.x, dy = player.y - e.y;
    const d = Math.hypot(dx, dy) || 1;
    const nx = dx / d, ny = dy / d;
    // vortex swirl: a tangential pull around the arena centre
    const vx0 = CX - e.x, vy0 = CY - e.y;
    const vd = Math.hypot(vx0, vy0) || 1;
    const tx = -vy0 / vd, ty = vx0 / vd;
    const swirl = 0.35;
    if (e.type === 'chaser') {
      e.vx = (nx * 0.9 + tx * swirl) * e.speed;
      e.vy = (ny * 0.9 + ty * swirl) * e.speed;
    } else if (e.type === 'spinner') {
      e.orbit += dt * 2.2;
      const ox = CX + Math.cos(e.orbit) * (120 + e.r * 4);
      const oy = CY + Math.sin(e.orbit) * (120 + e.r * 4);
      e.vx = ((ox - e.x) * 2 + nx * 60);
      e.vy = ((oy - e.y) * 2 + ny * 60);
      const vl = Math.hypot(e.vx, e.vy) || 1;
      e.vx = e.vx / vl * e.speed; e.vy = e.vy / vl * e.speed;
    } else if (e.type === 'shooter') {
      const want = 260;
      const toward = d > want ? 1 : (d < want - 60 ? -0.8 : 0);
      e.vx = (nx * toward * 0.8 + tx * 0.5) * e.speed;
      e.vy = (ny * toward * 0.8 + ty * 0.5) * e.speed;
      e.fireCd -= dt;
      if (e.fireCd <= 0 && d < 560 && player.alive) {
        enemyShoot(e);
        e.fireCd = rand(1.6, 2.6) * Math.max(0.6, 1 - Game.wave * 0.02);
      }
    } else { // elite
      e.vx = (nx * 0.85 + tx * 0.3) * e.speed;
      e.vy = (ny * 0.85 + ty * 0.3) * e.speed;
      e.ringCd -= dt;
      if (e.ringCd <= 0 && player.alive) { eliteRing(e); e.ringCd = 3.2; }
      e.fireCd -= dt;
      if (e.fireCd <= 0 && d < 620 && player.alive) {
        enemyShoot(e); enemyShoot(e);
        e.fireCd = 1.1;
      }
    }
    e.x += e.vx * dt; e.y += e.vy * dt;
    // keep inside arena (bounce softly off the walls)
    if (e.x < 16) { e.x = 16; e.vx = Math.abs(e.vx); }
    if (e.x > W - 16) { e.x = W - 16; e.vx = -Math.abs(e.vx); }
    if (e.y < 16) { e.y = 16; e.vy = Math.abs(e.vy); }
    if (e.y > H - 16) { e.y = H - 16; e.vy = -Math.abs(e.vy); }

    // touch damage
    if (player.alive && Game.state === 'playing' && dist2(e.x, e.y, player.x, player.y) < (e.r + player.r - 2) ** 2) {
      hurtPlayer();
      // knock the enemy back so one touch is not a double hit
      e.x -= nx * 30; e.y -= ny * 30;
    }
  }

  // --- player bullets ---
  for (let i = bullets.length - 1; i >= 0; i--) {
    const b = bullets[i];
    b.x += b.vx * dt; b.y += b.vy * dt; b.life -= dt;
    if (b.life <= 0 || b.x < -20 || b.x > W + 20 || b.y < -20 || b.y > H + 20) { bullets.splice(i, 1); continue; }
    let hit = false;
    for (let j = enemies.length - 1; j >= 0; j--) {
      const e = enemies[j];
      if (dist2(b.x, b.y, e.x, e.y) < (e.r + b.r) ** 2) {
        e.hp -= 1; e.flash = 1;
        spawnParticles(b.x, b.y, e.color, 4, 180, 0.3, 2.2);
        sfx.hit();
        if (e.hp <= 0) killEnemy(e, j);
        hit = true;
        break;
      }
    }
    if (hit) bullets.splice(i, 1);
  }

  // --- enemy bullets ---
  for (let i = ebullets.length - 1; i >= 0; i--) {
    const b = ebullets[i];
    b.x += b.vx * dt; b.y += b.vy * dt; b.life -= dt;
    if (b.life <= 0 || b.x < -20 || b.x > W + 20 || b.y < -20 || b.y > H + 20) { ebullets.splice(i, 1); continue; }
    if (player.alive && Game.state === 'playing' && dist2(b.x, b.y, player.x, player.y) < (b.r + player.r - 4) ** 2) {
      ebullets.splice(i, 1);
      hurtPlayer();
    }
  }

  // --- star shards (magnet to the ship) ---
  for (let i = shards.length - 1; i >= 0; i--) {
    const s = shards[i];
    s.angle += s.spin * dt;
    s.life -= dt;
    const d = Math.hypot(player.x - s.x, player.y - s.y) || 1;
    if (player.alive && d < 190) {
      const pull = 620 * (1 - d / 220);
      s.vx += ((player.x - s.x) / d) * pull * dt * 4;
      s.vy += ((player.y - s.y) / d) * pull * dt * 4;
    }
    s.vx *= Math.pow(0.1, dt); s.vy *= Math.pow(0.1, dt);
    s.x += s.vx * dt; s.y += s.vy * dt;
    if (s.life <= 0) { shards.splice(i, 1); continue; }
    if (player.alive && d < player.r + 12) {
      shards.splice(i, 1);
      Game.shards++;
      const pts = 50 * (1 + Math.min(7, Math.floor(Game.combo / 4)));
      Game.score += pts;
      addFloater(s.x, s.y, `+${pts}`, '#ffe95e', 14);
      spawnParticles(s.x, s.y, '#ffe95e', 8, 160, 0.4, 2.5);
      sfx.shard();
    }
  }

  // --- particles / floaters / stars ---
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.life -= dt;
    if (p.life <= 0) { particles.splice(i, 1); continue; }
    p.x += p.vx * dt; p.y += p.vy * dt;
    p.vx *= Math.pow(p.drag, dt * 60); p.vy *= Math.pow(p.drag, dt * 60);
  }
  for (let i = floaters.length - 1; i >= 0; i--) {
    const f = floaters[i];
    f.life -= dt; f.y -= 42 * dt;
    if (f.life <= 0) floaters.splice(i, 1);
  }
  for (const s of stars) { s.tw += dt * 2; }
}

// ---------------------------------------------------------------- render
function drawPoly(x, y, r, sides, rot) {
  ctx.beginPath();
  for (let i = 0; i < sides; i++) {
    const a = rot + (i / sides) * TAU;
    const px = x + Math.cos(a) * r, py = y + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.closePath();
}
function drawStar(x, y, r, rot) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const rr = i % 2 === 0 ? r : r * 0.45;
    const a = rot + (i / 10) * TAU;
    const px = x + Math.cos(a) * rr, py = y + Math.sin(a) * rr;
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

function drawBackground(t) {
  // deep-space gradient
  const g = ctx.createRadialGradient(CX, CY, 60, CX, CY, 760);
  g.addColorStop(0, '#160a33');
  g.addColorStop(0.55, '#0a0420');
  g.addColorStop(1, '#05010d');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  // starfield
  for (const s of stars) {
    const a = 0.25 + 0.55 * (0.5 + 0.5 * Math.sin(s.tw));
    ctx.globalAlpha = a * s.z;
    ctx.fillStyle = '#cfe8ff';
    ctx.fillRect(s.x, s.y, s.z * 2.2, s.z * 2.2);
  }
  ctx.globalAlpha = 1;

  // the vortex: rotating neon rings + spiral arms around the arena centre
  ctx.save();
  ctx.translate(CX, CY);
  for (let ring = 0; ring < 4; ring++) {
    const rr = 90 + ring * 62;
    const rot = t * (0.25 - ring * 0.045) * (ring % 2 === 0 ? 1 : -1);
    ctx.save();
    ctx.rotate(rot);
    ctx.strokeStyle = ['#ff2fd6', '#22e6ff', '#7b2fff', '#39ff6a'][ring];
    ctx.globalAlpha = 0.28 - ring * 0.045;
    ctx.lineWidth = 2.5;
    ctx.setLineDash([26, 34]);
    ctx.beginPath();
    ctx.arc(0, 0, rr, 0, TAU);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }
  // spiral arms
  ctx.globalAlpha = 0.16;
  ctx.lineWidth = 9;
  for (let arm = 0; arm < 3; arm++) {
    ctx.strokeStyle = ['#ff2fd6', '#22e6ff', '#7b2fff'][arm];
    ctx.beginPath();
    for (let a = 0; a < TAU * 1.15; a += 0.12) {
      const rr = 34 + a * 46;
      const px = Math.cos(a + t * 0.55 + arm * 2.1) * rr;
      const py = Math.sin(a + t * 0.55 + arm * 2.1) * rr;
      if (a === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.stroke();
  }
  ctx.restore();
  ctx.globalAlpha = 1;

  // vortex core glow
  const cg = ctx.createRadialGradient(CX, CY, 0, CX, CY, 90);
  cg.addColorStop(0, 'rgba(123,47,255,0.5)');
  cg.addColorStop(0.5, 'rgba(255,47,214,0.22)');
  cg.addColorStop(1, 'rgba(123,47,255,0)');
  ctx.fillStyle = cg;
  ctx.fillRect(CX - 95, CY - 95, 190, 190);

  // arena border
  ctx.strokeStyle = 'rgba(34,230,255,0.5)';
  ctx.lineWidth = 2;
  glow('#22e6ff', 12);
  ctx.strokeRect(10, 10, W - 20, H - 20);
  ctx.shadowBlur = 0;
}

function drawShip() {
  if (!player.alive) return;
  // engine trail
  for (const t of player.trail) {
    if (t.life <= 0) continue;
    ctx.globalAlpha = (t.life / 0.28) * 0.5;
    ctx.fillStyle = '#39ff6a';
    ctx.beginPath(); ctx.arc(t.x, t.y, 5, 0, TAU); ctx.fill();
  }
  ctx.globalAlpha = 1;
  const blink = player.invuln > 0 && Math.floor(Game.time * 14) % 2 === 0;
  if (blink) ctx.globalAlpha = 0.35;
  ctx.save();
  ctx.translate(player.x, player.y);
  ctx.rotate(player.angle);
  glow('#39ff6a', 16);
  ctx.fillStyle = '#0b2b16';
  ctx.strokeStyle = '#39ff6a';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(20, 0); ctx.lineTo(-12, -12); ctx.lineTo(-6, 0); ctx.lineTo(-12, 12);
  ctx.closePath();
  ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#b8ffce';
  ctx.beginPath(); ctx.arc(4, 0, 4.5, 0, TAU); ctx.fill();
  ctx.restore();
  ctx.globalAlpha = 1;
  ctx.shadowBlur = 0;
  if (player.dashTime > 0) {
    ctx.strokeStyle = 'rgba(57,255,106,0.8)';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(player.x, player.y, 26, 0, TAU); ctx.stroke();
  }
}

function drawEnemies() {
  for (const e of enemies) {
    ctx.save();
    ctx.translate(e.x, e.y);
    glow(e.color, 14);
    ctx.fillStyle = e.flash > 0 ? '#ffffff' : '#160a24';
    ctx.strokeStyle = e.color;
    ctx.lineWidth = e.type === 'elite' ? 4 : 2.5;
    drawPoly(0, 0, e.r, e.sides, e.angle);
    ctx.fill(); ctx.stroke();
    // inner core
    ctx.fillStyle = e.color;
    ctx.globalAlpha = 0.85;
    ctx.beginPath(); ctx.arc(0, 0, e.r * 0.32, 0, TAU); ctx.fill();
    ctx.globalAlpha = 1;
    if (e.type === 'elite') {
      ctx.rotate(-e.angle);
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 15px monospace';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('ELITE', 0, -e.r - 18);
    }
    ctx.restore();
    // HP bar for tough enemies — below the enemy, clear of the ELITE label
    if (e.maxHp > 2) {
      const w = e.r * 1.7;
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillRect(e.x - w / 2, e.y + e.r + 8, w, 5);
      ctx.fillStyle = e.color;
      ctx.fillRect(e.x - w / 2, e.y + e.r + 8, w * (e.hp / e.maxHp), 5);
    }
  }
  ctx.shadowBlur = 0;
}

function drawShots() {
  for (const b of bullets) {
    glow('#aef7ff', 10);
    ctx.fillStyle = '#d9fbff';
    ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, TAU); ctx.fill();
    ctx.strokeStyle = '#22e6ff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(b.x - b.vx * 0.016, b.y - b.vy * 0.016);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  for (const b of ebullets) {
    glow(b.color, 12);
    ctx.fillStyle = b.color;
    ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, TAU); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(b.x, b.y, b.r * 0.4, 0, TAU); ctx.fill();
  }
  ctx.shadowBlur = 0;
}

function drawShardsAndFx() {
  for (const s of shards) {
    const blink = 0.6 + 0.4 * Math.sin(Game.time * 8 + s.x);
    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.rotate(s.angle);
    ctx.globalAlpha = blink;
    glow('#ffe95e', 12);
    ctx.fillStyle = '#ffe95e';
    drawStar(0, 0, s.r + 2, 0);
    ctx.fill();
    ctx.restore();
  }
  ctx.globalAlpha = 1; ctx.shadowBlur = 0;
  for (const p of particles) {
    ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
    ctx.fillStyle = p.color;
    if (p.spark) {
      ctx.fillRect(p.x - p.size, p.y - 0.7, p.size * 2, 1.4);
      ctx.fillRect(p.x - 0.7, p.y - p.size, 1.4, p.size * 2);
    } else {
      ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, TAU); ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const f of floaters) {
    ctx.globalAlpha = Math.min(1, f.life / f.maxLife * 1.6);
    ctx.font = `bold ${f.size}px monospace`;
    ctx.fillStyle = f.color;
    glow(f.color, 8);
    ctx.fillText(f.text, f.x, f.y);
  }
  ctx.globalAlpha = 1; ctx.shadowBlur = 0;
}

function drawHUD() {
  ctx.textBaseline = 'alphabetic';
  // lives, top-left: ship icons
  ctx.textAlign = 'left';
  ctx.font = 'bold 15px monospace';
  ctx.fillStyle = 'rgba(180,220,255,0.75)';
  ctx.fillText('LIVES', 24, 34);
  for (let i = 0; i < Math.max(0, Game.lives); i++) {
    const x = 30 + i * 30, y = 56;
    ctx.save();
    ctx.translate(x, y); ctx.rotate(-Math.PI / 2);
    glow('#39ff6a', 8);
    ctx.fillStyle = '#0b2b16'; ctx.strokeStyle = '#39ff6a'; ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(11, 0); ctx.lineTo(-7, -7); ctx.lineTo(-3, 0); ctx.lineTo(-7, 7);
    ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.restore();
  }
  ctx.shadowBlur = 0;
  // score, top-centre
  ctx.textAlign = 'center';
  glow('#22e6ff', 12);
  ctx.fillStyle = '#eafcff';
  ctx.font = 'bold 34px monospace';
  ctx.fillText(String(Game.score).padStart(6, '0'), CX, 46);
  ctx.shadowBlur = 0;
  ctx.font = 'bold 12px monospace';
  ctx.fillStyle = 'rgba(180,220,255,0.8)';
  ctx.fillText('SCORE', CX, 64);
  // combo meter under the score
  if (Game.combo >= 2) {
    const mult = 1 + Math.min(7, Math.floor(Game.combo / 4));
    ctx.font = 'bold 20px monospace';
    ctx.fillStyle = Game.combo >= 12 ? '#ffd700' : '#ff9a1f';
    glow(ctx.fillStyle, 10);
    ctx.fillText(`COMBO x${mult}  ·  ${Game.combo} CHAIN`, CX, 92);
    ctx.shadowBlur = 0;
    const w = 160;
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.fillRect(CX - w / 2, 100, w, 6);
    ctx.fillStyle = '#ff9a1f';
    ctx.fillRect(CX - w / 2, 100, w * (Game.comboTimer / 2.5), 6);
  }
  // wave, top-right
  ctx.textAlign = 'right';
  ctx.font = 'bold 22px monospace';
  ctx.fillStyle = '#ff9a1f';
  glow('#ff9a1f', 10);
  ctx.fillText(`WAVE ${Game.wave}`, W - 24, 40);
  ctx.shadowBlur = 0;
  ctx.font = 'bold 13px monospace';
  ctx.fillStyle = 'rgba(180,220,255,0.8)';
  ctx.fillText(`KILLS ${Game.kills}   SHARDS ${Game.shards}`, W - 24, 62);
  // dash cooldown, bottom-left
  ctx.textAlign = 'left';
  ctx.font = 'bold 12px monospace';
  ctx.fillStyle = 'rgba(180,220,255,0.8)';
  ctx.fillText('DASH [SHIFT]', 24, H - 34);
  const dw = 120;
  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  ctx.fillRect(24, H - 26, dw, 6);
  ctx.fillStyle = player.dashCd <= 0 ? '#39ff6a' : '#ff9a1f';
  ctx.fillRect(24, H - 26, dw * (1 - player.dashCd / player.dashMax), 6);
  // wave banner
  if (Game.waveBanner > 0) {
    const a = Math.min(1, Game.waveBanner);
    ctx.globalAlpha = a;
    ctx.textAlign = 'center';
    ctx.font = 'bold 54px monospace';
    ctx.fillStyle = Game.wave % 5 === 0 ? '#ffd700' : '#22e6ff';
    glow(ctx.fillStyle, 22);
    ctx.fillText(Game.wave % 5 === 0 ? `WAVE ${Game.wave} — ELITE!` : `WAVE ${Game.wave}`, CX, CY - 40);
    ctx.shadowBlur = 0;
    ctx.font = 'bold 16px monospace';
    ctx.fillStyle = '#eafcff';
    ctx.fillText(Game.wave % 5 === 0 ? 'A golden elite is spiralling in…' : 'Enemies are spiralling in — hold the vortex!', CX, CY + 2);
    ctx.globalAlpha = 1;
  }
  // damage flash
  if (Game.flash > 0) {
    ctx.fillStyle = `rgba(255,30,60,${Game.flash * 0.28})`;
    ctx.fillRect(0, 0, W, H);
  }
}

function drawTitle() {
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(5,1,13,0.55)';
  ctx.fillRect(0, 0, W, H);
  const pulse = 0.75 + 0.25 * Math.sin(Game.time * 3);
  ctx.font = 'bold 84px monospace';
  glow('#ff2fd6', 30);
  ctx.fillStyle = '#ff5ce1';
  ctx.fillText('NEON', CX, 210);
  ctx.fillStyle = '#22e6ff';
  glow('#22e6ff', 30);
  ctx.fillText('VORTEX', CX, 300);
  ctx.shadowBlur = 0;
  ctx.font = 'bold 20px monospace';
  ctx.fillStyle = '#eafcff';
  ctx.fillText('WAVE-SURVIVAL ARENA SHOOTER', CX, 348);
  ctx.font = '16px monospace';
  ctx.fillStyle = 'rgba(200,230,255,0.9)';
  ctx.fillText('Blast the spiral. Chain the combo. Grab the shards. Survive the elite.', CX, 392);
  ctx.globalAlpha = pulse;
  ctx.font = 'bold 22px monospace';
  ctx.fillStyle = '#ffe95e';
  ctx.fillText('CLICK OR PRESS ENTER TO LAUNCH', CX, 470);
  ctx.globalAlpha = 1;
  ctx.font = '15px monospace';
  ctx.fillStyle = 'rgba(180,220,255,0.85)';
  ctx.fillText('WASD / ARROWS — move      MOUSE — aim      CLICK / SPACE — fire', CX, 530);
  ctx.fillText('SHIFT — dash (brief invulnerability)      P — pause      R — restart', CX, 556);
  ctx.fillStyle = 'rgba(255,154,31,0.9)';
  ctx.fillText('ELITE every 5th wave  ·  combo x2–x8  ·  star shards = bonus points', CX, 592);
}

function drawPaused() {
  ctx.fillStyle = 'rgba(5,1,13,0.6)';
  ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.font = 'bold 56px monospace';
  ctx.fillStyle = '#22e6ff';
  glow('#22e6ff', 20);
  ctx.fillText('PAUSED', CX, CY - 10);
  ctx.shadowBlur = 0;
  ctx.font = '18px monospace';
  ctx.fillStyle = '#eafcff';
  ctx.fillText('Press P to resume — R to restart', CX, CY + 34);
}

function drawGameOver() {
  ctx.fillStyle = 'rgba(5,1,13,0.72)';
  ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  const pulse = 0.8 + 0.2 * Math.sin(Game.time * 4);
  ctx.font = 'bold 64px monospace';
  glow('#ff2f5e', 26);
  ctx.fillStyle = '#ff5c7a';
  ctx.fillText('GAME OVER', CX, 200);
  ctx.shadowBlur = 0;
  ctx.font = 'bold 18px monospace';
  ctx.fillStyle = 'rgba(180,220,255,0.85)';
  ctx.fillText('THE VORTEX CLAIMS ANOTHER PILOT', CX, 240);
  ctx.font = 'bold 20px monospace';
  ctx.fillStyle = '#ffe95e';
  ctx.fillText('FINAL SCORE', CX, 320);
  ctx.globalAlpha = pulse;
  ctx.font = 'bold 72px monospace';
  ctx.fillStyle = '#ffffff';
  glow('#ffe95e', 24);
  ctx.fillText(String(Game.finalScore), CX, 400);
  ctx.shadowBlur = 0;
  ctx.globalAlpha = 1;
  ctx.font = 'bold 18px monospace';
  ctx.fillStyle = '#eafcff';
  ctx.fillText(`WAVE ${Game.wave}   ·   KILLS ${Game.kills}   ·   BEST COMBO x${1 + Math.min(7, Math.floor(Game.comboBest / 4))} (${Game.comboBest} chain)   ·   SHARDS ${Game.shards}`, CX, 452);
  ctx.fillStyle = 'rgba(180,220,255,0.85)';
  ctx.font = '16px monospace';
  ctx.fillText(`BEST SCORE THIS SESSION: ${Game.best}`, CX, 486);
  ctx.globalAlpha = pulse;
  ctx.font = 'bold 20px monospace';
  ctx.fillStyle = '#39ff6a';
  ctx.fillText('CLICK OR PRESS R TO FLY AGAIN', CX, 550);
  ctx.globalAlpha = 1;
}

function render(t) {
  ctx.save();
  if (Game.shake > 0.3) {
    ctx.translate(rand(-Game.shake, Game.shake) * 0.5, rand(-Game.shake, Game.shake) * 0.5);
  }
  drawBackground(t);
  if (Game.state === 'title') {
    // a few demo enemies drifting behind the title for drama
    drawEnemies();
    drawShots();
    drawShardsAndFx();
    drawTitle();
  } else {
    drawShardsAndFx();
    drawEnemies();
    drawShots();
    drawShip();
    drawHUD();
    if (Game.state === 'paused') drawPaused();
    if (Game.state === 'gameover') drawGameOver();
  }
  ctx.restore();
}

// ---------------------------------------------------------------- demo scenes
// ?demo=wave3 | ?demo=action | ?demo=boss | ?demo=gameover
// These set up a real, already-busy scene using the game's own code, so a
// screenshot shows dense combat instead of an empty arena. The game then
// keeps running live from that state.
function seedCombat(wave, nChaser, nSpinner, nShooter, nElite, score, combo) {
  startGame();
  Game.wave = wave;
  Game.score = score || 0;
  Game.combo = combo || 0;
  Game.comboTimer = 2.5;
  Game.autoFire = true;
  waveList = [];
  Game.spawnQueue = 0;
  Game.waveBanner = 0;
  // scatter enemies across the arena, mid-fight
  const place = (type, n) => {
    for (let i = 0; i < n; i++) {
      spawnEnemy(type, rand(90, W - 90), rand(110, H - 90));
    }
  };
  place('chaser', nChaser);
  place('spinner', nSpinner);
  place('shooter', nShooter);
  for (let i = 0; i < nElite; i++) spawnEnemy('elite', rand(300, W - 300), rand(140, 420));
  // pre-fire some player bullets and enemy bolts so the frame is full
  player.angle = Math.atan2(CY - 200 - player.y, CX + 200 - player.x);
  for (let i = 0; i < 6; i++) {
    player.angle = rand(0, TAU);
    fireBullet();
  }
  for (const e of enemies) {
    if (e.type === 'shooter' || e.type === 'elite') enemyShoot(e);
  }
  // burst of particles + a few shards + floating score text
  spawnParticles(CX - 160, CY - 60, '#ff2fd6', 30, 320, 0.8, 3.5);
  spawnParticles(CX + 200, CY + 80, '#22e6ff', 26, 300, 0.8, 3.5);
  spawnParticles(CX, CY + 160, '#ff9a1f', 22, 280, 0.7, 3);
  for (let i = 0; i < 5; i++) {
    shards.push({ x: rand(200, W - 200), y: rand(150, H - 150), vx: rand(-40, 40), vy: rand(-40, 40), life: 9, r: 7, spin: 2, angle: rand(0, TAU) });
  }
  addFloater(CX - 160, CY - 90, '+400', '#ff2fd6', 20);
  addFloater(CX + 200, CY + 50, 'COMBO x4', '#ffffff', 24);
  addFloater(CX, CY + 130, '+800', '#ff9a1f', 20);
  Game.shake = 4;
  // let the simulation run a little so bullets travel and enemies close in
  for (let i = 0; i < 45; i++) update(1 / 60);
  // fresh fan volley + bursts right at the end, so the first frames after
  // load are at peak density; the demo ship keeps its lives for the shot
  player.invuln = 5;
  for (let i = 0; i < 9; i++) {
    player.angle = (i / 9) * TAU + 0.2;
    fireBullet();
  }
  spawnParticles(CX - 220, CY - 120, '#ff2fd6', 24, 300, 0.9, 3.5);
  spawnParticles(CX + 240, CY + 110, '#22e6ff', 24, 300, 0.9, 3.5);
  spawnParticles(player.x + 60, player.y - 80, '#ffe95e', 18, 260, 0.8, 3);
  addFloater(CX - 220, CY - 150, '+600', '#ff2fd6', 20);
  addFloater(CX + 240, CY + 80, 'COMBO x5', '#ffffff', 24);
}

function setupDemo() {
  const d = Game.demo;
  if (!d) return;
  if (d === 'wave3') {
    seedCombat(3, 12, 7, 6, 0, 12450, 16);
  } else if (d === 'action') {
    seedCombat(4, 13, 7, 6, 0, 23800, 24);
    Game.waveBanner = 0;
  } else if (d === 'boss' || d === 'elite') {
    seedCombat(5, 6, 3, 3, 1, 31200, 20);
    const e = enemies.find((x) => x.type === 'elite');
    if (e) eliteRing(e);
    Game.waveBanner = 1.2; // show the ELITE banner in the shot
  } else if (d === 'gameover') {
    startGame();
    Game.score = 48750;
    Game.kills = 132;
    Game.comboBest = 31;
    Game.shards = 27;
    Game.wave = 6;
    Game.lives = 0;
    // a few drifting enemies + embers behind the game-over panel
    for (let i = 0; i < 7; i++) spawnEnemy(i % 3 === 0 ? 'spinner' : 'chaser', rand(90, W - 90), rand(110, H - 90));
    spawnParticles(CX, CY + 120, '#39ff6a', 40, 380, 1.0, 4);
    spawnParticles(CX - 200, CY - 100, '#ff2fd6', 20, 260, 0.9, 3.5);
    gameOver();
    Game.finalScore = 48750;
  }
  // title-screen demo: drifting enemies behind the title
  if (d === 'title') {
    for (let i = 0; i < 8; i++) spawnEnemy(['chaser', 'spinner', 'shooter'][i % 3], rand(90, W - 90), rand(110, H - 90));
  }
}

// ---------------------------------------------------------------- main loop
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (Game.state === 'playing') update(dt);
  else if (Game.state === 'title' || Game.state === 'gameover') {
    // ambient drift behind the panels
    Game.time += dt;
    for (const e of enemies) {
      e.angle += e.spin * dt;
      e.x += Math.cos(e.angle * 0.7) * 12 * dt;
      e.y += Math.sin(e.angle * 0.7) * 12 * dt;
    }
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life -= dt;
      if (p.life <= 0) { particles.splice(i, 1); continue; }
      p.x += p.vx * dt; p.y += p.vy * dt;
    }
    for (const s of stars) s.tw += dt * 2;
  }
  render(Game.time);
  requestAnimationFrame(frame);
}

setupDemo();
requestAnimationFrame(frame);

// Minimal debug handle for playtesting (read-only state inspection).
window.__neon = { Game, player, enemies, bullets, ebullets, shards, startGame };
