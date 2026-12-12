using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace DealerSync.Infrastructure.Persistence.Identity;

public enum AdministratorBootstrapResult
{
    Created,
    AlreadyInitialized,
    InvalidUsername,
    InvalidPassword,
    PasswordMismatch,
    IdentityWriteRejected
}

public sealed class AdministratorBootstrap(
    DealerSyncIdentityDbContext database,
    UserManager<IdentityUser<Guid>> users,
    RoleManager<IdentityRole<Guid>> roles)
{
    public const string RoleName = "Administrator";
    public const int MaxUsernameLength = 256;
    public const int MaxPasswordLength = 256;

    public async Task<AdministratorBootstrapResult> InitializeAsync(
        string username, string password, string confirmation)
    {
        if (string.IsNullOrWhiteSpace(username) || username.Length > MaxUsernameLength ||
            username.Any(character => !users.Options.User.AllowedUserNameCharacters.Contains(character)))
            return AdministratorBootstrapResult.InvalidUsername;
        if (password.Length < users.Options.Password.RequiredLength || password.Length > MaxPasswordLength)
            return AdministratorBootstrapResult.InvalidPassword;
        if (!string.Equals(password, confirmation, StringComparison.Ordinal))
            return AdministratorBootstrapResult.PasswordMismatch;

        // The transaction reserves the singleton and includes all saves made by the Identity stores.
        // Another initializer waits for this transaction's outcome before its insert can succeed.
        await using var transaction = await database.Database.BeginTransactionAsync();
        var reserved = await database.Database.ExecuteSqlRawAsync(
            """
            INSERT INTO identity."AdministratorBootstrap" ("Id") VALUES (1)
            ON CONFLICT ("Id") DO NOTHING
            """);
        if (reserved == 0)
            return AdministratorBootstrapResult.AlreadyInitialized;

        var role = await roles.FindByNameAsync(RoleName);
        if (role is not null &&
            await database.Set<IdentityUserRole<Guid>>().AnyAsync(membership => membership.RoleId == role.Id))
            return AdministratorBootstrapResult.AlreadyInitialized;

        var user = new IdentityUser<Guid> { UserName = username };
        var creation = await users.CreateAsync(user, password);
        if (!creation.Succeeded)
            return creation.Errors.Any(error => error.Code is "InvalidUserName" or "DuplicateUserName")
                ? AdministratorBootstrapResult.InvalidUsername
                : AdministratorBootstrapResult.IdentityWriteRejected;

        if (role is null && !(await roles.CreateAsync(new IdentityRole<Guid>(RoleName))).Succeeded)
            return AdministratorBootstrapResult.IdentityWriteRejected;
        if (!(await users.AddToRoleAsync(user, RoleName)).Succeeded)
            return AdministratorBootstrapResult.IdentityWriteRejected;

        await transaction.CommitAsync();
        return AdministratorBootstrapResult.Created;
    }
}
