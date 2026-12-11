using System.Diagnostics;
using System.IO.Hashing;
using System.Text.Json;
using BenchmarkDotNet.Attributes;
using FirebirdSql.Data.FirebirdClient;

namespace FastFirebird.Bench;

/// <summary>
/// Gemeinsame Basis: hält die Prüfsumme der Iterationen fest und schreibt sie im GlobalCleanup
/// nach FFB_OUT/&lt;Szenario&gt;.json (Prüfsumme, Konsistenz über alle Iterationen, Wire-Status, Spitzen-RSS).
/// </summary>
public abstract class BenchBase
{
    protected abstract string Id { get; }

    Checksum? _first;
    bool _consistent = true;
    int _iterations;
    Dictionary<string, string?> _wire = new();
    string? _note;

    protected void Record(Checksum c)
    {
        _iterations++;
        if (_first is null) _first = c;
        else if (!_first.SameAs(c)) _consistent = false;
    }

    protected void Note(string note) => _note = note;

    protected static FbConnection Open(string cs)
    {
        var c = new FbConnection(cs);
        c.Open();
        return c;
    }

    /// <summary>Fragt beim Server ab, ob die Verbindung verschlüsselt/komprimiert ist (FB 4+ Kontextvariablen).</summary>
    protected void RecordWire(FbConnection conn)
    {
        using var tx = conn.BeginTransaction(Config.Tx("read"));
        using var cmd = new FbCommand(
            "SELECT RDB$GET_CONTEXT('SYSTEM','WIRE_ENCRYPTED'), RDB$GET_CONTEXT('SYSTEM','WIRE_CRYPT_PLUGIN'), RDB$GET_CONTEXT('SYSTEM','WIRE_COMPRESSED'), RDB$GET_CONTEXT('SYSTEM','ENGINE_VERSION') FROM RDB$DATABASE",
            conn, tx);
        using var r = cmd.ExecuteReader();
        r.Read();
        _wire = new Dictionary<string, string?>
        {
            ["encrypted"] = r.IsDBNull(0) ? null : r.GetString(0),
            ["plugin"] = r.IsDBNull(1) ? null : r.GetString(1),
            ["compressed"] = r.IsDBNull(2) ? null : r.GetString(2),
            ["engine"] = r.IsDBNull(3) ? null : r.GetString(3),
        };
        r.Close();
        tx.Commit();
    }

    protected void Save()
    {
        var result = new
        {
            scenario = Id,
            client = "dotnet",
            driver = $"FirebirdSql.Data.FirebirdClient {typeof(FbConnection).Assembly.GetName().Version}",
            runtime = Environment.Version.ToString(),
            quick = Config.Quick,
            iterations = _iterations,
            checksum = _first is null ? null : new { rows = _first.Rows, cols = _first.Cols },
            checksumConsistent = _consistent,
            wire = _wire,
            peakRssBytes = Process.GetCurrentProcess().PeakWorkingSet64,
            note = _note,
        };
        File.WriteAllText(Path.Combine(Config.OutDir, $"{Id}.json"), JsonSerializer.Serialize(result, new JsonSerializerOptions { WriteIndented = true }));
    }

    protected static void Exec(FbConnection conn, string sql, string tx = "write")
    {
        using var t = conn.BeginTransaction(Config.Tx(tx));
        using var cmd = new FbCommand(sql, conn, t);
        cmd.ExecuteNonQuery();
        t.Commit();
    }

    /// <summary>B3/B4/B8: Ergebnis vollständig mit typisierten Gettern lesen.</summary>
    protected static Checksum ReadAll(FbConnection conn, string sql, ColumnDef[] cols)
    {
        using var tx = conn.BeginTransaction(Config.Tx("read"));
        using var cmd = new FbCommand(sql, conn, tx);
        using var r = cmd.ExecuteReader();
        var h = new ColumnHasher(cols.Length);
        while (r.Read()) h.Row(r, cols);
        r.Close();
        tx.Commit();
        return h.Result();
    }
}

