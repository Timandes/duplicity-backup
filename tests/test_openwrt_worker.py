import importlib.util
import json
import pathlib
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

MODULE = pathlib.Path(__file__).resolve().parents[1] / 'packages/runtime/app/worker/openwrt_worker.py'


class OpenWrtWorkerTests(unittest.TestCase):
    def worker(self):
        self.assertTrue(MODULE.exists(), 'SSH worker is required')
        spec = importlib.util.spec_from_file_location('openwrt_worker', MODULE)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def test_packaged_dispatch_works_with_safe_python_module_path(self):
        result = subprocess.run([sys.executable, '-P', '-s', str(MODULE.parent / 'gui_worker.py'), '--openwrt'], input='{}', text=True, capture_output=True)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(json.loads(result.stdout), {'error': 'invalid_openwrt_connection'})

    def fixture(self, running=False, fail_reload=False):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = pathlib.Path(temp.name)
        config = root / 'dhcp'
        config.write_text("config dhcp 'lan'\n option ignore '1'\n")
        uci = root / 'uci'
        uci.write_text('#!/bin/sh\nconfig="' + str(config) + '"\ncase "$*" in *changes*) exit 0;; *show*) echo dhcp.main=dnsmasq; exit 0;; *get*) exit 1;; esac\nwhile [ "$#" -gt 0 ]; do if [ "$1" = -c ]; then shift; config="$1/dhcp"; fi; shift; done\nprintf "package dhcp\\n\\n"; cat "$config"\n')
        uci.chmod(0o755)
        service = root / 'dnsmasq-service'
        service.write_text('#!/bin/sh\ncase "$1" in\nrunning) exit ' + ('0' if running else '1') + ';;\nenabled) exit 1;;\nreload) echo reload >> "' + str(root / 'reloads') + '"; ' + ('test -f "' + str(root / 'once') + '" || { touch "' + str(root / 'once') + '"; exit 1; }; ' if fail_reload else '') + 'exit 0;;\nesac\n')
        service.chmod(0o755)
        dnsmasq = root / 'dnsmasq'
        dnsmasq.write_text('#!/bin/sh\nexit 0\n')
        dnsmasq.chmod(0o755)
        release = root / 'openwrt_release'
        release.touch()
        (root / 'generated').mkdir()
        (root / 'generated/dnsmasq.conf.main').write_text('# fixture generated configuration\n')
        return root, config, uci, service, dnsmasq, release

    def execute(self, worker, fixture, operation, **kwargs):
        root, config, uci, service, dnsmasq, release = fixture
        script = worker.remote_script(operation, **kwargs)
        for old, new in [('/etc/config/dhcp', config), ('/etc/config/.duplicity-openwrt-lock', root / 'lock'), ('/etc/init.d/dnsmasq', service), ('/etc/openwrt_release', release), ('/sbin/uci', uci), ('/usr/sbin/dnsmasq', dnsmasq), ('/var/etc', root / 'generated')]:
            script = script.replace(old, str(new))
        if sys.platform == 'darwin':
            script = "sha256sum() { shasum -a 256 \"$@\"; }\n" + script
        return subprocess.run(['sh'], input=script, text=True, capture_output=True)

    def test_snapshot_is_read_only_and_explicitly_reports_stopped_service(self):
        worker = self.worker()
        fixture = self.fixture()
        before = fixture[1].read_bytes()
        result = self.execute(worker, fixture, 'snapshot')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        data = worker.parse_snapshot(result.stdout)
        self.assertEqual(data['text'], before.decode())
        self.assertFalse(data['running'])
        self.assertEqual(fixture[1].read_bytes(), before)
        self.assertFalse((fixture[0] / 'reloads').exists())

    def test_snapshot_requires_no_optional_encoding_utility(self):
        worker = self.worker()
        fixture = self.fixture()
        original = worker.remote_script
        worker.remote_script = lambda *args, **kwargs: 'base64() { return 127; }\nstat() { return 127; }\n' + original(*args, **kwargs)
        result = self.execute(worker, fixture, 'snapshot')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(worker.parse_snapshot(result.stdout)['text'], fixture[1].read_text())

    def test_apply_uses_checked_atomic_publication_and_never_starts_stopped_service(self):
        worker = self.worker()
        fixture = self.fixture()
        snapshot = worker.parse_snapshot(self.execute(worker, fixture, 'snapshot').stdout)
        candidate = "config domain\n option name 'nas.home'\n option ip '192.168.1.4'\n"
        result = self.execute(worker, fixture, 'apply', expected=snapshot['digest'], candidate=candidate, operation_id='a' * 32)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(fixture[1].read_text(), candidate)
        self.assertFalse((fixture[0] / 'reloads').exists())
        self.assertFalse((fixture[0] / 'lock').exists())

    def test_stale_configuration_or_existing_remote_lock_prevents_writes(self):
        worker = self.worker()
        fixture = self.fixture()
        before = fixture[1].read_bytes()
        result = self.execute(worker, fixture, 'apply', expected='0' * 64, candidate='changed', operation_id='b' * 32)
        self.assertIn('openwrt_target_changed', result.stdout)
        self.assertEqual(fixture[1].read_bytes(), before)
        (fixture[0] / 'lock').mkdir(exist_ok=True)
        result = self.execute(worker, fixture, 'apply', expected='0' * 64, candidate='changed', operation_id='b' * 32)
        self.assertIn('openwrt_recovery_required', result.stdout)
        self.assertEqual(fixture[1].read_bytes(), before)

    def test_reload_failure_restores_original_file_without_reporting_success(self):
        worker = self.worker()
        fixture = self.fixture(running=True, fail_reload=True)
        before = fixture[1].read_bytes()
        snapshot = worker.parse_snapshot(self.execute(worker, fixture, 'snapshot').stdout)
        result = self.execute(worker, fixture, 'apply', expected=snapshot['digest'], candidate='config domain\n', operation_id='c' * 32)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('openwrt_restore_rolled_back', result.stdout)
        self.assertEqual(fixture[1].read_bytes(), before)
        self.assertEqual((fixture[0] / 'reloads').read_text().count('reload'), 2)

    def test_reload_waits_for_asynchronous_service_readiness(self):
        worker = self.worker()
        fixture = self.fixture(running=True)
        pending = str(fixture[0] / 'pending')
        fixture[3].write_text('#!/bin/sh\ncase "$1" in\nrunning) if [ -e "' + pending + '" ]; then rm "' + pending + '"; exit 1; fi; exit 0;;\nenabled) exit 1;;\nreload) touch "' + pending + '"; exit 0;;\nesac\n')
        snapshot = worker.parse_snapshot(self.execute(worker, fixture, 'snapshot').stdout)
        result = self.execute(worker, fixture, 'apply', expected=snapshot['digest'], candidate='config domain\n', operation_id='d' * 32)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(fixture[1].read_text(), 'config domain\n')

    def test_apply_rejects_a_different_trusted_server_before_opening_a_channel(self):
        worker = self.worker()
        client = Mock()
        client.get_transport.return_value.get_remote_server_key.return_value.asbytes.return_value = b'other-device'
        with patch.object(worker, 'connect', return_value=client):
            with self.assertRaisesRegex(worker.WorkerError, '^openwrt_host_key_mismatch$'):
                worker.execute({'operation': 'apply', 'expected': '0' * 64, 'candidate': 'config domain\n', 'operationId': 'a' * 32, 'expectedFingerprint': 'SHA256:preview-device', 'connection': {'host': 'router.test', 'auth': 'password'}})
        client.get_transport.return_value.open_session.assert_not_called()
        client.close.assert_called_once()

    def test_candidate_transport_corruption_is_rejected_before_publication(self):
        worker = self.worker()
        fixture = self.fixture()
        before = fixture[1].read_bytes()
        snapshot = worker.parse_snapshot(self.execute(worker, fixture, 'snapshot').stdout)
        original = worker.remote_script
        worker.remote_script = lambda *a, **kw: original(*a, **kw).replace('# candidate marker', '# altered marker')
        result = self.execute(worker, fixture, 'apply', expected=snapshot['digest'], candidate='config domain\n# candidate marker\n', operation_id='e' * 32)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(fixture[1].read_bytes(), before)

    def test_running_service_requires_generated_configuration_for_each_instance(self):
        for generated in (None, 'other'):
            with self.subTest(generated=generated):
                worker = self.worker()
                fixture = self.fixture(running=True)
                before = fixture[1].read_bytes()
                (fixture[0] / 'generated/dnsmasq.conf.main').unlink()
                if generated:
                    (fixture[0] / ('generated/dnsmasq.conf.' + generated)).touch()
                snapshot = worker.parse_snapshot(self.execute(worker, fixture, 'snapshot').stdout)
                result = self.execute(worker, fixture, 'apply', expected=snapshot['digest'], candidate='config domain\n', operation_id='f' * 32)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(fixture[1].read_bytes(), before)

    def test_rollback_does_not_apply_pending_external_uci_changes(self):
        worker = self.worker()
        fixture = self.fixture(running=True, fail_reload=True)
        original = fixture[2].read_text()
        fixture[2].write_text(original.replace('*changes*) exit 0;', '*changes*) if [ -e "' + str(fixture[0] / 'once') + '" ]; then echo external-pending; fi; exit 0;'))
        snapshot = worker.parse_snapshot(self.execute(worker, fixture, 'snapshot').stdout)
        result = self.execute(worker, fixture, 'apply', expected=snapshot['digest'], candidate='config domain\n', operation_id='1' * 32)
        self.assertIn('openwrt_restore_uncertain', result.stdout)
        self.assertEqual(fixture[1].read_text(), 'config domain\n')
        self.assertTrue((fixture[0] / 'lock').is_dir())
        self.assertEqual((fixture[0] / 'reloads').read_text().count('reload'), 1)

    def test_rollback_material_is_prepared_before_the_last_publication_guard(self):
        worker = self.worker()
        fixture = self.fixture(running=True, fail_reload=True)
        original = worker.remote_script
        config = str(fixture[1])
        # Reproduce an external commit during a late rollback copy. An early
        # prepared copy removes this avoidable window instead of overwriting it.
        shim = '''cp() {
 command cp "$@" || return
 case "$*" in *before*rollback*)
  if [ "$(cat "$LOCK/state")" = preparing ]; then touch "''' + str(fixture[0] / 'early-prepared') + '''";
  else touch "''' + str(fixture[0] / 'external-commit') + '''"; printf '# external configuration\\n' > "''' + config + '''"; fi;;
 esac
}
'''
        worker.remote_script = lambda *a, **kw: shim + original(*a, **kw)
        snapshot = worker.parse_snapshot(self.execute(worker, fixture, 'snapshot').stdout)
        result = self.execute(worker, fixture, 'apply', expected=snapshot['digest'], candidate='config domain\n', operation_id='2' * 32)
        if (fixture[0] / 'external-commit').exists():
            self.assertIn('openwrt_restore_uncertain', result.stdout)
            self.assertEqual(fixture[1].read_text(), '# external configuration\n')
        else:
            self.assertTrue((fixture[0] / 'early-prepared').exists())
            self.assertIn('openwrt_restore_rolled_back', result.stdout)

    def test_native_export_must_match_the_validated_candidate(self):
        worker = self.worker()
        fixture = self.fixture(running=True)
        before = fixture[1].read_bytes()
        fixture[2].write_text(fixture[2].read_text() + '\nif [ -f "' + str(fixture[0] / 'lock/state') + '" ] && [ "$(cat "' + str(fixture[0] / 'lock/state') + '")" = published ]; then echo "# native interpretation differs"; fi\n')
        snapshot = worker.parse_snapshot(self.execute(worker, fixture, 'snapshot').stdout)
        result = self.execute(worker, fixture, 'apply', expected=snapshot['digest'], candidate='config domain\n', operation_id='3' * 32)
        self.assertIn('openwrt_restore_rolled_back', result.stdout)
        self.assertEqual(fixture[1].read_bytes(), before)

    def test_external_commit_during_final_native_export_is_not_reported_as_success(self):
        worker = self.worker()
        fixture = self.fixture()
        fixture[2].write_text(fixture[2].read_text() + '\nif [ -f "' + str(fixture[0] / 'lock/state') + '" ] && [ "$(cat "' + str(fixture[0] / 'lock/state') + '")" = published ]; then printf "# external commit\\n" > "' + str(fixture[1]) + '"; fi\n')
        snapshot = worker.parse_snapshot(self.execute(worker, fixture, 'snapshot').stdout)
        result = self.execute(worker, fixture, 'apply', expected=snapshot['digest'], candidate='config domain\n', operation_id='4' * 32)
        self.assertIn('openwrt_restore_uncertain', result.stdout)
        self.assertEqual(fixture[1].read_text(), '# external commit\n')
        self.assertTrue((fixture[0] / 'lock').is_dir())

    def test_running_anonymous_dnsmasq_instances_use_native_section_identifiers(self):
        worker = self.worker()
        fixture = self.fixture(running=True)
        (fixture[0] / 'generated/dnsmasq.conf.main').rename(fixture[0] / 'generated/dnsmasq.conf.cfg001')
        fixture[2].write_text(fixture[2].read_text().replace('*show*) echo dhcp.main=dnsmasq;', '*show*) case "$*" in *-X*) echo dhcp.cfg001=dnsmasq;; *) echo "dhcp.@dnsmasq[0]=dnsmasq";; esac;'))
        snapshot = worker.parse_snapshot(self.execute(worker, fixture, 'snapshot').stdout)
        result = self.execute(worker, fixture, 'apply', expected=snapshot['digest'], candidate='config domain\n', operation_id='5' * 32)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


if __name__ == '__main__':
    unittest.main()
