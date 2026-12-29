"""GUI-only strict collection validation for the locked duplicity 3.2.2 runtime.

The ordinary duplicity command is unchanged. The GUI must never offer incomplete
sets or let --time silently fall back to another point. Audit remote manifests
in the same CollectionsStatus object used by the restore process.
"""
import os
import runpy
from duplicity import config, dup_collections, errors, log

_original = dup_collections.CollectionsStatus.set_values

def strict_collections(self, *args, **kwargs):
    result = _original(self, *args, **kwargs)
    if config.action not in ("collection-status", "restore"):
        return result
    if self.incomplete_backup_sets or self.missing_difftar_sets:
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
runpy.run_module("duplicity", run_name="__main__")
