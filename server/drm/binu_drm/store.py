"""Load the DRM master key from environment; persist no document or key data."""

from .config import Settings


class Store:
    def __init__(self, settings: Settings):
        self.master = settings.master_key_bytes()
