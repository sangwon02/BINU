from io import BytesIO
from zipfile import ZipFile

import pytest
from openpyxl import Workbook
from pptx import Presentation
from test_api import launch, open_page, protect


def minimal_docx():
    output = BytesIO()
    with ZipFile(output, "w") as archive:
        archive.writestr(
            "[Content_Types].xml",
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
            '</Types>',
        )
        archive.writestr(
            "_rels/.rels",
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
            '</Relationships>',
        )
        archive.writestr(
            "word/document.xml",
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            '<w:body><w:p><w:r><w:t>BINU protected Word document</w:t></w:r></w:p>'
            '<w:sectPr/></w:body></w:document>',
        )
    return output.getvalue()


def minimal_odt():
    output = BytesIO()
    with ZipFile(output, "w") as archive:
        archive.writestr("mimetype", "application/vnd.oasis.opendocument.text")
        archive.writestr(
            "META-INF/manifest.xml",
            '<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" '
            'manifest:version="1.2">'
            '<manifest:file-entry manifest:full-path="/" '
            'manifest:media-type="application/vnd.oasis.opendocument.text"/>'
            '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>'
            '</manifest:manifest>',
        )
        archive.writestr(
            "content.xml",
            '<office:document-content '
            'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" '
            'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" '
            'office:version="1.2"><office:body><office:text>'
            '<text:p>BINU protected OpenDocument text</text:p>'
            '</office:text></office:body></office:document-content>',
        )
    return output.getvalue()


@pytest.mark.parametrize("kind", ["pptx", "ppsx", "xlsx"])
def test_office_conversion_and_rendering(client, kind):
    if kind in ("pptx", "ppsx"):
        document = Presentation()
        for title in ("BINU document", "Second page"):
            slide = document.slides.add_slide(document.slide_layouts[0])
            slide.shapes.title.text = title
    else:
        document = Workbook()
        document.active["A1"] = "BINU protected spreadsheet"
        document.active["B1"] = 1234
    output = BytesIO()
    document.save(output)
    package = protect(client, output.getvalue(), f"sample.{kind}")
    viewer = launch(client, package.content)
    assert viewer["pages"] == (2 if kind in ("pptx", "ppsx") else 1)
    for page in range(1, viewer["pages"] + 1):
        response = client.post(
            f"/v1/viewers/{viewer['viewer_id']}/pages/{page}", content=package.content
        )
        assert response.status_code == 200
        assert open_page(response, viewer, page).startswith(b"\xff\xd8")
        assert not list(client.app.state.runtime.settings.tmp.iterdir())


def test_missing_converter_fails_cleanly(client):
    document = Presentation()
    document.slides.add_slide(document.slide_layouts[0])
    output = BytesIO()
    document.save(output)
    client.app.state.runtime.processor.settings.soffice = "/not-installed/soffice"
    response = client.post("/v1/files?filename=file.pptx", content=output.getvalue())
    assert response.status_code == 503
    assert not list(client.app.state.runtime.settings.tmp.iterdir())


@pytest.mark.parametrize("kind,document", [("docx", minimal_docx), ("odt", minimal_odt)])
def test_word_conversion_and_rendering(client, kind, document):
    package = protect(client, document(), f"report.{kind}")
    viewer = launch(client, package.content)
    assert viewer["pages"] == 1
    response = client.post(
        f"/v1/viewers/{viewer['viewer_id']}/pages/1", content=package.content
    )
    assert response.status_code == 200
    assert open_page(response, viewer, 1).startswith(b"\xff\xd8")
    assert not list(client.app.state.runtime.settings.tmp.iterdir())


def test_rtf_conversion_and_rendering(client):
    package = protect(client, b"{\\rtf1\\ansi BINU protected RTF}", "report.rtf")
    viewer = launch(client, package.content)
    response = client.post(
        f"/v1/viewers/{viewer['viewer_id']}/pages/1", content=package.content
    )
    assert response.status_code == 200
    assert open_page(response, viewer, 1).startswith(b"\xff\xd8")
