import { DatabaseSync, backup } from 'node:sqlite';
import { resolve, dirname } from 'node:path';
import { existsSync, mkdirSync, chmodSync } from 'node:fs';
async function main() {
  const [source, destination] = process.argv.slice(2);
  if (!source || !destination) throw new Error('Usage: node deploy/backup.js <database-path> <new-backup-path>');
  const input = resolve(source);
  const output = resolve(destination);
  if (input === output || existsSync(output)) throw new Error('Choose a new backup destination. Existing files will not be overwritten.');
  if (!existsSync(input)) throw new Error('Source database does not exist.');
  mkdirSync(dirname(output), { recursive: true });
  const db = new DatabaseSync(input, { readOnly: true });
  try {
    await backup(db, output);
    const copy = new DatabaseSync(output, { readOnly: true });
    try {
      const check = copy.prepare('PRAGMA integrity_check').get();
      if (Object.values(check)[0] !== 'ok') throw new Error('Backup integrity check failed.');
    } finally { copy.close(); }
    chmodSync(output, 0o600);
    console.log(`Verified SQLite backup: ${output}`);
  } finally { db.close(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
