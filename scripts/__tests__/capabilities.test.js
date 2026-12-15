import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// The sidecar is spawned from Rust (lib.rs start_sidecar), which capabilities do not
// gate. The webview never needs to run a process, so no capability may grant it.
const dir = join(dirname(fileURLToPath(import.meta.url)), '../../src-tauri/capabilities');

test('no capability lets the webview spawn or execute processes', () => {
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const cap = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    const ids = cap.permissions.map((p) => (typeof p === 'string' ? p : p.identifier));
    const shell = ids.filter((id) => id.startsWith('shell:'));
    assert.deepEqual(shell, [], `${file} grants ${shell.join(', ')}`);
  }
});
