import bcrypt from 'bcryptjs';
import { db, q } from './db.js';
const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env;
if (!email || !password || password.length < 12) throw new Error('Set ADMIN_EMAIL and ADMIN_PASSWORD (12+ characters)');
await q('INSERT INTO admin_users(email,password_hash) VALUES($1,$2) ON CONFLICT(email) DO UPDATE SET password_hash=$2', [email.toLowerCase(), await bcrypt.hash(password, 12)]);
await db.end();
console.log('Admin saved');
