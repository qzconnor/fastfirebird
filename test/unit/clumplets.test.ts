import { describe, expect, it } from 'vitest';
import { ConnectUserId, Dpb } from '../../src/wire/clumplets.ts';
import { CNCT_client_crypt, CNCT_login, isc_dpb_lc_ctype, isc_dpb_sql_dialect, isc_dpb_utf8_filename } from '../../src/wire/protocol.ts';

describe('Dpb', () => {
  it('kodiert Version 1 mit 1-Byte-Längen und little-endian Ganzzahlen', () => {
    const dpb = new Dpb().string(isc_dpb_lc_ctype, 'UTF8').int(isc_dpb_sql_dialect, 3).flag(isc_dpb_utf8_filename);
    expect(dpb.toBuffer().toString('hex')).toBe('01' + '3004' + Buffer.from('UTF8').toString('hex') + '3f0403000000' + '4d00');
  });

  it('wechselt auf Version 2 mit 4-Byte-Längen, wenn ein Eintrag länger als 255 Bytes ist', () => {
    const long = Buffer.alloc(256, 0x41);
    const out = new Dpb().int(isc_dpb_sql_dialect, 3).bytes(84, long).toBuffer();
    expect(out[0]).toBe(2);
    expect(out.subarray(1, 10).toString('hex')).toBe('3f' + '04000000' + '03000000');
    expect(out[10]).toBe(84);
    expect(out.readUInt32LE(11)).toBe(256);
    expect(out.subarray(15).equals(long)).toBe(true);
  });

  it('entfernt Einträge', () => {
    const dpb = new Dpb().string(29, 'geheim').string(isc_dpb_lc_ctype, 'UTF8').remove(29);
    expect(dpb.has(29)).toBe(false);
    expect(dpb.toBuffer().toString('hex')).toBe('01' + '3004' + Buffer.from('UTF8').toString('hex'));
  });
});

describe('ConnectUserId', () => {
  it('kodiert ohne Versionsbyte', () => {
    const out = new ConnectUserId().string(CNCT_login, 'sysdba').int(CNCT_client_crypt, 0).toBuffer();
    expect(out.toString('hex')).toBe('0906' + Buffer.from('sysdba').toString('hex') + '0b0400000000');
  });

  it('teilt Plugin-Daten in nummerierte Stücke zu höchstens 254 Byte', () => {
    const data = Buffer.alloc(300);
    for (let i = 0; i < data.length; i++) data[i] = i & 0xff;
    const out = new ConnectUserId().specificData(data).toBuffer();
    // Stück 0: Kennung 7, Länge 255, Nummer 0, 254 Bytes Daten
    expect(out[0]).toBe(7);
    expect(out[1]).toBe(255);
    expect(out[2]).toBe(0);
    expect(out.subarray(3, 257).equals(data.subarray(0, 254))).toBe(true);
    // Stück 1: Kennung 7, Länge 47, Nummer 1, 46 Bytes Daten
    expect(out[257]).toBe(7);
    expect(out[258]).toBe(47);
    expect(out[259]).toBe(1);
    expect(out.subarray(260).equals(data.subarray(254))).toBe(true);
  });

  it('lehnt zu lange Einzeleinträge ab', () => {
    expect(() => new ConnectUserId().bytes(1, Buffer.alloc(256))).toThrow(RangeError);
  });
});
