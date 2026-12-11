// SRP-Client gegen eine unabhängige Gegenrechnung der Serverseite
// (src/auth/SecureRemotePassword/srp.cpp: computeVerifier, genServerKey, serverSessionKey, clientProof).

import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { bigFromBytes, bigToBytes, mod, modPow, modPowFast } from '../../src/auth/bigint.ts';
import { normalizeLogin } from '../../src/auth/login.ts';
import { parseSrpServerData, SRP_GENERATOR, SRP_INTERNALS, SRP_PRIME, SrpClient, SrpError, type SrpHash } from '../../src/auth/srp.ts';

const N = SRP_PRIME;
const g = SRP_GENERATOR;
const H = (alg: string, ...parts: (Buffer | string)[]) => {
  const h = createHash(alg);
  for (const p of parts) h.update(p);
  return h.digest();
};
const big = (b: Buffer) => bigFromBytes(b);

/** Server nach srp.cpp, so direkt wie möglich ausgeschrieben. */
function server(login: string, password: string, A: bigint, b: bigint, salt: string) {
  const x = big(H('sha1', salt, H('sha1', login, ':', password)));
  const v = modPow(g, x, N);
  const nb = bigToBytes(N);
  const k = big(H('sha1', nb, Buffer.alloc(nb.length - 1), Buffer.from([2])));
  const B = (((k * v) % N) + modPow(g, b, N)) % N;
  const u = big(H('sha1', bigToBytes(A), bigToBytes(B)));
  const S = modPow((A * modPow(v, u, N)) % N, b, N);
  const K = H('sha1', bigToBytes(S));
  return { B, K, k };
}

function expectedProof(alg: string, login: string, salt: string, A: bigint, B: bigint, K: Buffer) {
  const n1 = modPow(big(H('sha1', bigToBytes(N))), big(H('sha1', bigToBytes(g))), N);
  const n2 = big(H('sha1', login));
  return big(H(alg, bigToBytes(n1), bigToBytes(n2), salt, bigToBytes(A), bigToBytes(B), K))
    .toString(16)
    .toUpperCase();
}

function serverData(salt: string, B: bigint): Buffer {
  const key = Buffer.from(B.toString(16).toUpperCase(), 'latin1');
  const out = Buffer.alloc(2 + salt.length + 2 + key.length);
  out.writeUInt16LE(salt.length, 0);
  out.write(salt, 2, 'latin1');
  out.writeUInt16LE(key.length, 2 + salt.length);
  key.copy(out, 4 + salt.length);
  return out;
}

describe('modPow', () => {
  it('stimmt mit der einfachen Quadrieren-und-Multiplizieren-Rechnung überein', () => {
    const naive = (b: bigint, e: bigint, m: bigint) => {
      let r = 1n;
      b %= m;
      while (e > 0n) {
        if (e & 1n) r = (r * b) % m;
        b = (b * b) % m;
        e >>= 1n;
      }
      return r;
    };
    for (let i = 0; i < 20; i++) {
      const b = big(randomBytes(128));
      const e = big(randomBytes(1 + i * 6));
      expect(modPow(b, e, N)).toBe(naive(b, e, N));
    }
    expect(modPow(5n, 0n, N)).toBe(1n);
  });

  it('modPowFast (OpenSSL) stimmt mit BigInt überein, auch an den Rändern', () => {
    for (let i = 0; i < 20; i++) {
      const b = big(randomBytes(128));
      const e = big(randomBytes(1 + i * 6)) % N;
      expect(modPowFast(b, e, N)).toBe(modPow(b, e, N));
    }
    // Ränder, die OpenSSL ablehnt: Basis 0, 1, N-1, Exponent 0; Basis größer als N
    for (const [b, e] of [
      [0n, 5n],
      [1n, 5n],
      [N - 1n, 3n],
      [N + 5n, 7n],
      [2n, 0n],
      [-3n, 3n],
    ]) {
      expect(modPowFast(b, e, N)).toBe(modPow(b, e, N));
    }
    expect(modPow(-3n, 3n, 7n)).toBe(mod(-27n, 7n));
  });
});

