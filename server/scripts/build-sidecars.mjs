#!/usr/bin/env node
/**
 * Build the desktop sidecar binaries with `bun build --compile`.
 *
 * All four targets cross-compile from ONE host (CI uses ubuntu-latest) — this
 * replaced @yao-pkg/pkg, whose macOS binaries had to be prebuilt manually on a
 * Mac (ICU abort) and could silently ship without a Prisma engine. The client
 * is fully Rust-free (see prisma/schema.prisma), so there are no per-platform
 * engines anymore; the only non-JS asset is the Prisma WASM query compiler.
 *
 * Steps per run:
 *   1. `prisma generate` (Rust-free client; fails if native engines appear).
 *   2. Patch the generated WASM loader: the client loads query_compiler_bg.wasm
 *      via readFileSync(join(config.dirname, ...)) — not statically analyzable,
 *      so Bun would NOT embed it and the binary would break on any machine
 *      without the file on disk. The patch reads from Bun.embeddedFiles inside
 *      a standalone binary and falls back to disk under Node (dev/tests).
 *   3. `bun build --compile` per target, passing the .wasm as an extra
 *      entrypoint so it lands in Bun.embeddedFiles.
 *
 * darwin-x64 uses the *-baseline* (non-AVX) Bun build: the standard x64 build
 * warns "CPU lacks AVX support, strange crashes may occur" under Rosetta and
 * on pre-AVX Intel Macs.
 *
 * Usage: node scripts/build-sidecars.mjs [target ...]
 *   targets: linux | windows | darwin-x64 | darwin-arm64 | all (default)
 */
import { execSync } from 'child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { injectConstant } from './injectConstant.mjs';

const SERVER_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = resolve(SERVER_DIR, '../src-tauri/binaries');
const WASM = 'node_modules/.prisma/client/query_compiler_bg.wasm';
const GENERATED = 'node_modules/.prisma/client/index.js';

// Linux is special: linuxdeploy (Tauri's AppImage assembler) must never see a
// Bun standalone — its ldd pass crashes on it, and both strip and patchelf
// destroy the bunfs trailer (strip exits 0 but the binary dies with "Module
// not found"; patchelf segfaults it). Verified empirically: only usr/share/
// escapes linuxdeploy's processing. So on Linux the externalBin slot gets a
// tiny SHELL WRAPPER (non-ELF → ignored by linuxdeploy) and the real Bun
// binary ships as 'skima-server-real-…', which tauri.linux.conf.json places
// at /usr/share/skima/skima-server via deb.files (the AppImage reuses the
// deb's data tree). The wrapper also falls back to the real binary sitting
// next to it, which covers dev/CI runs straight from src-tauri/binaries/.
const TARGETS = {
  'linux':        { bun: 'bun-linux-x64',            out: 'skima-server-real-x86_64-unknown-linux-gnu', wrapper: 'skima-server-x86_64-unknown-linux-gnu' },
  'windows':      { bun: 'bun-windows-x64',          out: 'skima-server-x86_64-pc-windows-msvc.exe' },
  'darwin-x64':   { bun: 'bun-darwin-x64-baseline',  out: 'skima-server-x86_64-apple-darwin' },
  'darwin-arm64': { bun: 'bun-darwin-arm64',         out: 'skima-server-aarch64-apple-darwin' },
};

const LINUX_WRAPPER = `#!/bin/sh
# Skima sidecar launcher (Linux). The real Bun server binary must not sit in
# usr/bin: linuxdeploy (AppImage) crashes on it and strip/patchelf corrupt it.
# Packaged installs ship it at ../share/skima/skima-server; dev/CI keep it
# next to this script as skima-server-real-x86_64-unknown-linux-gnu.
HERE="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
if [ -x "$HERE/../share/skima/skima-server" ]; then
  exec "$HERE/../share/skima/skima-server" "$@"
fi
exec "$HERE/skima-server-real-x86_64-unknown-linux-gnu" "$@"
`;

const run = (cmd) => execSync(cmd, { cwd: SERVER_DIR, stdio: 'inherit' });

// ── 1. Generate the Rust-free client ──
run('npx prisma generate');
// Any .node addon or engine binary in the generated client means the generator
// config regressed (covers .so.node/.dylib.node/.dll.node — any host OS).
const engines = readdirSync(resolve(SERVER_DIR, 'node_modules/.prisma/client'))
  .filter((f) => f.endsWith('.node') || f.includes('query_engine-'));
if (engines.length > 0) {
  console.error('FATAL: native engines emitted — the client is not Rust-free:', engines);
  process.exit(1);
}
if (!existsSync(resolve(SERVER_DIR, WASM))) {
  console.error('FATAL: query_compiler_bg.wasm not found — wrong generator config?');
  process.exit(1);
}

