// Plugins der Leitungsverschlüsselung und ihre Auswahl
// (Firebird: src/remote/remote.cpp, rem_port::tryNewKey / tryKeyType; src/remote/client/interface.cpp, tryNewKeys).

import { Arc4 } from './arc4.ts';
import { ChaCha } from './chacha.ts';

/** Stromchiffre einer Richtung. `update` darf `data` an Ort und Stelle ändern und zurückgeben. */
export interface WireCipher {
  update(data: Buffer): Buffer;
}

/** Vom Server angebotener Schlüsseltyp mit seinen Plugins (remote.h: KnownServerKey). */
export interface ServerKey {
  /** Schlüsseltyp, z. B. "Symmetric". */
  type: string;
  /** Plugins des Servers für diesen Typ, in seiner Reihenfolge. */
  plugins: string[];
  /** Plugin-spezifische Daten (ChaCha: IV) je Plugin. */
  specific: Map<string, Buffer>;
}

interface PluginInfo {
  /** Plugin braucht Daten vom Server (ChaCha: IV); ohne sie ist es nicht nutzbar. */
  needsSpecific: boolean;
  create(sessionKey: Buffer, specific: Buffer | undefined): WireCipher;
}

const PLUGINS: Readonly<Record<string, PluginInfo>> = {
  ChaCha64: { needsSpecific: true, create: (k, iv) => new ChaCha(k, iv as Buffer) },
  ChaCha: { needsSpecific: true, create: (k, iv) => new ChaCha(k, iv as Buffer) },
  Arc4: { needsSpecific: false, create: (k) => new Arc4(k) },
};

/** Standardreihenfolge wie WireCryptPlugin in firebird.conf. */
export const DEFAULT_WIRE_CRYPT_PLUGINS: readonly string[] = ['ChaCha64', 'ChaCha', 'Arc4'];

/** Schlüsseltyp, den die SRP-Plugins erzeugen (SrpClient.cpp: setSymmetric). */
export const SYMMETRIC_KEY = 'Symmetric';

export function isSupportedCryptPlugin(name: string): boolean {
  return Object.hasOwn(PLUGINS, name);
}

export interface CryptChoice {
  plugin: string;
  keyType: string;
  encrypt: WireCipher;
  decrypt: WireCipher;
}

/**
 * Erstes Plugin der Client-Liste, das der Server für den Schlüsseltyp anbietet (remote.cpp: tryKeyType).
 * Liefert undefined, wenn es keine Übereinstimmung gibt.
 */
export function chooseCrypt(
  keys: readonly ServerKey[],
  keyType: string,
  sessionKey: Buffer,
  clientPlugins: readonly string[],
): CryptChoice | undefined {
  for (const key of keys) {
    if (key.type !== keyType) continue;
    for (const name of clientPlugins) {
      const info = PLUGINS[name];
      if (!info || !key.plugins.includes(name)) continue;
      const specific = key.specific.get(name);
      if (info.needsSpecific && !specific) continue;
      return { plugin: name, keyType, encrypt: info.create(sessionKey, specific), decrypt: info.create(sessionKey, specific) };
    }
  }
  return undefined;
}
