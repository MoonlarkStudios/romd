using Romd.Admin.Application.Users.Queries.GetAccountSessions;
using Romd.Contracts.Common.Models;
using System.Reflection;
using ErrorOr;
using Romd.Admin.Application.Users.Commands.AccountSecurity;
using Romd.Admin.Application.Users.Queries.GetAccountSecurity;
using Romd.Admin.Application.Users.Queries.GetAdminAudit;
using Romd.Admin.Application.Users.Queries.GetLibraryAccountAccess;
using Romd.Admin.Application.Users.Queries.GetUserDirectory;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Http.Metadata;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using NSubstitute;
using Romd.Admin.Application.Users;
using Romd.Admin.Application.Users.Commands.AssignDefaultLibraryToUsers;
using Romd.Admin.Application.Users.Commands.ChangeLibraryAccess;
using Romd.Admin.Application.Users.Queries.GetUserLibraryAccess;
using Romd.Admin.Application.Users.Commands.AssignUserRole;
using Romd.Admin.Application.Users.Commands.CreateUser;
using Romd.Admin.Application.Users.Commands.DeleteUser;
using Romd.Admin.Application.Users.Commands.UpdateUser;
using Romd.Admin.Application.Users.Queries.GetUserById;
using Romd.Admin.Application.Users.Queries.ListUsers;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Ids;
using Romd.Contracts.Management.Users;
using Romd.Host.Endpoints;
using Romd.Host.Authorization;
using Shouldly;
using Xunit;

namespace Romd.Hosting.IntegrationTests.Endpoints;

public sealed class UserEndpointsTests
{
    private static readonly ManagedUser User = new(
        Guid.Parse("11111111-1111-1111-1111-111111111111"),
        "user@example.com",
        ["User"],
        7,
        new DateTimeOffset(2026, 8, 18, 12, 0, 0, TimeSpan.Zero),
        null);

