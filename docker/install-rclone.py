"""Install only the verified official rclone executable, with its license."""
import hashlib
import json
from pathlib import Path
import zipfile
lock = json.loads(Path('docker/rclone.lock.json').read_text())
archive = Path('inputs') / lock['filename']
if hashlib.sha256(archive.read_bytes()).hexdigest() != lock['sha256']:
    raise SystemExit('rclone SHA-256 mismatch')
with zipfile.ZipFile(archive) as z:
    prefix = 'rclone-v' + lock['version'] + '-linux-amd64/'
    Path('/usr/bin/rclone').write_bytes(z.read(prefix + 'rclone'))
    Path('/usr/bin/rclone').chmod(0o755)
    docs = Path('/opt/duplicity/app/licenses/rclone')
    docs.mkdir(parents=True, exist_ok=True)
    for name in ['README.txt', 'rclone.1']:
        if prefix + name in z.namelist():
            (docs / name).write_bytes(z.read(prefix + name))
    (docs / 'COPYING').write_bytes(Path('licenses/rclone-COPYING').read_bytes())
    (docs / 'source.json').write_text(json.dumps(lock, indent=2))
