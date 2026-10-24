using FluentAssertions;
using Negosio.Application.Resto;
using Xunit;

namespace Negosio.UnitTests.Resto;

public class RestoSqlConflictsTests
{
    private const string Index = "IX_RestoProductStations_TenantId_BranchId_ProductId";

    [Fact]
    public void Error_1205_is_a_deadlock_victim_even_when_wrapped_the_way_EF_wraps_it()
    {
        var wrapped = new InvalidOperationException("transient", new Exception("save failed", new SqlException(1205, "deadlocked")));

        RestoSqlConflicts.IsDeadlockVictim(wrapped).Should().BeTrue();
        RestoSqlConflicts.IsDeadlockVictim(new SqlException(1205, "x")).Should().BeTrue();
    }

    [Theory]
    [InlineData(1204)]
    [InlineData(1222)]
    [InlineData(2601)]
    [InlineData(2627)]
    [InlineData(547)]
    [InlineData(0)]
    public void Other_SQL_errors_are_not_deadlock_victims(int number)
    {
        RestoSqlConflicts.IsDeadlockVictim(new InvalidOperationException("x", new SqlException(number, "other"))).Should().BeFalse();
    }

    [Fact]
    public void A_non_SQL_exception_with_a_Number_of_1205_is_not_a_deadlock()
    {
        RestoSqlConflicts.IsDeadlockVictim(new LookAlike(1205)).Should().BeFalse();
        RestoSqlConflicts.IsDeadlockVictim(new InvalidOperationException("1205")).Should().BeFalse();
    }

    [Theory]
    [InlineData(2601)]
    [InlineData(2627)]
    public void A_unique_violation_counts_only_when_it_names_the_assignment_index(int number)
    {
        RestoSqlConflicts.IsUniqueViolationOn(
            new InvalidOperationException("x", new SqlException(number, $"Cannot insert duplicate key row ... with unique index '{Index}'.")), Index).Should().BeTrue();
        RestoSqlConflicts.IsUniqueViolationOn(
            new SqlException(number, "Cannot insert duplicate key row ... with unique index 'IX_Something_Else'."), Index).Should().BeFalse();
        RestoSqlConflicts.IsUniqueViolationOn(new SqlException(1205, $"deadlock on {Index}"), Index).Should().BeFalse();
    }

    /// <summary>Stands in for Microsoft.Data.SqlClient.SqlException (detected by type name and its Number property).</summary>
    private sealed class SqlException : Exception
    {
        public SqlException(int number, string message) : base(message) => Number = number;

        public int Number { get; }
    }

    private sealed class LookAlike : Exception
    {
        public LookAlike(int number) => Number = number;

        public int Number { get; }
    }
}
