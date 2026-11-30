"""Drive ROMD's device approval form and the standalone Ottercade Dart probe."""
import argparse
from contextlib import closing
import http.client
from html.parser import HTMLParser
from http.cookies import SimpleCookie
import ipaddress
import json
from pathlib import Path
import re
import socket
import ssl
import subprocess
import sys
from urllib.parse import urlencode, urlsplit

ROOT = Path(__file__).resolve().parents[2]
STAGES = ('discovery', 'device authorization', 'device redemption', 'session refresh', 'catalog search',
          'title releases', 'release access', 'release manifest', 'download', 'fixture SHA-256')
APPROVAL_FIELDS = {'__RequestVerificationToken', 'pairing_confirmation'}


class ApprovalFields(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.fields = {}

    def handle_starttag(self, tag, attributes):
        fields = dict(attributes)
        name = fields.get('name')
        if tag != 'input' or fields.get('type') != 'hidden' or name not in APPROVAL_FIELDS:
            return
        if name in self.fields or not fields.get('value'):
            raise ValueError('Invalid approval form field')
        self.fields[name] = fields['value']


class LoopbackHttpsConnection(http.client.HTTPSConnection):
    def __init__(self, origin, address, port, context):
        super().__init__(origin.hostname, origin.port, context=context, timeout=15)
        self.address, self.connect_port, self.context = address, port, context

    def connect(self):
        connection = socket.create_connection((self.address, self.connect_port), self.timeout)
        try:
            self.sock = self.context.wrap_socket(connection, server_hostname=self.host)
        except BaseException:
            connection.close()
            raise


def approve_device(inputs, user_code, login, password):
    origin = urlsplit(inputs['origin'])
    address, port = inputs.get('connectAddress'), inputs.get('connectPort')
    ca_file = inputs.get('caFile')
    try:
        if origin.scheme == 'https':
            context = ssl.create_default_context(cafile=ca_file)
            if address is None and port is None:
                connection = http.client.HTTPSConnection(origin.hostname, origin.port, context=context, timeout=15)
            else:
                if not ipaddress.ip_address(address).is_loopback or not 1 <= port <= 65535 or not ca_file:
                    raise ValueError('Invalid disposable HTTPS mapping')
                connection = LoopbackHttpsConnection(origin, address, port, context)
        elif origin.scheme == 'http' and address is None and port is None and (
                origin.hostname == 'localhost' or ipaddress.ip_address(origin.hostname).is_loopback):
            connection = http.client.HTTPConnection(origin.hostname, origin.port, timeout=15)
        else:
            raise ValueError('Invalid approval origin')
        with closing(connection):
            connection.request('GET', '/connect/verify?' + urlencode({'user_code': user_code}))
            response = connection.getresponse()
            if response.status != 200:
                raise ValueError('Approval form unavailable')
            cookies = SimpleCookie()
            for header, value in response.getheaders():
                if header.lower() == 'set-cookie':
                    cookies.load(value)
            form = ApprovalFields()
            limit = 64 * 1024
            data = response.read(limit + 1)
            if len(data) > limit:
                raise ValueError('Approval form is too large')
            form.feed(data.decode())
            if form.fields.keys() != APPROVAL_FIELDS or not cookies:
                raise ValueError('Approval form is incomplete')
            payload = urlencode(dict(form.fields, user_code=user_code, login=login, password=password))
            cookie = '; '.join(f'{item.key}={item.coded_value}' for item in cookies.values())
            connection.request('POST', '/connect/verify', body=payload, headers={
                'Content-Type': 'application/x-www-form-urlencoded', 'Cookie': cookie})
            response = connection.getresponse()
            # Successful OpenIddict device approval redirects to the portal.
            # The form can return 200 again when confirmation was not accepted.
            if response.status != 302 or response.getheader('Location') != '/':
                raise ValueError('Pairing was not approved')
    except (OSError, ValueError, TypeError, http.client.HTTPException) as error:
        raise RuntimeError(f'Ottercade smoke failed during device approval ({type(error).__name__})') from None


def invoke_probe(client_dir, action, inputs):
    try:
        result = subprocess.run(
            ['dart', '--packages=.dart_tool/package_config.json', 'tool/consumer_api_smoke.dart', action],
            cwd=client_dir, input=json.dumps(inputs), text=True, capture_output=True, timeout=180, check=False)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise RuntimeError(f'Ottercade smoke could not complete ({type(error).__name__})') from None
    if result.returncode:
        for stage in STAGES:
            if result.stderr.strip() == f'Ottercade smoke failed during {stage}.':
                raise RuntimeError(f'Ottercade smoke failed during {stage}')
        raise RuntimeError(f'Ottercade smoke failed (exit {result.returncode})')
    return result.stdout.strip()


def run_smoke(*, client_dir, origin, login, password, title, system_key, fixture_sha256,
              address=None, port=None, ca_file=None):
    if not isinstance(fixture_sha256, str) or not re.fullmatch('[0-9a-f]{64}', fixture_sha256):
        raise ValueError('Ottercade smoke requires a fixture SHA-256')
    inputs = dict(origin=origin, connectAddress=address, connectPort=port, caFile=str(ca_file) if ca_file else None,
                  title=title, systemKey=system_key, sha256=fixture_sha256)
    try:
        device = json.loads(invoke_probe(client_dir, 'begin', inputs))
        if (not isinstance(device, dict) or set(device) != {'serverInstanceId', 'deviceCode', 'userCode'}
                or any(not isinstance(value, str) or not value for value in device.values())):
            raise ValueError('Invalid device authorization record')
    except ValueError:
        raise RuntimeError('Ottercade smoke did not return a device authorization') from None
    approve_device(inputs, device.pop('userCode'), login, password)
    if invoke_probe(client_dir, 'verify', dict(inputs, **device)) != f'Ottercade smoke passed. Fixture SHA-256 {fixture_sha256}':
        raise RuntimeError('Ottercade smoke did not confirm the original fixture SHA-256')
    return fixture_sha256


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--client-dir', type=Path, default=ROOT / 'clients/romd_console')
    args = parser.parse_args()
    try:
        config = json.load(sys.stdin)
        digest = run_smoke(client_dir=args.client_dir.resolve(), origin=config['origin'], login=config['login'],
                           password=config['password'], title=config['title'], system_key=config['systemKey'],
                           fixture_sha256=config['sha256'], address=config.get('connectAddress'),
                           port=config.get('connectPort'), ca_file=config.get('caFile'))
    except RuntimeError as error:
        parser.exit(1, f'{error}\n')
    except (ValueError, KeyError, TypeError, AttributeError):
        parser.exit(2, 'Invalid Ottercade smoke input\n')
    print(f'Ottercade smoke passed. Fixture SHA-256 {digest}')


if __name__ == '__main__':
    main()
