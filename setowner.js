// Єдиний спосіб зробити OWNER: запуск на сервері. node setowner.js <нік>
const { Pool } = require('pg');
const n = process.argv[2];
if (!n) { console.log('Використання: node setowner.js <нік>'); process.exit(1); }
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
pool.query("UPDATE players SET role='owner' WHERE lower(username)=lower($1)", [n])
  .then(r => { console.log(r.rowCount ? 'OK: ' + n + ' тепер OWNER' : 'Нік не знайдено'); return pool.end(); });
