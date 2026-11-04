import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createApp } from '../server/app.js';

// This creates an isolated test DB, never the user's data directory.
test('PowerShell launch uses bundled Node with no node on PATH', { skip: process.platform !== 'win32', timeout: 30000 }, async () => {
  const dir = mkdtempSync(join(process.env.TMPDIR || process.cwd(), 'lab-launch-'));
  const dbPath = join(dir, 'test.db');
  const seeded = createApp({ dbPath, adminEmail:'integration@example.test', adminPassword:'integration-only-password-123' });
  await seeded.close();
  const port = 18971;
  const env = { ...process.env, PATH: `${process.env.SystemRoot || 'C:\\Windows'}\\System32;${process.env.SystemRoot || 'C:\\Windows'}` };
  const child = spawn(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'deploy/Run-Local.ps1', '-Port', String(port), '-DataPath', dbPath], { env, stdio:['ignore','pipe','pipe'] });
  let output=''; child.stdout.on('data', chunk => output += chunk); child.stderr.on('data', chunk => output += chunk);
  try {
    let healthy = false;
    for (let attempt=0;attempt<100;attempt++) {
      if (child.exitCode !== null) break;
      try { const response = await fetch(`http://127.0.0.1:${port}/api/health`); if (response.ok) { healthy=true; break; } } catch {}
      await new Promise(r=>setTimeout(r,100));
    }
    assert.equal(healthy,true,output);
    assert.match(output,/Lab inventory listening at http:\/\/127\.0\.0\.1:/);
  } finally {
    // Terminate the PowerShell process tree so no test server survives.
    await new Promise(resolve=>{
      const kill=spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{stdio:'ignore'});
      kill.once('exit',resolve); kill.once('error',resolve);
    });
    rmSync(dir,{recursive:true,force:true});
  }
});
