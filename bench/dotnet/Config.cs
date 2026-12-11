using System.Text.Json.Nodes;
using FirebirdSql.Data.FirebirdClient;

namespace FastFirebird.Bench;

public enum Kind { Int, BigInt, Double, Varchar, Timestamp, Numeric, Boolean, Date, Char }

public sealed record ColumnDef(string Name, string Sql, Kind Kind, int Scale, bool Nullable);

/// <summary>Liest bench/scenarios.json (gemeinsam mit der Node-Suite).</summary>
public static class Config
{
    static JsonObject? _root;

    public static string RepoRoot
    {
        get
        {
            var env = Environment.GetEnvironmentVariable("FFB_ROOT");
            if (!string.IsNullOrEmpty(env)) return env;
            var dir = AppContext.BaseDirectory;
            while (dir != null)
            {
                if (File.Exists(Path.Combine(dir, "bench", "scenarios.json"))) return dir;
                dir = Path.GetDirectoryName(dir);
            }
            dir = Directory.GetCurrentDirectory();
            while (dir != null)
            {
                if (File.Exists(Path.Combine(dir, "bench", "scenarios.json"))) return dir;
                dir = Path.GetDirectoryName(dir);
            }
            throw new InvalidOperationException("bench/scenarios.json nicht gefunden (FFB_ROOT setzen)");
        }
    }

    public static bool Quick => Environment.GetEnvironmentVariable("FFB_QUICK") == "1";

    public static string OutDir
    {
        get
        {
            var dir = Environment.GetEnvironmentVariable("FFB_OUT") ?? Path.Combine(RepoRoot, "bench", "results", "tmp", "dotnet");
            Directory.CreateDirectory(dir);
            return dir;
        }
    }

    public static JsonObject Root => _root ??= JsonNode.Parse(File.ReadAllText(Path.Combine(RepoRoot, "bench", "scenarios.json")))!.AsObject();

    public static JsonObject Scenario(string id) => Root["scenarios"]![id]!.AsObject();

    public static int Seed => Root["seed"]!.GetValue<int>();

    public static int Measure(string key) => Root["measure"]![key]!.GetValue<int>();

    /// <summary>Parameter eines Szenarios; im Quick-Modus gilt der Wert aus "quick", falls vorhanden.</summary>
    public static long Param(string id, string key)
    {
        var s = Scenario(id);
        if (Quick && s["quick"]?[key] is JsonNode q) return q.GetValue<long>();
        return s[key]!.GetValue<long>();
    }

    public static string Text(string id, string key) => Scenario(id)[key]!.GetValue<string>();

    /// <summary>SQL mit eingesetztem {rows}. Positionale ?-Parameter werden zu @p0, @p1, ...</summary>
    public static string Sql(string id, string key = "sql", string? rowsFrom = null)
    {
        var sql = Text(id, key);
        if (sql.Contains("{rows}")) sql = sql.Replace("{rows}", Param(rowsFrom ?? id, "rows").ToString());
        return NamedParameters(sql);
    }

    public static string NamedParameters(string sql)
    {
        var sb = new System.Text.StringBuilder(sql.Length + 16);
        var n = 0;
        foreach (var ch in sql)
        {
            if (ch == '?') sb.Append("@p").Append(n++);
            else sb.Append(ch);
        }
        return sb.ToString();
    }

    public static ColumnDef[] Columns(string id) =>
        Scenario(id)["columns"]!.AsArray().Select(c => new ColumnDef(
            c!["name"]!.GetValue<string>(),
            c["sql"]!.GetValue<string>(),
            c["type"]!.GetValue<string>() switch
            {
                "int" => Kind.Int,
                "bigint" => Kind.BigInt,
                "double" => Kind.Double,
                "varchar" => Kind.Varchar,
                "timestamp" => Kind.Timestamp,
                "numeric" => Kind.Numeric,
                "boolean" => Kind.Boolean,
                "date" => Kind.Date,
                "char" => Kind.Char,
                var t => throw new InvalidOperationException($"Unbekannter Typ {t}"),
            },
            c["scale"]?.GetValue<int>() ?? 0,
            c["nullable"]?.GetValue<bool>() ?? false)).ToArray();

    public static string ConnectionString(bool pooling = false, int maxPool = 0, FbWireCrypt crypt = FbWireCrypt.Disabled)
    {
        var s = Root["server"]!;
        var b = new FbConnectionStringBuilder
        {
            DataSource = s["host"]!.GetValue<string>(),
            Port = s["port"]!.GetValue<int>(),
            Database = s["database"]!.GetValue<string>(),
            UserID = s["user"]!.GetValue<string>(),
            Password = s["password"]!.GetValue<string>(),
            Charset = s["charset"]!.GetValue<string>(),
            Dialect = 3,
            Pooling = pooling,
            WireCrypt = crypt,
            PacketSize = Root["dotnet"]!["packetSize"]!.GetValue<int>(),
        };
        if (pooling)
        {
            b.MaxPoolSize = maxPool;
            b.MinPoolSize = 0;
        }
        return b.ToString();
    }

    public static FbTransactionOptions Tx(string kind) => kind switch
    {
        "read" => new FbTransactionOptions
        {
            TransactionBehavior = FbTransactionBehavior.ReadCommitted | FbTransactionBehavior.RecVersion | FbTransactionBehavior.Read | FbTransactionBehavior.Wait,
        },
        "write" => new FbTransactionOptions
        {
            TransactionBehavior = FbTransactionBehavior.Concurrency | FbTransactionBehavior.Write | FbTransactionBehavior.Wait,
        },
        _ => throw new InvalidOperationException($"Unbekannte Transaktionsart {kind}"),
    };
}
