"""File kinds shared by upload validation, encrypted headers, and viewer extraction."""

IMAGE_KINDS = ("png", "jpg", "jpeg", "webp", "bmp")
OFFICE_KINDS = (
    "doc", "docx", "odt", "rtf",
    "ppt", "pptx", "pps", "ppsx", "odp",
    "xls", "xlsx", "ods",
)
SUPPORTED_KINDS = ("pdf", *OFFICE_KINDS, *IMAGE_KINDS)
PDF_FILTERS = {
    "doc": "writer_pdf_Export",
    "docx": "writer_pdf_Export",
    "odt": "writer_pdf_Export",
    "rtf": "writer_pdf_Export",
    "ppt": "impress_pdf_Export",
    "pptx": "impress_pdf_Export",
    "pps": "impress_pdf_Export",
    "ppsx": "impress_pdf_Export",
    "odp": "impress_pdf_Export",
    "xls": "calc_pdf_Export",
    "xlsx": "calc_pdf_Export",
    "ods": "calc_pdf_Export",
}
