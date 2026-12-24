import { fileURLToPath } from 'node:url';
import express, { type RequestHandler, type ErrorRequestHandler } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { z } from 'zod';
import { q } from './database/db.js';

const secret = process.env.JWT_SECRET ?? '';
if (secret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const uuid = z.string().uuid();
const limit = (max: number) => rateLimit({ windowMs: 15 * 60_000, limit: max });

const app = express();
app.set('trust proxy', 1);
app.use(helmet(), cors({ origin: process.env.FRONTEND_ORIGIN }), express.json({ limit: '20kb' }), limit(600));

app.get('/api/settings', async (_req, res) => { res.json(await q('SELECT key,value FROM site_settings')); });
app.get('/api/milestones', async (_req, res) => { res.json(await q('SELECT id,title,body,image_url FROM company_milestones ORDER BY position')); });

app.get('/api/wishes', async (_req, res) => {
  res.json(await q(`SELECT w.id,name,message,w.created_at,count(l.wish_id)::int likes FROM wish_messages w LEFT JOIN wish_likes l ON l.wish_id=w.id WHERE status='approved' GROUP BY w.id ORDER BY w.created_at DESC LIMIT 100`));
});
app.post('/api/wishes/:id/like', limit(100), async (req, res) => {
  const id = uuid.parse(req.params.id), visitor = uuid.parse(req.get('x-visitor-id'));
  await q(`INSERT INTO wish_likes(wish_id,visitor_hash) SELECT id,$2 FROM wish_messages WHERE id=$1 AND status='approved' ON CONFLICT DO NOTHING`, [id, sha(visitor)]);
  res.sendStatus(204);
});

const PRIZES = [10000, 9000, 8000, 7000, 6000, 5000, 4000, 3000];
app.get('/api/wheel', (_req, res) => { res.json(PRIZES); });
// "Ada  Obi" and "obi ada" count as the same person.
const nameKey = (n: string) => n.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).sort().join(' ');
app.post('/api/wheel/spins', limit(150), async (req, res) => {
  const b = z.object({ name: text(3, 40), message: text(5, 280) }).parse(req.body);
  const key = nameKey(b.name);
  if (!key.includes(' ')) { res.status(400).json({ error: 'Enter your first name and surname' }); return; }
  const [list] = await q('SELECT count(*)::int total, count(*) FILTER (WHERE name_key=$1)::int found FROM staff_names', [key]);
  if (list.total && !list.found) { res.status(403).json({ error: 'That name is not on the staff list' }); return; }
  const [used] = await q('SELECT 1 FROM wheel_spins WHERE player_key=$1', [key]);
  if (used) { res.status(409).json({ error: 'This name has already spun' }); return; }
  // One statement: a duplicate name rolls back the wish too.
  const [spin] = await q(`WITH w AS (INSERT INTO wish_messages(name,message) VALUES($1,$2) RETURNING id)
    INSERT INTO wheel_spins(player,player_key,wish_id,amount) SELECT $1,$3,id,$4 FROM w RETURNING player,amount`,
    [b.name, b.message, key, PRIZES[randomInt(PRIZES.length)]]);
  res.status(201).json(spin);
});

const goalCols = 'id,name,title,description,category,created_at';
app.get('/api/goals', async (_req, res) => { res.json(await q(`SELECT ${goalCols} FROM new_year_goals WHERE is_public AND NOT hidden ORDER BY created_at DESC LIMIT 100`)); });
app.post('/api/goals', limit(30), async (req, res) => {
  const b = z.object({ name: text(1, 40), title: text(2, 100), description: text(0, 600), category: z.enum(['personal', 'professional']), isPublic: z.boolean().default(false) }).parse(req.body);
  const code = randomBytes(8).toString('hex').toUpperCase();
  await q('INSERT INTO new_year_goals(name,title,description,category,is_public,code_hash) VALUES($1,$2,$3,$4,$5,$6)', [b.name, b.title, b.description, b.category, b.isPublic, sha(code)]);
  res.status(201).json({ code });
});
app.get('/api/goals/mine', limit(30), async (req, res) => {
  const code = text(16, 16).parse(req.get('x-retrieval-code')).toUpperCase();
  const [goal] = await q(`SELECT ${goalCols} FROM new_year_goals WHERE code_hash=$1`, [sha(code)]);
  if (goal) res.json(goal); else res.status(404).json({ error: 'No goal matches that code' });
});

