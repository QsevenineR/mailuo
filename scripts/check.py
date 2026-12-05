"""Check public sources and smoke-test the unpacked deployment artifact offline."""
import ast
import subprocess
import sys
import tempfile
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
for path in sorted(ROOT.joinpath("backend").glob("*.py")):
    ast.parse(path.read_text(encoding="utf-8-sig"), filename=str(path))
subprocess.run([sys.executable, str(ROOT / "scripts/build.py")], check=True)
with tempfile.TemporaryDirectory() as directory, ZipFile(ROOT / "dist/mailuo.zip") as package:
    package.extractall(directory)
    for path in sorted(Path(directory).glob("*.js")):
        subprocess.run(["node", "--check", str(path)], check=True)
    subprocess.run(["node", str(ROOT / "tests/smoke.js"), directory], check=True)
print("Package and offline smoke checks passed.")
