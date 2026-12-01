const fs = require('fs'), http = require('http');
const express = require('express'), { Server } = require('socket.io'), { Pool } = require('pg');
const bcrypt = require('bcryptjs'), jwt = require('jsonwebtoken'), rateLimit = require('express-rate-limit');

const SECRET = process.env.JWT_SECRET;
if (!SECRET || SECRET.length < 24) { console.error('Задайте JWT_SECRET (мінімум 24 символи)'); process.exit(1); }
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const SERVER_NAME = process.env.SERVER_NAME || 'UKRAINE ROLEPLAY';
const ROLES = ['player', 'helper', 'moderator', 'admin', 'senior_admin', 'deputy_pm', 'pm', 'owner'];
const rank = r => ROLES.indexOf(r);
const NAME = /^[A-Za-z0-9_]{3,16}$/;
const LIM = 185; // межі карти

const app = express();
app.use(express.json({ limit: '10kb' }));
app.use(express.static('public'));
const srv = http.createServer(app);
const io = new Server(srv);
const online = new Map(); // id -> стан гравця (тільки на сервері)

const ME_SQL = `SELECT p.id,p.username,p.cash,p.coins,p.role,p.playtime,p.x,p.y,p.z,p.ry,
  p.banned_until,p.muted_until,p.faction_rank,f.name AS faction
  FROM players p LEFT JOIN factions f ON f.id=p.faction_id WHERE p.id=$1`;
const pub = p => ({ id: p.id, username: p.username, cash: +p.cash, coins: +p.coins, role: p.role,
  faction: p.faction || 'Без фракції', faction_rank: p.faction_rank, playtime: p.playtime, server: SERVER_NAME });
const token = id => jwt.sign({ id }, SECRET, { expiresIn: '7d' });

