"""Bounded SSH transport. Configuration is data; remote programs are fixed."""
import base64
import hashlib
import io
import json
import re
import sys
import time

LIMIT = 4 * 1024 * 1024


class WorkerError(Exception):
    pass


COMMON = r'''
set -eu
umask 077
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
CONFIG=/etc/config/dhcp
LOCK=/etc/config/.duplicity-openwrt-lock
SERVICE=/etc/init.d/dnsmasq
UCI=/sbin/uci
DNSMASQ=/usr/sbin/dnsmasq
fail() { printf 'DB_ERROR %s\n' "$1"; exit 1; }
hash() { sha256sum "$1" | cut -d ' ' -f 1; }
unchanged() {
 [ -f "$CONFIG" ] && [ ! -L "$CONFIG" ] && [ "$(ls -dn "$CONFIG" | awk '{print $2}')" = 1 ] || return 1
 pending=$("$UCI" changes dhcp) || return 1
 [ -z "$pending" ] && [ "$(hash "$CONFIG")" = "$1" ]
}
service_configuration() {
 instances=$("$UCI" -q -X show dhcp) || return 1
 found=0
 for instance in $(printf '%s\n' "$instances" | sed -n 's/^dhcp\.\([^.=]*\)=dnsmasq$/\1/p'); do
  disabled=$("$UCI" -q get "dhcp.$instance.disabled" 2>/dev/null || :)
  case "$disabled" in 1|on|true|yes|enabled) continue;; esac
  conf="/var/etc/dnsmasq.conf.$instance"
  [ -s "$conf" ] || return 1
  "$DNSMASQ" --test --conf-file="$conf" >/dev/null 2>&1 || return 1
  found=1
 done
 [ "$found" = 1 ]
}
wait_running() {
 attempts=0
 while ! "$SERVICE" running >/dev/null 2>&1; do
  attempts=$((attempts + 1))
  [ "$attempts" -lt 50 ] || return 1
  sleep 0.1
 done
}
check() {
 [ -f /etc/openwrt_release ] && [ -x "$UCI" ] && [ -x "$DNSMASQ" ] && [ -x "$SERVICE" ] || fail openwrt_unsupported
 [ -f "$CONFIG" ] && [ ! -L "$CONFIG" ] || fail unsafe_path
 [ "$(ls -dn "$CONFIG" | awk '{print $2}')" = 1 ] || fail unsafe_path
 [ "$(wc -c < "$CONFIG")" -le 4194304 ] || fail size_limit
 changes=$("$UCI" changes dhcp) || fail openwrt_unsupported
 [ -z "$changes" ] || fail openwrt_uncommitted_changes
 parsed=$("$UCI" -q export dhcp) || fail invalid_openwrt_configuration
 case "$parsed" in 'package dhcp'*) :;; *) fail invalid_openwrt_configuration;; esac
}
check
'''

SNAPSHOT = r'''
[ ! -e "$LOCK" ] || fail openwrt_recovery_required
before=$(hash "$CONFIG")
running=0; "$SERVICE" running >/dev/null 2>&1 && running=1
enabled=0; "$SERVICE" enabled >/dev/null 2>&1 && enabled=1
size=$(wc -c < "$CONFIG")
release=$(sed -n 's/^DISTRIB_RELEASE=//p' /etc/openwrt_release | tr -d "\042\047" | head -c 256)
printf 'DB_OPENWRT_V1\n%s\n%s\n%s\n%s\n%s\n' "$before" "$running" "$enabled" "$size" "$release"
cat "$CONFIG"
check
[ "$(hash "$CONFIG")" = "$before" ] || fail openwrt_target_changed
'''

