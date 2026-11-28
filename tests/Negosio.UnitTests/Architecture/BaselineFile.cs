using FluentAssertions;

namespace Negosio.UnitTests.Architecture;

/// <summary>
/// Small helper for the architectural guards: finds the repository root and compares generated text with a checked-in
/// baseline. A mismatch fails the test and names the baseline. To accept an intentional change, run the test once with
/// <c>NEGOSIO_UPDATE_BASELINES=1</c>, review the diff of the baseline file in the pull request, and commit it with the
/// change that caused it.
/// </summary>
internal static class BaselineFile
{
    public static string RepoRoot { get; } = FindRepoRoot();

    public static void AssertMatches(string relativePath, string actual)
    {
        var path = Path.Combine(RepoRoot, relativePath.Replace('/', Path.DirectorySeparatorChar));
        actual = Normalize(actual);

        if (Environment.GetEnvironmentVariable("NEGOSIO_UPDATE_BASELINES") == "1")
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllText(path, actual);
            return;
        }

        File.Exists(path).Should().BeTrue($"the baseline {relativePath} must be checked in (generate it with NEGOSIO_UPDATE_BASELINES=1)");
        var expected = Normalize(File.ReadAllText(path));
        actual.Should().Be(expected,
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
