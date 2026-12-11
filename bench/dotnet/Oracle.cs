using System.Data;
using System.Globalization;
using System.Numerics;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using FirebirdSql.Data.FirebirdClient;
using FirebirdSql.Data.Types;

namespace FastFirebird.Bench;

/// <summary>
/// Korrektheits-Oracle: führt test/oracle/queries.json aus und schreibt jedes Ergebnis in der
/// JSON-Normalform aus HANDOVER.md ("Korrektheits-Oracle"). Der Node-Treiber erzeugt dasselbe Format.
/// </summary>
public static class Oracle
{
    public static async Task<int> Run(string serverName, string? outPath, string? queriesPath = null)
    {
        var root = Config.RepoRoot;
        var servers = JsonNode.Parse(File.ReadAllText(Path.Combine(root, "test", "servers.json")))!;
        var s = servers[serverName] ?? throw new ArgumentException($"Server {serverName} nicht in test/servers.json");
        var version = s["version"]!.GetValue<int>();
        var cs = new FbConnectionStringBuilder
        {
            DataSource = s["host"]!.GetValue<string>(),
            Port = s["port"]!.GetValue<int>(),
            Database = s["database"]!.GetValue<string>(),
            UserID = s["user"]!.GetValue<string>(),
            Password = s["password"]!.GetValue<string>(),
            Charset = "UTF8",
            Dialect = 3,
            Pooling = false,
            WireCrypt = FbWireCrypt.Disabled,
        }.ToString();

        var queries = JsonNode.Parse(File.ReadAllText(queriesPath ?? Path.Combine(root, "test", "oracle", "queries.json")))!["queries"]!.AsArray();
        string? engine;
        await using (var c = new FbConnection(cs))
        {
            await c.OpenAsync();
            engine = await Scalar(c, "SELECT RDB$GET_CONTEXT('SYSTEM','ENGINE_VERSION') FROM RDB$DATABASE");
        }

        var results = new JsonArray();
        foreach (var q in queries)
        {
            var id = q!["id"]!.GetValue<string>();
            if (q["minVersion"]!.GetValue<int>() > version) continue;
            var entry = new JsonObject { ["id"] = id };
            // Eigene Verbindung je Query: Nach einem Fehler im .NET-Treiber kann der Protokollstrom
            // verschoben sein (gesehen bei TIMESTAMP WITH TIME ZONE), dann ist die Verbindung unbrauchbar.
            var conn = new FbConnection(cs);
            try
            {
                await conn.OpenAsync();
                await using var tx = await conn.BeginTransactionAsync(Config.Tx("read"));
                await using var cmd = new FbCommand(q["sql"]!.GetValue<string>(), conn, tx);
                await using var r = await cmd.ExecuteReaderAsync();
                var schema = r.GetSchemaTable();
                var names = new JsonArray();
                var types = new JsonArray();
                var scales = new int[r.FieldCount];
                for (var i = 0; i < r.FieldCount; i++)
                {
                    names.Add(r.GetName(i));
                    types.Add(r.GetDataTypeName(i));
                    scales[i] = Math.Abs(Convert.ToInt32(schema.Rows[i]["NumericScale"] is DBNull ? 0 : schema.Rows[i]["NumericScale"]));
                }
                var rows = new JsonArray();
                while (await r.ReadAsync())
                {
                    var row = new JsonArray();
                    for (var i = 0; i < r.FieldCount; i++) row.Add(Normalize(r, i, scales[i]));
                    rows.Add(row);
                }
                entry["columns"] = names;
                entry["rows"] = rows;
                entry["dotnetTypes"] = types;
            }
            catch (FbException e)
            {
                entry["error"] = new JsonObject
                {
                    ["gdscode"] = e.ErrorCode,
                    ["sqlstate"] = e.SQLSTATE,
                    ["message"] = e.Message,
                };
            }
            catch (Exception e)
            {
                // Fehler im .NET-Treiber selbst (z. B. Wert passt nicht in decimal): kein Referenzwert.
                entry["clientError"] = $"{e.GetType().Name}: {e.Message}";
            }
            finally
            {
                try { await conn.DisposeAsync(); } catch { /* Verbindung nach Client-Fehler kaputt */ }
            }
            results.Add(entry);
        }

        var output = new JsonObject
        {
            ["server"] = serverName,
            ["engineVersion"] = engine,
            ["client"] = $"FirebirdSql.Data.FirebirdClient {typeof(FbConnection).Assembly.GetName().Version}",
            ["results"] = results,
        };
        // LF wie im Repo (.gitattributes); der Writer nimmt sonst das Zeilenende des Betriebssystems
        var json = output.ToJsonString(new JsonSerializerOptions { WriteIndented = true, Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping }).ReplaceLineEndings("\n");
        if (outPath is null) Console.WriteLine(json);
        else
        {
            Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(outPath))!);
            await File.WriteAllTextAsync(outPath, json + "\n");
            Console.WriteLine($"Oracle {serverName} ({engine}): {results.Count} Queries -> {outPath}");
        }
        return 0;
    }

    static async Task<string?> Scalar(FbConnection conn, string sql)
    {
        await using var tx = await conn.BeginTransactionAsync(Config.Tx("read"));
        await using var cmd = new FbCommand(sql, conn, tx);
        return (await cmd.ExecuteScalarAsync())?.ToString();
    }

    const string TimeFormat = @"hh\:mm\:ss\.ffff";
    const string TimestampFormat = "yyyy-MM-dd'T'HH:mm:ss.ffff";

    static JsonNode? Normalize(FbDataReader r, int i, int scale)
    {
        if (r.IsDBNull(i)) return null;
        var typeName = r.GetDataTypeName(i).ToUpperInvariant();
        var v = r.GetValue(i);
        return v switch
        {
            short x => x,
            int x => x,
            long x => x.ToString(CultureInfo.InvariantCulture),
            BigInteger x => x.ToString(CultureInfo.InvariantCulture),
            float x => "0x" + BitConverter.SingleToUInt32Bits(x).ToString("x8"),
            double x => "0x" + BitConverter.DoubleToUInt64Bits(x).ToString("x16"),
            decimal x => x.ToString("F" + scale, CultureInfo.InvariantCulture),
            FbDecFloat x => DecFloat(x),
            bool x => x,
            string x => x,
            byte[] x => Convert.ToHexStringLower(x),
            DateTime x when typeName == "DATE" => x.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            DateTime x => x.ToString(TimestampFormat, CultureInfo.InvariantCulture),
            TimeSpan x => x.ToString(TimeFormat, CultureInfo.InvariantCulture),
            FbZonedDateTime x => new JsonObject
            {
                ["utc"] = x.DateTime.ToString(TimestampFormat, CultureInfo.InvariantCulture),
                ["tz"] = x.TimeZone,
            },
            FbZonedTime x => new JsonObject
            {
                ["utc"] = x.Time.ToString(TimeFormat, CultureInfo.InvariantCulture),
                ["tz"] = x.TimeZone,
            },
            _ => throw new NotSupportedException($"Typ {v.GetType().FullName} ({typeName}) nicht normalisierbar"),
        };
    }

    static JsonNode DecFloat(FbDecFloat x)
    {
        if (x.Equals(FbDecFloat.PositiveNaN) || x.Equals(FbDecFloat.NegativeNaN)) return "NaN";
        if (x.Equals(FbDecFloat.PositiveSignalingNaN) || x.Equals(FbDecFloat.NegativeSignalingNaN)) return "sNaN";
        if (x.Equals(FbDecFloat.PositiveInfinity)) return "Infinity";
        if (x.Equals(FbDecFloat.NegativeInfinity)) return "-Infinity";
        var negative = x.Coefficient.Sign < 0 || x.Equals(FbDecFloat.NegativeZero);
        return new JsonObject
        {
            ["sign"] = negative ? 1 : 0,
            ["coeff"] = BigInteger.Abs(x.Coefficient).ToString(CultureInfo.InvariantCulture),
            ["exp"] = x.Exponent,
        };
    }
}
