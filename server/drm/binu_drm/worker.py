"""Short-lived, bounded native document worker. Never used as a web entrypoint."""

import json
import math
import os
import sys
from pathlib import Path

from .formats import IMAGE_KINDS, PDF_FILTERS

MAX_PAGES = 300
MAX_PIXELS = 32_000_000
MAX_EDGE = 1600


class ImagePixelLimitExceeded(ValueError):
    pass


def limits():
    import resource

    resource.setrlimit(resource.RLIMIT_CPU, (65, 65))
    resource.setrlimit(
        resource.RLIMIT_FSIZE, (int(os.environ.get("DRM_WORKER_FILE_LIMIT", "26214400")),) * 2
    )
    if sys.platform == "linux":
        resource.setrlimit(resource.RLIMIT_AS, (768 * 1024**2,) * 2)


def inspect(path: Path, kind: str):
    if kind in IMAGE_KINDS:
        from PIL import Image

        Image.MAX_IMAGE_PIXELS = MAX_PIXELS
        try:
            with Image.open(path) as image:
                expected = {"png": "PNG", "jpg": "JPEG", "jpeg": "JPEG", "webp": "WEBP", "bmp": "BMP"}[kind]
                if image.format != expected:
                    raise ValueError("이미지 형식이 확장자와 다릅니다.")
                if image.width * image.height > MAX_PIXELS:
                    raise ImagePixelLimitExceeded("이미지가 최대 3,200만 픽셀을 초과했습니다.")
                image.verify()
        except Image.DecompressionBombError as error:
            raise ImagePixelLimitExceeded("이미지가 최대 3,200만 픽셀을 초과했습니다.") from error
        return 1
    import pypdfium2 as pdfium

    with pdfium.PdfDocument(path) as document:
        pages = len(document)
        if not 1 <= pages <= MAX_PAGES:
            raise ValueError(f"문서는 1~{MAX_PAGES}페이지만 지원합니다.")
        return pages


def render(path: Path, kind: str, page: int, output: Path):
    from PIL import Image, ImageOps

    Image.MAX_IMAGE_PIXELS = MAX_PIXELS
    if kind in IMAGE_KINDS:
        if page != 0:
            raise ValueError("페이지가 없습니다.")
        with Image.open(path) as source:
            if source.width * source.height > MAX_PIXELS:
                raise ImagePixelLimitExceeded("이미지 크기 제한을 초과했습니다.")
            source.thumbnail((MAX_EDGE, MAX_EDGE))
            source = ImageOps.exif_transpose(source)
            image = Image.new("RGB", source.size, "white")
            if source.mode in ("RGBA", "LA") or "transparency" in source.info:
                rgba = source.convert("RGBA")
                image.paste(rgba, mask=rgba.getchannel("A"))
            else:
                image.paste(source.convert("RGB"))
    else:
        import pypdfium2 as pdfium

        with pdfium.PdfDocument(path) as document:
            if not 0 <= page < len(document):
                raise ValueError("페이지가 없습니다.")
            pdf_page = document[page]
            try:
                width, height = pdf_page.get_size()
                if not all(math.isfinite(v) and v > 0 for v in (width, height)):
                    raise ValueError("페이지 크기가 올바르지 않습니다.")
                bitmap = pdf_page.render(scale=min(2, MAX_EDGE / max(width, height)))
                try:
                    image = bitmap.to_pil().convert("RGB")
                finally:
                    bitmap.close()
            finally:
                pdf_page.close()
    image.save(output, "JPEG", quality=82, optimize=False)


def convert(source: Path, output: Path, binary: str):
    kind = source.suffix.lower().lstrip(".")
    pdf_filter = PDF_FILTERS[kind]
    profile = output / "profile"
    user = profile / "user"
    user.mkdir(parents=True)
    (user / "registrymodifications.xcu").write_text("""<?xml version="1.0"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Load"><prop oor:name="UpdateLinks" oor:op="fuse"><value>0</value></prop></item>
</oor:items>""")
    # Replace this process: the server can terminate the whole process group on timeout.
    os.execv(
        binary,
        [
            binary,
            "-env:UserInstallation=" + profile.resolve().as_uri(),
            "--headless",
            "--nologo",
            "--nodefault",
            "--norestore",
            "--nolockcheck",
            "--convert-to",
            "pdf:" + pdf_filter,
            "--outdir",
            str(output),
            str(source),
        ],
    )


if __name__ == "__main__":
    try:
        limits()
        operation, filename, kind = sys.argv[1:4]
        if operation == "inspect":
            print(json.dumps({"pages": inspect(Path(filename), kind)}))
        elif operation == "render":
            render(Path(filename), kind, int(sys.argv[4]), Path(sys.argv[5]))
        elif operation == "convert":
            convert(Path(filename), Path(kind), sys.argv[4])
        else:
            raise ValueError("Unknown operation")
    except ImagePixelLimitExceeded as error:
        print(str(error)[:500], file=sys.stderr)
        sys.exit(3)
    except Exception as error:
        print(str(error)[:500], file=sys.stderr)
        sys.exit(1)
