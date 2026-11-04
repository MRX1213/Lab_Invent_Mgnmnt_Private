import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

test('backup CLI produces a consistent readable database and refuses overwrite', () => {
  const dir = mkdtempSync(join(process.env.TMPDIR || process.cwd(), 'lab-backup-'));
  try {
    const source = join(dir, 'source.db');
    const target = join(dir, 'backup.db');
    const db = new DatabaseSync(source);
    try {
      db.exec("PRAGMA journal_mode=WAL; CREATE TABLE probe(value TEXT); INSERT INTO probe VALUES('verified');");
      const script = resolve('deploy/backup.js');
      const run = spawnSync(process.execPath, [script, source, target], { encoding: 'utf8' });
      assert.equal(run.status, 0, run.stderr);
      const copy = new DatabaseSync(target, { readOnly: true });
      try { assert.equal(copy.prepare('SELECT value FROM probe').get().value, 'verified'); }
      finally { copy.close(); }
      const overwrite = spawnSync(process.execPath, [script, source, target], { encoding: 'utf8' });
      assert.notEqual(overwrite.status, 0);
      assert.match(overwrite.stderr, /not be overwritten/);
    } finally { db.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
