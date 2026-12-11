using System.Runtime.CompilerServices;
using FirebirdSql.Data.FirebirdClient;

namespace FastFirebird.Bench;

/// <summary>
/// Prüfsumme nach HANDOVER.md, Abschnitt "Prüfsumme": je Spalte ein 32-Bit-Hash,
/// h = (h XOR w) * 16777619 mod 2^32, Start 2166136261.
/// </summary>
public sealed class ColumnHasher
{
    public const uint Offset = 2166136261;
    public const uint Prime = 16777619;
    public const uint NullMarker = 0x9E3779B9;
    static readonly long UnixEpochTicks = DateTime.UnixEpoch.Ticks;
    static readonly decimal[] Pow10 = [1m, 10m, 100m, 1000m, 10000m, 100000m, 1000000m, 10000000m, 100000000m];

    readonly uint[] _h;
    public long Rows;

    public ColumnHasher(int columns)
    {
        _h = new uint[columns];
        Array.Fill(_h, Offset);
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public static uint Mix(uint h, uint w) => unchecked((h ^ w) * Prime);

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public void Int(int c, int v) => _h[c] = Mix(_h[c], unchecked((uint)v));

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public void Long(int c, long v)
    {
        var h = Mix(_h[c], unchecked((uint)v));
        _h[c] = Mix(h, unchecked((uint)(v >> 32)));
    }

    public void Double(int c, double d) => Long(c, BitConverter.DoubleToInt64Bits(d));

    public void Str(int c, string s)
    {
        var h = Mix(_h[c], (uint)s.Length);
        h = Mix(h, s.Length > 0 ? s[0] : 0u);
        _h[c] = Mix(h, s.Length > 0 ? s[^1] : 0u);
    }

    public void Null(int c) => _h[c] = Mix(_h[c], NullMarker);

    public void Timestamp(int c, DateTime dt) => Long(c, (dt.Ticks - UnixEpochTicks) / TimeSpan.TicksPerMillisecond);

    public void Date(int c, DateTime dt) => Int(c, (int)((dt.Ticks - UnixEpochTicks) / TimeSpan.TicksPerDay));

    public void Numeric(int c, decimal d, int scale) => Long(c, (long)(d * Pow10[scale]));

    /// <summary>Liest eine Zeile mit typisierten Gettern und mischt sie in die Spalten-Hashes.</summary>
    public void Row(FbDataReader r, ColumnDef[] cols)
    {
        for (var i = 0; i < cols.Length; i++)
        {
            var col = cols[i];
            if (col.Nullable && r.IsDBNull(i))
            {
                Null(i);
                continue;
            }
            switch (col.Kind)
            {
                case Kind.Int: Int(i, r.GetInt32(i)); break;
                case Kind.BigInt: Long(i, r.GetInt64(i)); break;
                case Kind.Double: Double(i, r.GetDouble(i)); break;
                case Kind.Varchar:
                case Kind.Char: Str(i, r.GetString(i)); break;
                case Kind.Timestamp: Timestamp(i, r.GetDateTime(i)); break;
                case Kind.Numeric: Numeric(i, r.GetDecimal(i), col.Scale); break;
                case Kind.Boolean: Int(i, r.GetBoolean(i) ? 1 : 0); break;
                case Kind.Date: Date(i, r.GetDateTime(i)); break;
            }
        }
        Rows++;
    }

    /// <summary>Faltet alle Spalten-Hashes zu einem Wert (B7: Hash je Query).</summary>
    public uint Fold()
    {
        var h = Offset;
        foreach (var x in _h) h = Mix(h, x);
        return h;
    }

    public Checksum Result() => new(Rows, _h.Select(h => h.ToString("x8")).ToArray());
}

public sealed record Checksum(long Rows, string[] Cols)
{
    public static Checksum Of(long rows, params uint[] values) => new(rows, values.Select(v => v.ToString("x8")).ToArray());

    public override string ToString() => $"rows={Rows} cols=[{string.Join(",", Cols)}]";

    public bool SameAs(Checksum? other) => other is not null && other.Rows == Rows && other.Cols.SequenceEqual(Cols);
}

/// <summary>MINSTD wie in der Datenerzeugung: x = x * 48271 mod 2147483647.</summary>
public struct Minstd(long seed)
{
    long _x = seed;

    public long Next()
    {
        _x = _x * 48271 % 2147483647;
        return _x;
    }

    /// <summary>B6: deterministische Bytes, je 4 Byte ein MINSTD-Wert (Little Endian).</summary>
    public static byte[] Bytes(long seed, int count)
    {
        var data = new byte[count];
        var g = new Minstd(seed);
        for (var i = 0; i + 3 < count; i += 4)
        {
            System.Buffers.Binary.BinaryPrimitives.WriteUInt32LittleEndian(data.AsSpan(i), (uint)g.Next());
        }
        return data;
    }
}
