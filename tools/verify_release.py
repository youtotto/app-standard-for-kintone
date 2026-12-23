"""Offline verification of a built GitHub release, using only Python 3.10+ and Node 22+."""
from hashlib import sha256
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from zipfile import ZipFile

from package import FILES, ROOT, SKILL, ZIP_NAME, build


def check(condition, reason):
    if not condition:
        raise ValueError(reason)


def read(path):
    return path.read_text(encoding="utf-8")


def run_tests(directory):
    # Tests import their local skill. The second run has only the ZIP content plus tests.
    result = subprocess.run(["node", "--test", "--test-reporter=tap"], cwd=directory,
                            capture_output=True, text=True, encoding="utf8")
    counts = dict(re.findall(r"^# (tests|pass|fail|cancelled|skipped|todo) (\d+)\s*$",
                             result.stdout, re.M))
    if result.returncode or not counts or not int(counts["pass"]) or counts["pass"] != counts["tests"]:
        print(result.stdout, result.stderr)
        raise ValueError("Test failure")
    return counts


def verify(out):
    zip_name = ZIP_NAME
    sample = "equipment-loans.xlsx"
    check({p.name for p in out.iterdir()} == {zip_name, sample, "SHA256SUMS.txt"}, "Unexpected release file")
    sums = read(out / "SHA256SUMS.txt")
    expected = "".join(sha256((out / n).read_bytes()).hexdigest() + "  " + n + "\n"
                       for n in (zip_name, sample))
    check(sums == expected, "Hashes or names differ")
    check((out / sample).read_bytes() == (ROOT / "examples" / sample).read_bytes(), sample)
    for p in ROOT.rglob("*.md"):
        if not p.is_relative_to(out):
            for link in re.findall(r'\]\(([^)]+)\)', read(p)):
                if link.startswith(("https://", "#")):
                    continue
                target = (p.parent / link.split("#")[0]).resolve()
                check(target.is_file() and target.is_relative_to(ROOT), f"{p.name} -> {link}")
    source = run_tests(ROOT)
    print("Source", source)
    with tempfile.TemporaryDirectory(prefix=".verify-release-", dir=ROOT) as temp:
        temp = Path(temp).resolve()
        check(temp.parent == ROOT and temp.name.startswith(".verify-release-"), "Invalid verification path")
        rebuilt = temp / "build"
        build(rebuilt)
        for p in out.iterdir():
            check(p.read_bytes() == (rebuilt / p.name).read_bytes(), "Non-reproducible " + p.name)
        sandbox = temp / "isolated"
        sandbox.mkdir()
        with ZipFile(out / zip_name) as z:
            paths = z.namelist()
            allow = {SKILL + "/" + x for x in FILES}
            check(not z.testzip() and set(paths) == allow and len(paths) == len(allow), "Unexpected ZIP contents")
            for name in paths:
                check("\\" not in name and (sandbox / name).resolve().is_relative_to(sandbox / SKILL), name)
                expected_path = ROOT / name
                check(z.read(name) == expected_path.read_bytes(), name)
            z.extractall(sandbox)
        for folder in ("機械試験", "比較試験"):
            shutil.copytree(ROOT / folder, sandbox / folder)
        packaged = run_tests(sandbox)
        print("Archive", packaged)
        check(packaged == source, "Different test results")
        for p in (sandbox / SKILL).rglob("*"):
            if p.suffix in {".mjs", ".js"}:
                subprocess.run(["node", "--check", str(p)], check=True)
            elif p.suffix == ".json":
                json.loads(read(p))
        plan = json.loads(read(sandbox / SKILL / "assets/plan.json"))
        check([a["name"] for a in plan] == ["業務管理", "アプリ管理", "開発・改善管理"], "Application templates")
        print("ZIP entries", len(paths), "Bytes", (out / zip_name).stat().st_size)
        print("OK", zip_name)


if __name__ == "__main__":
    verify(Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / "dist")
