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

Future<void> main() async {
  final _Inputs inputs;
  final _SmokeHttpOverrides http;
  try {
    inputs = _Inputs.parse(await stdin.transform(utf8.decoder).join());
    http = _SmokeHttpOverrides(inputs);
  } on Object {
    stderr.writeln('Invalid smoke input. See docs/development.md.');
    exitCode = 2;
    return;
  }

  await HttpOverrides.runWithHttpOverrides(() => _smoke(inputs), http);
}

Future<void> _smoke(_Inputs inputs) async {
  final origin = inputs.origin;
  final discovery = HttpServerDiscoveryApiClient(consumerApiOrigin: origin);
  final consumer = RomdConsumerApiClient(consumerApiOrigin: origin);
  final access = HttpReleaseAccessApiClient(consumerApiOrigin: origin);
  final manifests = HttpReleaseManifestApiClient(consumerApiOrigin: origin);
  final downloads = HttpDownloadClient();
  final browser = HttpClient();

  var stage = 'discovery';
  try {
    final discovered = await discovery.discover();
    if (discovered is! ServerDiscoverySuccess) {
      throw const _SmokeFailure();
    }
    final instance = discovered.serverInstanceId;

    stage = 'device authorization';
    final device = await consumer.requestDeviceAuthorization();
    if (device is! DeviceAuthorizationSuccess) {
      throw const _SmokeFailure();
    }

    stage = 'device approval';
    await _approveDevice(
      browser,
      inputs,
      device.authorization,
    ).timeout(_requestTimeout);

    stage = 'device redemption';
    final redeemed = await consumer.redeemDeviceCode(
      deviceCode: device.authorization.deviceCode,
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
    browser.close(force: true);
  }
}

Future<void> _approveDevice(
  HttpClient browser,
  _Inputs inputs,
  DeviceAuthorization device,
) async {
  final verify = inputs.origin.resolve('/connect/verify');
  final advertised = device.verificationUri;
  if (advertised != verify) {
    throw const _SmokeFailure();
  }

  // Drive the disposable user's verification form with a separate cookie jar.
  // The app's production clients still own every device-side protocol request.
  final get = await browser.getUrl(
    verify.replace(queryParameters: {'user_code': device.userCode}),
  );
  get.followRedirects = false;
  final form = await get.close();
  if (form.statusCode != HttpStatus.ok) {
    throw const _SmokeFailure();
  }
  final cookies = form.cookies;
  final markup = await form.transform(utf8.decoder).join();
  final post = await browser.postUrl(verify);
  post.followRedirects = false;
  post.cookies.addAll(cookies);
  post.headers.set(
    HttpHeaders.contentTypeHeader,
    'application/x-www-form-urlencoded',
  );
  post.write(
    Uri(
      queryParameters: {
        'user_code': device.userCode,
        '__RequestVerificationToken': _formToken(
          markup,
          '__RequestVerificationToken',
        ),
        'pairing_confirmation': _formToken(markup, 'pairing_confirmation'),
        'login': inputs.login,
        'password': inputs.password,
      },
    ).query,
  );
  final approved = await post.close();
  if (approved.statusCode != HttpStatus.ok &&
      approved.statusCode != HttpStatus.found &&
      approved.statusCode != HttpStatus.seeOther) {
    throw const _SmokeFailure();
  }
  await approved.drain<void>();
}

String _formToken(String markup, String name) {
  final value = RegExp(
    '<input type="hidden" name="$name" value="([A-Za-z0-9_-]+)">',
  ).firstMatch(markup)?.group(1);
  if (value == null) throw const _SmokeFailure();
  return value;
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
    required this.login,
    required this.password,
    required this.title,
    required this.systemKey,
    required this.expectedHash,
    this.caFile,
    this.connectAddress,
    this.connectPort,
  });

  final Uri origin;
  final String login;
  final String password;
  final String title;
  final String systemKey;
  final String expectedHash;
  final String? caFile;
  final InternetAddress? connectAddress;
  final int? connectPort;

  factory _Inputs.parse(String json) {
    final value = jsonDecode(json);
    if (value
        case final Map<String, Object?> fields &&
            {
              'origin': final String origin,
              'login': final String login,
              'password': final String password,
              'title': final String title,
              'systemKey': final String systemKey,
              'sha256': final String hash,
            }
        when login.isNotEmpty &&
            password.isNotEmpty &&
            title.trim().isNotEmpty &&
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
        login: login,
        password: password,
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
