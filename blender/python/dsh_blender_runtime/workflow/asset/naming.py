"""Asset filename, suffix and .blend version header helpers (pure logic)."""
from __future__ import annotations

import re
from typing import Callable, Iterable

_INVALID_FILENAME_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f\x7f]')
_ZSTD_MAGIC = b"\x28\xb5\x2f\xfd"
_RESERVED_NAMES = frozenset(
    {
        "CON",
        "PRN",
        "AUX",
        "NUL",
        "COM1",
        "COM2",
        "COM3",
        "COM4",
        "COM5",
        "COM6",
        "COM7",
        "COM8",
        "COM9",
        "LPT1",
        "LPT2",
        "LPT3",
        "LPT4",
        "LPT5",
        "LPT6",
        "LPT7",
        "LPT8",
        "LPT9",
        "COM¹",
        "COM²",
        "COM³",
        "LPT¹",
        "LPT²",
        "LPT³",
    }
)


class AssetNamingError(ValueError):
    def __init__(self, code: str, message: str):
        self.code = code
        super().__init__(message)


def clean_stem(name: str) -> str:
    if not isinstance(name, str):
        raise AssetNamingError("invalid_params", "asset name must be a string")
    cleaned = _INVALID_FILENAME_CHARS.sub("_", name).strip()
    while cleaned.endswith("."):
        cleaned = cleaned[:-1].rstrip()
    if not cleaned:
        return "asset"
    base = cleaned.split(".", 1)[0].rstrip(" ").upper()
    if base in _RESERVED_NAMES:
        cleaned = "_" + cleaned
    return cleaned


def asset_filename(name: str) -> str:
    return clean_stem(name) + ".blend"


def candidate_filenames(name: str, max_attempts: int = 100) -> Iterable[str]:
    if not isinstance(max_attempts, int) or isinstance(max_attempts, bool) or max_attempts < 1:
        raise AssetNamingError("invalid_params", "max_attempts must be a positive integer")
    stem = clean_stem(name)
    for attempt in range(max_attempts):
        suffix = "" if attempt == 0 else "-%d" % (attempt + 1)
        yield "%s%s.blend" % (stem, suffix)


def choose_filename(
    name: str,
    exists: Callable[[str], bool],
    max_attempts: int = 100,
) -> str:
    for filename in candidate_filenames(name, max_attempts=max_attempts):
        if not exists(filename):
            return filename
    raise AssetNamingError(
        "asset_exists_race",
        "no free asset filename for %r after %d attempts" % (name, max_attempts),
    )


def parse_blend_header(header: bytes) -> str:
    if not isinstance(header, (bytes, bytearray, memoryview)):
        raise AssetNamingError("asset_invalid_file", "blend header must be bytes")
    raw = bytes(header)
    if raw.startswith(_ZSTD_MAGIC):
        raise AssetNamingError(
            "asset_version_unknown",
            "Zstandard-compressed .blend container; version must be resolved by Blender load",
        )
    if len(raw) == 12:
        if not raw.startswith(b"BLENDER-v"):
            raise AssetNamingError("asset_invalid_file", "blend header does not start with BLENDER-v")
        digits = raw[9:12]
        if not digits.isdigit():
            raise AssetNamingError("asset_invalid_file", "blend header version digits are not numeric")
        text = digits.decode("ascii")
        return "%d.%d" % (int(text[0]), int(text[1:]))
    if len(raw) == 17:
        if not raw.startswith(b"BLENDER17-01v"):
            raise AssetNamingError(
                "asset_invalid_file",
                "17-byte blend header must start with BLENDER17-01v",
            )
        digits = raw[13:17]
        if not digits.isdigit():
            raise AssetNamingError("asset_invalid_file", "blend header version digits are not numeric")
        text = digits.decode("ascii")
        return "%d.%d" % (int(text[:2]), int(text[2:]))
    raise AssetNamingError(
        "asset_invalid_file",
        "blend header must be 12 bytes (legacy) or 17 bytes (new format)",
    )


def blend_source_version(path: str) -> str:
    try:
        with open(path, "rb") as fh:
            header = fh.read(17)
    except (OSError, TypeError):
        raise AssetNamingError("asset_invalid_file", "cannot read .blend header: %s" % (path,)) from None
    if header.startswith(_ZSTD_MAGIC):
        raise AssetNamingError(
            "asset_version_unknown",
            "Zstandard-compressed .blend container; version must be resolved by Blender load",
        )
    if header.startswith(b"BLENDER-v"):
        return parse_blend_header(header[:12])
    return parse_blend_header(header)
