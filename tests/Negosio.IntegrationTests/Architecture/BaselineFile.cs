using FluentAssertions;

namespace Negosio.IntegrationTests.Architecture;

/// <summary>
/// Compares generated text with a checked-in baseline (same contract as the unit-test project's helper). To accept an
/// intentional change run the test once with <c>NEGOSIO_UPDATE_BASELINES=1</c>, review the baseline diff, and commit it
/// with the change that caused it.
/// </summary>
internal static class BaselineFile
{
    public static void AssertMatches(string relativePath, string actual)
    {
        var path = Path.Combine(FindRepoRoot(), relativePath.Replace('/', Path.DirectorySeparatorChar));
        actual = Normalize(actual);

        if (Environment.GetEnvironmentVariable("NEGOSIO_UPDATE_BASELINES") == "1")
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllText(path, actual);
            return;
        }

        File.Exists(path).Should().BeTrue($"the baseline {relativePath} must be checked in (generate it with NEGOSIO_UPDATE_BASELINES=1)");
        actual.Should().Be(Normalize(File.ReadAllText(path)),
            $"{relativePath} is the reviewed baseline. If this change is intentional, regenerate it with NEGOSIO_UPDATE_BASELINES=1 and review the diff.");
    }

    private static string Normalize(string text) => text.Replace("\r\n", "\n").TrimEnd() + "\n";

    private static string FindRepoRoot()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "Negosio.sln")))
        {
            dir = dir.Parent;
        }

        return dir?.FullName ?? throw new InvalidOperationException("Negosio.sln not found above " + AppContext.BaseDirectory);
    }
}
