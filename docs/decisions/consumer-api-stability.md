# Consumer API Stability

Related decisions: [API contract and compatibility policy](api-contract-policy.md),
[consumer runtime boundary](consumer-runtime-boundary.md)

## Context

Clients released apart from the server call the consumer API: paired devices,
native apps and separately hosted web apps. A person upgrades the server and
those clients at different times, so one server release meets several client
releases.

A repo-atomic change does not reach an installed client. A client author
needs to know which operations to build on, and a server contributor needs to
know which operations are free to change.

Most consumer operations serve the first-party web app and change with it.
Freezing all of them stalls contract cleanup. Promising none of them leaves an
independent client with nothing to rely on.

ROMD cannot enumerate its clients. A rule stated about the contract holds for
every client. A rule stated about one client holds for that client only.

## Terms

- **Independent client:** a client released on its own schedule, apart from
  the server release.
- **Boundary release:** a release that raises the major version. Before 1.0,
  a release that raises the minor version.
- **Incompatible change:** a change that can break a correct client of the
  previously published `consumer-v1` document.

## Decisions

### Two Stability Tiers

- Every operation in `consumer-v1` carries the `x-stability` extension with
  the value `stable` or `experimental`.
- An operation is experimental unless it is declared stable, because a
  promise is made by review and never by default.
- Stability covers the whole operation: its method and path, parameters,
  request body, documented responses and required scope.
- A schema reachable from a stable operation carries the stable guarantee,
  because clients parse the schema.
- The admin API has no tiers. It stays repo-atomic under the
  [API contract policy](api-contract-policy.md#first-party-audience-and-repo-atomic-compatibility).

### Compatibility Promise

- A stable operation changes incompatibly only in a boundary release.
- An incompatible change ships only after an earlier published document
  marked the affected operation, parameter or member `deprecated`. Why: a
  client author reads the warning in a release before the break arrives.
- An experimental operation changes or disappears in any release.
- Declaring an experimental operation stable is a compatible change.
  Returning a stable operation to experimental is an incompatible change.
- Independent clients build on stable operations. A client that calls an
  experimental operation accepts same-release pairing for that call.

### Incompatible And Compatible Changes

These changes to a stable operation are incompatible:

- removing the operation, or changing its method or path
- removing or renaming a response member, or changing its type, format or
  nullability
- removing a request member or parameter, adding a required one, or making an
  optional one required
- removing an enum value a request accepts, or narrowing any other accepted
  input
- changing a documented success status
- requiring a scope the operation did not require

These changes are compatible:

- adding an operation
- adding an optional request member or parameter
- adding a response member
- adding an enum value to a response

Clients ignore unknown response members and handle unknown response enum
values. Why: without that rule every addition is a break, and a stable
operation could never grow.

### Published Contract Per Release

- Every release publishes the committed `consumer-v1` document as the release
  asset `consumer-v1.json`.
- The release tag identifies a published document. The document's
  `info.version` does not.
- Compatibility is judged against the document published by the most recent
  release, because that is the newest contract an installed client was built
  against.

### Authorization Surface

- Device pairing, token refresh and revocation follow their standards at
  `POST /connect/device`, `POST /connect/token` and `POST /connect/revocation`.
  These routes and the public client ID `romd-community-device` carry the
  stable guarantee.
- The consumer scopes `romd:discovery`, `romd:library`, `romd:releases` and
  `romd:delivery` carry the stable guarantee. Removing a scope, or moving a
  stable operation to a different scope, is an incompatible change.

### No Named Clients

- ROMD's checks and release gates name no independent client and run no
  independent client's code. Why: a gate on one client couples the release to
  that client's toolchain and proves one pairing.
- An independent client's repository owns its compatibility with ROMD. It
  records the ROMD release it targets and tests against that release.

## Trade-offs

- **Stable operations constrain cleanup.** A stable operation keeps its shape
  until a boundary release, and a deprecated member stays for at least one
  release.
- **Shape is checked, behavior is reviewed.** A change that keeps the
  document's shape and alters its meaning reaches clients unless review
  catches it.
- **Breakage for a particular client surfaces late.** ROMD learns that a
  release broke one client when that client tests against the release.
- **Client authors read the marker.** One document carries both tiers, so a
  client author checks `x-stability` before building on an operation.

## Rejected Alternatives

- **Same-release pairing for every client.** Rejected: the person who
  upgrades the server cannot rebuild an independent client.
- **Stability for the whole consumer API.** Rejected: most operations serve
  the first-party web app and change with it.
- **Qualifying a release against a pinned client.** Rejected: it couples the
  release gate to one client's toolchain and proves one pairing.

## Guardrails

- **Tier marker.** An OpenAPI shape rule requires `x-stability` on every
  `consumer-v1` operation.
- **Stable inventory.** A Consumer Host test lists every stable operation. A
  stable operation missing from the list fails, so adding one takes review.
- **Compatibility gate.** The `openapi.consumer-compatibility` check runs
  `oasdiff` over the committed `consumer-v1` snapshot and the snapshot at the
  most recent release tag, scoped to the operations that release published
  as stable. It fails on an incompatible change to a stable operation, or to
  a schema reachable from one, unless the published document marks the
  affected element `deprecated`.
- **Gate rules.** A smoke check runs the pinned `oasdiff` over
  representative
  [incompatible and compatible changes](#incompatible-and-compatible-changes)
  and fails when its verdict differs from this record.
- **Publication.** Release publication attaches `consumer-v1.json`, and
  completion verifies it against the release commit.

Review enforces the boundary-release rule, behavior changes that keep the
document's shape, and the rule that no check names an independent client.