APPLY = r'''
[ ! -e "$LOCK" ] || fail openwrt_recovery_required
mkdir -m 700 "$LOCK" 2>/dev/null || fail openwrt_recovery_required
published=0
cleanup() { if [ "$published" = 0 ]; then rm -rf "$LOCK"; fi; }
trap cleanup EXIT
printf '%s\n' 'OPERATION_ID' > "$LOCK/operation"
printf 'preparing\n' > "$LOCK/state"
[ "$(hash "$CONFIG")" = 'EXPECTED_DIGEST' ] || fail openwrt_target_changed
cp -p "$CONFIG" "$LOCK/before"
cp -p "$CONFIG" "$LOCK/candidate"
cat <<'CANDIDATE_DELIMITER' | head -c CANDIDATE_LENGTH > "$LOCK/candidate"
CANDIDATE_TEXT
CANDIDATE_DELIMITER
desired='CANDIDATE_DIGEST'
[ "$(hash "$LOCK/candidate")" = "$desired" ] || fail invalid_openwrt_configuration
mkdir -m 700 "$LOCK/check"
cp "$LOCK/candidate" "$LOCK/check/dhcp"
"$UCI" -c "$LOCK/check" -t "$LOCK/check" export dhcp > "$LOCK/canonical" 2>/dev/null || fail invalid_openwrt_configuration
grep -q '^package dhcp$' "$LOCK/canonical" || fail invalid_openwrt_configuration
running=0; "$SERVICE" running >/dev/null 2>&1 && running=1
enabled=0; "$SERVICE" enabled >/dev/null 2>&1 && enabled=1
[ "$running" != 1 ] || service_configuration || fail openwrt_unsupported
# Prepare and verify rollback material before the final publication guard.
cp -p "$LOCK/before" "$LOCK/rollback"
[ "$(hash "$LOCK/rollback")" = 'EXPECTED_DIGEST' ] || fail openwrt_target_changed
check
unchanged 'EXPECTED_DIGEST' || fail openwrt_target_changed
# From publication onward a dropped SSH channel must not interrupt verification
# or make a future run overwrite an unresolved operation.
trap '' HUP INT TERM PIPE
published=1
printf 'publishing\n' > "$LOCK/state"
mv "$LOCK/candidate" "$CONFIG"
printf 'published\n' > "$LOCK/state"
valid=1
if [ "$running" = 1 ]; then
 "$SERVICE" reload >/dev/null 2>&1 || valid=0
 if [ "$valid" = 1 ]; then
  wait_running || valid=0
  service_configuration || valid=0
 fi
fi
now_enabled=0; "$SERVICE" enabled >/dev/null 2>&1 && now_enabled=1
[ "$now_enabled" = "$enabled" ] || valid=0
[ "$(hash "$CONFIG")" = "$desired" ] || fail openwrt_restore_uncertain
"$UCI" -q export dhcp > "$LOCK/actual" 2>/dev/null || valid=0
[ "$(hash "$LOCK/actual")" = "$(hash "$LOCK/canonical")" ] || valid=0
if [ "$valid" != 1 ]; then
 printf 'rolling-back\n' > "$LOCK/state"
 unchanged "$desired" || fail openwrt_restore_uncertain
 mv "$LOCK/rollback" "$CONFIG"
 if [ "$running" = 1 ]; then
  "$SERVICE" reload >/dev/null 2>&1 || fail openwrt_rollback_failed
  wait_running || fail openwrt_rollback_failed
  service_configuration || fail openwrt_rollback_failed
 fi
 unchanged 'EXPECTED_DIGEST' || fail openwrt_rollback_failed
 published=0
 fail openwrt_restore_rolled_back
fi
unchanged "$desired" || fail openwrt_restore_uncertain
printf 'verified\n' > "$LOCK/state"
published=0
printf 'DB_APPLIED_V1\n%s\n' "$running"
'''


def remote_script(operation, expected=None, candidate=None, operation_id=None):
    if operation == 'snapshot':
        return COMMON + SNAPSHOT
    if operation != 'apply' or not re.fullmatch(r'[a-f0-9]{64}', expected or '') or not re.fullmatch(r'[a-f0-9]{32}', operation_id or ''):
        raise WorkerError('invalid_openwrt_configuration')
    if not isinstance(candidate, str) or len(candidate.encode()) > LIMIT or '\x00' in candidate:
        raise WorkerError('size_limit')
    delimiter = 'DB_CANDIDATE_' + operation_id
    while delimiter in candidate.splitlines():
        delimiter += 'X'
    return COMMON + APPLY.replace('OPERATION_ID', operation_id).replace('EXPECTED_DIGEST', expected).replace('CANDIDATE_DELIMITER', delimiter).replace('CANDIDATE_LENGTH', str(len(candidate.encode()))).replace('CANDIDATE_DIGEST', hashlib.sha256(candidate.encode()).hexdigest()).replace('CANDIDATE_TEXT', candidate)


def parse_snapshot(output):
    lines = output.split('\n', 6)
    if len(lines) != 7 or lines[0] != 'DB_OPENWRT_V1' or not re.fullmatch(r'[a-f0-9]{64}', lines[1]) or lines[2] not in ('0', '1') or lines[3] not in ('0', '1') or not lines[4].strip().isdigit():
        raise WorkerError('openwrt_unsupported')
    try:
        raw = lines[6].encode('utf-8')
        if len(raw) != int(lines[4]) or len(raw) > LIMIT or hashlib.sha256(raw).hexdigest() != lines[1]:
            raise ValueError()
        return {'text': raw.decode('utf-8'), 'digest': lines[1], 'running': lines[2] == '1', 'enabled': lines[3] == '1', 'origin': {'release': lines[5]}}
    except (ValueError, UnicodeError):
        raise WorkerError('invalid_openwrt_configuration') from None


