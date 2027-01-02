"""GUI-only strict collection validation for the locked duplicity 3.2.2 runtime.

The ordinary duplicity command is unchanged. The GUI must never offer incomplete
sets or let --time silently fall back to another point. Audit remote manifests
in the same CollectionsStatus object used by the restore process.
"""
import os
import json
import hashlib
import runpy
import sys
if sys.argv[1:] == ['--openwrt']:
    import importlib.util
    from pathlib import Path
    spec = importlib.util.spec_from_file_location('openwrt_worker', Path(__file__).with_name('openwrt_worker.py'))
    worker = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(worker)
    sys.exit(worker.main())
from duplicity import config, dup_collections, dup_main, dup_time, errors, log

# Direct sources use FD6 and a private per-read authorization channel on FD7.
# The original canonical pathname stays in manifests and incremental identity.
if os.environ.get("DB_DIRECT_SOURCE"):
    import sys
    sys.path.insert(0, os.path.dirname(__file__))
    from direct_source import install
    from duplicity import path as source_path
    def authorize_source(actual):
        os.write(7, (json.dumps({"path": os.fsdecode(actual)}) + "\n").encode())
        if os.read(7, 1) != b"1":
            raise errors.FatalError("authorization_required", log.ErrorCode.user_error)
    def fatal_source(code):
        log.FatalError(code, log.ErrorCode.user_error)
    install(source_path.Path, os.environ["DB_DIRECT_SOURCE"], 6, authorize_source, fatal_source)
    os.write(7, b'{"ready":"source-guard"}\n')

_warn = log.Warn
def strict_warning(message, code=1, *args, **kwargs):
    if code in (8, 9, 10, 12, 13) and (os.environ.get("DB_DIRECT_SOURCE") or config.action == "restore"):
        log.FatalError("filesystem_denied", log.ErrorCode.user_error)
    return _warn(message, code, *args, **kwargs)
log.Warn = strict_warning

_original = dup_collections.CollectionsStatus.set_values

def strict_collections(self, *args, **kwargs):
    result = _original(self, *args, **kwargs)
    if config.action not in ("collection-status", "restore", "remove-all-but-n-full", "remove-older-than"):
        return result
    if self.incomplete_backup_sets or self.missing_difftar_sets or (config.action.startswith("remove-") and self.orphaned_backup_sets):
        raise errors.FatalError("invalid_collections", log.ErrorCode.user_error)
    if config.gpg_profile and os.environ.get("PASSPHRASE") is not None:
        config.gpg_profile.passphrase = os.environ["PASSPHRASE"]
    found = False
    for chain in self.all_backup_chains:
        for backup_set in chain.get_all_sets():
            if not backup_set.remote_manifest_name:
                raise errors.FatalError("invalid_collections", log.ErrorCode.user_error)
            try:
                manifest = backup_set.get_remote_manifest()
                expected = set(manifest.volume_info_dict)
                actual = set(backup_set.volume_name_dict)
                if not expected or expected != actual or expected != set(range(1, len(expected) + 1)):
                    raise ValueError("missing or unexpected volumes")
            except Exception:
                raise errors.FatalError("invalid_collections", log.ErrorCode.user_error)
            if backup_set.get_time() == config.restore_time:
                found = True
    if config.action == "restore" and not found:
        raise errors.FatalError("snapshot_not_allowed", log.ErrorCode.user_error)
    dup_collections.PrintCollectionStatus(self, True)
    return result

dup_collections.CollectionsStatus.set_values = strict_collections
_remove_old = dup_main.remove_old

def audited_remove_old(col_stats, action):
    # Use Duplicity's own dependency-aware chain selection. Never duplicate its
    # retention algorithm in the web application or parse translated messages.
    selected = col_stats.get_chains_older_than(config.remove_time)
    stamp = dup_time.timetostring
    points = sorted(stamp(s.get_time()) for c in col_stats.all_backup_chains for s in c.get_all_sets())
    chains = [{"id": stamp(c.start_time), "points": [stamp(s.get_time()) for s in c.get_all_sets()]} for c in selected]
    if points and any(points[-1] in c["points"] for c in chains):
        raise errors.FatalError("invalid_collections", log.ErrorCode.user_error)
    frame = {"version": 1, "chains": chains, "points": points}
    encoded = json.dumps(frame, separators=(",", ":")).encode()
    expected = os.environ.get("DB_RETENTION_EXPECTED")
    if expected and hashlib.sha256(encoded).hexdigest() != expected:
        raise errors.FatalError("retention_changed", log.ErrorCode.user_error)
    os.write(3, b"DB_RETENTION_V1 " + encoded + b"\n")
    return _remove_old(col_stats, action)

dup_main.remove_old = audited_remove_old
runpy.run_module("duplicity", run_name="__main__")