// ---------------------------------------------------------------- B1
public class B1 : BenchBase
{
    protected override string Id => "B1";
    string _cs = "";
    int _n;

    [GlobalSetup]
    public void Setup()
    {
        _cs = Config.ConnectionString();
        _n = (int)Config.Param("B1", "connects");
        using var c = Open(_cs);
        RecordWire(c);
    }

    [Benchmark]
    public long Run()
    {
        long ok = 0;
        for (var i = 0; i < _n; i++)
        {
            using var c = new FbConnection(_cs);
            c.Open();
            c.Close();
            ok++;
        }
        Record(Checksum.Of(ok));
        return ok;
    }

    [GlobalCleanup]
    public void Cleanup() => Save();
}

// ---------------------------------------------------------------- B2
public class B2 : BenchBase
{
    protected override string Id => "B2";
    FbConnection _conn = null!;
    string _sql = "";
    int _n;

    [GlobalSetup]
    public void Setup()
    {
        _conn = Open(Config.ConnectionString());
        _sql = Config.Sql("B2");
        _n = (int)Config.Param("B2", "executions");
        RecordWire(_conn);
    }

    [Benchmark]
    public long Run()
    {
        using var tx = _conn.BeginTransaction(Config.Tx("read"));
        using var cmd = new FbCommand(_sql, _conn, tx);
        cmd.Prepare();
        long sum = 0;
        for (var i = 0; i < _n; i++) sum += Convert.ToInt64(cmd.ExecuteScalar());
        tx.Commit();
        Record(Checksum.Of(_n, (uint)sum));
        return sum;
    }

    [GlobalCleanup]
    public void Cleanup()
    {
        _conn.Dispose();
        Save();
    }
}

// ---------------------------------------------------------------- B3 / B8
public class B3 : BenchBase
{
    protected override string Id => "B3";
    protected virtual FbWireCrypt Crypt => FbWireCrypt.Disabled;
    FbConnection _conn = null!;
    string _sql = "";
    ColumnDef[] _cols = [];

    [GlobalSetup]
    public void Setup()
    {
        _conn = Open(Config.ConnectionString(crypt: Crypt));
        _sql = Config.Sql("B3");
        _cols = Config.Columns("B3");
        RecordWire(_conn);
    }

    [Benchmark]
    public long Run()
    {
        var c = ReadAll(_conn, _sql, _cols);
        Record(c);
        return c.Rows;
    }

    [GlobalCleanup]
    public void Cleanup()
    {
        _conn.Dispose();
        Save();
    }
}

public class B8 : B3
{
    protected override string Id => "B8";
    protected override FbWireCrypt Crypt => FbWireCrypt.Required;
}

// ---------------------------------------------------------------- B4
public class B4 : BenchBase
{
    protected override string Id => "B4";
    FbConnection _conn = null!;
    string _sql = "";
    ColumnDef[] _cols = [];

    [GlobalSetup]
    public void Setup()
    {
        _conn = Open(Config.ConnectionString());
        _sql = Config.Sql("B4");
        _cols = Config.Columns("B4");
        RecordWire(_conn);
    }

    [Benchmark]
    public long Run()
    {
        var c = ReadAll(_conn, _sql, _cols);
        Record(c);
        return c.Rows;
    }

    [GlobalCleanup]
    public void Cleanup()
    {
        _conn.Dispose();
        Save();
    }
}

// ---------------------------------------------------------------- B5
public class B5 : BenchBase
{
    protected override string Id => "B5";
    FbConnection _conn = null!;
    object?[][] _rows = [];
    string _insert = "";
    int _batchRows;

