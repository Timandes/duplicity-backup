import importlib.util,json,tempfile,unittest
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('build_fpk',ROOT/'scripts/build-fpk.py');module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
class PackagingTests(unittest.TestCase):
 def test_native_helpers_must_be_linux_x86_64(self):
  with tempfile.TemporaryDirectory() as temp:
   path=Path(temp)/'helper';path.write_bytes(b'not ELF')
   with self.assertRaises(ValueError):module.verify_native(path)
 def test_production_dependencies_exclude_build_tools(self):
  names=module.production_packages(ROOT/'package-lock.json')
  self.assertIn('node_modules/express',names);self.assertNotIn('node_modules/vite',names);self.assertNotIn('node_modules/esbuild',names)
 def test_package_runtime_has_no_rclone_input(self):
  lock=json.loads((ROOT/'upstream/runtime-amd64.lock.json').read_text());self.assertFalse(any('rclone' in a['name'] for a in lock['artifacts']))
if __name__=='__main__':unittest.main()
