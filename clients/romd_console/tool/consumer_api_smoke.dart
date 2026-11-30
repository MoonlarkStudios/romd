import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:romd_console/src/data/consumer_api_client.dart';
import 'package:romd_console/src/data/release_access_api_client.dart';
import 'package:romd_console/src/data/release_manifest_api_client.dart';
import 'package:romd_console/src/data/server_discovery_api_client.dart';
import 'package:romd_console/src/domain/consumer_account.dart';
import 'package:romd_console/src/domain/device_authorization.dart';
import 'package:romd_console/src/domain/release_access.dart';
import 'package:romd_console/src/domain/romd_public_id.dart';
import 'package:romd_console/src/domain/server_bound_release_manifest.dart';
import 'package:romd_console/src/domain/system_key.dart';
import 'package:romd_console/src/play/content/data/download_client.dart';

const _requestTimeout = Duration(seconds: 15);
const _maximumFixtureBytes = 16 * 1024 * 1024;

// The parent ROMD fixture runner owns the interactive verification form.
Future<void> main(List<String> args) async {
  final _Inputs inputs;
  final _SmokeHttpOverrides http;
  final Map<String, Object?> message;
  try {
    if (args.length != 1 ||
        (args.single != 'begin' && args.single != 'verify')) {
      throw const FormatException('Expected begin or verify');
    }
    final decoded = jsonDecode(await stdin.transform(utf8.decoder).join());
    if (decoded is! Map<String, Object?>) {
      throw const FormatException('Expected object');
    }
    message = decoded;
    inputs = _Inputs.parse(message);
    http = _SmokeHttpOverrides(inputs);
  } on Object {
    stderr.writeln('Invalid smoke input. See docs/development.md.');
    exitCode = 2;
    return;
  }

  await HttpOverrides.runWithHttpOverrides(
    () => _smoke(inputs, begin: args.single == 'begin', message: message),
    http,
  );
}

Future<void> _smoke(
  _Inputs inputs, {
  required bool begin,
  required Map<String, Object?> message,
}) async {
  final origin = inputs.origin;
  final discovery = HttpServerDiscoveryApiClient(consumerApiOrigin: origin);
  final consumer = RomdConsumerApiClient(consumerApiOrigin: origin);
  final access = HttpReleaseAccessApiClient(consumerApiOrigin: origin);
  final manifests = HttpReleaseManifestApiClient(consumerApiOrigin: origin);
  final downloads = HttpDownloadClient();

  var stage = 'discovery';
  try {
    final discovered = await discovery.discover();
    if (discovered is! ServerDiscoverySuccess) {
      throw const _SmokeFailure();
    }
    final instance = discovered.serverInstanceId;

    if (begin) {
      stage = 'device authorization';
      final device = await consumer.requestDeviceAuthorization();
      if (device is! DeviceAuthorizationSuccess ||
          device.authorization.verificationUri !=
              origin.resolve('/connect/verify')) {
        throw const _SmokeFailure();
      }
      // This record goes to the parent harness's private pipe.
      stdout.writeln(
        jsonEncode({
          'serverInstanceId': instance.value,
          'deviceCode': device.authorization.deviceCode,
          'userCode': device.authorization.userCode,
        }),
      );
      return;
    }

    if (message['serverInstanceId'] != instance.value) {
      throw const _SmokeFailure();
    }
    stage = 'device redemption';
    final redeemed = await consumer.redeemDeviceCode(
      deviceCode: message['deviceCode'] as String,
    );
    if (redeemed is! DeviceTokenSuccess) {
      throw const _SmokeFailure();
    }

    stage = 'session refresh';
    final refreshed = await consumer.refreshSession(
      refreshToken: redeemed.session.refreshToken,
    );
    if (refreshed is! ConsumerLoginSuccess ||
        refreshed.session.account.id != redeemed.session.account.id) {
      throw const _SmokeFailure();
    }
    final token = refreshed.session.token;

    stage = 'catalog search';
    final catalog = await consumer.searchCatalog(
      accessToken: token,
      query: inputs.title,
      platformId: inputs.systemKey,
    );
    final matches = catalog.items.where(
      (game) =>
          game.title == inputs.title && game.platformId == inputs.systemKey,
    );
    if (catalog.hasNextPage || matches.length != 1) {
      throw const _SmokeFailure();
    }
    final game = matches.single;

    stage = 'title releases';
    final detail = await consumer.getTitle(
      accessToken: token,
      titleId: game.id,
    );
    final titleId = RomdPublicId.tryParse(detail.id);
    final releaseId = RomdPublicId.tryParse(detail.defaultReleaseId);
    if (titleId == null ||
        releaseId == null ||
        detail.platformId != inputs.systemKey ||
        game.defaultReleaseId != releaseId.value ||
        !detail.releases.any((release) => release.id == releaseId.value)) {
      throw const _SmokeFailure();
    }

    stage = 'release access';
    final decision = await access.getReleaseAccess(
      accessToken: token,
      expectedServerInstanceId: instance,
      releaseId: releaseId,
      expectedTitleId: titleId,
    );
    if (decision is! ReleaseAccessSuccess ||
        decision.decision is! ReleaseAccessAllowed) {
      throw const _SmokeFailure();
    }

    stage = 'release manifest';
    final result = await manifests.getReleaseManifest(
      accessToken: token,
      expectedServerInstanceId: instance,
      releaseId: releaseId,
      expectedTitleId: titleId,
      expectedSystemKey: inputs.systemKey,
    );
    if (result is! ReleaseManifestSuccess ||
        !result.manifest.isComplete ||
        !result.manifest.isDeliveryComplete ||
        result.manifest.items.length != 1) {
      throw const _SmokeFailure();
    }
    final item = result.manifest.items.single;
    final grant = item.contentGrant;
    if (!item.isAvailable ||
        grant == null ||
        item.sizeBytes <= 0 ||
        item.sizeBytes > _maximumFixtureBytes) {
      throw const _SmokeFailure();
    }

    stage = 'download';
    final directory = await Directory.systemTemp.createTemp('ottercade-smoke-');
    try {
      final destination = File.fromUri(directory.uri.resolve('fixture'));
      final transfer = StreamIterator(
        downloads.download(
          url: grant.downloadUrl,
          destination: destination,
          maximumBytes: item.sizeBytes,
        ),
      );
      try {
        // Bound the whole transfer, including a server that trickles bytes.
        final elapsed = Stopwatch()..start();
        while (await transfer.moveNext().timeout(
          _requestTimeout - elapsed.elapsed,
        )) {}
      } finally {
        await transfer.cancel();
      }

      stage = 'fixture SHA-256';
      final digest = await sha256.bind(destination.openRead()).single;
      if (await destination.length() != item.sizeBytes ||
          digest.toString() != inputs.expectedHash ||
          digest.toString() != item.sha256) {
        throw const _SmokeFailure();
      }
    } finally {
      await directory.delete(recursive: true);
    }
    stdout.writeln(
      'Ottercade smoke passed. Fixture SHA-256 ${inputs.expectedHash}',
    );
  } on Object {
    // Transport exceptions and response bodies can contain grant URLs or secrets.
    stderr.writeln('Ottercade smoke failed during $stage.');
    exitCode = 1;
  } finally {
    discovery.close();
    consumer.close();
    access.close();
    manifests.close();
    downloads.close();
  }
}