    [GlobalSetup]
    public void Setup()
    {
        _conn = Open(Config.ConnectionString());
        RecordWire(_conn);
        _insert = Config.Sql("B5", "insertSql");
        _batchRows = (int)Config.Param("B5", "batchRows");
        // Eingabedaten vor der Messung laden (die ersten n Zeilen von B3).
        var rows = new List<object?[]>();
        using var tx = _conn.BeginTransaction(Config.Tx("read"));
        using var cmd = new FbCommand(Config.Sql("B5", "sourceSql"), _conn, tx);
        using var r = cmd.ExecuteReader();
        while (r.Read())
        {
            var values = new object?[r.FieldCount];
            r.GetValues(values!);
            rows.Add(values);
        }
        r.Close();
        tx.Commit();
        _rows = rows.ToArray();
    }

    [IterationSetup]
    public void Recreate() => Exec(_conn, Config.Text("B5", "recreateSql"));

    [Benchmark]
    public long Run()
    {
        using var tx = _conn.BeginTransaction(Config.Tx("write"));
        using var cmd = new FbBatchCommand(_insert, _conn, tx);
        cmd.Prepare();
        long count = 0;
        for (var start = 0; start < _rows.Length; start += _batchRows)
        {
            cmd.BatchParameters.Clear();
            var end = Math.Min(_rows.Length, start + _batchRows);
            for (var i = start; i < end; i++)
            {
                var p = cmd.AddBatchParameters();
                var row = _rows[i];
                for (var k = 0; k < row.Length; k++) p.Add($"@p{k}", row[k] ?? DBNull.Value);
            }
            var res = cmd.ExecuteNonQuery();
            res.EnsureSuccess();
            count += res.Count;
        }
        tx.Commit();
        return count;
    }

    [IterationCleanup]
    public void Verify()
    {
        using var tx = _conn.BeginTransaction(Config.Tx("read"));
        using var cmd = new FbCommand(Config.Text("B5", "verifySql"), _conn, tx);
        var matching = Convert.ToInt64(cmd.ExecuteScalar());
        using var cnt = new FbCommand("SELECT COUNT(*) FROM b5", _conn, tx);
        var total = Convert.ToInt64(cnt.ExecuteScalar());
        tx.Commit();
        Record(Checksum.Of(total, (uint)matching));
    }

    [GlobalCleanup]
    public void Cleanup()
    {
        _conn.Dispose();
        Save();
    }
}

// ---------------------------------------------------------------- B6 (schreiben / lesen)
public abstract class B6Base : BenchBase
{
    protected FbConnection Conn = null!;
    protected byte[] Data = [];
    protected uint ExpectedCrc;
    protected int Chunk;

    protected void Prepare()
    {
        Conn = Open(Config.ConnectionString());
        RecordWire(Conn);
        Data = Minstd.Bytes(Config.Seed + 4, (int)Config.Param("B6", "bytes"));
        ExpectedCrc = Crc32.HashToUInt32(Data);
        Chunk = (int)Config.Param("B6", "chunkBytes");
    }

    protected void Recreate() => Exec(Conn, Config.Text("B6", "recreateSql"));

    protected void Insert()
    {
        using var tx = Conn.BeginTransaction(Config.Tx("write"));
        using var cmd = new FbCommand(Config.Sql("B6", "insertSql"), Conn, tx);
        cmd.Parameters.Add("@p0", FbDbType.Binary).Value = Data;
        cmd.ExecuteNonQuery();
        tx.Commit();
    }
}

public class B6w : B6Base
{
    protected override string Id => "B6w";

    [GlobalSetup]
    public void Setup() => Prepare();

    [IterationSetup]
    public void Before() => Recreate();

    [Benchmark]
    public void Run() => Insert();

    [IterationCleanup]
    public void Verify()
    {
        using var tx = Conn.BeginTransaction(Config.Tx("read"));
        using var cmd = new FbCommand(Config.Text("B6", "verifySql"), Conn, tx);
        using var r = cmd.ExecuteReader();
        r.Read();
        var len = r.GetInt64(0);
        // Firebird liefert HASH(... USING CRC32) mit umgekehrter Byte-Reihenfolge gegenüber IEEE-CRC-32 (zlib).
        var crc = System.Buffers.Binary.BinaryPrimitives.ReverseEndianness(unchecked((uint)r.GetInt64(1)));
        r.Close();
        tx.Commit();
        if (crc != ExpectedCrc) Note($"Server-CRC {crc:x8} weicht von erwarteter CRC {ExpectedCrc:x8} ab");
        Record(Checksum.Of(len, crc));
    }