describe('SRP', () => {
  it('k ist H(N, PAD(g))', () => {
    expect(SRP_INTERNALS.k).toBe(server('X', 'y', 2n, 3n, 'aa').k);
  });

  for (const [plugin, alg] of [
    ['Srp', 'sha1'],
    ['Srp256', 'sha256'],
    ['Srp512', 'sha512'],
  ] as [string, SrpHash][]) {
    it(`${plugin}: Sitzungsschlüssel stimmt mit dem Server überein, Beweis wie vom Server erwartet`, () => {
      for (let round = 0; round < 5; round++) {
        const login = normalizeLogin('sysdba');
        const password = `masterkey${round}`;
        const salt = randomBytes(32).toString('hex').toUpperCase();
        const client = new SrpClient();
        expect(client.publicKeyHex).toBe(client.publicKey.toString(16).toUpperCase());
        const A = BigInt(`0x${client.publicKeyHex}`);
        const b = big(randomBytes(128)) % N;
        const srv = server(login, password, A, b, salt);

        const parsed = parseSrpServerData(serverData(salt, srv.B));
        expect(parsed.salt).toBe(salt);
        expect(parsed.serverPublicKey).toBe(srv.B);

        const { proof, sessionKey } = client.proof(alg, login, password, parsed);
        expect(sessionKey.equals(srv.K)).toBe(true);
        expect(proof).toBe(expectedProof(alg, login, salt, A, srv.B, srv.K));
      }
    });
  }

  it('falsches Passwort ergibt einen anderen Sitzungsschlüssel', () => {
    const salt = 'ABCDEF';
    const client = new SrpClient();
    const srv = server('SYSDBA', 'masterkey', client.publicKey, 12345678901234567890n, salt);
    const { sessionKey } = client.proof('sha256', 'SYSDBA', 'falsch', parseSrpServerData(serverData(salt, srv.B)));
    expect(sessionKey.equals(srv.K)).toBe(false);
  });

  it('prüft die Längen der Serverdaten wie SrpClient.cpp', () => {
    expect(() => parseSrpServerData(Buffer.alloc(0))).toThrow(SrpError);
    expect(() => parseSrpServerData(Buffer.alloc(325))).toThrow(/zu lang/);
    const tooLongSalt = Buffer.alloc(80);
    tooLongSalt.writeUInt16LE(65, 0);
    expect(() => parseSrpServerData(tooLongSalt)).toThrow(/Salz zu lang/);
    const badKeyLength = serverData('AB', 0x1234n);
    badKeyLength.writeUInt16LE(9, 4);
    expect(() => parseSrpServerData(badKeyLength)).toThrow(/passt nicht/);
  });
});

describe('normalizeLogin (dpbItemUpper)', () => {
  it('schreibt einfache Namen groß', () => {
    expect(normalizeLogin('sysdba')).toBe('SYSDBA');
    expect(normalizeLogin('user_1$')).toBe('USER_1$');
  });
  it('lässt Namen mit anderen Zeichen unverändert', () => {
    expect(normalizeLogin('1abc')).toBe('1abc');
    expect(normalizeLogin('max.mustermann')).toBe('max.mustermann');
    expect(normalizeLogin('jürgen')).toBe('jürgen');
  });
  it('behandelt Anführungszeichen wie der Server', () => {
    expect(normalizeLogin('"MixedCase"')).toBe('MixedCase');
    expect(normalizeLogin('"a""b"')).toBe('a"b');
    expect(normalizeLogin("'lower'")).toBe('LOWER');
    expect(normalizeLogin("'with space'")).toBe('with space');
    expect(() => normalizeLogin('"offen')).toThrow(/fehlt/);
    expect(() => normalizeLogin('"a"b')).toThrow(/unerwartet/);
  });
});
