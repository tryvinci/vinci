from __future__ import annotations

import hashlib
import io
import json
import os
import threading
import uuid
from pathlib import Path
from typing import BinaryIO, Protocol

#: Held while a file moves to its place. Windows shows the new name before the move ends, and until
#: then it refuses a read or a second move of that file.
_MOVE = threading.Lock()


class CasStore(Protocol):
    def put(self, data: bytes) -> str: ...

    def get(self, digest: str) -> bytes: ...

    def exists(self, digest: str) -> bool: ...


class ContentAddressedStore:
    """SHA-256 content-addressed files under ``{root}/{aa}/{bb}/{digest}``."""

    def __init__(self, root: Path) -> None:
        self.root = root
        self.root.mkdir(parents=True, exist_ok=True)

    @staticmethod
    def digest(data: bytes) -> str:
        return hashlib.sha256(data).hexdigest()

    def put(self, data: bytes) -> str:
        digest = self.digest(data)
        with _MOVE:
            stored = self.exists(digest)
        if not stored:
            self.put_stream(io.BytesIO(data))
        return digest

    def put_stream(self, source: BinaryIO) -> tuple[str, int]:
        """Store a file-like object without holding it in memory (COREPRODUC-710).

        The bytes are hashed while they are copied, 1 MB at a time, into a temp file in this
        store, which then moves into place; an upload of any size uses about 1 MB of memory.

        Returns:
            The SHA-256 digest and the size in bytes.
        """
        tmp = self.root / f".incoming-{uuid.uuid4().hex}"
        sha, size = hashlib.sha256(), 0
        try:
            with tmp.open("wb") as out:
                while chunk := source.read(1 << 20):
                    sha.update(chunk)
                    size += len(chunk)
                    out.write(chunk)
            digest = sha.hexdigest()
            path = self._path(digest)
            path.parent.mkdir(parents=True, exist_ok=True)
            with _MOVE:
                if not path.exists():
                    os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)
        return digest, size

    def get(self, digest: str) -> bytes:
        path = self._path(digest)
        if not path.is_file():
            raise FileNotFoundError(digest)
        return path.read_bytes()

    def open(self, digest: str) -> BinaryIO:
        """The stored bytes as a file, so a large one is never whole in memory."""
        return self._path(digest).open("rb")

    def exists(self, digest: str) -> bool:
        return self._path(digest).is_file()

    def put_json(self, payload: object) -> str:
        blob = json.dumps(payload, sort_keys=True, default=str).encode("utf-8")
        return self.put(blob)

    def _path(self, digest: str) -> Path:
        if len(digest) < 8 or any(c not in "0123456789abcdef" for c in digest.lower()):
            raise ValueError("digest must be sha256 hex")
        digest = digest.lower()
        return self.root / digest[:2] / digest[2:4] / digest
