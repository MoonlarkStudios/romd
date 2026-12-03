# Run your own ROMD server

ROMD runs on one Linux server with Docker Compose: PostgreSQL 18, one worker,
the admin and consumer portals, and an isolated browser player. You manage the
server, storage, HTTPS ingress, and backups. People using your library need only
their account and a browser; Ottercade is an optional, experimental console app.

## Choose your starting point

| What you are doing | Read this |
| --- | --- |
| Installing a packaged server | [Quick start](production-deployment.md#quick-start) |
| Trying ROMD from source | [Development setup](../development/getting-started.md) (Docker or rootless Podman) |
| Understanding settings and defaults | [Configuration reference](configuration.md) |
| Adding your first games and people | [Your first library](../features/first-library.md) |
| Upgrading an installation | [Upgrade procedure](production-deployment.md#upgrade) and that release's notes |
| Protecting or recovering your server | [Backup and restore](production-deployment.md#backup-and-restore) |
| Managing disc conversion or recovery | [Media processing](media-processing.md) |

## Which release to install

For a new server, use the latest stable release from
[GitHub Releases](https://github.com/MoonlarkStudios/romd/releases). Choose a
prerelease to evaluate a release candidate. Published bundles are immutable
and qualified for installation, browser playback, restart, and backup and
restore on **Linux amd64 with Docker Compose**. For another architecture,
see [source development](../development/getting-started.md).

For an existing server, check the target release's notes for the exact
stable starting version qualified for an in-place upgrade. For other
starting versions, use new database and data volumes and keep the old
installation and its backups for recovery.

## Installation path

1. Check the [prerequisites](production-deployment.md#prerequisites-and-configuration):
   a Linux amd64 host with Docker and Compose v2.25+ on local ext4/btrfs storage.
2. Download and checksum-verify a versioned deployment bundle following
   [release artifacts](production-deployment.md#release-artifacts). Keep the
   bundle files together.
3. Configure `.env` as shown in the [quick start](production-deployment.md#quick-start)
   (the hostname devices use and the first admin account). The
   [built-in ingress](production-deployment.md#built-in-ingress) serves HTTPS on
   your LAN; overlays cover custom domains, an existing reverse proxy, and
   Cloudflare Tunnel.
4. Run [Fresh installation](production-deployment.md#fresh-installation) and
   verify sign-in and a small import through your actual ingress.
5. Sign in to the admin portal and build [your first library](../features/first-library.md).
6. Schedule off-host backups and rehearse [restore](production-deployment.md#backup-and-restore).

The development stack uses separate credentials, ports, and storage; see
[development setup](../development/getting-started.md) when running from a checkout.
