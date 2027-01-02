import importlib.util, os, tempfile, unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location('direct_source',Path(__file__).resolve().parents[1]/'packages/runtime/app/worker/direct_source.py')
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
class DirectSourceTests(unittest.TestCase):
 @unittest.skipUnless(os.name=='posix' and Path('/proc/self/fd').is_dir(),'Linux descriptors required')
 def test_guard_reads_original_and_rejects_link_swaps(self):
  with tempfile.TemporaryDirectory() as tmp:
   root=Path(tmp)/'source';root.mkdir();(root/'folder').mkdir();(root/'folder/file').write_text('original')
   seen=[];fd=os.open(root,os.O_RDONLY|os.O_DIRECTORY)
   guard=module.SourceGuard(os.fsencode(root),fd,lambda path:seen.append(os.fsdecode(path)))
   try:
    with guard.reader(os.fsencode(root/'folder/file')) as f:self.assertEqual(f.read(),b'original')
    self.assertIn(str(root/'folder/file'),seen)
    (root/'folder').rename(Path(tmp)/'outside');(root/'folder').symlink_to(Path(tmp)/'outside',target_is_directory=True)
    with self.assertRaises(module.SourceAccessError):guard.reader(os.fsencode(root/'folder/file'))
   finally:os.close(fd)
 @unittest.skipUnless(Path('/proc/self/fd').is_dir(),'Linux descriptors required')
 def test_guard_rejects_hardlinks_and_revoked_authorization(self):
  with tempfile.TemporaryDirectory() as tmp:
   root=Path(tmp);(root/'file').write_bytes(b'private');os.link(root/'file',root/'linked')
   fd=os.open(root,os.O_RDONLY|os.O_DIRECTORY)
   try:
    g=module.SourceGuard(os.fsencode(root),fd,lambda path:None)
    with self.assertRaises(module.SourceAccessError):g.reader(os.fsencode(root/'file'))
    g=module.SourceGuard(os.fsencode(root),fd,lambda path:(_ for _ in ()).throw(PermissionError()))
    with self.assertRaises(module.SourceAccessError):g.list(os.fsencode(root))
   finally:os.close(fd)
