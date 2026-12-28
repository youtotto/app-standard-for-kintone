"""Build the GitHub release assets without touching Kintone. Python 3.10+."""
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
from hashlib import sha256
import json, re, shutil
ROOT = Path(__file__).resolve().parents[1]
SKILL = "kintone-chat-agent"
VERSION = "v1.0.0-beta.11"
ZIP_NAME = f"app-standard-for-kintone-{VERSION}.zip"
FILES = [
    "LICENSE",
    "NOTICE",
    "SKILL.md",
    "assets/icons/business.png",
    "assets/icons/application.png",
    "assets/icons/change.png",
    "assets/layout-examples.json",
    "assets/layouts.json",
    "assets/plan.json",
    "references/build.md",
    "references/customize.md",
    "references/handoff.md",
    "references/layout.md",
    "references/records.md",
    "references/review.md",
    "references/setup.md", "references/settings.md",
    "scripts/baseline.mjs",
    "scripts/settings.mjs",
    "scripts/survey.mjs",
    "scripts/core.mjs",
    "scripts/customize.mjs",
    "scripts/cycle.mjs",
    "scripts/decision.mjs",
    "scripts/fields.mjs",
    "scripts/handoff.mjs",
    "scripts/layout.mjs",
    "scripts/session.mjs",
    "references/confirmations.md", "scripts/confirmations.mjs",
    "scripts/inspection.mjs", "scripts/upgrade.mjs"
]


def build(out=None):
    folder = ROOT / SKILL
    doc = (folder / "SKILL.md").read_text(encoding="utf8")
    if not doc.startswith("---\nname: " + SKILL + "\n"):
        raise ValueError("Check skill metadata")
    if not 0 < len(doc.split("description: ",1)[1].splitlines()[0]) <= 1024:
        raise ValueError("Check description")
    if f"# App Standard for Kintone {VERSION}" not in doc.splitlines():
        raise ValueError("Version differs from SKILL.md")
    for name in ("README.md", "docs/release.md", "docs/beta.md"):
        if ZIP_NAME not in (ROOT / name).read_text(encoding="utf8"):
            raise ValueError("Check release filename in " + name)
    paths = {folder / f for f in FILES}
    if {p for p in folder.rglob("*") if p.is_file()} != paths:
        raise ValueError("Unexpected or missing skill file. Review the allowlist.")
    data = {}
    for p in sorted(paths):
        if p.is_symlink() or not p.resolve().is_relative_to(folder.resolve()):
            raise ValueError(p)
        raw = p.read_bytes()
        if p.suffix == ".png":
            if not raw.startswith(b"\x89PNG\r\n\x1a\n") or len(raw) > 800000:
                raise ValueError("Invalid app icon: " + p.name)
        else:
            s = raw.decode("utf-8")
        if p.suffix == ".json":
            json.loads(s)
        if p.suffix == ".md":
            for link in re.findall(r'\]\(([^)]+)\)', s):
                if link.startswith(("https://","#")):
                    continue
                target = (p.parent / link.split("#")[0]).resolve()
                if target not in paths:
                    raise ValueError((p.name,link))
        data[p.relative_to(ROOT).as_posix()] = raw
    for name in ("LICENSE", "NOTICE"):
        if data[SKILL + "/" + name] != (ROOT / name).read_bytes():
            raise ValueError("Inconsistent " + name)
    if sha256(data[SKILL + "/LICENSE"]).hexdigest() != "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30":
        raise ValueError("Expected canonical Apache-2.0 text")
    out = ROOT / "dist" if out is None else Path(out).resolve()
    out.mkdir(exist_ok=True)
    target = out / ZIP_NAME
    with ZipFile(target, "w") as z:
        for name, raw in sorted(data.items()):
            info = ZipInfo(name)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            z.writestr(info, raw, compress_type=ZIP_DEFLATED, compresslevel=9)
    with ZipFile(target) as z:
        if z.testzip() or {n:z.read(n) for n in z.namelist()} != data:
            raise ValueError("Archive verification failed")
    sample = out / "equipment-loans.xlsx"
    shutil.copyfile(ROOT / "examples" / sample.name, sample)
    with ZipFile(sample) as x:
        if x.testzip() or any("vbaProject" in n or b'TargetMode="External"' in x.read(n) for n in x.namelist()):
            raise ValueError("Unexpected sample contents")
    lines = [sha256(p.read_bytes()).hexdigest()+"  "+p.name for p in (target, sample)]
    (out/"SHA256SUMS.txt").write_text("\n".join(lines)+"\n", encoding="ascii", newline="\n")
    print(*lines, sep="\n")
if __name__ == "__main__":
    build()