// ---------- Авторизація ----------
const lim = rateLimit({ windowMs: 60000, max: 20 });
app.post('/api/register', lim, async (req, res) => {
  const { username, password } = req.body || {};
  if (!NAME.test(username || '') || typeof password !== 'string' || password.length < 6 || password.length > 64)
    return res.status(400).json({ error: 'Нік 3-16 символів (A-Z, 0-9, _), пароль від 6' });
  try {
    const h = await bcrypt.hash(password, 10);
    const r = await pool.query('INSERT INTO players(username,pass_hash) VALUES($1,$2) RETURNING id', [username, h]);
    res.json({ token: token(r.rows[0].id) });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Нік зайнятий' });
    console.error(e); res.status(500).json({ error: 'Помилка сервера' });
  }
});
app.post('/api/login', lim, async (req, res) => {
  const { username, password } = req.body || {};
  try {
    const r = await pool.query('SELECT id,pass_hash,banned_until FROM players WHERE lower(username)=lower($1)', [String(username || '')]);
    const u = r.rows[0];
    if (!u || !(await bcrypt.compare(String(password || ''), u.pass_hash))) return res.status(401).json({ error: 'Невірний нік або пароль' });
    if (u.banned_until && new Date(u.banned_until) > new Date()) return res.status(403).json({ error: 'Акаунт заблоковано' });
    res.json({ token: token(u.id) });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Помилка сервера' }); }
});

// ---------- Socket.IO ----------
io.use(async (s, next) => {
  try {
    const { id } = jwt.verify(String(s.handshake.auth.token || ''), SECRET);
    const r = await pool.query(ME_SQL, [id]);
    const p = r.rows[0];
    if (!p) return next(new Error('Акаунт не знайдено'));
    if (p.banned_until && new Date(p.banned_until) > new Date()) return next(new Error('Акаунт заблоковано'));
    s.player = p; next();
  } catch { next(new Error('Потрібна авторизація')); }
});

async function roleOf(id) {
  const r = await pool.query('SELECT role FROM players WHERE id=$1', [id]);
  return r.rows[0] ? r.rows[0].role : 'player';
}
async function pushMe(id) {
  const st = online.get(id); if (!st) return;
  const r = await pool.query(ME_SQL, [id]);
  if (r.rows[0]) io.to(st.sid).emit('me', pub(r.rows[0]));
}

io.on('connection', s => {
  const p = s.player;
  const old = online.get(p.id);
  if (old) io.sockets.sockets.get(old.sid)?.disconnect(true);
  const st = { sid: s.id, id: p.id, name: p.username, x: p.x, y: p.y, z: p.z, ry: p.ry, last: Date.now(), lastChat: 0, joined: Date.now() };
  online.set(p.id, st);
  s.emit('me', pub(p));
  s.emit('pos', { x: st.x, y: st.y, z: st.z });
  io.emit('online', online.size);

  // Рух: сервер сам обмежує швидкість і межі карти
  s.on('move', d => {
    if (!d || ![d.x, d.y, d.z, d.ry].every(Number.isFinite)) return;
    const now = Date.now(), dt = Math.min((now - st.last) / 1000, 0.25); st.last = now;
    const max = 9 * dt + 0.3;
    let dx = d.x - st.x, dz = d.z - st.z; const dist = Math.hypot(dx, dz);
    if (dist > max) { const k = max / dist; dx *= k; dz *= k; if (dist > max * 2 + 1) s.emit('pos', { x: st.x, y: st.y, z: st.z }); }
    st.x = Math.max(-LIM, Math.min(LIM, st.x + dx));
    st.z = Math.max(-LIM, Math.min(LIM, st.z + dz));
    st.y = Math.max(0, Math.min(4, d.y)); st.ry = d.ry;
  });

  s.on('chat', async text => {
    const now = Date.now();
    if (typeof text !== 'string' || now - st.lastChat < 800) return;
    text = text.trim().slice(0, 200); if (!text) return;
    const r = await pool.query('SELECT muted_until FROM players WHERE id=$1', [p.id]);
    if (r.rows[0]?.muted_until && new Date(r.rows[0].muted_until) > new Date()) return s.emit('chat', { sys: true, text: 'Ви в муті.' });
    st.lastChat = now;
    io.emit('chat', { id: p.id, name: p.username, text });
  });

  // ---------- OWNER: економіка ----------
  s.on('owner:give', async (d, ack) => {
    ack = typeof ack === 'function' ? ack : () => {};
    try {
      if ((await roleOf(p.id)) !== 'owner') return ack({ error: 'Немає доступу' });
      d = d || {};
      const cur = d.currency === 'coins' ? 'coins' : d.currency === 'cash' ? 'cash' : null; // whitelist
      const mode = ['give', 'take', 'set'].includes(d.mode) ? d.mode : null;
      const amt = Number(d.amount), reason = String(d.reason || '').trim().slice(0, 200);
      if (!cur || !mode || !Number.isInteger(amt) || amt < 0 || amt > 1e9 || !reason) return ack({ error: 'Невірні дані (потрібні сума і причина)' });

      if (d.all) {
        if (mode !== 'give' || d.confirm !== 'ПІДТВЕРДЖУЮ') return ack({ error: 'Масова видача: лише "give" і підтвердження ПІДТВЕРДЖУЮ' });
        const r = await pool.query(
          `WITH u AS (UPDATE players SET ${cur}=${cur}+$1 RETURNING id,${cur} AS bal)
           INSERT INTO economy_log(admin_id,target_id,currency,mode,amount,balance_after,reason)
           SELECT $2,id,$3,'give',$1,bal,$4 FROM u`, [amt, p.id, cur, '[МАСОВО] ' + reason]);
        for (const id of online.keys()) pushMe(id);
        return ack({ ok: `Видано ${r.rowCount} гравцям` });
      }

      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const t = await c.query(`SELECT id,${cur} AS bal FROM players WHERE lower(username)=lower($1) FOR UPDATE`, [String(d.target || '')]);
        if (!t.rows[0]) { await c.query('ROLLBACK'); return ack({ error: 'Гравця не знайдено' }); }
        const bal = Number(t.rows[0].bal);
        const nb = mode === 'give' ? bal + amt : mode === 'take' ? bal - amt : amt;
        if (nb < 0 || nb > 1e12) { await c.query('ROLLBACK'); return ack({ error: 'Баланс вийде за межі' }); }
        await c.query(`UPDATE players SET ${cur}=$1 WHERE id=$2`, [nb, t.rows[0].id]);
        await c.query('INSERT INTO economy_log(admin_id,target_id,currency,mode,amount,balance_after,reason) VALUES($1,$2,$3,$4,$5,$6,$7)',
          [p.id, t.rows[0].id, cur, mode, amt, nb, reason]);
        await c.query('COMMIT');
        pushMe(t.rows[0].id);
        ack({ ok: `Готово. Новий баланс ${cur.toUpperCase()}: ${nb}` });
      } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    } catch (e) { console.error(e); ack({ error: 'Помилка сервера' }); }
  });

  s.on('owner:stats', async ack => {
    if (typeof ack !== 'function' || (await roleOf(p.id)) !== 'owner') return;
    const a = await pool.query('SELECT count(*) n, coalesce(sum(cash),0) cash, coalesce(sum(coins),0) coins FROM players');
    const l = await pool.query(`SELECT e.created_at,e.currency,e.mode,e.amount,e.reason,t.username target FROM economy_log e LEFT JOIN players t ON t.id=e.target_id ORDER BY e.id DESC LIMIT 15`);
    ack({ online: online.size, registered: +a.rows[0].n, cash: +a.rows[0].cash, coins: +a.rows[0].coins, log: l.rows });
  });

  // ---------- Адмін: кік (приклад, усе логується) ----------
  s.on('admin:kick', async (name, ack) => {
    ack = typeof ack === 'function' ? ack : () => {};
    if (rank(await roleOf(p.id)) < rank('moderator')) return ack({ error: 'Немає доступу' });
    const t = [...online.values()].find(o => o.name.toLowerCase() === String(name).toLowerCase());
    if (!t) return ack({ error: 'Гравець не онлайн' });
    if (rank(await roleOf(t.id)) >= rank(await roleOf(p.id))) return ack({ error: 'Не можна кікнути рівного або вищого' });
    await pool.query('INSERT INTO admin_log(admin_id,action,target) VALUES($1,$2,$3)', [p.id, 'kick', t.name]);
    io.sockets.sockets.get(t.sid)?.disconnect(true);
    ack({ ok: 'Кікнуто' });
  });

  s.on('disconnect', async () => {
    if (online.get(p.id) !== st) return;
    online.delete(p.id); io.emit('online', online.size);
    try { await pool.query('UPDATE players SET x=$1,y=0,z=$2,ry=$3,playtime=playtime+$4 WHERE id=$5',
      [st.x, st.z, st.ry, Math.floor((Date.now() - st.joined) / 1000), p.id]); } catch (e) { console.error(e); }
  });
});

setInterval(() => {
  io.volatile.emit('players', [...online.values()].map(o => [o.id, o.name, o.x, o.y, o.z, o.ry]));
}, 66);

(async () => {
  await pool.query(fs.readFileSync(__dirname + '/schema.sql', 'utf8'));
  srv.listen(process.env.PORT || 3000, () => console.log(SERVER_NAME + ' запущено на порту ' + (process.env.PORT || 3000)));
})().catch(e => { console.error('Помилка запуску (перевірте DATABASE_URL):', e.message); process.exit(1); });
