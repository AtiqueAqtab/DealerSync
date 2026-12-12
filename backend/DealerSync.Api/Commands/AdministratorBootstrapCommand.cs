using DealerSync.Infrastructure.Persistence.Identity;
using Npgsql;

namespace DealerSync.Api.Commands;

public static class AdministratorBootstrapCommand
{
    public static Task<int> RunAsync(string[] args) => RunAsync(
        args, !Console.IsInputRedirected && !Console.IsOutputRedirected,
        ReadMaskedPassword, Console.WriteLine, Console.Error.WriteLine, InitializeAsync);

    internal static async Task<int> RunAsync(
        string[] args, bool interactive, Func<string, string> readPassword,
        Action<string> write, Action<string> writeError,
        Func<string, string, string, Task<AdministratorBootstrapResult>> initialize)
    {
        if (args.Length != 2 || string.IsNullOrWhiteSpace(args[1]) ||
            args[1].Length > AdministratorBootstrap.MaxUsernameLength || args[1].StartsWith('-'))
        {
            writeError("Usage: bootstrap-admin <username>");
            return 2;
        }

        if (!interactive)
        {
            writeError("Run bootstrap-admin directly in an interactive terminal.");
            return 2;
        }

        try
        {
            var password = readPassword("Password: ");
            var confirmation = readPassword("Confirm password: ");
            var result = await initialize(args[1], password, confirmation);
            if (result == AdministratorBootstrapResult.Created)
            {
                write("The initial administrator was created.");
                return 0;
            }

            writeError(result switch
            {
                AdministratorBootstrapResult.AlreadyInitialized =>
                    "An administrator has already been initialized. Use the approved recovery process if access was lost.",
                AdministratorBootstrapResult.InvalidUsername =>
                    "Choose an available username using the supported Identity username characters.",
                AdministratorBootstrapResult.InvalidPassword =>
                    $"Enter a password between 15 and {AdministratorBootstrap.MaxPasswordLength} characters.",
                AdministratorBootstrapResult.PasswordMismatch => "The passwords did not match.",
                _ => "Identity rejected account creation. Verify the Identity database and account policy before retrying."
            });
            return result switch
            {
                AdministratorBootstrapResult.AlreadyInitialized => 3,
                AdministratorBootstrapResult.IdentityWriteRejected => 1,
                _ => 2
            };
        }
        catch (PostgresException error) when (error.SqlState is
            PostgresErrorCodes.InvalidSchemaName or PostgresErrorCodes.UndefinedTable or PostgresErrorCodes.UndefinedColumn)
        {
            writeError("The Identity schema is incomplete. Review and apply the Identity migrations to the intended database.");
        }
        catch (NpgsqlException)
        {
            writeError("The Identity database could not complete bootstrap. Check connectivity, configuration, and permissions.");
        }
        catch (PasswordInputLimitException)
        {
            writeError($"Enter a password of at most {AdministratorBootstrap.MaxPasswordLength} characters.");
            return 2;
        }
        catch (Exception)
        {
            writeError("Bootstrap could not complete. Check the terminal and database configuration.");
        }

        return 1;
    }

    private static async Task<AdministratorBootstrapResult> InitializeAsync(
        string username, string password, string confirmation)
    {
        var builder = Host.CreateApplicationBuilder([]);
        // This command reports only static outcomes. Framework and database logs have no sinks.
        builder.Logging.ClearProviders();
        var connectionString = builder.Configuration.GetConnectionString("DefaultConnection");
        if (string.IsNullOrWhiteSpace(connectionString))
            throw new InvalidOperationException();
        builder.Services.AddDealerSyncIdentityPersistence(connectionString);
        using var host = builder.Build();
        await using var scope = host.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<AdministratorBootstrap>()
            .InitializeAsync(username, password, confirmation);
    }

    private static string ReadMaskedPassword(string prompt)
    {
        Console.Write(prompt);
        Span<char> buffer = stackalloc char[AdministratorBootstrap.MaxPasswordLength];
        var length = 0;
        try
        {
            while (true)
            {
                var key = Console.ReadKey(intercept: true);
                switch (key.Key)
                {
                    case ConsoleKey.Enter:
                        return new string(buffer[..length]);
                    case ConsoleKey.Backspace when length > 0:
                        buffer[--length] = '\0';
                        Console.Write("\b \b");
                        break;
                    default:
                        if (char.IsControl(key.KeyChar)) break;
                        if (length == buffer.Length)
                            throw new PasswordInputLimitException();
                        buffer[length++] = key.KeyChar;
                        Console.Write('*');
                        break;
                }
            }
        }
        finally
        {
            buffer.Clear();
            Console.WriteLine();
        }
    }

    private sealed class PasswordInputLimitException : Exception;
}
