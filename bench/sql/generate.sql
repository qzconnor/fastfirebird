-- Erzeugt die Benchmark-Datenbank vollständig auf dem Server (HANDOVER.md, Abschnitt "Testdaten").
-- Wird von bench/setup/data.ts mit isql ausgeführt; {{...}} sind Platzhalter, die data.ts ersetzt.
-- Zufallszahlen: MINSTD, x = mod(x * 48271, 2147483647).

SET NAMES UTF8;
SET SQL DIALECT 3;
CREATE DATABASE 'localhost:{{DATABASE}}' USER 'SYSDBA' PASSWORD 'masterkey' PAGE_SIZE 8192 DEFAULT CHARACTER SET UTF8;

SET AUTODDL ON;

CREATE TABLE bench_meta (
  k VARCHAR(30) NOT NULL PRIMARY KEY,
  v VARCHAR(200) NOT NULL
);

-- Vorgefertigte Strings; die Tabellen wählen per Zufallszahl daraus aus.
CREATE TABLE str_pool (id INTEGER NOT NULL PRIMARY KEY, s VARCHAR(50) CHARACTER SET UTF8 NOT NULL);
CREATE TABLE chr_pool (id INTEGER NOT NULL PRIMARY KEY, s VARCHAR(10) CHARACTER SET UTF8 NOT NULL);

-- B3: 10 gemischte Spalten. id ist die INT-Spalte.
CREATE TABLE b3 (
  id          INTEGER NOT NULL PRIMARY KEY,
  c_bigint    BIGINT NOT NULL,
  c_double    DOUBLE PRECISION NOT NULL,
  c_varchar   VARCHAR(50) CHARACTER SET UTF8 NOT NULL,
  c_timestamp TIMESTAMP NOT NULL,
  c_numeric   NUMERIC(18,4) NOT NULL,
  c_boolean   BOOLEAN NOT NULL,
  c_date      DATE NOT NULL,
  c_char      CHAR(10) CHARACTER SET UTF8 NOT NULL,
  c_nint      INTEGER
);

-- B5: Ziel der Batch-Inserts, gleiche Struktur wie B3.
CREATE TABLE b5 (
  id          INTEGER NOT NULL PRIMARY KEY,
  c_bigint    BIGINT NOT NULL,
  c_double    DOUBLE PRECISION NOT NULL,
  c_varchar   VARCHAR(50) CHARACTER SET UTF8 NOT NULL,
  c_timestamp TIMESTAMP NOT NULL,
  c_numeric   NUMERIC(18,4) NOT NULL,
  c_boolean   BOOLEAN NOT NULL,
  c_date      DATE NOT NULL,
  c_char      CHAR(10) CHARACTER SET UTF8 NOT NULL,
  c_nint      INTEGER
);

-- B6: ein großer binärer BLOB.
CREATE TABLE b6 (
  id   INTEGER NOT NULL PRIMARY KEY,
  data BLOB SUB_TYPE BINARY
);

{{B4_DDL}}

COMMIT;

SET TERM ^ ;

-- String-Pools. Etwa 30 % der VARCHAR-Werte enthalten Mehrbyte-Zeichen (2, 3 und 4 Byte UTF-8).
EXECUTE BLOCK AS
  DECLARE x BIGINT = {{SEED}};
  DECLARE i INTEGER;
  DECLARE j INTEGER;
  DECLARE len INTEGER;
  DECLARE multi BOOLEAN;
  DECLARE s VARCHAR(50) CHARACTER SET UTF8;
  DECLARE ascii VARCHAR(62) CHARACTER SET UTF8 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  DECLARE mb VARCHAR(19) CHARACTER SET UTF8 = 'äöüÄÖÜßéèçñ€Ωж中文字😀🚀';
