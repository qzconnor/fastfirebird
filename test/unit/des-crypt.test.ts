import { describe, expect, it } from 'vitest';
import { desCrypt, legacyAuthData } from '../../src/auth/des-crypt.ts';

// Referenzwerte: perl crypt() unter Ubuntu (libxcrypt, klassisches DES), Passwort als Hex-Bytes.
const VECTORS: [string, string, string][] = [
  ['6d61737465726b6579', '9z', '9zQP3LMZ/MJh.'], // masterkey
  ['61', '9z', '9zsMhH1U05.Ck'],
  ['', '9z', '9zretK2Kk/GLk'],
  ['3132333435363738', '9z', '9zkR2aQutwZAE'],
  ['31323334353637383978797a', '9z', '9zkR2aQutwZAE'], // nur die ersten 8 Zeichen zählen
  ['50e47373776f7274', '9z', '9zSFlEx0tSpvI'], // Byte mit gesetztem Höchstbit
  ['7f01', '9z', '9z./ONbxT3tTc'],
  ['535953444241', '9z', '9z1S6DteszQU.'],
  ['74657374', 'ab', 'abgOeLfPimXQo'],
  ['74657374', './', './H7.I.sVn7zo'],
];

describe('desCrypt', () => {
  for (const [pw, salt, expected] of VECTORS) {
    it(`crypt(${pw || '""'}, ${salt}) = ${expected}`, () => {
      expect(desCrypt(Buffer.from(pw, 'hex'), salt)).toBe(expected);
    });
  }

  it('endet wie in C am ersten Nullbyte', () => {
    expect(desCrypt(Buffer.from('610062', 'hex'), '9z')).toBe('9zsMhH1U05.Ck');
  });

  it('Legacy_Auth sendet den Hash ohne Salz', () => {
    expect(legacyAuthData('masterkey').toString('latin1')).toBe('QP3LMZ/MJh.');
  });
});
