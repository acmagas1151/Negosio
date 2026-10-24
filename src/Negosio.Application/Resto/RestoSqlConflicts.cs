namespace Negosio.Application.Resto;

/// <summary>
/// Classifies the SQL Server failures that mean "another writer won": a unique-index violation on a named index, or being
/// chosen as a deadlock victim (error 1205). Detection is by the exception TYPE (<c>SqlException</c>, without taking a hard
/// dependency on Microsoft.Data.SqlClient) AND its error <c>Number</c>, walking the whole chain because EF wraps
/// transient failures such as deadlocks in an <see cref="InvalidOperationException"/>.
/// </summary>
public static class RestoSqlConflicts
{
    public const int DeadlockVictim = 1205;
    private const int UniqueIndexViolation = 2601;
    private const int UniqueConstraintViolation = 2627;

    /// <summary>True only for SQL error 1205 (deadlock victim) anywhere in the chain.</summary>
    public static bool IsDeadlockVictim(Exception exception)
    {
        for (var e = exception; e is not null; e = e.InnerException)
        {
            if (SqlNumber(e) == DeadlockVictim)
            {
                return true;
            }
        }

        return false;
    }

    /// <summary>True only for SQL error 2601/2627 whose message names <paramref name="indexName"/>.</summary>
    public static bool IsUniqueViolationOn(Exception exception, string indexName)
    {
        for (var e = exception; e is not null; e = e.InnerException)
        {
            var number = SqlNumber(e);
            if ((number == UniqueIndexViolation || number == UniqueConstraintViolation)
                && e.Message.Contains(indexName, StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
        }

        return false;
    }

    private static int? SqlNumber(Exception exception) =>
        exception.GetType().Name == "SqlException" ? exception.GetType().GetProperty("Number")?.GetValue(exception) as int? : null;
}
