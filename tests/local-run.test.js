import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../deploy/Run-Local.ps1');
test('local launcher prompts securely on first run and cleans bootstrap environment', () => {
  const text = readFileSync(script, 'utf8');
  assert.match(text, /Read-Host[^\n]*-AsSecureString/);
  assert.match(text, /ADMIN_EMAIL/);
  assert.match(text, /ADMIN_PASSWORD/);
  assert.match(text, /Remove-Item Env:ADMIN_PASSWORD/);
  assert.match(text, /check-bootstrap\.js/);
  assert.match(text, /if \(\$userCount -eq 0\)/);
  assert.match(text, /server[\\/]index\.js/);
  assert.doesNotMatch(text, /-PassThru|Start-Process/);
});
test('local launcher prompts when an initialized but empty database exists', () => {
  const text = readFileSync(script, 'utf8');
  assert.match(text, /check-bootstrap\.js/);
  assert.match(text, /if \(\$userCount -eq 0\)/);
});

test('local launcher falls back to bundled Node when interactive PATH lacks node', () => {
  const text = readFileSync(script, 'utf8');
  assert.match(text, /Get-Command node -ErrorAction SilentlyContinue/);
  assert.match(text, /Join-Path \$env:LOCALAPPDATA 'hermes\\tools'/);
  assert.match(text, /node-\*/);
  assert.match(text, /node\.exe/);
  assert.match(text, /Node\.js[^']*not found/);
  assert.match(text, /\[string\]\$DataPath/);
});