// ── 2. Patch the WASM loader (idempotent) ──
const genPath = resolve(SERVER_DIR, GENERATED);
let gen = readFileSync(genPath, 'utf8');
if (!gen.includes('Bun.embeddedFiles')) {
  const anchor = `      getQueryCompilerWasmModule: async () => {
        const queryCompilerWasmFilePath = require('path').join(config.dirname, 'query_compiler_bg.wasm')
        const queryCompilerWasmFileBytes = require('fs').readFileSync(queryCompilerWasmFilePath)

        return new WebAssembly.Module(queryCompilerWasmFileBytes)
      }`;
  const patched = `      getQueryCompilerWasmModule: async () => {
        // PATCHED(build-sidecars): in a Bun standalone binary the wasm ships
        // as an embedded file (extra compile entrypoint); Node reads from disk.
        if (typeof Bun !== 'undefined' && Bun.embeddedFiles && Bun.embeddedFiles.length) {
          const f = Bun.embeddedFiles.find((f) => f.name && f.name.includes('query_compiler_bg'))
          if (f) return new WebAssembly.Module(new Uint8Array(await f.arrayBuffer()))
        }
        const queryCompilerWasmFilePath = require('path').join(config.dirname, 'query_compiler_bg.wasm')
        const queryCompilerWasmFileBytes = require('fs').readFileSync(queryCompilerWasmFilePath)

        return new WebAssembly.Module(queryCompilerWasmFileBytes)
      }`;
  if (!gen.includes(anchor)) {
    console.error('FATAL: WASM-loader anchor not found in generated client — Prisma layout changed; update this script.');
    process.exit(1);
  }
  // A replacer function: a string replacement would expand $& and the like (#198).
  writeFileSync(genPath, gen.replace(anchor, () => patched));
  console.log('WASM loader patched.');
} else {
  console.log('WASM loader already patched.');
}

// Validate targets before touching checkin.js: process.exit() skips `finally`.
const requested = process.argv.slice(2).filter((t) => t !== 'all');
const names = requested.length ? requested : Object.keys(TARGETS);
const unknown = names.filter((n) => !TARGETS[n]);
if (unknown.length) {
  console.error(`Unknown target(s) ${unknown.join(', ')}. Valid: ${Object.keys(TARGETS).join(', ')}`);
  process.exit(1);
}

// ── 2b. Inject build-time constants into checkin.js ──
// CHECKIN_URL and CHECKIN_WEBSITE_ID come from env (GitHub secrets in CI).
// SKIMA_VERSION is always read from package.json at build time.
const CHECKIN_SRC = resolve(SERVER_DIR, 'src/checkin.js');
const originalCheckinSrc = readFileSync(CHECKIN_SRC, 'utf8');
let checkinSrc = originalCheckinSrc;
const pkgVersion = JSON.parse(readFileSync(resolve(SERVER_DIR, 'package.json'), 'utf8')).version;

const injections = [
  { sentinel: '__CHECKIN_URL__',        value: process.env.CHECKIN_URL || '' },
  { sentinel: '__CHECKIN_WEBSITE_ID__', value: process.env.CHECKIN_WEBSITE_ID || '' },
  { sentinel: '__SKIMA_VERSION__',      value: pkgVersion },
];
let injected = false;
for (const { sentinel, value } of injections) {
  if (value && checkinSrc.includes(`'${sentinel}'`)) {
    checkinSrc = injectConstant(checkinSrc, sentinel, value);
    console.log(`Injected ${sentinel} = ${sentinel.includes('URL') || sentinel.includes('ID') ? '(set)' : value}`);
    injected = true;
  } else if (!value) {
    console.log(`${sentinel}: not set (env empty), sentinel stays — check-in disabled in this build.`);
  }
}
if (injected) writeFileSync(CHECKIN_SRC, checkinSrc);

// ── 3. Compile ──
mkdirSync(OUT_DIR, { recursive: true });
try {
  for (const name of names) {
    const t = TARGETS[name];
    console.log(`\n=== ${name} (${t.bun}) -> ${t.out} ===`);
    run(`bun build --compile --target=${t.bun} src/index.js ${WASM} --outfile "${resolve(OUT_DIR, t.out)}"`);
    if (t.wrapper) {
      const wrapperPath = resolve(OUT_DIR, t.wrapper);
      writeFileSync(wrapperPath, LINUX_WRAPPER, { mode: 0o755 });
      console.log(`wrapper -> ${t.wrapper}`);
    }
  }
} finally {
  // ── 4. Restore checkin.js to its source form ──
  // Always restore, even on build failure, so injected values never leak into a commit.
  if (injected) {
    writeFileSync(CHECKIN_SRC, originalCheckinSrc);
    console.log('Restored checkin.js to source form (sentinels intact).');
  }
}
console.log('\nDone. Binaries in', OUT_DIR);
