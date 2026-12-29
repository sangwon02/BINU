import fcntl
import secrets
import shutil
import tempfile
import threading
import time
from pathlib import Path

from fastapi import HTTPException

from .auth import Identity
from .render_client import RenderClient
from .store import Store


class Runtime:
    def __init__(self, settings, auth, processor=None):
        self.settings, self.auth = settings, auth
        settings.data_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        # Compose mounts /data as tmpfs; this lock and all work files are ephemeral.
        self.lockfile = (settings.data_dir / ".binu-drm.lock").open("a")
        try:
            fcntl.flock(self.lockfile, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            self.lockfile.close()
            raise RuntimeError(
                "Use exactly one DRM API worker per data directory"
            ) from None
        try:
            self.store = Store(settings)
            settings.tmp.mkdir(mode=0o700, exist_ok=True)
            # Only our job directories, never an arbitrary configured directory tree.
            for path in settings.tmp.glob("binu-job-*"):
                if path.is_dir() and not path.is_symlink():
                    shutil.rmtree(path)
        except BaseException:
            self.lockfile.close()
            raise
        self.processor = processor or RenderClient(settings)
        self.viewer_lock = threading.RLock()
        self.viewers: dict[str, dict] = {}

    def job_directory(self):
        # No job count limit here. Requests only arrive through the BINU relay, which
        # bounds concurrent uploads (BINU_DRM_MAX_RELAYS), and the renderer bounds the
        # CPU-heavy part (DRM_RENDER_SLOTS / DRM_CONVERT_SLOTS).
        return Path(tempfile.mkdtemp(prefix="binu-job-", dir=self.settings.tmp))

    def finish_job(self, directory):
        shutil.rmtree(directory, ignore_errors=True)

    def remove_viewer(self, identifier):
        with self.viewer_lock:
            self.viewers.pop(identifier, None)

    def cleanup(self):
        with self.viewer_lock:
            now = time.time()
            for identifier, viewer in list(self.viewers.items()):
                if viewer["expires"] <= now:
                    self.remove_viewer(identifier)

    def close(self):
        with self.viewer_lock:
            for identifier in list(self.viewers):
                self.remove_viewer(identifier)
        self.lockfile.close()

    def lookup(self, identifier):
        viewer = self.viewers.get(identifier)
        if viewer is None:
            raise HTTPException(404, "Viewer not found")
        if viewer["expires"] <= time.time():
            raise HTTPException(410, "Viewer expired; reopen from the app")
        return viewer

    def register(self, document, package_hash, identity: Identity, viewer_key: bytes):
        with self.viewer_lock:
            self.cleanup()
            # The newest open wins over the same user's oldest viewers: one person reads
            # one document at a time, and an app killed mid-view never sends DELETE.
            # Without this cap a single account could hold every slot for the full TTL.
            mine = sorted(
                (viewer["expires"], key)
                for key, viewer in self.viewers.items()
                if viewer["username"] == identity.username
            )
            for _, key in mine[: max(0, len(mine) - self.settings.max_viewers_per_user + 1)]:
                self.remove_viewer(key)
            if len(self.viewers) >= self.settings.max_viewers:
                raise HTTPException(
                    429, "Too many active viewers", headers={"Retry-After": "5"}
                )
            identifier = secrets.token_urlsafe(24)
            now = time.time()
            expires = now + self.settings.viewer_ttl
            self.viewers[identifier] = {
                # Metadata only. Every page request must upload the same package again.
                "package_hash": package_hash,
                "doc_id": document["id"],
                "username": identity.username,
                "binu_token": identity.token,
                "session": identity.session,
                "expires": expires,
                "pages": document["pages"],
                "name": document["name"],
                "viewer_key": viewer_key,
            }
            return {
                "viewer_id": identifier,
                "name": document["name"],
                "pages": document["pages"],
                "expires": expires,
                "page_transport": "native-encrypted-v1",
            }
