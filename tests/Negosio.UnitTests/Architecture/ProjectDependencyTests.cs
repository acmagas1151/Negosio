using System.Text.RegularExpressions;
using System.Xml.Linq;
using FluentAssertions;

namespace Negosio.UnitTests.Architecture;

/// <summary>
/// Guards the compile-time project graph (see docs/architecture/negosio-module-boundaries.md). It protects three things:
/// the layering (Domain knows nothing, Application only Domain, Infrastructure not Api), the absence of cycles, and the
/// direction of the module boundary: shared code must never reference or use a module (Resto/Retail/Clinic), and modules
/// must never reference each other. The expected graph below is deliberately written out: changing the solution's
/// structure (for example adding Negosio.Resto) is a reviewed edit of this table, not a silent side effect.
/// </summary>
public class ProjectDependencyTests
{
    // key = project, value = the ONLY projects it may reference.
    private static readonly Dictionary<string, string[]> ExpectedGraph = new()
    {
        ["Negosio.Domain"] = [],
        ["Negosio.Application"] = ["Negosio.Domain"],
        ["Negosio.Infrastructure"] = ["Negosio.Application", "Negosio.Domain"],
        ["Negosio.Resto"] = ["Negosio.Application", "Negosio.Domain"],
        ["Negosio.Api"] = ["Negosio.Application", "Negosio.Domain", "Negosio.Infrastructure", "Negosio.Resto"],
    };

    private static readonly string[] ModuleProjects = ["Negosio.Resto", "Negosio.Retail", "Negosio.Clinic"];

    private static Dictionary<string, string[]> ReadGraph()
    {
        var srcDir = Path.Combine(BaselineFile.RepoRoot, "src");
        var graph = new Dictionary<string, string[]>();
        foreach (var csproj in Directory.GetFiles(srcDir, "*.csproj", SearchOption.AllDirectories))
        {
            var name = Path.GetFileNameWithoutExtension(csproj);
            var refs = XDocument.Load(csproj).Descendants("ProjectReference")
                .Select(e => Path.GetFileNameWithoutExtension(((string?)e.Attribute("Include") ?? "").Replace('\\', '/')))
                .OrderBy(n => n, StringComparer.Ordinal)
                .ToArray();
            graph[name] = refs;
        }

        return graph;
    }

    [Fact]
    public void The_project_reference_graph_is_exactly_the_reviewed_one()
    {
        var actual = ReadGraph();

        actual.Keys.OrderBy(k => k).Should().Equal(ExpectedGraph.Keys.OrderBy(k => k),
            "a new or removed source project must be added to ExpectedGraph in the same change, with its allowed references");
        foreach (var (project, expectedRefs) in ExpectedGraph)
        {
            actual[project].Should().Equal(expectedRefs.OrderBy(n => n, StringComparer.Ordinal),
                $"{project} may only reference the projects listed in ExpectedGraph");
        }
    }

    [Fact]
    public void The_project_graph_has_no_cycles()
    {
        var graph = ReadGraph();
        var state = new Dictionary<string, int>(); // 1 = visiting, 2 = done

        void Visit(string node, Stack<string> path)
        {
            if (state.GetValueOrDefault(node) == 2) return;
            path.Push(node);
            state[node] = 1;
            foreach (var next in graph.GetValueOrDefault(node, []))
            {
                if (state.GetValueOrDefault(next) == 1)
                {
                    throw new Xunit.Sdk.XunitException("Project reference cycle: " + string.Join(" -> ", path.Reverse().Append(next)));
                }

                Visit(next, path);
            }

            state[node] = 2;
            path.Pop();
        }

        foreach (var node in graph.Keys) Visit(node, new Stack<string>());
    }

    [Fact]
    public void Shared_projects_never_reference_a_module_and_modules_never_reference_each_other_or_the_host()
    {
        var graph = ReadGraph();
        var sharedCore = new[] { "Negosio.Domain", "Negosio.Application", "Negosio.Infrastructure" };

        foreach (var shared in sharedCore.Where(graph.ContainsKey))
        {
            graph[shared].Intersect(ModuleProjects).Should().BeEmpty(
                $"{shared} is shared core; the dependency direction is module -> shared core, never the reverse");
        }

        foreach (var module in ModuleProjects.Where(graph.ContainsKey))
        {
            graph[module].Except(["Negosio.Application", "Negosio.Domain"]).Should().BeEmpty(
                $"{module} may reference only Negosio.Application and Negosio.Domain (not Infrastructure, Api or another module)");
        }
    }

    [Fact]
    public void Domain_stays_free_of_packages_and_no_source_project_references_a_test_project()
    {
        var domainProj = Path.Combine(BaselineFile.RepoRoot, "src", "Negosio.Domain", "Negosio.Domain.csproj");
        XDocument.Load(domainProj).Descendants("PackageReference").Should().BeEmpty("the domain model has no framework dependencies");

        foreach (var (project, refs) in ReadGraph())
        {
            refs.Should().NotContain(r => r.EndsWith("Tests"), $"{project} must not reference a test project");
        }
    }

    // A project reference is the compiler-enforced boundary; this source scan is the belt to that brace for the code that
    // already exists: nothing outside the Resto code and the host may name a Resto application type. (Step 2 of the
    // extraction plan removed the last exception: the shared DI composition no longer registers Resto services.)
    private static readonly Regex RestoApplicationNamespace =
        new(@"\bNegosio\.(Application\.)?Resto\b", RegexOptions.Compiled);

    [Fact]
    public void Shared_source_does_not_use_Resto_application_types()
    {
        var offenders = new List<string>();
        foreach (var project in new[] { "Negosio.Domain", "Negosio.Application", "Negosio.Infrastructure" })
        {
            var projectDir = Path.Combine(BaselineFile.RepoRoot, "src", project);
            foreach (var file in Directory.GetFiles(projectDir, "*.cs", SearchOption.AllDirectories))
            {
                var relative = Path.GetRelativePath(projectDir, file).Replace('\\', '/');
                if (relative.StartsWith("obj/") || relative.StartsWith("bin/")) continue;
                if (project == "Negosio.Application" && relative.StartsWith("Resto/")) continue;

                if (RestoApplicationNamespace.IsMatch(File.ReadAllText(file)))
                {
                    offenders.Add($"{project}/{relative}");
                }
            }
        }

        offenders.Should().BeEmpty(
            "shared code reads Resto data through Domain types only; it must not call or reference Resto application code");
    }
}