def connect(connection, timeout):
    import paramiko

    class RejectUnknown(paramiko.MissingHostKeyPolicy):
        def missing_host_key(self, client, hostname, key):
            raise WorkerError('openwrt_host_key_mismatch')

    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(RejectUnknown())
    try:
        for line in connection['knownHosts'].splitlines():
            if not line.strip() or line.lstrip().startswith('#'):
                continue
            entry = paramiko.hostkeys.HostKeyEntry.from_line(line)
            if entry is None:
                raise ValueError()
            for hostname in entry.hostnames:
                client.get_host_keys().add(hostname, entry.key.get_name(), entry.key)
        arguments = {'hostname': connection['host'], 'port': connection.get('port', 22), 'username': 'root', 'allow_agent': False, 'look_for_keys': False, 'timeout': min(timeout, 15), 'auth_timeout': min(timeout, 15), 'banner_timeout': min(timeout, 15)}
        if connection['auth'] == 'password':
            arguments['password'] = connection['password']
        else:
            key = None
            for name in ('Ed25519Key', 'RSAKey', 'ECDSAKey'):
                try:
                    key = getattr(paramiko, name).from_private_key(io.StringIO(connection['privateKey']), password=connection.get('passphrase'))
                    break
                except (paramiko.SSHException, ValueError):
                    continue
            if key is None:
                raise WorkerError('openwrt_auth_failed')
            arguments['pkey'] = key
        client.connect(**arguments)
        return client
    except WorkerError:
        client.close()
        raise
    except paramiko.BadHostKeyException:
        client.close()
        raise WorkerError('openwrt_host_key_mismatch') from None
    except paramiko.AuthenticationException:
        client.close()
        raise WorkerError('openwrt_auth_failed') from None
    except Exception:
        client.close()
        raise WorkerError('openwrt_connection_failed') from None


def execute(request):
    connection = request.get('connection', {})
    if connection.get('username', 'root') != 'root' or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9.:-]{0,252}', connection.get('host', '')) or connection.get('auth') not in ('password', 'private-key'):
        raise WorkerError('invalid_openwrt_connection')
    timeout = max(1, min(float(request.get('timeoutSeconds', 60)), 300))
    operation = request.get('operation')
    script = remote_script(operation, request.get('expected'), request.get('candidate'), request.get('operationId'))
    client = connect(connection, timeout)
    try:
        transport = client.get_transport()
        fingerprint = 'SHA256:' + base64.b64encode(hashlib.sha256(transport.get_remote_server_key().asbytes()).digest()).decode().rstrip('=')
        if operation == 'apply' and request.get('expectedFingerprint') != fingerprint:
            raise WorkerError('openwrt_host_key_mismatch')
        channel = transport.open_session(timeout=min(timeout, 15))
        channel.settimeout(timeout)
        channel.exec_command('/bin/sh -s')
        channel.sendall(script.encode())
        channel.shutdown_write()
        output = bytearray()
        received = 0
        end = time.monotonic() + timeout
        while True:
            while channel.recv_ready():
                chunk = channel.recv(65536)
                received += len(chunk)
                if received > 8 * LIMIT:
                    raise WorkerError('size_limit')
                output.extend(chunk)
            while channel.recv_stderr_ready():
                received += len(channel.recv_stderr(65536))
                if received > 8 * LIMIT:
                    raise WorkerError('size_limit')
            if channel.exit_status_ready() and not channel.recv_ready() and not channel.recv_stderr_ready():
                break
            if time.monotonic() > end:
                raise WorkerError('openwrt_restore_uncertain' if operation == 'apply' else 'openwrt_connection_failed')
            time.sleep(0.01)
        result = output.decode('utf-8')
        error = re.search(r'^DB_ERROR ([a-z_]+)$', result, re.M)
        if error:
            raise WorkerError(error.group(1))
        if channel.recv_exit_status() != 0:
            raise WorkerError('openwrt_restore_uncertain' if operation == 'apply' else 'openwrt_connection_failed')
        if operation == 'snapshot':
            return {**parse_snapshot(result), 'fingerprint': fingerprint}
        if result not in ('DB_APPLIED_V1\n0\n', 'DB_APPLIED_V1\n1\n'):
            raise WorkerError('openwrt_restore_uncertain')
        return {'applied': True, 'running': result.endswith('1\n')}
    except WorkerError:
        raise
    except Exception:
        raise WorkerError('openwrt_restore_uncertain' if operation == 'apply' else 'openwrt_connection_failed') from None
    finally:
        client.close()


def main():
    try:
        raw = sys.stdin.buffer.read(16 * 1024 * 1024 + 1)
        if len(raw) > 16 * 1024 * 1024:
            raise WorkerError('size_limit')
        request = json.loads(raw)
        result = execute(request)
        print(json.dumps({'result': result}, separators=(',', ':')))
    except WorkerError as error:
        print(json.dumps({'error': str(error)}, separators=(',', ':')))
        return 1
    except Exception:
        print('{"error":"openwrt_connection_failed"}')
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