    [GlobalCleanup]
    public void Cleanup()
    {
        Conn.Dispose();
        Save();
    }
}

public class B6r : B6Base
{
    protected override string Id => "B6r";

    [GlobalSetup]
    public void Setup()
    {
        Prepare();
        Recreate();
        Insert();
    }

    [Benchmark]
    public long Run()
    {
        using var tx = Conn.BeginTransaction(Config.Tx("read"));
        using var cmd = new FbCommand(Config.Sql("B6", "selectSql"), Conn, tx);
        using var r = cmd.ExecuteReader();
        r.Read();
        var crc = new Crc32();
        var buf = new byte[Chunk];
        long len = 0;
        using (var s = r.GetStream(0))
        {
            int n;
            while ((n = s.Read(buf, 0, buf.Length)) > 0)
            {
                crc.Append(buf.AsSpan(0, n));
                len += n;
            }
        }
        r.Close();
        tx.Commit();
        var value = crc.GetCurrentHashAsUInt32();
        if (value != ExpectedCrc) Note($"Gelesene CRC {value:x8} weicht von erwarteter CRC {ExpectedCrc:x8} ab");
        Record(Checksum.Of(len, value));
        return len;
    }

    [GlobalCleanup]
    public void Cleanup()
    {
        Conn.Dispose();
        Save();
    }
}

// ---------------------------------------------------------------- B7
public class B7 : BenchBase
{
    protected override string Id => "B7";
    string _cs = "";
    string _sql = "";
    ColumnDef[] _cols = [];
    int[] _ids = [];
    int _pool;

    [GlobalSetup]
    public void Setup()
    {
        _pool = (int)Config.Param("B7", "poolSize");
        _cs = Config.ConnectionString(pooling: true, maxPool: _pool);
        _sql = Config.Sql("B7");
        _cols = Config.Columns("B7");
        var n = (int)Config.Param("B7", "queries");
        var rows = Config.Root["data"]!["b3Rows"]!.GetValue<long>();
        var g = new Minstd(Config.Seed + 3);
        _ids = Enumerable.Range(0, n).Select(_ => (int)(g.Next() % rows + 1)).ToArray();
        using var c = Open(_cs);
        RecordWire(c);
    }

    [Benchmark]
    public async Task<long> Run()
    {
        // FirebirdClient wirft bei vollem Pool, statt zu warten: Nebenläufigkeit auf Poolgröße begrenzen.
        using var gate = new SemaphoreSlim(_pool);
        var tasks = _ids.Select(async id =>
        {
            await gate.WaitAsync().ConfigureAwait(false);
            try
            {
                await using var c = new FbConnection(_cs);
                await c.OpenAsync().ConfigureAwait(false);
                await using var cmd = new FbCommand(_sql, c);
                cmd.Parameters.Add("@p0", id);
                await using var r = await cmd.ExecuteReaderAsync().ConfigureAwait(false);
                var h = new ColumnHasher(_cols.Length);
                while (await r.ReadAsync().ConfigureAwait(false)) h.Row(r, _cols);
                return (h.Rows, h.Fold());
            }
            finally
            {
                gate.Release();
            }
        }).ToArray();
        var results = await Task.WhenAll(tasks).ConfigureAwait(false);
        long rows = 0;
        uint sum = 0;
        foreach (var (r, f) in results)
        {
            rows += r;
            sum = unchecked(sum + f);
        }
        Record(Checksum.Of(rows, sum));
        return rows;
    }

    [GlobalCleanup]
    public void Cleanup()
    {
        FbConnection.ClearAllPools();
        Save();
    }
}
