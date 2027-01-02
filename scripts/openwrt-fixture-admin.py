"""Only for the explicitly marked disposable OpenWrt acceptance VM."""
import importlib.util
import json
import pathlib
import sys

module_path = pathlib.Path(__file__).resolve().parents[1] / 'packages/runtime/app/worker/openwrt_worker.py'
spec = importlib.util.spec_from_file_location('fixture_ssh', module_path)
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)
request = json.load(sys.stdin)
commands = {
    'stop': '/etc/init.d/dnsmasq stop',
    'start': '/etc/init.d/dnsmasq start',
    'external-change': "printf '\n# fixture external change\n' >> /etc/config/dhcp",
    'lock': 'mkdir -m 700 /etc/config/.duplicity-openwrt-lock',
    'unlock': 'rmdir /etc/config/.duplicity-openwrt-lock',
    'fail-reload': r'''test ! -e /etc/init.d/dnsmasq.fixture-save
cp -p /etc/init.d/dnsmasq /etc/init.d/dnsmasq.fixture-save
grep -q '^reload_service()' /etc/init.d/dnsmasq
sed 's/^reload_service()/fixture_original_reload_service()/' /etc/init.d/dnsmasq > /tmp/dnsmasq-fixture
cat >> /tmp/dnsmasq-fixture <<'DB_RELOAD'
reload_service() {
 if [ ! -e /tmp/db-fixture-reload-failed ]; then touch /tmp/db-fixture-reload-failed; return 1; fi
 fixture_original_reload_service "$@"
}
DB_RELOAD
chmod 755 /tmp/dnsmasq-fixture
cp /tmp/dnsmasq-fixture /etc/init.d/dnsmasq''',
    'restore-reload': 'test -e /etc/init.d/dnsmasq.fixture-save && mv /etc/init.d/dnsmasq.fixture-save /etc/init.d/dnsmasq; rm -f /tmp/db-fixture-reload-failed /tmp/dnsmasq-fixture',
}
client = worker.connect(request['connection'], 30)
try:
    command = "set -eu; grep -q '^# duplicity-backup-isolated-fixture$' /etc/config/dhcp; " + commands[request['operation']]
    _, stdout, stderr = client.exec_command(command, timeout=30)
    data = stdout.read()
    stderr.read()
    if stdout.channel.recv_exit_status() != 0:
        raise RuntimeError('fixture administration failed')
    print(json.dumps({'ok': True}))
finally:
    client.close()
