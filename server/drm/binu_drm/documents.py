import json
import os
import shutil
import signal
import subprocess
import sys
import zipfile
from pathlib import Path
from xml.etree import ElementTree

from fastapi import HTTPException

from .config import Settings
from .formats import IMAGE_KINDS, OFFICE_KINDS


class DocumentProcessor:
    def __init__(self, settings: Settings):
        self.settings = settings

    def run(self, *args: str, timeout: int = 25) -> bytes:
        # No lock here: the renderer endpoint bounds concurrent runs with its
        # render/convert slots (DRM_RENDER_SLOTS, DRM_CONVERT_SLOTS).
        work_directory = str(Path(args[1]).resolve().parent)
        env = {
            k: v
            for k, v in os.environ.items()
            if k in ("PATH", "LANG", "LC_ALL", "SYSTEMROOT", "FONTCONFIG_FILE")
        }
        # macOS LibreOffice may look under /usr/local even on Apple Silicon.
        # Without a real fontconfig configuration, Korean fallback glyphs vanish.
        if sys.platform == "darwin" and "FONTCONFIG_FILE" not in env:
            for prefix in ("/opt/homebrew", "/usr/local"):
                fontconfig = Path(prefix) / "etc/fonts/fonts.conf"
                if fontconfig.is_file():
                    env["FONTCONFIG_FILE"] = str(fontconfig)
                    break
        env.update(
            {
                "HOME": work_directory,
                "TMPDIR": work_directory,
                "XDG_CACHE_HOME": str(Path(work_directory) / "cache"),
                "DRM_WORKER_FILE_LIMIT": str(self.settings.max_upload),
                "OMP_NUM_THREADS": "1",
                "OPENBLAS_NUM_THREADS": "1",
            }
        )
        with subprocess.Popen(
            [sys.executable, "-m", "binu_drm.worker", *map(str, args)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
            start_new_session=True,
        ) as process:
            try:
                stdout, _stderr = process.communicate(timeout=timeout)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.communicate()
                raise HTTPException(422, "문서 처리 제한 시간을 초과했습니다.") from None
            if process.returncode == 3:
                raise HTTPException(413, "Image pixel limit exceeded")
            if process.returncode:
                raise HTTPException(
                    422, "문서를 처리할 수 없습니다. 손상·암호·크기 제한을 확인하세요."
                )
            return stdout

    def inspect(self, path: Path, kind: str) -> int:
        return int(json.loads(self.run("inspect", path, kind))["pages"])

    def prepare(self, source: Path, kind: str) -> tuple[Path | None, int]:
        with source.open("rb") as file:
            signature = file.read(12)
        if kind == "png" and not signature.startswith(b"\x89PNG\r\n\x1a\n"):
            raise HTTPException(422, "PNG 파일 내용이 확장자와 다릅니다.")
        if kind == "pdf" and not signature.startswith(b"%PDF-"):
            raise HTTPException(422, "PDF 파일 내용이 확장자와 다릅니다.")
        if kind in ("jpg", "jpeg") and not signature.startswith(b"\xff\xd8\xff"):
            raise HTTPException(422, "JPEG 파일 내용이 확장자와 다릅니다.")
        if kind == "webp" and not (signature.startswith(b"RIFF") and signature[8:12] == b"WEBP"):
            raise HTTPException(422, "WEBP 파일 내용이 확장자와 다릅니다.")
        if kind == "bmp" and not signature.startswith(b"BM"):
            raise HTTPException(422, "BMP 파일 내용이 확장자와 다릅니다.")
        if kind == "rtf" and not signature.startswith(b"{\\rtf"):
            raise HTTPException(422, "RTF 파일 내용이 확장자와 다릅니다.")
        if kind == "pdf" or kind in IMAGE_KINDS:
            return None, self.inspect(source, kind)
        if kind not in OFFICE_KINDS:
            raise HTTPException(415, "지원하지 않는 파일 형식입니다.")
        if kind in ("docx", "pptx", "ppsx", "xlsx", "odt", "odp", "ods"):
            try:
                with zipfile.ZipFile(source) as archive:
                    items = archive.infolist()
                    names = {item.filename for item in items}
                    if len(items) > 5000 or sum(item.file_size for item in items) > 100 * 1024**2:
                        raise HTTPException(413, "Office document size limit exceeded")
                    if any(item.flag_bits & 1 for item in items):
                        raise ValueError("암호화된 Office 문서는 지원하지 않습니다.")
                    ooxml_required = {
                        "docx": "word/document.xml",
                        "pptx": "ppt/presentation.xml",
                        "ppsx": "ppt/presentation.xml",
                        "xlsx": "xl/workbook.xml",
                    }
                    odf_mime = {
                        "odt": b"application/vnd.oasis.opendocument.text",
                        "odp": b"application/vnd.oasis.opendocument.presentation",
                        "ods": b"application/vnd.oasis.opendocument.spreadsheet",
                    }
                    if kind in ooxml_required:
                        if not {"[Content_Types].xml", ooxml_required[kind]} <= names:
                            raise ValueError("Office 파일 내용이 확장자와 다릅니다.")
                    elif (
                        not {"mimetype", "content.xml"} <= names
                        or archive.getinfo("mimetype").file_size > 128
                        or archive.read("mimetype") != odf_mime[kind]
                    ):
                        raise ValueError("OpenDocument 파일 내용이 확장자와 다릅니다.")
                    if any(
                        "vbaproject" in name.lower()
                        or "macrosheets/" in name.lower()
                        or name.lower().startswith(("basic/", "scripts/"))
                        for name in names
                    ):
                        raise ValueError("매크로가 포함된 파일은 지원하지 않습니다.")
                    # Reject external resource relationships before invoking LibreOffice.
                    for item in items:
                        if item.filename.endswith(".rels"):
                            if item.file_size > 1024**2:
                                raise ValueError("Office 관계 정보가 너무 큽니다.")
                            root = ElementTree.fromstring(archive.read(item))
                            if any(
                                node.attrib.get("TargetMode", "").lower() == "external"
                                for node in root
                            ):
                                raise ValueError(
                                    "외부 링크가 포함된 Office 문서는 링크를 제거한 뒤 업로드하세요."
                                )
            except (ValueError, zipfile.BadZipFile, ElementTree.ParseError) as error:
                raise HTTPException(422, str(error)) from None
        elif kind in ("doc", "ppt", "pps", "xls"):
            import olefile

            try:
                with olefile.OleFileIO(source) as ole:
                    if kind == "doc" and not ole.exists("WordDocument"):
                        raise ValueError("DOC 파일 내용이 확장자와 다릅니다.")
                    if kind in ("ppt", "pps") and not ole.exists("PowerPoint Document"):
                        raise ValueError("PPT 파일 내용이 확장자와 다릅니다.")
                    if kind == "xls" and not (ole.exists("Workbook") or ole.exists("Book")):
                        raise ValueError("XLS 파일 내용이 확장자와 다릅니다.")
                    if any("vba" in part.lower() for parts in ole.listdir() for part in parts):
                        raise ValueError("매크로가 포함된 파일은 지원하지 않습니다.")
            except (OSError, ValueError) as error:
                detail = (
                    str(error)
                    if isinstance(error, ValueError)
                    else "파일 구조가 올바르지 않습니다."
                )
                raise HTTPException(422, detail) from None
        binary = shutil.which(self.settings.soffice)
        if not binary:
            raise HTTPException(
                503,
                "Office 변환기가 설치되지 않았습니다. Docker로 실행하거나 LibreOffice 경로를 설정하세요.",
            )
        output = source.parent / "converted"
        output.mkdir()
        self.run(
            "convert",
            source.resolve(),
            output.resolve(),
            binary,
            timeout=self.settings.convert_timeout,
        )
        preview = output / (source.stem + ".pdf")
        if not preview.is_file() or preview.stat().st_size == 0:
            raise HTTPException(422, "문서를 PDF로 변환하지 못했습니다.")
        if preview.stat().st_size > self.settings.max_upload:
            raise HTTPException(413, "Converted document size limit exceeded")
        return preview, self.inspect(preview, "pdf")
