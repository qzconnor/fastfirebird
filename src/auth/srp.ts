// Client-Seite von Secure Remote Password, wie Firebird es umsetzt.
// Quelle: src/auth/SecureRemotePassword/srp.h, srp.cpp, client/SrpClient.cpp (Firebird v5.0.4).
//
// Abweichungen vom Lehrbuch-SRP-6a, die Firebird so festlegt:
// - Alle Hashes außer dem Beweis M sind SHA-1; nur M nutzt den Hash des Plugins (Srp = SHA-1, Srp256 = SHA-256 ...).
// - Im Beweis steht H(N) "xor" H(g) als modPow(H(N), H(g), N).
// - A, B und M werden als Hexadezimaltext übertragen, das Salz als Text gehasht.

import { createHash, randomBytes } from 'node:crypto';
import { bigFromBytes, bigFromHex, bigToBytes, bigToHex, mod, modPow, modPowFast } from './bigint.ts';

/** Primzahl N der Gruppe (srp.cpp: primeStr), 1024 Bit. */
export const SRP_PRIME = BigInt(
  '0xE67D2E994B2F900C3F41F08F5BB2627ED0D49EE1FE767A52EFCD565CD6E768812C3E1E9CE8F0A8BEA6CB13CD29DDEBF7A96D4A93B55D488DF099A15C89DCB0640738EB2CBDD9A8F7BAB561AB1B0DC1C6CDABF303264A08D1BCA932D1F1EE428B619D970F342ABA9A65793B8B2F041AE5364350C16F735F56ECBCA87BD57B29E7',
);
/** Generator g (srp.cpp: genStr). */
export const SRP_GENERATOR = 2n;

/** Größen in Bytes (srp.h: SRP_KEY_SIZE, SRP_SALT_SIZE). */
export const SRP_KEY_SIZE = 128;
export const SRP_SALT_SIZE = 32;

export type SrpHash = 'sha1' | 'sha224' | 'sha256' | 'sha384' | 'sha512';

/** Plugin-Namen und Hash des Beweises (SrpClient.cpp: factory_sha1 ... factory_sha512). */
export const SRP_PLUGINS: Readonly<Record<string, SrpHash>> = {
  Srp: 'sha1',
  Srp224: 'sha224',
  Srp256: 'sha256',
  Srp384: 'sha384',
  Srp512: 'sha512',
};

function sha1(...parts: (Uint8Array | string)[]): Buffer {
  const h = createHash('sha1');
  for (const p of parts) h.update(p);
  return h.digest();
}

/** k = H(N, PAD(g)): g wird mit Nullbytes auf die Länge von N aufgefüllt (srp.cpp: RemoteGroup). */
const nBytes = bigToBytes(SRP_PRIME);
const gBytes = bigToBytes(SRP_GENERATOR);
const SRP_K = bigFromBytes(sha1(nBytes, Buffer.alloc(nBytes.length - gBytes.length), gBytes));

/** H(N) "xor" H(g), in Firebird als modPow (srp.cpp: clientProof). Hängt nur von der Gruppe ab. */
const SRP_NG = modPow(bigFromBytes(sha1(nBytes)), bigFromBytes(sha1(gBytes)), SRP_PRIME);

/** Führendes Nullbyte entfernen (srp.h: processStrippedInt). */
function stripped(value: bigint): Buffer {
  const b = bigToBytes(value);
  return b.length && b[0] === 0 ? b.subarray(1) : b;
}

export interface SrpServerData {
  /** Salz als Text, so wie der Server es schickt (Hexadezimal). */
  salt: string;
  /** Öffentlicher Schlüssel B des Servers. */
  serverPublicKey: bigint;
}

/**
 * Antwort des Servers zerlegen: [Länge u16 LE][Salz][Länge u16 LE][B als Hexadezimaltext]
 * (SrpClient.cpp: authenticate, Phase 2, mit denselben Längenprüfungen).
 */
