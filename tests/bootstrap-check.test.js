import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const script = resolve('deploy/check-bootstrap.js');
function probe(path) { return spawnSync(process.execPath,[script,path],{encoding:'utf8'}); }
test('read-only bootstrap inspection distinguishes missing, empty and populated databases',()=>{
  const dir=mkdtempSync(join(process.env.TMPDIR||process.cwd(),'lab-bootstrap-'));
  try {
    const dbPath=join(dir,'inventory.db');
    let result=probe(dbPath);
    assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),'0');
    const db=new DatabaseSync(dbPath);
    db.exec('CREATE TABLE users(id INTEGER PRIMARY KEY, email TEXT);');db.close();
    result=probe(dbPath);assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),'0');
    const withUser=new DatabaseSync(dbPath);withUser.prepare('INSERT INTO users(email) VALUES(?)').run('test@example.invalid');withUser.close();
    result=probe(dbPath);assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),'1');
  } finally {rmSync(dir,{recursive:true,force:true});}
});