const dummy = bcrypt.hashSync('not-a-real-password', 12);
app.post('/api/admin/login', limit(10), async (req, res) => {
  const b = z.object({ email: z.string().email(), password: text(1, 72) }).parse(req.body);
  const [user] = await q('SELECT * FROM admin_users WHERE email=$1', [b.email.toLowerCase()]);
  if (!(await bcrypt.compare(b.password, user?.password_hash ?? dummy)) || !user) { res.status(401).json({ error: 'Wrong email or password' }); return; }
  res.json({ token: jwt.sign({ sub: user.id }, secret, { expiresIn: '2h' }) });
});
const auth: RequestHandler = (req, res, next) => {
  try { jwt.verify(req.get('authorization')?.replace('Bearer ', '') ?? '', secret, { algorithms: ['HS256'] }); next(); }
  catch { res.status(401).json({ error: 'Please sign in' }); }
};
const admin = express.Router();
admin.use(auth);
admin.get('/dashboard', async (_req, res) => {
  const [stats] = await q(`SELECT (SELECT count(*) FROM wish_messages)::int wishes,(SELECT count(*) FROM wish_messages WHERE status='pending')::int pending,(SELECT count(*) FROM wheel_spins)::int spins,(SELECT count(*) FROM new_year_goals)::int goals`);
  res.json(stats);
});
admin.get('/wishes', async (_req, res) => { res.json(await q('SELECT * FROM wish_messages ORDER BY created_at DESC')); });
admin.patch('/wishes/:id', async (req, res) => {
  const { status } = z.object({ status: z.enum(['approved', 'rejected']) }).parse(req.body);
  await q('UPDATE wish_messages SET status=$2 WHERE id=$1', [uuid.parse(req.params.id), status]); res.sendStatus(204);
});
admin.get('/spins', async (_req, res) => { res.json(await q('SELECT s.player,s.amount,w.id wish_id,s.created_at,w.message,w.status FROM wheel_spins s LEFT JOIN wish_messages w ON w.id=s.wish_id ORDER BY s.created_at DESC')); });
admin.put('/staff', async (req, res) => {
  const { names } = z.object({ names: z.array(text(3, 40)).max(500) }).parse(req.body);
  const unique = new Map(names.map(n => [nameKey(n), n]));
  await q('WITH gone AS (DELETE FROM staff_names WHERE NOT name_key=ANY($1)) INSERT INTO staff_names SELECT * FROM unnest($1::text[],$2::text[]) ON CONFLICT DO NOTHING', [[...unique.keys()], [...unique.values()]]);
  res.sendStatus(204);
});
admin.get('/staff', async (_req, res) => { res.json(await q('SELECT name FROM staff_names ORDER BY name')); });
const milestone = z.object({ title: text(2, 100), body: text(2, 1000), imageUrl: z.string().url().startsWith('https://').nullable().default(null), position: z.number().int().default(0) });
admin.post('/milestones', async (req, res) => {
  const m = milestone.parse(req.body);
  res.status(201).json((await q('INSERT INTO company_milestones(title,body,image_url,position) VALUES($1,$2,$3,$4) RETURNING *', [m.title, m.body, m.imageUrl, m.position]))[0]);
});
admin.put('/milestones/:id', async (req, res) => {
  const m = milestone.parse(req.body);
  await q('UPDATE company_milestones SET title=$2,body=$3,image_url=$4,position=$5 WHERE id=$1', [uuid.parse(req.params.id), m.title, m.body, m.imageUrl, m.position]); res.sendStatus(204);
});
admin.get('/goals', async (_req, res) => { res.json(await q(`SELECT ${goalCols},hidden FROM new_year_goals WHERE is_public ORDER BY created_at DESC`)); });
admin.patch('/goals/:id', async (req, res) => {
  const { hidden } = z.object({ hidden: z.boolean() }).parse(req.body);
  await q('UPDATE new_year_goals SET hidden=$2 WHERE id=$1', [uuid.parse(req.params.id), hidden]); res.sendStatus(204);
});
for (const [path, table] of [['wishes', 'wish_messages'], ['milestones', 'company_milestones']])
  admin.delete(`/${path}/:id`, async (req, res) => { await q(`DELETE FROM ${table} WHERE id=$1`, [uuid.parse(req.params.id)]); res.sendStatus(204); });
admin.put('/settings', async (req, res) => {
  const b = z.object({ key: z.enum(['company_name', 'logo_url', 'greeting']), value: text(1, 300) }).parse(req.body);
  await q('UPDATE site_settings SET value=$2,updated_at=now() WHERE key=$1', [b.key, b.value]); res.sendStatus(204);
});
app.use('/api/admin', admin);
app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));

const onError: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof z.ZodError) res.status(400).json({ error: 'Check the details you entered' });
  else if (err.code === '23505') res.status(409).json({ error: 'That has already been submitted' });
  else if (err.status < 500) res.status(err.status).json({ error: 'Invalid request' });
  else { console.error(err); res.status(500).json({ error: 'Something went wrong. Try again.' }); }
};
app.use(onError);
app.listen(Number(process.env.PORT) || 4000);
