using System.Reflection;
using BenchmarkDotNet.Attributes;
using BenchmarkDotNet.Columns;
using BenchmarkDotNet.Configs;
using BenchmarkDotNet.Engines;
using BenchmarkDotNet.Exporters.Json;
using BenchmarkDotNet.Jobs;
using BenchmarkDotNet.Loggers;
using BenchmarkDotNet.Running;
using FastFirebird.Bench;

// Modi:
//   bench  [--quick] [--only B1,B3,...] [--artifacts <dir>]   BenchmarkDotNet-Lauf (Rohzeiten im JSON-Export)
//   check  [--quick] [--only B1,B3,...]                       jedes Szenario einmal, Prüfsummen ausgeben
//   oracle --server fb5 [--out <datei>] [--queries <datei>]   Oracle-Queries ausführen, normalisiertes JSON schreiben

var mode = args.Length > 0 ? args[0] : "help";
var rest = args.Skip(1).ToArray();

string? Opt(string name) => Array.IndexOf(rest, name) is var i and >= 0 && i + 1 < rest.Length ? rest[i + 1] : null;
bool Flag(string name) => rest.Contains(name);

Type[] AllScenarios = [typeof(B1), typeof(B2), typeof(B3), typeof(B4), typeof(B5), typeof(B6w), typeof(B6r), typeof(B7), typeof(B8)];

Type[] Selected()
{
    var only = Opt("--only");
    if (only is null) return AllScenarios;
    var ids = only.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
    return AllScenarios.Where(t => ids.Any(id => t.Name.Equals(id, StringComparison.OrdinalIgnoreCase) || (id.Equals("B6", StringComparison.OrdinalIgnoreCase) && t.Name.StartsWith("B6")))).ToArray();
}

switch (mode)
{
    case "bench":
    {
        if (Flag("--quick")) Environment.SetEnvironmentVariable("FFB_QUICK", "1");
        var artifacts = Opt("--artifacts") ?? Path.Combine(Config.RepoRoot, "bench", "results", "tmp", "dotnet-artifacts");
        var job = Job.Default
            .WithStrategy(RunStrategy.Monitoring)
            .WithLaunchCount(1)
            .WithWarmupCount(Config.Measure("warmup"))
            .WithIterationCount(Config.Measure("iterations"))
            .WithInvocationCount(1)
            .WithUnrollFactor(1)
            .WithEnvironmentVariables(
                new EnvironmentVariable("FFB_ROOT", Config.RepoRoot),
                new EnvironmentVariable("FFB_QUICK", Config.Quick ? "1" : "0"),
                new EnvironmentVariable("FFB_OUT", Config.OutDir),
                new EnvironmentVariable("TZ", "UTC"))
            .WithId("ffb");
        var config = ManualConfig.CreateEmpty()
            .AddJob(job)
            .AddLogger(ConsoleLogger.Default)
            .AddColumnProvider(DefaultColumnProviders.Instance)
            .AddExporter(JsonExporter.Full)
            .WithArtifactsPath(artifacts);
        var summaries = BenchmarkRunner.Run(Selected(), config);
        var failed = summaries.Any(s => s.HasCriticalValidationErrors || s.Reports.Any(r => !r.Success));
        return failed ? 1 : 0;
    }

    case "check":
    {
        if (Flag("--quick")) Environment.SetEnvironmentVariable("FFB_QUICK", "1");
        var failed = false;
        foreach (var type in Selected())
        {
            var sw = System.Diagnostics.Stopwatch.StartNew();
            try
            {
                await RunOnce(type);
                var json = File.ReadAllText(Path.Combine(Config.OutDir, $"{type.Name}.json"));
                Console.WriteLine($"{type.Name} ({sw.Elapsed.TotalSeconds:F2} s): {json.ReplaceLineEndings(" ")}");
            }
            catch (Exception e)
            {
                failed = true;
                Console.WriteLine($"{type.Name}: FEHLER {e.GetBaseException().Message}");
            }
        }
        return failed ? 1 : 0;
    }

    case "oracle":
        return await Oracle.Run(Opt("--server") ?? "fb5", Opt("--out"), Opt("--queries"));

    default:
        Console.WriteLine("Aufruf: bench | check | oracle  (siehe Kommentar in Program.cs)");
        return 2;
}

// Führt ein Szenario ohne BenchmarkDotNet genau einmal aus (gleiche Methoden wie im Benchmark).
static async Task RunOnce(Type type)
{
    var instance = Activator.CreateInstance(type)!;
    MethodInfo? Find<TAttr>() where TAttr : Attribute => type.GetMethods().FirstOrDefault(m => m.GetCustomAttribute<TAttr>() != null);
    async Task Call(MethodInfo? m)
    {
        if (m is null) return;
        var r = m.Invoke(instance, null);
        if (r is Task t) await t;
    }
    await Call(Find<GlobalSetupAttribute>());
    try
    {
        await Call(Find<IterationSetupAttribute>());
        await Call(Find<BenchmarkAttribute>());
        await Call(Find<IterationCleanupAttribute>());
    }
    finally
    {
        await Call(Find<GlobalCleanupAttribute>());
    }
}
