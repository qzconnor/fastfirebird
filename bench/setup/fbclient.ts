// Lädt die Firebird-5-Clientbibliothek für node-firebird-driver-native nach .tools/ (nicht ins System).
// Legt zwei Varianten mit eigener firebird.conf an:
//   .tools/fbclient-<plattform>/plain  WireCrypt = Disabled        (B1–B7)
//   .tools/fbclient-<plattform>/crypt  WireCrypt = Required, Arc4  (B8)
//
// Aufruf: node bench/setup/fbclient.ts

import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const VERSION = '5.0.4';
const BUILD = '5.0.4.1812-0';
const BASE_URL = `https://github.com/FirebirdSQL/firebird/releases/download/v${VERSION}`;

export const platformTag = process.platform === 'win32' ? 'win-x64' : 'linux-x64';
export const clientRoot = join(root, '.tools', `fbclient-${platformTag}`);

export function clientDir(variant: 'plain' | 'crypt'): string {
  return join(clientRoot, variant);
}

export function clientLibrary(variant: 'plain' | 'crypt'): string {
  return join(clientDir(variant), process.platform === 'win32' ? 'fbclient.dll' : 'lib/libfbclient.so');
}

const CONF = {
  plain: 'WireCrypt = Disabled\nWireCompression = false\n',
  crypt: 'WireCrypt = Required\nWireCryptPlugin = Arc4\nWireCompression = false\n',
};

async function download(url: string, target: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download fehlgeschlagen (${res.status}): ${url}`);
  writeFileSync(target, Buffer.from(await res.arrayBuffer()));
}

async function setupWindows(work: string): Promise<string> {
  const zip = join(work, `Firebird-${BUILD}-windows-x64.zip`);
  if (!existsSync(zip)) await download(`${BASE_URL}/Firebird-${BUILD}-windows-x64.zip`, zip);
  const kit = join(work, 'kit');
  rmSync(kit, { recursive: true, force: true });
  mkdirSync(kit, { recursive: true });
  // Windows-eigenes bsdtar kann ZIP entpacken.
  execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', kit]);
  return kit;
}

async function setupLinux(work: string): Promise<string> {
  const tgz = join(work, `Firebird-${BUILD}-linux-x64.tar.gz`);
  if (!existsSync(tgz)) await download(`${BASE_URL}/Firebird-${BUILD}-linux-x64.tar.gz`, tgz);
  const outer = join(work, 'outer');
  rmSync(outer, { recursive: true, force: true });
  mkdirSync(outer, { recursive: true });
  execFileSync('tar', ['-xzf', tgz, '-C', outer]);
  const inner = readdirSync(outer)[0];
  const kit = join(work, 'kit');
  rmSync(kit, { recursive: true, force: true });
  mkdirSync(kit, { recursive: true });
  execFileSync('tar', ['-xzf', join(outer, inner, 'buildroot.tar.gz'), '-C', kit]);
  return join(kit, 'opt', 'firebird');
}

/** Kopiert nur, was der Client braucht. */
function copyClientFiles(kit: string, target: string): void {
  rmSync(target, { recursive: true, force: true });
  mkdirSync(join(target, 'plugins'), { recursive: true });
  if (process.platform === 'win32') {
    for (const f of readdirSync(kit)) {
      if (/^(fbclient\.dll|firebird\.msg|zlib1\.dll|icu.*\.(dll|dat)|msvcp140.*\.dll|vcruntime140.*\.dll)$/i.test(f)) {
        cpSync(join(kit, f), join(target, f));
      }
    }
    if (existsSync(join(kit, 'plugins', 'chacha.dll'))) cpSync(join(kit, 'plugins', 'chacha.dll'), join(target, 'plugins', 'chacha.dll'));
  } else {
    cpSync(join(kit, 'lib'), join(target, 'lib'), { recursive: true, verbatimSymlinks: true });
    cpSync(join(kit, 'firebird.msg'), join(target, 'firebird.msg'));
    if (existsSync(join(kit, 'plugins', 'libChaCha.so')))
      cpSync(join(kit, 'plugins', 'libChaCha.so'), join(target, 'plugins', 'libChaCha.so'));
  }
}

export async function ensureFbClient(): Promise<void> {
  if (existsSync(clientLibrary('plain')) && existsSync(clientLibrary('crypt'))) return;
  const work = join(clientRoot, 'download');
  mkdirSync(work, { recursive: true });
  const kit = process.platform === 'win32' ? await setupWindows(work) : await setupLinux(work);
  for (const variant of ['plain', 'crypt'] as const) {
    copyClientFiles(kit, clientDir(variant));
    writeFileSync(join(clientDir(variant), 'firebird.conf'), CONF[variant]);
  }
  rmSync(join(work, 'kit'), { recursive: true, force: true });
  rmSync(join(work, 'outer'), { recursive: true, force: true });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await ensureFbClient();
  console.log(`fbclient ${VERSION} bereit: ${clientRoot}`);
  for (const v of ['plain', 'crypt'] as const) console.log(`  ${v}: ${readdirSync(clientDir(v)).join(', ')}`);
}
