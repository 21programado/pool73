(() => {
  const W = 800, H = 400, R = 10, L = 30, RT = 770, T = 30, B = 370, PR = 20;
  const MAXV = 7, MAXPULL = 170;
  const POCKETS = [[L, T], [400, T], [RT, T], [L, B], [400, B], [RT, B]];
  const COL = {
    1: '#f5c400', 2: '#1a4fd6', 3: '#e02b20', 4: '#5b2a86',
    5: '#f08a00', 6: '#1f8a3b', 7: '#8b1e1e', 8: '#111111',
  };
  const $ = (id) => document.getElementById(id);
  const cv = $('table');
  const ctx = cv.getContext('2d');
  cv.width = W;
  cv.height = H;

  // Cada pestaña tiene su propio token (permite probar con dos pestañas)
  const genToken = () =>
    (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now();
  let token = sessionStorage.getItem('pool_token');
  if (!token) { token = genToken(); sessionStorage.setItem('pool_token', token); }

  const socket = io();
  let me = -1, st = null, balls = [], lastVer = -1;
  let simRunning = false, iShot = false, placed = false, aim = null, roomCode = '';

  /* ---------- Lobby ---------- */
  function join(code) {
    roomCode = code.trim().toUpperCase();
    if (!roomCode) return;
    location.hash = roomCode;
    $('lobby').hidden = true;
    $('game').hidden = false;
    $('link').value = location.href;
    if (socket.connected) socket.emit('join', { room: roomCode, token });
  }
  socket.on('connect', () => { if (roomCode) socket.emit('join', { room: roomCode, token }); });
  $('create').onclick = () => {
    const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    let c = '';
    for (let i = 0; i < 4; i++) c += abc[Math.floor(Math.random() * abc.length)];
    join(c);
  };
  $('joinBtn').onclick = () => join($('code').value);
  $('copy').onclick = () => { $('link').select(); document.execCommand('copy'); };
  $('rematch').onclick = () => socket.emit('rematch');
  if (location.hash.length > 1) join(location.hash.slice(1));

  /* ---------- Red ---------- */
  socket.on('joined', (d) => { me = d.idx; updateHud(); });
  socket.on('full', () => { alert('La sala ya tiene dos jugadores.'); location.hash = ''; location.reload(); });

  const copyBalls = (arr) => arr.map((b) => ({ ...b, vx: 0, vy: 0 }));

  socket.on('state', (d) => {
    st = d;
    const changed = d.ver !== lastVer;
    lastVer = d.ver;
    if (d.phase !== 'moving') {
      if (changed || !balls.length) {
        simRunning = false; iShot = false; placed = false;
        balls = copyBalls(d.balls);
      }
    } else if (!simRunning && !iShot) {
      balls = copyBalls(d.balls);
    }
    updateHud();
  });

  // El rival disparó: simulo el mismo golpe en mi pantalla
  socket.on('shot', (d) => {
    const cue = balls[0];
    cue.x = d.cue.x; cue.y = d.cue.y; cue.in = false;
    cue.vx = d.vx; cue.vy = d.vy;
    simRunning = true;
    if (st) st.phase = 'moving';
    updateHud();
  });

  /* ---------- Física ---------- */
  function step() {
    for (const b of balls) {
      if (b.in) continue;
      b.x += b.vx; b.y += b.vy;
      b.vx *= 0.9975; b.vy *= 0.9975;
      const sp = Math.hypot(b.vx, b.vy);
      if (sp > 0) {
        const ns = Math.max(0, sp - 0.004);
        b.vx *= ns / sp; b.vy *= ns / sp;
        if (ns < 0.03) { b.vx = 0; b.vy = 0; }
      }
      for (const p of POCKETS) {
        if (Math.hypot(b.x - p[0], b.y - p[1]) < PR) { b.in = true; b.vx = b.vy = 0; break; }
      }
      if (b.in) continue;
      if (b.x < L + R) { b.x = L + R; b.vx = -b.vx * 0.9; }
      else if (b.x > RT - R) { b.x = RT - R; b.vx = -b.vx * 0.9; }
      if (b.y < T + R) { b.y = T + R; b.vy = -b.vy * 0.9; }
      else if (b.y > B - R) { b.y = B - R; b.vy = -b.vy * 0.9; }
    }
    for (let i = 0; i < balls.length; i++) {
      const a = balls[i];
      if (a.in) continue;
      for (let j = i + 1; j < balls.length; j++) {
        const c = balls[j];
        if (c.in) continue;
        const dx = c.x - a.x, dy = c.y - a.y;
        const d = Math.hypot(dx, dy);
        if (d < 2 * R && d > 0) {
          const nx = dx / d, ny = dy / d, ov = 2 * R - d;
          a.x -= nx * ov / 2; a.y -= ny * ov / 2;
          c.x += nx * ov / 2; c.y += ny * ov / 2;
          const dvn = (a.vx - c.vx) * nx + (a.vy - c.vy) * ny;
          if (dvn > 0) {
            a.vx -= dvn * nx; a.vy -= dvn * ny;
            c.vx += dvn * nx; c.vy += dvn * ny;
          }
        }
      }
    }
  }
  const allStopped = () => balls.every((b) => b.in || (b.vx === 0 && b.vy === 0));

  /* ---------- Entrada ---------- */
  function pos(e) {
    const r = cv.getBoundingClientRect();
    return { x: (e.clientX - r.left) * W / r.width, y: (e.clientY - r.top) * H / r.height };
  }
  const myTurn = () => st && st.phase === 'aiming' && st.turn === me && !simRunning && !iShot;
  function validCue(x, y) {
    if (x < L + R || x > RT - R || y < T + R || y > B - R) return false;
    return balls.every((b) => b.id === 0 || b.in || Math.hypot(b.x - x, b.y - y) >= 2 * R);
  }

  cv.addEventListener('pointerdown', (e) => {
    if (!myTurn()) return;
    const p = pos(e);
    if (st.inHand && !placed) {
      if (validCue(p.x, p.y)) { balls[0].x = p.x; balls[0].y = p.y; placed = true; updateHud(); }
      return;
    }
    cv.setPointerCapture(e.pointerId);
    aim = { sx: p.x, sy: p.y, cx: p.x, cy: p.y };
  });
  cv.addEventListener('pointermove', (e) => {
    const p = pos(e);
    if (aim) { aim.cx = p.x; aim.cy = p.y; }
    else if (myTurn() && st.inHand && !placed && validCue(p.x, p.y)) { balls[0].x = p.x; balls[0].y = p.y; }
  });
  cv.addEventListener('pointerup', () => {
    if (!aim) return;
    const a = aim; aim = null;
    const dx = a.sx - a.cx, dy = a.sy - a.cy, d = Math.hypot(dx, dy);
    if (d < 10 || !myTurn()) return;
    const ratio = Math.min(d, MAXPULL) / MAXPULL;
    const sp = Math.max(0.8, Math.pow(ratio, 1.35) * MAXV);
    const vx = dx / d * sp, vy = dy / d * sp;
    const cue = balls[0];
    cue.vx = vx; cue.vy = vy;
    iShot = true; simRunning = true; st.phase = 'moving';
    socket.emit('shot', { cue: { x: cue.x, y: cue.y }, vx, vy });
    updateHud();
  });
  cv.addEventListener('pointercancel', () => { aim = null; });

  /* ---------- Dibujo ---------- */
  function drawBall(b) {
    if (b.in) return;
    ctx.save();
    ctx.translate(b.x, b.y);
    ctx.beginPath(); ctx.arc(0, 0, R, 0, Math.PI * 2); ctx.closePath();
    if (b.id === 0) { ctx.fillStyle = '#fff'; ctx.fill(); }
    else if (b.id <= 8) { ctx.fillStyle = COL[b.id]; ctx.fill(); }
    else {
      ctx.fillStyle = '#fff'; ctx.fill();
      ctx.save(); ctx.clip();
      ctx.fillStyle = COL[b.id - 8];
      ctx.fillRect(-R, -R * 0.55, 2 * R, R * 1.1);
      ctx.restore();
    }
    if (b.id > 0) {
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(0, 0, 4.4, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#000'; ctx.font = 'bold 6.5px sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(b.id, 0, 0.5);
    }
    ctx.lineWidth = 0.8; ctx.strokeStyle = 'rgba(0,0,0,.5)';
    ctx.beginPath(); ctx.arc(0, 0, R, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  }

  function draw() {
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#5a3418'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#0b6e3a'; ctx.fillRect(L, T, RT - L, B - T);
    ctx.fillStyle = '#000';
    for (const p of POCKETS) { ctx.beginPath(); ctx.arc(p[0], p[1], PR - 2, 0, Math.PI * 2); ctx.fill(); }
    balls.forEach(drawBall);

    if (st && st.inHand && st.turn === me && !placed && myTurn()) {
      const c = balls[0];
      ctx.strokeStyle = '#ffeb3b'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(c.x, c.y, R + 4, 0, Math.PI * 2); ctx.stroke();
    }

    if (aim && balls[0]) {
      const c = balls[0];
      const dx = aim.sx - aim.cx, dy = aim.sy - aim.cy, d = Math.hypot(dx, dy);
      if (d > 2) {
        const ux = dx / d, uy = dy / d, pull = Math.min(d, MAXPULL);
        ctx.setLineDash([6, 6]); ctx.strokeStyle = 'rgba(255,255,255,.55)'; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.moveTo(c.x, c.y); ctx.lineTo(c.x + ux * 300, c.y + uy * 300); ctx.stroke();
        ctx.setLineDash([]);
        const sx = c.x - ux * (R + 6 + pull * 0.6), sy = c.y - uy * (R + 6 + pull * 0.6);
        ctx.strokeStyle = '#e8c27a'; ctx.lineWidth = 4; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx - ux * 220, sy - uy * 220); ctx.stroke();
        $('power').style.width = (pull / MAXPULL * 100) + '%';
      }
    } else {
      $('power').style.width = '0%';
    }
  }

  /* ---------- HUD ---------- */
  const gl = (g) => (g === 'solid' ? 'lisas (1–7)' : g === 'stripe' ? 'rayadas (9–15)' : 'sin asignar');
  function updateHud() {
    if (!st || me < 0) return;
    let s;
    if (st.phase === 'waiting') s = 'Esperando al rival… comparte el enlace.';
    else if (st.phase === 'over') s = st.winner === me ? '🏆 ¡Ganaste!' : 'Perdiste.';
    else if (st.phase === 'moving') s = 'Las bolas se mueven…';
    else if (st.turn === me) s = st.inHand ? 'Tu turno: toca la mesa para colocar la blanca' : 'Tu turno: arrastra hacia atrás y suelta';
    else s = 'Turno del rival';
    $('status').textContent = s;
    $('msg').textContent = st.msg || '';
    $('mine').textContent = 'Tú: ' + gl(st.groups[me]);
    $('theirs').textContent = 'Rival: ' + gl(st.groups[1 - me]) + (st.online[1 - me] ? '' : ' (desconectado)');
    $('rematch').hidden = st.phase !== 'over';
    $('pocketed').innerHTML = balls
      .filter((b) => b.in && b.id > 0)
      .map((b) => {
        const c = b.id <= 8 ? COL[b.id] : COL[b.id - 8];
        const bg = b.id <= 8 ? c : `linear-gradient(#fff 25%, ${c} 25% 75%, #fff 75%)`;
        return `<span class="chip" style="background:${bg}">${b.id}</span>`;
      }).join('');
  }

  /* ---------- Bucle ---------- */
  function frame() {
    if (simRunning) {
      for (let i = 0; i < 4; i++) step();
      if (allStopped()) {
        simRunning = false;
        if (iShot) {
          iShot = false;
          socket.emit('result', {
            balls: balls.map((b) => ({ id: b.id, x: b.x, y: b.y, in: b.in })),
          });
        }
        updateHud();
      }
    }
    draw();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();
