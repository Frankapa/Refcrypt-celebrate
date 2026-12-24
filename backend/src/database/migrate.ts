import { readFileSync } from 'node:fs';
import { db } from './db.js';
await db.query(readFileSync(new URL('./001_init.sql', import.meta.url), 'utf8'));
await db.end();
console.log('Database migrated and seeded');