export function parseSrpServerData(data: Uint8Array): SrpServerData {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.length);
  const expected = (SRP_SALT_SIZE + SRP_KEY_SIZE + 2) * 2;
  if (buf.length === 0) throw new SrpError('SRP: keine Daten vom Server');
  if (buf.length > expected) throw new SrpError(`SRP: Serverdaten zu lang (${buf.length}, höchstens ${expected})`);
  if (buf.length < 4) throw new SrpError('SRP: Serverdaten zu kurz');
  const saltLength = buf.readUInt16LE(0);
  if (saltLength > SRP_SALT_SIZE * 2) throw new SrpError(`SRP: Salz zu lang (${saltLength}, höchstens ${SRP_SALT_SIZE * 2})`);
  if (2 + saltLength + 2 > buf.length) throw new SrpError('SRP: Serverdaten zu kurz');
  const salt = buf.toString('latin1', 2, 2 + saltLength);
  const keyLength = buf.readUInt16LE(2 + saltLength);
  const keyStart = 2 + saltLength + 2;
  if (keyLength !== buf.length - keyStart) {
    throw new SrpError(`SRP: Länge des Serverschlüssels ${keyLength} passt nicht zu ${buf.length - keyStart}`);
  }
  const serverPublicKey = bigFromHex(buf.toString('latin1', keyStart));
  return { salt, serverPublicKey };
}

export class SrpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SrpError';
  }
}

export interface SrpProof {
  /** Beweis M als Hexadezimaltext. */
  proof: string;
  /** Sitzungsschlüssel K = SHA-1(S); später Schlüssel der Leitungsverschlüsselung ("Symmetric"). */
  sessionKey: Buffer;
}

/** x = H(salt, H(login ":" password)) (srp.cpp: getUserHash). */
export function srpUserHash(login: string, salt: string, password: string): bigint {
  const inner = sha1(Buffer.from(login, 'utf8'), ':', Buffer.from(password, 'utf8'));
  return bigFromBytes(sha1(Buffer.from(salt, 'latin1'), inner));
}

/** u = H(A, B) über die Bytes ohne führendes Nullbyte (srp.cpp: computeScramble). */
export function srpScramble(clientPublicKey: bigint, serverPublicKey: bigint): bigint {
  return bigFromBytes(sha1(stripped(clientPublicKey), stripped(serverPublicKey)));
}

export class SrpClient {
  readonly privateKey: bigint;
  readonly publicKey: bigint;

  /** @param privateKey nur für Tests; sonst 128 Zufallsbytes mod N (srp.cpp: RemotePassword()). */
  constructor(privateKey?: bigint) {
    this.privateKey = privateKey ?? bigFromBytes(randomBytes(SRP_KEY_SIZE)) % SRP_PRIME;
    this.publicKey = modPowFast(SRP_GENERATOR, this.privateKey, SRP_PRIME);
  }

  /** Daten der ersten Nachricht: A als Hexadezimaltext (srp.cpp: genClientKey). */
  get publicKeyHex(): string {
    return bigToHex(this.publicKey);
  }

  /**
   * Sitzungsschlüssel und Beweis aus der Serverantwort (srp.cpp: clientSessionKey, clientProof).
   * @param login Benutzername nach dpbItemUpper (siehe login.ts)
   */
  proof(hash: SrpHash, login: string, password: string, server: SrpServerData): SrpProof {
    const N = SRP_PRIME;
    const B = server.serverPublicKey;
    if (mod(B, N) === 0n) throw new SrpError('SRP: ungültiger Serverschlüssel');
    const u = srpScramble(this.publicKey, B);
    const x = srpUserHash(login, server.salt, password);
    const kgx = (SRP_K * modPowFast(SRP_GENERATOR, x, N)) % N;
    const diff = mod(B - kgx, N);
    const aux = (this.privateKey + ((u * x) % N)) % N;
    const secret = modPowFast(diff, aux, N);
    const sessionKey = sha1(stripped(secret));

    const n2 = bigFromBytes(sha1(Buffer.from(login, 'utf8')));
    const m = createHash(hash)
      .update(bigToBytes(SRP_NG))
      .update(bigToBytes(n2))
      .update(Buffer.from(server.salt, 'latin1'))
      .update(bigToBytes(this.publicKey))
      .update(bigToBytes(B))
      .update(sessionKey)
      .digest();
    return { proof: bigToHex(bigFromBytes(m)), sessionKey };
  }
}

/** Konstanten der Gruppe, für Tests der Gegenrechnung. */
export const SRP_INTERNALS = { k: SRP_K, ng: SRP_NG };