BEGIN
  i = 0;
  WHILE (i < 4093) DO
  BEGIN
    x = MOD(x * 48271, 2147483647); len = MOD(x, 51);
    x = MOD(x * 48271, 2147483647); multi = MOD(x, 10) < 3;
    s = '';
    j = 0;
    WHILE (j < len) DO
    BEGIN
      x = MOD(x * 48271, 2147483647);
      IF (multi AND MOD(x, 4) = 0) THEN
        s = s || SUBSTRING(mb FROM MOD(x / 4, 19) + 1 FOR 1);
      ELSE
        s = s || SUBSTRING(ascii FROM MOD(x, 62) + 1 FOR 1);
      j = j + 1;
    END
    INSERT INTO str_pool (id, s) VALUES (:i, :s);
    i = i + 1;
  END

  i = 0;
  WHILE (i < 1009) DO
  BEGIN
    x = MOD(x * 48271, 2147483647); len = MOD(x, 11);
    s = '';
    j = 0;
    WHILE (j < len) DO
    BEGIN
      x = MOD(x * 48271, 2147483647);
      s = s || SUBSTRING(ascii FROM MOD(x, 62) + 1 FOR 1);
      j = j + 1;
    END
    INSERT INTO chr_pool (id, s) VALUES (:i, :s);
    i = i + 1;
  END
END^

-- B3-Zeilen. Wertebereiche: siehe HANDOVER.md (alle Werte in der Node-Standarddarstellung exakt).
EXECUTE BLOCK AS
  DECLARE x BIGINT = {{SEED_B3}};
  DECLARE i INTEGER = 1;
  DECLARE r1 BIGINT; DECLARE r2 BIGINT; DECLARE r3 BIGINT; DECLARE r4 BIGINT;
  DECLARE r5 BIGINT; DECLARE r6 BIGINT; DECLARE r7 BIGINT; DECLARE r8 BIGINT;
  DECLARE r9 BIGINT; DECLARE r10 BIGINT; DECLARE r11 BIGINT; DECLARE r12 BIGINT;
BEGIN
  WHILE (i <= {{B3_ROWS}}) DO
  BEGIN
    x = MOD(x * 48271, 2147483647); r1 = x;
    x = MOD(x * 48271, 2147483647); r2 = x;
    x = MOD(x * 48271, 2147483647); r3 = x;
    x = MOD(x * 48271, 2147483647); r4 = x;
    x = MOD(x * 48271, 2147483647); r5 = x;
    x = MOD(x * 48271, 2147483647); r6 = x;
    x = MOD(x * 48271, 2147483647); r7 = x;
    x = MOD(x * 48271, 2147483647); r8 = x;
    x = MOD(x * 48271, 2147483647); r9 = x;
    x = MOD(x * 48271, 2147483647); r10 = x;
    x = MOD(x * 48271, 2147483647); r11 = x;
    x = MOD(x * 48271, 2147483647); r12 = x;
    INSERT INTO b3 (id, c_bigint, c_double, c_varchar, c_timestamp, c_numeric, c_boolean, c_date, c_char, c_nint)
    VALUES (
      :i,
      (:r1 - 1073741824) * 4194304 + MOD(:r2, 4194304),
      CAST(:r3 - 1073741824 AS DOUBLE PRECISION) / 7919,
      (SELECT s FROM str_pool WHERE id = MOD(:r4, 4093)),
      DATEADD(MOD(:r5, 86400000) MILLISECOND TO DATEADD(MOD(:r6, 10957) DAY TO TIMESTAMP '2000-01-01 00:00:00')),
      CAST((MOD(:r7, 1000000000) - 500000000) * 10000 + MOD(:r8, 10000) AS NUMERIC(18,4)) / 10000,
      MOD(:r9, 2) = 1,
      DATEADD(MOD(:r10, 10957) DAY TO DATE '2000-01-01'),
      (SELECT s FROM chr_pool WHERE id = MOD(:r11, 1009)),
      IIF(MOD(:r12, 10) = 0, NULL, :r12 - 1073741824)
    );
    i = i + 1;
  END
END^

{{B4_FILL}}

SET TERM ; ^

INSERT INTO bench_meta (k, v) VALUES ('fingerprint', '{{FINGERPRINT}}');
COMMIT;
