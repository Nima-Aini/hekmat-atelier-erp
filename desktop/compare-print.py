"""Private acceptance fixture. Requires Poppler, numpy and Pillow."""
import pathlib
import re
import subprocess
import sys
import tempfile
import numpy as np
from PIL import Image


def render(path, prefix):
    info = subprocess.check_output(["pdfinfo", "-f", "1", "-l", "2", path], text=True)
    if not re.search(r"Pages:\s+2\b", info) or info.count("(A3)") != 2:
        raise ValueError("Expected exactly two A3 pages")
    subprocess.run(["pdftoppm", "-scale-to", "1400", "-png", path, prefix], check=True)
    for i in [1, 2]:
        im = Image.open(f"{prefix}-{i}.png").convert("L")
        if im.width >= im.height:
            raise ValueError("Expected portrait")
        yield np.asarray(im.resize((240, 336)), dtype=float)


def compare(original, printed):
    with tempfile.TemporaryDirectory() as work:
        for i, (src, dst) in enumerate(zip(render(original, pathlib.Path(work)/"src"),
                                            render(printed, pathlib.Path(work)/"dst")), 1):
            # Detect missing bands of content even if the remaining page looks OK.
            error = np.abs(src-dst).mean()
            print(f"Page {i}: mean pixel error {error:.2f} / 255")
            if error > 15 or np.mean(src < 200) < 0.02:
                raise ValueError("Blank or substantially different page")
            for a, b in zip(np.array_split(src, 12), np.array_split(dst, 12)):
                if np.sum(a < 210) > 40 and np.sum(b < 210) < np.sum(a < 210)*0.45:
                    raise ValueError("Missing content band")


if __name__ == "__main__":
    compare(*sys.argv[1:])