    [Fact]
    public async Task GetDirectory_DelegatesAllFiltersAndContinuationAndPreservesPage()
    {
        var handler = Substitute.For<IQueryHandler<GetUserDirectoryQuery, Page<User>>>();
        var page = new Page<User>
        {
            Items = [new User(User.Id, User.Email, User.Roles, IdCoder.Encode(7), User.CreatedAt, User.UpdatedAt)],
            NextCursor = "opaque-next",
            HasNextPage = true
        };
        handler.HandleAsync(Arg.Any<GetUserDirectoryQuery>(), Arg.Any<CancellationToken>())
            .Returns(ErrorOrFactory.From(page));

        var result = await InvokeAsync("GetDirectory", "curator", "Admin", "Active", IdCoder.Encode(7),
            "opaque-before", handler, CancellationToken.None, 1);

        result.ShouldBeOfType<Ok<Page<User>>>().Value.ShouldBeSameAs(page);
        await handler.Received(1).HandleAsync(Arg.Is<GetUserDirectoryQuery>(query =>
            query.Search == "curator" && query.Role == "Admin" && query.Status == "Active" &&
            query.LibraryId == IdCoder.Encode(7) && query.Cursor == "opaque-before" && query.Limit == 1),
            Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task Create_ValidRequest_DelegatesAndPreservesCreatedContract()
    {
        var handler = Substitute.For<ICommandHandler<CreateUserCommand, ManagedUser>>();
        handler.HandleAsync(Arg.Any<CreateUserCommand>(), Arg.Any<CancellationToken>())
            .Returns(ErrorOrFactory.From(User));

        var result = await InvokeAsync(
            "Create",
            new CreateUserRequest("user@example.com", "Password123", "User", IdCoder.Encode(7)),
            handler,
            CancellationToken.None);

        var created = result.ShouldBeOfType<Created<User>>();
        created.Location.ShouldBe($"/api/users/{User.Id}");
        created.Value.ShouldNotBeNull();
        created.Value.LibraryId.ShouldBe(IdCoder.Encode(7));
        await handler.Received(1).HandleAsync(
            Arg.Is<CreateUserCommand>(command =>
                command.Email == "user@example.com"
                && command.Password == "Password123"
                && command.Role == "User"
                && command.LibraryId == IdCoder.Encode(7)),
            Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task Create_MissingFields_PreservesExactFieldDictionaryWithoutDispatch()
    {
        var handler = Substitute.For<ICommandHandler<CreateUserCommand, ManagedUser>>();

        var result = await InvokeAsync(
            "Create",
            new CreateUserRequest("", "", "User"),
            handler,
            CancellationToken.None);

        var problem = result.ShouldBeAssignableTo<IValueHttpResult<Microsoft.AspNetCore.Mvc.ProblemDetails>>();
        problem.Value.ShouldNotBeNull();
        problem.Value!.Extensions[ProblemResults.ErrorCodeExtensionName].ShouldBe("Users.MissingRequiredFields");
        var fields = problem.Value.Extensions[ProblemResults.ErrorsExtensionName]!
            .ShouldBeAssignableTo<IReadOnlyDictionary<string, string[]>>();
        fields.Count.ShouldBe(2);
        fields["email"].ShouldBe(["Email is required."]);
        fields["password"].ShouldBe(["Password is required."]);
        await handler.DidNotReceiveWithAnyArgs().HandleAsync(default!, default);
    }

    [Theory]
    [InlineData("Update")]
    [InlineData("AssignRole")]
    [InlineData("ChangeLibraryAccess")]
    public async Task UserMutation_NotFound_ReturnsContextFreeProblem404(string endpoint)
    {
        IResult result = endpoint switch
        {
            "Update" => await InvokeWithNotFoundAsync<UpdateUserCommand, ManagedUser>(
                endpoint,
                User.Id,
                new UpdateUserRequest("new@example.com", null)),
            "AssignRole" => await InvokeWithNotFoundAsync<AssignUserRoleCommand, ManagedUser>(
                endpoint,
                User.Id,
                new AssignRoleRequest("Manager")),
            _ => await InvokeWithNotFoundAsync<ChangeLibraryAccessCommand, UserLibraryAccess>(
                endpoint,
                User.Id,
                new ChangeLibraryAccessRequest(LibraryAccessAction.Add, "test"))
        };

        AssertNotFoundProblem(result);
    }

    [Fact]
    public async Task Delete_NotFound_ReturnsContextFreeProblem404()
    {
        var handler = Substitute.For<ICommandHandler<DeleteUserCommand, Deleted>>();
        handler.HandleAsync(Arg.Any<DeleteUserCommand>(), Arg.Any<CancellationToken>())
            .Returns(UserErrors.NotFound());

        var result = await InvokeAsync("Delete", User.Id, handler, CancellationToken.None);

        AssertNotFoundProblem(result);
    }

    [Fact]
    public async Task GetById_NotFound_ReturnsContextFreeProblem404()
    {
        var handler = Substitute.For<IQueryHandler<GetUserByIdQuery, ManagedUser>>();
        handler.HandleAsync(Arg.Any<GetUserByIdQuery>(), Arg.Any<CancellationToken>())
            .Returns(UserErrors.NotFound());

        var result = await InvokeAsync("GetById", User.Id, new DefaultHttpContext(), handler, CancellationToken.None);

        AssertNotFoundProblem(result);
    }

    [Fact]
    public async Task ChangeLibraryAccess_MissingIfMatch_Returns428WithoutAssignment()
    {
        var handler = Substitute.For<ICommandHandler<ChangeLibraryAccessCommand, UserLibraryAccess>>();
        var result = await InvokeAsync("ChangeLibraryAccess", User.Id, new ChangeLibraryAccessRequest(LibraryAccessAction.Add, "test"), new DefaultHttpContext(),
            handler, CancellationToken.None);

        result.ShouldBeAssignableTo<IStatusCodeHttpResult>().StatusCode.ShouldBe(StatusCodes.Status428PreconditionRequired);
        await handler.DidNotReceive().HandleAsync(Arg.Any<ChangeLibraryAccessCommand>(), Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task ChangeLibraryAccess_InvalidId_PreservesLibraryFieldKey()
    {
        var handler = Substitute.For<ICommandHandler<ChangeLibraryAccessCommand, UserLibraryAccess>>();
        handler.HandleAsync(Arg.Any<ChangeLibraryAccessCommand>(), Arg.Any<CancellationToken>())
            .Returns(UserErrors.InvalidLibraryId("bad"));

        var result = await InvokeAsync(
            "ChangeLibraryAccess",
            User.Id,
            new ChangeLibraryAccessRequest(LibraryAccessAction.Add, "bad"),
            AssignmentContext(),
            handler,
            CancellationToken.None);

        var problem = result.ShouldBeAssignableTo<IValueHttpResult<Microsoft.AspNetCore.Mvc.ProblemDetails>>();
        problem.Value.ShouldNotBeNull();
        var fields = problem.Value!.Extensions[ProblemResults.ErrorsExtensionName]!
            .ShouldBeAssignableTo<IReadOnlyDictionary<string, string[]>>();
        fields.Keys.ShouldBe(["libraryId"]);
    }

    [Fact]
    public async Task ChangeLibraryAccess_UnknownLibrary_Returns400KeyedByLibraryField()
    {
        var handler = Substitute.For<ICommandHandler<ChangeLibraryAccessCommand, UserLibraryAccess>>();
        handler.HandleAsync(Arg.Any<ChangeLibraryAccessCommand>(), Arg.Any<CancellationToken>())
            .Returns(UserErrors.LibraryNotFound());

        var result = await InvokeAsync(
            "ChangeLibraryAccess",
            User.Id,
            new ChangeLibraryAccessRequest(LibraryAccessAction.Add, "unknown"),
            AssignmentContext(),
            handler,
            CancellationToken.None);

        var problem = result.ShouldBeAssignableTo<IValueHttpResult<Microsoft.AspNetCore.Mvc.ProblemDetails>>().Value;
        problem.ShouldNotBeNull();
        problem.Status.ShouldBe(StatusCodes.Status400BadRequest);
        problem.Detail.ShouldBe("Library not found.");
        problem.Extensions[ProblemResults.ErrorCodeExtensionName].ShouldBe("Users.LibraryNotFound");
        problem.Extensions[ProblemResults.ErrorsExtensionName]
            .ShouldBeAssignableTo<IReadOnlyDictionary<string, string[]>>()!["libraryId"].ShouldBe(["Library not found."]);
    }

    [Fact]
    public async Task AssignRole_InvalidRole_PreservesRoleFieldKey()
    {
        var handler = Substitute.For<ICommandHandler<AssignUserRoleCommand, ManagedUser>>();
        handler.HandleAsync(Arg.Any<AssignUserRoleCommand>(), Arg.Any<CancellationToken>())
            .Returns(UserErrors.InvalidRole("bad"));

        var result = await InvokeAsync(
            "AssignRole",
            User.Id,
            new AssignRoleRequest("bad"),
            handler,
            CancellationToken.None);

        var problem = result.ShouldBeAssignableTo<IValueHttpResult<Microsoft.AspNetCore.Mvc.ProblemDetails>>();
        problem.Value.ShouldNotBeNull();
        var fields = problem.Value!.Extensions[ProblemResults.ErrorsExtensionName]!
            .ShouldBeAssignableTo<IReadOnlyDictionary<string, string[]>>();
        fields.Keys.ShouldBe(["role"]);
    }

    [Fact]
    public async Task RouteMetadata_PreservesCanonicalMethodsNamesAuthorizationStatusesAndProblem404s()
    {
        var builder = WebApplication.CreateBuilder();
        RegisterRouteDependencies(builder.Services);
        await using var app = builder.Build();
        app.MapUserEndpoints();
        var endpoints = ((IEndpointRouteBuilder)app).DataSources
            .SelectMany(source => source.Endpoints)
            .OfType<RouteEndpoint>()
            .ToList();

        EndpointExpectation[] expected =
        [
            new("", "GET", "ListUsers", [200, 400]),
            new("{userId}", "GET", "GetUser", [200, 404]),
            new("", "POST", "CreateUser", [201, 400, 409]),
            new("{userId}", "PUT", "UpdateUser", [200, 400, 404]),
            new("{userId}", "DELETE", "DeleteUser", [204, 404, 409]),
            new("{userId}/role", "PUT", "AssignUserRole", [200, 400, 404]),
            new("{userId}/library-access", "GET", "GetUserLibraryAccess", [200, 404]),
            new("{userId}/library-access", "PATCH", "ChangeLibraryAccess", [200, 400, 404, 409, 412, 428]),
            new("{userId}/library/access", "GET", "GetLibraryAccountAccess", [200, 404]),
            new("assign-default-library", "POST", "AssignDefaultLibraryToUsers", [200, 400, 409])
        ];

        endpoints.Count.ShouldBe(expected.Length + 9);
        foreach (var name in new[] { "GetAccountSecurity", "ListAccountLinks", "ListAccountSessions", "CreateAccountLink", "DeleteAccountLink", "ReplaceAccountSuspension", "DeleteAccountSessions", "ListAuditEvents" })
        {
            endpoints.Single(endpoint => endpoint.Metadata.GetMetadata<IEndpointNameMetadata>()?.EndpointName == name)
                .Metadata.GetOrderedMetadata<IAuthorizeData>().Select(metadata => metadata.Policy)
                .ShouldContain(AuthorizationPolicies.RequireAdmin);
        }
        endpoints.Single(endpoint => endpoint.Metadata.GetMetadata<IEndpointNameMetadata>()?.EndpointName == "RedeemAccountLink")
            .Metadata.GetMetadata<IAllowAnonymous>().ShouldNotBeNull();
        foreach (var item in expected)
        {
            var endpoint = endpoints.Single(candidate =>
                NormalizeRoute(candidate.RoutePattern.RawText) == NormalizeRoute($"/users/{item.Route}")
                && candidate.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods.Contains(item.HttpMethod) == true);
            endpoint.Metadata.GetMetadata<IEndpointNameMetadata>()?.EndpointName.ShouldBe(item.Name);
            endpoint.Metadata.GetOrderedMetadata<IAuthorizeData>()
                .Select(metadata => metadata.Policy)
                .ShouldContain(AuthorizationPolicies.RequireAdmin);
            endpoint.Metadata.GetOrderedMetadata<IProducesResponseTypeMetadata>()
                .Select(metadata => metadata.StatusCode)
                .Order()
                .ShouldBe(item.StatusCodes.Order());
        }

        foreach (var endpoint in endpoints.Where(endpoint => endpoint.Metadata
                     .GetOrderedMetadata<IProducesResponseTypeMetadata>()
                     .Any(metadata => metadata.StatusCode == StatusCodes.Status404NotFound)))
        {
            var metadata = endpoint.Metadata.GetOrderedMetadata<IProducesResponseTypeMetadata>()
                .Single(item => item.StatusCode == StatusCodes.Status404NotFound);
            metadata.Type.ShouldBe(typeof(Microsoft.AspNetCore.Mvc.ProblemDetails));
            metadata.ContentTypes.ShouldBe(["application/problem+json"]);
        }
    }

    [Fact]
    public void EndpointDelegates_HaveOnlyTransportValuesMatchingHandlerAndCancellationToken()
    {
        AssertParameters("GetDirectory", typeof(string), typeof(string), typeof(string), typeof(string), typeof(string),
            typeof(IQueryHandler<GetUserDirectoryQuery, Page<User>>), typeof(CancellationToken), typeof(int));
        AssertParameters("GetById", typeof(Guid), typeof(HttpContext), typeof(IQueryHandler<GetUserByIdQuery, ManagedUser>), typeof(CancellationToken));
        AssertParameters("Create", typeof(CreateUserRequest), typeof(ICommandHandler<CreateUserCommand, ManagedUser>), typeof(CancellationToken));
        AssertParameters("Update", typeof(Guid), typeof(UpdateUserRequest), typeof(ICommandHandler<UpdateUserCommand, ManagedUser>), typeof(CancellationToken));
        AssertParameters("Delete", typeof(Guid), typeof(ICommandHandler<DeleteUserCommand, Deleted>), typeof(CancellationToken));
        AssertParameters("AssignRole", typeof(Guid), typeof(AssignRoleRequest), typeof(ICommandHandler<AssignUserRoleCommand, ManagedUser>), typeof(CancellationToken));
        AssertParameters("GetLibraryAccess", typeof(Guid), typeof(HttpContext), typeof(IQueryHandler<GetUserLibraryAccessQuery, UserLibraryAccess>), typeof(CancellationToken));
        AssertParameters("ChangeLibraryAccess", typeof(Guid), typeof(ChangeLibraryAccessRequest), typeof(HttpContext), typeof(ICommandHandler<ChangeLibraryAccessCommand, UserLibraryAccess>), typeof(CancellationToken));
        AssertParameters("AssignDefaultLibrary", typeof(AssignDefaultLibraryRequest), typeof(ICommandHandler<AssignDefaultLibraryToUsersCommand, int>), typeof(CancellationToken));
    }

    private static async Task<IResult> InvokeWithNotFoundAsync<TCommand, TResult>(
        string method,
        Guid userId,
        object request)
        where TCommand : ICommand<TResult>
    {
        var handler = Substitute.For<ICommandHandler<TCommand, TResult>>();
        handler.HandleAsync(Arg.Any<TCommand>(), Arg.Any<CancellationToken>())
            .Returns(UserErrors.NotFound());
        return method == "ChangeLibraryAccess"
            ? await InvokeAsync(method, userId, request, AssignmentContext(), handler, CancellationToken.None)
            : await InvokeAsync(method, userId, request, handler, CancellationToken.None);
    }

    private static HttpContext AssignmentContext()
    {
        var context = new DefaultHttpContext();
        context.Request.Headers.IfMatch = "\"current-assignment\"";
        return context;
    }

    private static void AssertNotFoundProblem(IResult result)
    {
        result.ShouldBeAssignableTo<IStatusCodeHttpResult>().StatusCode.ShouldBe(StatusCodes.Status404NotFound);
        var problem = result.ShouldBeAssignableTo<IValueHttpResult<Microsoft.AspNetCore.Mvc.ProblemDetails>>().Value;
        problem.ShouldNotBeNull();
        problem.Status.ShouldBe(StatusCodes.Status404NotFound);
        var detail = problem.Detail.ShouldNotBeNull();
        detail.ShouldBe("User not found.");
        problem.Extensions[ProblemResults.ErrorCodeExtensionName].ShouldBe("Users.NotFound");
        problem.Extensions.ShouldNotContainKey(ProblemResults.ErrorsExtensionName);
        detail.ShouldNotContain(User.Id.ToString());
    }

    private static void AssertParameters(string methodName, params Type[] expected)
    {
        var method = typeof(UserEndpoints).GetMethod(methodName, BindingFlags.NonPublic | BindingFlags.Static);
        method.ShouldNotBeNull();
        method.GetParameters().Select(parameter => parameter.ParameterType).ShouldBe(expected);
    }

    private static async Task<IResult> InvokeAsync(string methodName, params object?[] arguments)
    {
        var method = typeof(UserEndpoints).GetMethod(methodName, BindingFlags.NonPublic | BindingFlags.Static);
        method.ShouldNotBeNull();
        var task = method.Invoke(null, arguments);
        return await task.ShouldBeOfType<Task<IResult>>();
    }

    private static string NormalizeRoute(string? route) =>
        "/" + (route ?? string.Empty).Trim('/');

    private static void RegisterRouteDependencies(IServiceCollection services)
    {
        services.AddScoped(_ => Substitute.For<IQueryHandler<GetUserDirectoryQuery, Page<User>>>());
        services.AddScoped(_ => Substitute.For<IQueryHandler<GetAccountSessionsQuery, Page<AccountSession>>>());
        services.AddScoped(_ => Substitute.For<IAccountLifecycle>());
        services.AddScoped(_ => Substitute.For<IQueryHandler<GetAccountSecurityQuery, AccountSecurity>>());
        services.AddScoped(_ => Substitute.For<IQueryHandler<GetAdminAuditQuery, Page<AdminAuditEvent>>>());
        services.AddScoped(_ => Substitute.For<ICommandHandler<IssueAccountLinkCommand, IssuedAccountLink>>());
        services.AddScoped(_ => Substitute.For<ICommandHandler<RedeemAccountLinkCommand, Success>>());
        services.AddScoped(_ => Substitute.For<ICommandHandler<RevokeAccountLinkCommand, Success>>());
        services.AddScoped(_ => Substitute.For<ICommandHandler<RevokeAccountSessionsCommand, Success>>());
        services.AddScoped(_ => Substitute.For<ICommandHandler<SetAccountSuspensionCommand, Success>>());
        services.AddScoped(_ => Substitute.For<IQueryHandler<ListUsersQuery, IReadOnlyList<ManagedUser>>>());
        services.AddScoped(_ => Substitute.For<IQueryHandler<GetUserByIdQuery, ManagedUser>>());
        services.AddScoped(_ => Substitute.For<IQueryHandler<GetUserLibraryAccessQuery, UserLibraryAccess>>());
        services.AddScoped(_ => Substitute.For<IQueryHandler<GetLibraryAccountAccessQuery, LibraryAccountAccess>>());
        services.AddScoped(_ => Substitute.For<ICommandHandler<CreateUserCommand, ManagedUser>>());
        services.AddScoped(_ => Substitute.For<ICommandHandler<UpdateUserCommand, ManagedUser>>());
        services.AddScoped(_ => Substitute.For<ICommandHandler<DeleteUserCommand, Deleted>>());
        services.AddScoped(_ => Substitute.For<ICommandHandler<AssignUserRoleCommand, ManagedUser>>());
        services.AddScoped(_ => Substitute.For<ICommandHandler<ChangeLibraryAccessCommand, UserLibraryAccess>>());
        services.AddScoped(_ => Substitute.For<ICommandHandler<AssignDefaultLibraryToUsersCommand, int>>());
    }

    private sealed record EndpointExpectation(
        string Route,
        string HttpMethod,
        string Name,
        int[] StatusCodes);
}
