"""Task 2.1 pure tests for workflow.asset naming/version helpers."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.workflow.asset import naming  # noqa: E402


def test_clean_stem_cross_platform_table():
    cases = [
        ("Chair", "Chair"),
        ("  Chair  ", "Chair"),
        ("Chair...", "Chair"),
        ("...", "asset"),
        ("   ", "asset"),
        ("", "asset"),
        ("CON", "_CON"),
        ("con.txt", "_con.txt"),
        ("nul.txt", "_nul.txt"),
        ("COM1", "_COM1"),
        ("com1.blend", "_com1.blend"),
        ("LPT9.txt", "_LPT9.txt"),
        ("COM¹", "_COM¹"),
        ("COM².txt", "_COM².txt"),
        ("LPT³", "_LPT³"),
        ("Mat: Red|A?", "Mat_ Red_A_"),
        ('a<b>c:d"e/f\\g|h?i*j', "a_b_c_d_e_f_g_h_i_j"),
        ("a\x00b\x1fc\x7fd", "a_b_c_d"),
        ("  name with spaces  ", "name with spaces"),
        (".hidden", ".hidden"),
    ]
    for raw, expected in cases:
        assert naming.clean_stem(raw) == expected, raw
        assert naming.asset_filename(raw) == expected + ".blend", raw


def test_asset_filename_always_appends_blend():
    assert naming.asset_filename("Chair") == "Chair.blend"
    assert naming.asset_filename("chair.blend") == "chair.blend.blend"
    assert naming.asset_filename("CON") == "_CON.blend"


def test_candidate_filenames_cover_base_minus2_through_100():
    names = list(naming.candidate_filenames("Chair"))
    assert len(names) == 100
    assert names[0] == "Chair.blend"
    assert names[1] == "Chair-2.blend"
    assert names[2] == "Chair-3.blend"
    assert names[-1] == "Chair-100.blend"
    assert len(set(names)) == 100
    con = list(naming.candidate_filenames("CON"))
    assert con[0] == "_CON.blend"
    assert con[1] == "_CON-2.blend"
    assert list(naming.candidate_filenames("Chair", 2)) == ["Chair.blend", "Chair-2.blend"]


def test_choose_filename_picks_first_free_and_reports_exhaustion():
    existing = {"Chair.blend", "Chair-2.blend"}
    assert naming.choose_filename("Chair", lambda name: name in existing) == "Chair-3.blend"
    assert naming.choose_filename("Chair", lambda name: False) == "Chair.blend"
    with pytest.raises(naming.AssetNamingError) as exc:
        naming.choose_filename("Chair", lambda name: True)
    assert exc.value.code == "asset_exists_race"
    assert "Chair" in str(exc.value)


def test_parse_blend_header_42_52_and_invalid_headers():
    assert naming.parse_blend_header(b"BLENDER-v402") == "4.2"
    assert naming.parse_blend_header(b"BLENDER-v502") == "5.2"
    assert naming.parse_blend_header(b"BLENDER-v405") == "4.5"
    assert naming.parse_blend_header(b"BLENDER-v313") == "3.13"
    for invalid in [
        b"",
        b"BLENDER",
        b"NOTBLEND-v40",
        b"BLENDER-v40x",
        b"BLENDER-x402",
        b"BLENDER-v402extra",
        b"blender-v402",
    ]:
        with pytest.raises(naming.AssetNamingError) as exc:
            naming.parse_blend_header(invalid)
        assert exc.value.code == "asset_invalid_file", invalid


def test_blend_source_version_reads_file_header(tmp_path: Path):
    good = tmp_path / "good.blend"
    good.write_bytes(b"BLENDER-v402" + b"payload")
    assert naming.blend_source_version(str(good)) == "4.2"
    newer = tmp_path / "newer.blend"
    newer.write_bytes(b"BLENDER-v502" + b"payload")
    assert naming.blend_source_version(str(newer)) == "5.2"
    bad = tmp_path / "bad.blend"
    bad.write_bytes(b"not a blend file")
    with pytest.raises(naming.AssetNamingError) as exc:
        naming.blend_source_version(str(bad))
    assert exc.value.code == "asset_invalid_file"
    with pytest.raises(naming.AssetNamingError) as exc2:
        naming.blend_source_version(str(tmp_path / "missing.blend"))
    assert exc2.value.code == "asset_invalid_file"

def test_parse_blend_header_new_17_byte_format():
    assert naming.parse_blend_header(b"BLENDER17-01v0502") == "5.2"
    assert naming.parse_blend_header(b"BLENDER17-01v0500") == "5.0"
    assert naming.parse_blend_header(b"BLENDER17-01v0405") == "4.5"
    # Existing legacy format remains accepted alongside the real 17-byte shape.
    assert naming.parse_blend_header(b"BLENDER-v402") == "4.2"
    assert naming.parse_blend_header(b"BLENDER-v405") == "4.5"


def test_parse_blend_header_rejects_invalid_new_headers():
    for invalid in [
        b"BLENDER17-01",
        b"BLENDER17-01v050",
        b"BLENDER17-01v05022",
        b"BLENDER16-01v0502",
        b"BLENDER17-02v0502",
        b"BLENDER17_01v0502",
        b"BLENDER17-01x0502",
        b"BLENDER17-01V0502",
        b"BLENDER17-01v05x2",
        b"BLENDER17-01v-502",
        b"BLENDER17-01v05\xb2",
        b"NOTBLEN17-01v0502",
        b"BLENDER17-01v0502extra",
    ]:
        with pytest.raises(naming.AssetNamingError) as exc:
            naming.parse_blend_header(invalid)
        assert exc.value.code == "asset_invalid_file", invalid


def test_blend_source_version_reads_real_new_17_byte_header(tmp_path: Path):
    new = tmp_path / "from-5.2.blend"
    new.write_bytes(b"BLENDER17-01v0502" + b"GLOBpayload")
    assert naming.blend_source_version(str(new)) == "5.2"
    for name, raw in [
        ("prefix-12.blend", b"BLENDER17-01"),
        ("short-16.blend", b"BLENDER17-01v050"),
        ("bad-format.blend", b"BLENDER17-02v0502"),
        ("non-digit.blend", b"BLENDER17-01v05x2"),
    ]:
        bad = tmp_path / name
        bad.write_bytes(raw)
        with pytest.raises(naming.AssetNamingError) as exc:
            naming.blend_source_version(str(bad))
        assert exc.value.code == "asset_invalid_file", name


ZSTD_FIXTURE = ROOT / "tests" / "fixtures" / "asset" / "zstd-v52.blend"


def test_real_zstd_blend_fixture_is_version_unknown_candidate_not_invalid():
    """Fixture generated by Blender 5.2.4 LTS via libraries.write(compress=True)."""
    raw = ZSTD_FIXTURE.read_bytes()
    assert raw[:4] == bytes.fromhex("28b52ffd"), ZSTD_FIXTURE
    with pytest.raises(naming.AssetNamingError) as version_exc:
        naming.blend_source_version(str(ZSTD_FIXTURE))
    assert version_exc.value.code == "asset_version_unknown"
    assert "5.2" not in str(version_exc.value)
    with pytest.raises(naming.AssetNamingError) as header_exc:
        naming.parse_blend_header(raw[:17])
    assert header_exc.value.code == "asset_version_unknown"
    assert "5.2" not in str(header_exc.value)


def test_truncated_or_wrong_magic_remains_invalid_file(tmp_path: Path):
    cases = {
        "short-magic.blend": b"\x28\xb5\x2f",
        "wrong-magic.blend": b"\x00\xb5\x2f\xfd" + b"x" * 13,
        "plain-bad.blend": b"BLENDER-v40x" + b"x" * 5,
    }
    for filename, raw in cases.items():
        path = tmp_path / filename
        path.write_bytes(raw)
        with pytest.raises(naming.AssetNamingError) as file_exc:
            naming.blend_source_version(str(path))
        assert file_exc.value.code == "asset_invalid_file", filename
        with pytest.raises(naming.AssetNamingError) as parse_exc:
            naming.parse_blend_header(raw[:17])
        assert parse_exc.value.code == "asset_invalid_file", filename