final class _SmokeFailure implements Exception {
  const _SmokeFailure();
}

final class _SmokeHttpOverrides extends HttpOverrides {
  _SmokeHttpOverrides(this.inputs)
    : _context = inputs.caFile == null
          ? null
          : (SecurityContext()..setTrustedCertificates(inputs.caFile!));

  final _Inputs inputs;
  final SecurityContext? _context;

  @override
  HttpClient createHttpClient(SecurityContext? context) {
    final client = super.createHttpClient(context ?? _context)
      ..findProxy = null;
    final address = inputs.connectAddress;
    if (address != null) {
      client.connectionFactory = (url, proxyHost, proxyPort) async {
        if (url.origin != inputs.origin.origin) {
          throw const SocketException('Unexpected fixture origin');
        }
        // Keep the public origin for HTTP routing and TLS hostname verification.
        final tcp = await Socket.startConnect(address, inputs.connectPort!);
        Socket? connected;
        return ConnectionTask.fromSocket(
          tcp.socket.then((socket) {
            connected = socket;
            return SecureSocket.secure(
              socket,
              host: url.host,
              context: _context,
            );
          }),
          () {
            tcp.cancel();
            connected?.destroy();
          },
        );
      };
    }
    return client;
  }
}

final class _Inputs {
  const _Inputs({
    required this.origin,
    required this.title,
    required this.systemKey,
    required this.expectedHash,
    this.caFile,
    this.connectAddress,
    this.connectPort,
  });

  final Uri origin;
  final String title;
  final String systemKey;
  final String expectedHash;
  final String? caFile;
  final InternetAddress? connectAddress;
  final int? connectPort;

  factory _Inputs.parse(Map<String, Object?> fields) {
    if (fields
        case {
          'origin': final String origin,
          'title': final String title,
          'systemKey': final String systemKey,
          'sha256': final String hash,
        }
        when title.trim().isNotEmpty &&
            isSystemKey(systemKey) &&
            RegExp(r'^[0-9a-f]{64}$').hasMatch(hash)) {
      final uri = Uri.parse(origin);
      final loopback =
          uri.host == 'localhost' ||
          (InternetAddress.tryParse(uri.host)?.isLoopback ?? false);
      if (uri.host.isEmpty ||
          uri.userInfo.isNotEmpty ||
          uri.hasQuery ||
          uri.hasFragment ||
          (uri.path.isNotEmpty && uri.path != '/') ||
          (uri.scheme != 'https' && !(uri.scheme == 'http' && loopback))) {
        throw const FormatException('Expected an HTTPS or loopback origin');
      }

      final caFile = fields['caFile'] as String?;
      final address = fields['connectAddress'] as String?;
      final port = fields['connectPort'] as int?;
      final connectAddress = address == null
          ? null
          : InternetAddress.tryParse(address);
      if ((address == null) != (port == null) ||
          (address != null &&
              (uri.scheme != 'https' ||
                  caFile == null ||
                  connectAddress?.isLoopback != true ||
                  port! < 1 ||
                  port > 65535))) {
        throw const FormatException(
          'Expected a private CA and loopback HTTPS target',
        );
      }
      return _Inputs(
        origin: uri,
        title: title,
        systemKey: systemKey,
        expectedHash: hash,
        caFile: caFile,
        connectAddress: connectAddress,
        connectPort: port,
      );
    }
    throw const FormatException('Incomplete smoke input');
  }
}
