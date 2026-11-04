import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
test('Windows launcher validates runtime and uses a machine-local configuration', () => {
  const text = fs.readFileSync(path.join(root, 'deploy/Start-LabInventory.ps1'), 'utf8');
  assert.match(text, /Get-Command node/);
  assert.match(text, /node:sqlite/);
  assert.match(text, /config\.json/);
  assert.match(text, /server[\\/]index\.js/);
  assert.match(text, /LASTEXITCODE/);
});
test('LAN installer restricts firewall scope and schedules least-privilege startup', () => {
  const text = fs.readFileSync(path.join(root, 'deploy/Install-LabInventory.ps1'), 'utf8');
  assert.match(text, /LocalSubnet/);
  assert.match(text, /Domain,Private/);
  assert.match(text, /New-ScheduledTaskTrigger -AtStartup/);
  assert.match(text, /LOCAL SERVICE/);
  assert.doesNotMatch(text, /-UserId ['"]SYSTEM['"]/);
});
test('LAN installer refuses pre-existing data ACL grants before applying permissions', () => {
  const text = fs.readFileSync(path.join(root, 'deploy/Install-LabInventory.ps1'), 'utf8');
  assert.match(text, /Get-Acl/);
  assert.match(text, /\$accessRule\.IsInherited/);
  assert.match(text, /throw 'Data directory has unexpected explicit ACL entries/);
  assert.match(text, /throw 'Application directory has unexpected writable ACL entries/);
});
test('online backup uses SQLite backup API instead of copying a live WAL database', () => {
  const text = fs.readFileSync(path.join(root, 'deploy/backup.js'), 'utf8');
  assert.match(text, /backup/);
  assert.match(text, /node:sqlite/);
  assert.doesNotMatch(text, /copyFile/);
});
