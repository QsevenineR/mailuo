"""Build the CloudBase event function from explicitly listed public sources."""
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
MODULES = """cloud live topics phases research model evidence originals node-videos
attitudes comment-sources reader-guide update-queue comment-basis timeline-repair
node-coverage topic-worker progress follows""".split()
ASSETS = ["discover.html", "explorer.html", "inbox.html", "field-cover.svg", "reading-themes.css", "favicon.png"]


def build(destination):
    destination.parent.mkdir(parents=True, exist_ok=True)
    files = [(name + ".js", ("index" if name == "cloud" else name) + ".js") for name in MODULES]
    files.extend((name, name) for name in ASSETS)
    temp = destination.with_suffix(".tmp")
    with ZipFile(temp, "w") as archive:
        for source, name in sorted(files):
            archive.writestr(ZipInfo(name), (ROOT / "hotspot" / source).read_bytes(), ZIP_DEFLATED)
    temp.replace(destination)


if __name__ == "__main__":
    build(ROOT / "dist" / "mailuo.zip")
