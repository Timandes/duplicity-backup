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

class FatalSource(BaseException):
 pass

class GuardIOTests(unittest.TestCase):
 @unittest.skipUnless(Path('/proc/self/fd').is_dir(),'Linux descriptors required')
 def test_enumeration_and_payload_io_failures_are_fatal_not_skipped(self):
  import errno, io
  from unittest.mock import patch
  class FakePath:
   def __init__(self,name):self.name=os.fsencode(name);self.fileobj=None
   def setdata(self):pass
   def listdir(self):return []
   def open(self,mode='rb'):return open(self.name,mode)
   def set_from_stat(self):pass
  with tempfile.TemporaryDirectory() as tmp:
   root=Path(tmp);(root/'file').write_bytes(b'original');fd=os.open(root,os.O_RDONLY|os.O_DIRECTORY)
   try:
    def fatal(code):raise FatalSource(code)
    module.install(FakePath,os.fsencode(root),fd,lambda p:None,fatal)
    with patch.object(module.os,'listdir',side_effect=OSError(errno.EIO,'synthetic I/O')):
     with self.assertRaises(FatalSource):FakePath(root).listdir()
    real_file=io.FileIO
    class BrokenRead(real_file):
     def read(self,*args):raise OSError(errno.EIO,'synthetic I/O')
     def readinto(self,*args):raise OSError(errno.EIO,'synthetic I/O')
    with patch.object(module.io,'FileIO',BrokenRead):
     for method in ['read','readinto']:
      with FakePath(root/'file').open() as reader:
       with self.assertRaises(FatalSource):
        reader.read(1) if method=='read' else reader.readinto(bytearray(1))
   finally:os.close(fd)
