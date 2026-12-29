# -*- coding: utf-8 -*-
"""Packaged approved evaluation policy: build, isolated install, privacy and fail-closed checks."""

from __future__ import annotations

import argparse
import hashlib
import inspect
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.modeling.evaluation import approved_policy  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import delivery_policy as dp  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import rulepacks as rp  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import types as ev  # noqa: E402

APPROVAL_DATE = "2026-12-28"
SOURCE_TYPE = "developer-explicit-content-acceptance"
USER_MESSAGE_SHA256 = "4770548093d62b812473ae71e2ed6174f7e844d80bb4d472508ac6a926a2c330"
PACK_DIGEST = "fac34faadedf923ec3d4cba327cce904ae5ed1cda804cb6ac50a4be22471510a"
HIGH_RISK_DIGEST = "3c99e22f55777c8f3f2586f157f8ac9ac3f532635eeffd374cdf74caa1223cce"
CLASSIFICATION_DIGEST = "76790be809adbff35b438dbb488c6a0bbba1586f8c7ec0350117f18c790215d4"
APPROVED_CATEGORY_IDS = [
    "non-finite-coordinates",
    "evaluation-unavailable",
    "watertight-printability-promise-violated",
    "inconsistent-solid-orientation",
    "unusable-evaluated-geometry",
]
CONFIG_FILE = ROOT / "config" / "modeling-policy-approval-v1.json"
RULES_SOURCE = ROOT / "tests" / "fixtures" / "modeling" / "evaluation-rules-v1.json"
HIGH_RISK_SOURCE = ROOT / "tests" / "fixtures" / "modeling" / "high-risk-v1.json"
PACKAGED_FILE = ROOT / "lib" / "modeling" / "evaluation-policy-v1.json"
PRIVATE_MARKERS = [
    "sixtysevenlf",
    "ask_91a659912f7cbe496e80adef",
    "批准这五类规则和对应正文",
    "local-workspace",
    "temp/test-artifacts",
    "decision_quote",
    "approved_by",
    "decision_ref",
    "source_draft",
    "authority",
]


def _load_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def _write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _select_npm_command():
    node = shutil.which("node")
    candidates = [os.environ.get("MODELING_NPM_CLI"), os.environ.get("npm_execpath")]
    if node:
        candidates.append(str(Path(node).resolve().parent / "node_modules" / "npm" / "bin" / "npm-cli.js"))
    for candidate in candidates:
        if not candidate or not Path(candidate).is_file():
            continue
        path = Path(candidate)
        if path.suffix.lower() in (".js", ".cjs", ".mjs"):
            if not node:
                raise AssertionError("node executable is required for npm CLI")
            return [node, str(path)]
        return [str(path)]
    npm_exe = shutil.which("npm.cmd") or shutil.which("npm")
    if npm_exe:
        return [npm_exe]
    raise AssertionError("npm CLI is required for packaged policy verification")


def _npm_pack(destination):
    destination.mkdir(parents=True, exist_ok=True)
    command = _select_npm_command() + [
        "pack",
        "--offline",
        "--ignore-scripts",
        "--pack-destination",
        str(destination),
    ]
    result = subprocess.run(command, cwd=ROOT, capture_output=True, text=True, timeout=180)
    if result.returncode != 0:
        raise AssertionError("npm pack failed: " + result.stdout + result.stderr)
    archives = sorted(destination.glob("*.tgz"))
    if not archives:
        raise AssertionError("npm pack produced no tarball: " + result.stdout + result.stderr)
    return archives[-1]


def _unpack_package(tarball, destination):
    package_dir = destination / "node_modules" / "dsh-blender-plugin"
    package_dir.mkdir(parents=True, exist_ok=True)
    names = []
    with tarfile.open(tarball, "r:gz") as archive:
        for member in archive.getmembers():
            names.append(member.name)
            assert member.name == "package" or member.name.startswith("package/"), member.name
            relative = member.name.split("/", 1)[1] if "/" in member.name else ""
            if not relative:
                continue
            relative_path = Path(relative)
            assert not relative_path.is_absolute() and ".." not in relative_path.parts, member.name
            target = package_dir / relative_path
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True)
            elif member.isfile():
                target.parent.mkdir(parents=True, exist_ok=True)
                source = archive.extractfile(member)
                assert source is not None
                with source, open(target, "wb") as handle:
                    shutil.copyfileobj(source, handle)
    return package_dir, names


def _isolated_python(package_dir, code, *, cwd):
    environment = {
        "SYSTEMROOT": os.environ.get("SYSTEMROOT", ""),
        "PATH": os.environ.get("PATH", ""),
        "PYTHONIOENCODING": "utf-8",
        "PYTHONUTF8": "1",
        "TEMP": str(cwd),
        "TMP": str(cwd),
    }
    return subprocess.run(
        [sys.executable, "-I", "-B", "-c", code, str(package_dir)],
        cwd=str(cwd),
        env=environment,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=120,
    )


def _blender_executable():
    configured = os.environ.get("DSH_BLENDER_EXE") or os.environ.get("BLENDER_BIN")
    if configured and Path(configured).is_file():
        return Path(configured).resolve()
    cache = ROOT / ".cache" / "blender-4.2.23"
    binary = "blender-4.2.23-windows-x64/blender.exe" if sys.platform == "win32" else "blender"
    candidate = cache / binary
    if candidate.is_file():
        return candidate.resolve()
    raise AssertionError(
        "Blender 4.2 executable is required for packaged policy verification; set DSH_BLENDER_EXE or BLENDER_BIN"
    )


def _run_blender_probe(package_dir, project_dir):
    work = project_dir / "blender-work"
    work.mkdir(parents=True, exist_ok=True)
    script_path = project_dir / "policy_probe.py"
    script = "\n".join(
        [
            "import json, sys",
            "from pathlib import Path",
            "sys.dont_write_bytecode = True",
            "sys.path.insert(0, " + repr(str(package_dir / "blender" / "python")) + ")",
            "import bpy",
            "assert bpy.app.background and bpy.app.version[:2] == (4, 2)",
            "from dsh_blender_runtime.modeling.evaluation import approved_policy, delivery_policy",
            "pack = approved_policy.load_packaged_policy()",
            "policy = delivery_policy.load_delivery_policy()",
            "assert pack.version.digest == " + repr(PACK_DIGEST),
            "assert pack.high_risk.rule_version == 'high-risk-v1'",
            "assert pack.high_risk.content_sha256 == " + repr(HIGH_RISK_DIGEST),
            "assert pack.high_risk.classification_sha256 == " + repr(CLASSIFICATION_DIGEST),
            "assert [item.id for item in pack.high_risk.categories] == " + repr(APPROVED_CATEGORY_IDS),
            "for slot in pack.calibration_slots:",
            "    resolution = pack.resolve_calibration(slot.id)",
            "    assert resolution.value is None and resolution.status.value in ('degraded', 'general_guidance')",
            "assert policy.rule_version == 'high-risk-v1'",
            "print('PACKAGED_BLENDER_OK ' + json.dumps({'blender': list(bpy.app.version[:3]), 'rulepack': pack.version.digest, 'high_risk': pack.high_risk.content_sha256, 'classification': pack.high_risk.classification_sha256, 'categories': len(pack.high_risk.categories)}))",
        ]
    )
    script_path.write_text(script, encoding="utf-8")
    environment = dict(os.environ)
    for key in list(environment):
        if key.startswith(("BLENDER_", "DSH_BLENDER_", "PYTHON")):
            environment.pop(key, None)
    environment["TEMP"] = str(work)
    environment["TMP"] = str(work)
    environment["TMPDIR"] = str(work)
    for key in ("BLENDER_USER_CONFIG", "BLENDER_USER_SCRIPTS", "BLENDER_USER_EXTENSIONS"):
        target = work / key
        target.mkdir(exist_ok=True)
        environment[key] = str(target)
    return subprocess.run(
        [
            str(_blender_executable()),
            "--background",
            "--factory-startup",
            "--disable-autoexec",
            "--offline-mode",
            "--python-exit-code",
            "1",
            "--python",
            str(script_path),
        ],
        cwd=str(project_dir),
        env=environment,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=300,
    )


def _repo_temp_dir(prefix):
    base = ROOT / "temp" / "test-artifacts"
    base.mkdir(parents=True, exist_ok=True)
    return Path(tempfile.mkdtemp(dir=base, prefix=prefix))


def _copy_policy_sources(root):
    (root / "config").mkdir(parents=True, exist_ok=True)
    (root / "tests" / "fixtures" / "modeling").mkdir(parents=True, exist_ok=True)
    shutil.copy2(CONFIG_FILE, root / "config" / "modeling-policy-approval-v1.json")
    shutil.copy2(RULES_SOURCE, root / "tests" / "fixtures" / "modeling" / "evaluation-rules-v1.json")
    shutil.copy2(HIGH_RISK_SOURCE, root / "tests" / "fixtures" / "modeling" / "high-risk-v1.json")


def _copy_minimal_package(source_package, destination, policy_source=None):
    package = Path(destination)
    source = Path(source_package)
    runtime_root = source / "blender" / "python" / "dsh_blender_runtime"
    target_root = package / "blender" / "python" / "dsh_blender_runtime"
    (target_root / "modeling").mkdir(parents=True, exist_ok=True)
    shutil.copy2(runtime_root / "__init__.py", target_root / "__init__.py")
    shutil.copy2(runtime_root / "modeling" / "__init__.py", target_root / "modeling" / "__init__.py")
    shutil.copytree(
        runtime_root / "modeling" / "evaluation",
        target_root / "modeling" / "evaluation",
        ignore=shutil.ignore_patterns("__pycache__", "*.pyc"),
    )
    policy_src = Path(policy_source) if policy_source is not None else source / "lib" / "modeling" / "evaluation-policy-v1.json"
    policy_dst = package / "lib" / "modeling" / "evaluation-policy-v1.json"
    policy_dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(policy_src, policy_dst)
    return package


def _copy_build_root(tmp_path, name):
    root = tmp_path / name
    _copy_policy_sources(root)
    return root


def _run_policy_build(root):
    script_uri = (ROOT / "scripts" / "build-modeling-policy.mjs").resolve().as_uri()
    code = (
        "import { buildModelingPolicy } from "
        + json.dumps(script_uri)
        + "; try { const result = buildModelingPolicy({ root: process.env.BUILD_ROOT });"
        + " console.log('BUILD_OK ' + JSON.stringify(result)); }"
        + " catch (error) { console.error('BUILD_FAIL ' + error.message); process.exit(1); }"
    )
    environment = dict(os.environ)
    environment["BUILD_ROOT"] = str(root)
    return subprocess.run(
        [shutil.which("node") or "node", "--input-type=module", "-e", code],
        cwd=ROOT,
        env=environment,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=120,
    )


def _load_script():
    return "\n".join(
        [
            "import json, sys",
            "from pathlib import Path",
            "package = Path(sys.argv[1])",
            "sys.path.insert(0, str(package / 'blender/python'))",
            "from dsh_blender_runtime.modeling.evaluation import approved_policy, delivery_policy",
            "pack = approved_policy.load_packaged_policy()",
            "policy = delivery_policy.load_delivery_policy()",
            "assert delivery_policy.load_policy_pack() == pack",
            "assert pack.version.digest == " + repr(PACK_DIGEST),
            "assert pack.high_risk.rule_version == 'high-risk-v1'",
            "assert pack.high_risk.content_sha256 == " + repr(HIGH_RISK_DIGEST),
            "assert pack.high_risk.classification_sha256 == " + repr(CLASSIFICATION_DIGEST),
            "assert [item.id for item in pack.high_risk.categories] == " + repr(APPROVED_CATEGORY_IDS),
            "for slot in pack.calibration_slots:",
            "    resolution = pack.resolve_calibration(slot.id)",
            "    assert resolution.value is None and resolution.status.value in ('degraded', 'general_guidance')",
            "assert pack.resolve_calibration('unknown-slot').status.value == 'degraded'",
            "assert policy.rule_version == 'high-risk-v1'",
            "assert policy.content_sha256 == " + repr(HIGH_RISK_DIGEST),
            "assert policy.classification_sha256 == " + repr(CLASSIFICATION_DIGEST),
            "print('PACKAGED_LOAD_OK ' + json.dumps({'rulepack': pack.version.digest, 'high_risk': pack.high_risk.content_sha256, 'classification': pack.high_risk.classification_sha256, 'categories': len(pack.high_risk.categories), 'slots': len(pack.calibration_slots)}))",
        ]
    )


def _tamper_fail_script():
    return "\n".join(
        [
            "import sys",
            "from pathlib import Path",
            "package = Path(sys.argv[1])",
            "sys.path.insert(0, str(package / 'blender/python'))",
            "from dsh_blender_runtime.modeling.evaluation import approved_policy, delivery_policy",
            "approved_policy.load_packaged_policy()",
            "delivery_policy.load_delivery_policy()",
            "print('UNEXPECTED_OK')",
        ]
    )


def test_packaged_policy_source_digests_privacy_and_calibration():
    root = _repo_temp_dir("pkg-")
    original_approved_file = approved_policy.__file__
    original_delivery_file = dp.__file__
    try:
        build_root = root / "build"
        _copy_policy_sources(build_root)
        build_result = _run_policy_build(build_root)
        assert build_result.returncode == 0, build_result.stdout + build_result.stderr
        packaged_file = build_root / "lib" / "modeling" / "evaluation-policy-v1.json"
        assert packaged_file.is_file()
        source_rules = _load_json(RULES_SOURCE)
        source_high = _load_json(HIGH_RISK_SOURCE)
        assert ev.sha256_json(source_rules) == PACK_DIGEST
        assert ev.sha256_json(source_high) == HIGH_RISK_DIGEST
        assert ev.sha256_json(source_high["categories"]) == CLASSIFICATION_DIGEST
        config = _load_json(CONFIG_FILE)
        assert config["approval_date"] == APPROVAL_DATE
        assert config["source_type"] == SOURCE_TYPE
        assert config["user_message_sha256"] == USER_MESSAGE_SHA256
        assert config["scope"]["rulepack"] == {"id": "evaluation-rules", "version": "v1", "sha256": PACK_DIGEST}
        assert config["scope"]["high_risk"] == {
            "rule_version": "high-risk-v1",
            "content_sha256": HIGH_RISK_DIGEST,
            "classification_sha256": CLASSIFICATION_DIGEST,
        }
        config_text = CONFIG_FILE.read_text(encoding="utf-8")
        for marker in PRIVATE_MARKERS:
            assert marker not in config_text, marker
        packaged_text = packaged_file.read_text(encoding="utf-8")
        for marker in PRIVATE_MARKERS:
            assert marker not in packaged_text, marker
        packaged = json.loads(packaged_text)
        assert set(packaged) == {"version", "kind", "approval", "rulepack", "high_risk_categories"}
        assert packaged["version"] == 1 and packaged["kind"] == "dsh-modeling-evaluation-policy"
        assert packaged["approval"] == config
        assert ev.sha256_json(packaged["rulepack"]) == PACK_DIGEST
        assert ev.sha256_json(packaged["high_risk_categories"]) == CLASSIFICATION_DIGEST
        package = _copy_minimal_package(ROOT, root / "package", packaged_file)
        approved_policy.__file__ = str(
            package
            / "blender"
            / "python"
            / "dsh_blender_runtime"
            / "modeling"
            / "evaluation"
            / "approved_policy.py"
        )
        dp.__file__ = str(
            package
            / "blender"
            / "python"
            / "dsh_blender_runtime"
            / "modeling"
            / "evaluation"
            / "delivery_policy.py"
        )
        pack = approved_policy.load_packaged_policy()
        source_pack = rp.load_rulepack(RULES_SOURCE, repo_root=ROOT)
        assert pack.version == ev.RulePackVersion("evaluation-rules", "v1", PACK_DIGEST)
        assert pack.version == source_pack.version
        assert pack.high_risk == source_pack.high_risk
        assert pack.high_risk.rule_version == "high-risk-v1"
        assert pack.high_risk.content_sha256 == HIGH_RISK_DIGEST
        assert pack.high_risk.classification_sha256 == CLASSIFICATION_DIGEST
        assert [item.id for item in pack.high_risk.categories] == APPROVED_CATEGORY_IDS
        assert pack.rules == source_pack.rules
        assert pack.units == source_pack.units
        assert pack.purpose_profiles == source_pack.purpose_profiles
        assert pack.calibration_slots == source_pack.calibration_slots
        assert pack.unknown_disposition == source_pack.unknown_disposition
        for slot in pack.calibration_slots:
            assert slot.status == "uncalibrated" and slot.value is None and slot.evidence_ref is None
            resolution = pack.resolve_calibration(slot.id)
            assert resolution.status is not rp.CalibrationResolutionStatus.CALIBRATED
            assert resolution.value is None
            assert resolution.status in (
                rp.CalibrationResolutionStatus.DEGRADED,
                rp.CalibrationResolutionStatus.GENERAL_GUIDANCE,
            )
        unknown = pack.resolve_calibration("unknown-slot")
        assert unknown.status is rp.CalibrationResolutionStatus.DEGRADED and unknown.value is None
        assert dp.load_delivery_policy() == dp.DeliveryPolicy.from_rulepack(pack)
        with pytest.raises(TypeError):
            approved_policy.load_packaged_policy(ROOT)
    finally:
        approved_policy.__file__ = original_approved_file
        dp.__file__ = original_delivery_file
        shutil.rmtree(root, ignore_errors=True)


def _run_fail_closed_cases(source_package, root):
    root.mkdir(parents=True, exist_ok=True)

    def clone(name):
        project = root / name
        project.mkdir()
        package = project / "node_modules" / "dsh-blender-plugin"
        _copy_minimal_package(source_package, package)
        return project, package

    def packaged_path(package):
        return package / "lib" / "modeling" / "evaluation-policy-v1.json"

    cases = []
    project, package = clone("a")
    packaged_path(package).unlink()
    cases.append(("missing-file", project, package, "missing-packaged-policy"))

    project, package = clone("b")
    data = _load_json(packaged_path(package))
    data.pop("approval")
    _write_json(packaged_path(package), data)
    cases.append(("missing-approval", project, package, "EvaluationValidationError"))

    project, package = clone("c")
    data = _load_json(packaged_path(package))
    data["approval"]["approval_date"] = "2026-12-29"
    _write_json(packaged_path(package), data)
    cases.append(("approval-date", project, package, "EvaluationValidationError"))

    project, package = clone("d")
    data = _load_json(packaged_path(package))
    data["approval"]["user_message_sha256"] = "0" * 64
    _write_json(packaged_path(package), data)
    cases.append(("user-message", project, package, "EvaluationValidationError"))

    project, package = clone("e")
    data = _load_json(packaged_path(package))
    data["rulepack"]["rules"][0]["description"] = data["rulepack"]["rules"][0]["description"] + " tampered"
    _write_json(packaged_path(package), data)
    cases.append(("rule-rewrite", project, package, "EvaluationValidationError"))

    project, package = clone("f")
    data = _load_json(packaged_path(package))
    data["high_risk_categories"][0]["title"] = "tampered risk category"
    local_digest = ev.sha256_json(data["high_risk_categories"])
    data["rulepack"]["high_risk_policy"]["classification_sha256"] = local_digest
    data["approval"]["scope"]["high_risk"]["classification_sha256"] = local_digest
    _write_json(packaged_path(package), data)
    cases.append(("category-self-reported", project, package, "EvaluationValidationError"))

    project, package = clone("g")
    data = _load_json(packaged_path(package))
    data["rulepack"]["pack"]["version"] = "v2"
    data["rulepack"]["status"] = "expired"
    _write_json(packaged_path(package), data)
    cases.append(("expired-version", project, package, "EvaluationValidationError"))

    for name, project, package, expected in cases:
        result = _isolated_python(package, _tamper_fail_script(), cwd=project)
        assert result.returncode != 0, (name, result.stdout, result.stderr)
        assert "UNEXPECTED_OK" not in result.stdout, name
        assert expected in (result.stdout + result.stderr), (name, result.stdout, result.stderr)

    project, package = clone("h")
    packaged_path(package).unlink()
    result = _isolated_python(package, _tamper_fail_script(), cwd=ROOT)
    assert result.returncode != 0
    assert "missing-packaged-policy" in (result.stdout + result.stderr)
    assert "UNEXPECTED_OK" not in result.stdout

    project, package = clone("i")
    wrong_path_script = "\n".join(
        [
            "import sys",
            "from pathlib import Path",
            "package = Path(sys.argv[1])",
            "sys.path.insert(0, str(package / 'blender/python'))",
            "from dsh_blender_runtime.modeling.evaluation import approved_policy",
            "approved_policy.load_packaged_policy(str(package))",
        ]
    )
    result = _isolated_python(package, wrong_path_script, cwd=project)
    assert result.returncode != 0
    assert "TypeError" in (result.stdout + result.stderr)
    return len(cases) + 2


def test_runtime_tamper_delete_and_no_source_fallback_fail_closed():
    root = _repo_temp_dir("pp-")
    try:
        build_root = root / "build"
        _copy_policy_sources(build_root)
        build_result = _run_policy_build(build_root)
        assert build_result.returncode == 0, build_result.stdout + build_result.stderr
        base_package = _copy_minimal_package(
            ROOT, root / "base", build_root / "lib" / "modeling" / "evaluation-policy-v1.json"
        )
        _run_fail_closed_cases(base_package, root / "cases")
    finally:
        shutil.rmtree(root, ignore_errors=True)


def run_installed_package_verification():
    assert PACKAGED_FILE.is_file(), "run npm run build before installed package verification"
    root = _repo_temp_dir("inst-")
    try:
        tarball = _npm_pack(root / "pack")
        project_dir = root / "project"
        project_dir.mkdir()
        package_dir, names = _unpack_package(tarball, project_dir)
        assert "package/lib/modeling/evaluation-policy-v1.json" in names
        assert "package/blender/python/dsh_blender_runtime/modeling/evaluation/approved_policy.py" in names
        assert not any(name == "package/tests" or name.startswith("package/tests/") for name in names)
        assert not any("/tests/" in name for name in names)
        assert not any("__pycache__" in name or name.endswith(".pyc") for name in names)
        policy_text = (package_dir / "lib" / "modeling" / "evaluation-policy-v1.json").read_text(
            encoding="utf-8"
        )
        for marker in PRIVATE_MARKERS:
            assert marker not in policy_text, marker
        python_result = _isolated_python(package_dir, _load_script(), cwd=project_dir)
        assert python_result.returncode == 0, python_result.stdout + python_result.stderr
        assert "PACKAGED_LOAD_OK" in python_result.stdout
        blender_result = _run_blender_probe(package_dir, project_dir)
        assert blender_result.returncode == 0, blender_result.stdout + blender_result.stderr
        assert "PACKAGED_BLENDER_OK" in blender_result.stdout
        fail_closed_cases = _run_fail_closed_cases(package_dir, root / "cases")
        print(python_result.stdout.strip())
        for line in blender_result.stdout.splitlines():
            if "PACKAGED_BLENDER_OK" in line:
                print(line.strip())
        print(
            "PACKAGED_INSTALL_VERIFY_OK "
            + json.dumps(
                {
                    "members": len(names),
                    "tarball": tarball.name,
                    "load": "PACKAGED_LOAD_OK",
                    "blender": "PACKAGED_BLENDER_OK",
                    "fail_closed_cases": fail_closed_cases,
                }
            )
        )
    finally:
        shutil.rmtree(root, ignore_errors=True)


ENSURE_BUILD_NEED = (
    "lib/index.js",
    "lib/client.js",
    "lib/runtime/gateway.js",
    "lib/runtime/engine.js",
    "lib/runtime/catalog/index.js",
    "lib/runtime/config.js",
    "lib/shared/platform/http-probe.js",
    "lib/shared/platform/win-proc.js",
    "lib/shared/platform/file-guard.js",
    "lib/shared/platform/ports.js",
)
ENSURE_BUILD_WATCH_FILES = (
    "package.json",
    "tsconfig.json",
    "tsconfig.build.json",
    "shared/tsconfig.json",
    "runtime/tsconfig.json",
    "tests/tsconfig.json",
    "scripts/tsconfig.json",
)


def _prepare_ensure_build_tree(root):
    _copy_policy_sources(root)
    scripts = root / "scripts"
    scripts.mkdir(parents=True, exist_ok=True)
    for name in ("ensure-build.mjs", "build-modeling-policy.mjs"):
        shutil.copy2(ROOT / "scripts" / name, scripts / name)
    (scripts / "build.mjs").write_text(
        "import fs from 'node:fs'\n"
        "import path from 'node:path'\n"
        "const root = path.resolve(import.meta.dirname, '..')\n"
        "fs.writeFileSync(path.join(root, 'build-invoked'), '1')\n"
        "process.exit(1)\n",
        encoding="utf-8",
    )
    for rel in ENSURE_BUILD_WATCH_FILES:
        target = root / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT / rel, target)
    for rel in ("src", "runtime", "shared", "tests/helpers"):
        (root / rel).mkdir(parents=True, exist_ok=True)
    for rel in ENSURE_BUILD_NEED:
        target = root / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text("// build artifact\n", encoding="utf-8")
    result = _run_policy_build(root)
    assert result.returncode == 0, result.stdout + result.stderr
    output = root / "lib" / "modeling" / "evaluation-policy-v1.json"
    digest = hashlib.sha256(output.read_bytes()).hexdigest()
    marker = root / "lib" / ".build-ok"
    marker.write_text(
        json.dumps({"builtAt": "2026-12-28T00:00:00.000Z", "policySha256": digest}, indent=2) + "\n",
        encoding="utf-8",
    )
    future = time.time() + 60
    os.utime(marker, (future, future))


def _run_ensure_build(root):
    script_uri = (root / "scripts" / "ensure-build.mjs").resolve().as_uri()
    code = (
        "import { ensureBuild } from "
        + json.dumps(script_uri)
        + "; const ok = ensureBuild({ log: false });"
        + " console.log(ok ? 'FRESH_OK' : 'FRESH_MISS'); process.exit(ok ? 0 : 1);"
    )
    return subprocess.run(
        [shutil.which("node") or "node", "--input-type=module", "-e", code],
        cwd=ROOT,
        env=os.environ.copy(),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=120,
    )


def _rewrite_preserving_mtime(path, mutate):
    stat = path.stat()
    data = _load_json(path)
    mutate(data)
    _write_json(path, data)
    os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns))


def test_ensure_build_rejects_deleted_rewritten_or_corrupted_policy_cache():
    root = _repo_temp_dir("eb-")
    try:
        base_tree = root / "base"
        _prepare_ensure_build_tree(base_tree)

        valid = root / "valid"
        shutil.copytree(base_tree, valid)
        valid_result = _run_ensure_build(valid)
        assert valid_result.returncode == 0, valid_result.stdout + valid_result.stderr
        assert "FRESH_OK" in valid_result.stdout
        assert not (valid / "build-invoked").exists()

        cases = []

        def add_case(name):
            dest = root / name
            shutil.copytree(base_tree, dest)
            cases.append((name, dest))
            return dest

        dest = add_case("delete-config")
        (dest / "config" / "modeling-policy-approval-v1.json").unlink()

        dest = add_case("delete-rules")
        (dest / "tests" / "fixtures" / "modeling" / "evaluation-rules-v1.json").unlink()

        dest = add_case("delete-high-risk")
        (dest / "tests" / "fixtures" / "modeling" / "high-risk-v1.json").unlink()

        dest = add_case("delete-watch-file")
        (dest / "package.json").unlink()

        dest = add_case("rewrite-rules")
        _rewrite_preserving_mtime(
            dest / "tests" / "fixtures" / "modeling" / "evaluation-rules-v1.json",
            lambda data: data["rules"][0].__setitem__("description", "tampered with preserved mtime"),
        )

        dest = add_case("rewrite-config")
        _rewrite_preserving_mtime(
            dest / "config" / "modeling-policy-approval-v1.json",
            lambda data: data.__setitem__("approval_date", "2026-12-29"),
        )

        dest = add_case("rewrite-high-risk")
        _rewrite_preserving_mtime(
            dest / "tests" / "fixtures" / "modeling" / "high-risk-v1.json",
            lambda data: data.__setitem__("scope_note", "tampered with preserved mtime"),
        )

        dest = add_case("corrupt-policy")
        (dest / "lib" / "modeling" / "evaluation-policy-v1.json").write_text("{broken", encoding="utf-8")

        for name, dest in cases:
            result = _run_ensure_build(dest)
            assert result.returncode != 0, (name, result.stdout, result.stderr)
            assert "FRESH_OK" not in result.stdout, name
            assert (dest / "build-invoked").is_file(), name
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_build_policy_fails_closed_on_missing_or_tampered_sources(tmp_path):
    root = _copy_build_root(tmp_path, "good-build")
    result = _run_policy_build(root)
    assert result.returncode == 0, result.stdout + result.stderr
    output = root / "lib" / "modeling" / "evaluation-policy-v1.json"
    assert output.is_file()
    assert "BUILD_OK" in result.stdout

    cases = []
    missing_approval = _copy_build_root(tmp_path, "missing-approval-build")
    high = _load_json(missing_approval / "tests" / "fixtures" / "modeling" / "high-risk-v1.json")
    high.pop("approval")
    _write_json(missing_approval / "tests" / "fixtures" / "modeling" / "high-risk-v1.json", high)
    cases.append(("missing-approval", missing_approval))

    bad_rule = _copy_build_root(tmp_path, "bad-rule-build")
    rules = _load_json(bad_rule / "tests" / "fixtures" / "modeling" / "evaluation-rules-v1.json")
    rules["rules"][0]["description"] = "tampered"
    _write_json(bad_rule / "tests" / "fixtures" / "modeling" / "evaluation-rules-v1.json", rules)
    cases.append(("bad-rule", bad_rule))

    bad_config = _copy_build_root(tmp_path, "bad-config-build")
    config = _load_json(bad_config / "config" / "modeling-policy-approval-v1.json")
    config["approval_date"] = "2026-12-29"
    _write_json(bad_config / "config" / "modeling-policy-approval-v1.json", config)
    cases.append(("bad-config", bad_config))

    missing_fixture = _copy_build_root(tmp_path, "missing-fixture-build")
    (missing_fixture / "tests" / "fixtures" / "modeling" / "high-risk-v1.json").unlink()
    cases.append(("missing-fixture", missing_fixture))

    for name, case_root in cases:
        case_output = case_root / "lib" / "modeling" / "evaluation-policy-v1.json"
        case_output.parent.mkdir(parents=True, exist_ok=True)
        case_output.write_text("stale", encoding="utf-8")
        result = _run_policy_build(case_root)
        assert result.returncode != 0, (name, result.stdout, result.stderr)
        assert "BUILD_FAIL" in (result.stdout + result.stderr), name
        assert not case_output.exists(), name


def test_parse_rulepack_rejects_embedded_categories_public_bypass():
    rules = _load_json(RULES_SOURCE)
    high = _load_json(HIGH_RISK_SOURCE)
    with pytest.raises(TypeError):
        rp.parse_rulepack(rules, repo_root=ROOT, embedded_high_risk_categories=high["categories"])


def _prepare_pinned_policy_case(root, *, dev, include_config, mutate_rules=None, mutate_high=None, mutate_config=None):
    _copy_policy_sources(root)
    if dev:
        shutil.copy2(ROOT / "pyproject.toml", root / "pyproject.toml")
    if not include_config:
        (root / "config" / "modeling-policy-approval-v1.json").unlink()
    rules_path = root / "tests" / "fixtures" / "modeling" / "evaluation-rules-v1.json"
    high_path = root / "tests" / "fixtures" / "modeling" / "high-risk-v1.json"
    rules = _load_json(rules_path)
    high = _load_json(high_path)
    if mutate_high is not None:
        mutate_high(high)
    if mutate_rules is not None:
        mutate_rules(rules)
    if mutate_high is not None:
        rules["high_risk_policy"]["content_sha256"] = ev.sha256_json(high)
        rules["high_risk_policy"]["classification_sha256"] = ev.sha256_json(high["categories"])
    _write_json(high_path, high)
    _write_json(rules_path, rules)
    if mutate_config is not None:
        config_path = root / "config" / "modeling-policy-approval-v1.json"
        config = _load_json(config_path)
        mutate_config(config)
        _write_json(config_path, config)
    return root


def test_dev_and_explicit_roots_pin_approved_policy_content():
    root = _repo_temp_dir("pin-")
    try:
        dev_pack = dp.load_policy_pack()
        assert dev_pack.version == ev.RulePackVersion("evaluation-rules", "v1", PACK_DIGEST)
        assert dev_pack.high_risk.rule_version == "high-risk-v1"
        assert dev_pack.high_risk.content_sha256 == HIGH_RISK_DIGEST
        assert dev_pack.high_risk.classification_sha256 == CLASSIFICATION_DIGEST

        explicit_ok = _prepare_pinned_policy_case(
            root / "explicit-ok", dev=False, include_config=False
        )
        explicit_pack = dp.load_policy_pack(explicit_ok)
        assert explicit_pack.version == dev_pack.version
        assert explicit_pack.high_risk == dev_pack.high_risk

        cases = []
        cases.append(
            (
                "rule-rewrite",
                _prepare_pinned_policy_case(
                    root / "rule-rewrite",
                    dev=False,
                    include_config=False,
                    mutate_rules=lambda rules: rules["rules"][0].__setitem__("description", "tampered"),
                ),
                "digest-mismatch",
            )
        )
        cases.append(
            (
                "record-rewrite",
                _prepare_pinned_policy_case(
                    root / "record-rewrite",
                    dev=False,
                    include_config=False,
                    mutate_high=lambda high: high.__setitem__("scope_note", "tampered"),
                ),
                "digest-mismatch",
            )
        )
        cases.append(
            (
                "category-rewrite",
                _prepare_pinned_policy_case(
                    root / "category-rewrite",
                    dev=False,
                    include_config=False,
                    mutate_high=lambda high: high["categories"][0].__setitem__("title", "tampered"),
                ),
                "digest-mismatch",
            )
        )
        cases.append(
            (
                "approval-record-rewrite",
                _prepare_pinned_policy_case(
                    root / "approval-record-rewrite",
                    dev=False,
                    include_config=False,
                    mutate_high=lambda high: high["approval"].__setitem__("purpose", "tampered"),
                ),
                "digest-mismatch",
            )
        )
        cases.append(
            (
                "dev-config-rewrite",
                _prepare_pinned_policy_case(
                    root / "dev-config-rewrite",
                    dev=True,
                    include_config=True,
                    mutate_config=lambda config: config.__setitem__("approval_date", "2026-12-29"),
                ),
                "approval-missing",
            )
        )
        cases.append(
            (
                "dev-config-missing",
                _prepare_pinned_policy_case(
                    root / "dev-config-missing", dev=True, include_config=False
                ),
                "approval-missing",
            )
        )
        cases.append(
            (
                "explicit-config-rewrite",
                _prepare_pinned_policy_case(
                    root / "explicit-config-rewrite",
                    dev=False,
                    include_config=True,
                    mutate_config=lambda config: config.__setitem__("approval_date", "2026-12-29"),
                ),
                "approval-missing",
            )
        )
        for name, case_root, expected_code in cases:
            with pytest.raises(ev.EvaluationValidationError) as caught:
                dp.load_policy_pack(case_root)
            assert caught.value.code == expected_code, (name, caught.value.code, caught.value.detail)
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_npm_pack_uses_single_selected_cli_without_retry(monkeypatch):
    root = _repo_temp_dir("np-")
    try:
        fake_cli = root / "fake-npm.js"
        fake_cli.write_text("process.exit(7)\n", encoding="utf-8")
        monkeypatch.delenv("MODELING_NPM_CLI", raising=False)
        monkeypatch.setenv("npm_execpath", str(fake_cli))
        with pytest.raises(AssertionError) as caught:
            _npm_pack(root / "pack")
        assert "npm pack failed" in str(caught.value)
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_standalone_command_entry_available():
    result = subprocess.run(
        [sys.executable, str(Path(__file__)), "--help"],
        cwd=ROOT,
        env=os.environ.copy(),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=60,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert "usage:" in result.stdout.lower(), result.stdout


def test_minimal_package_copy_only_includes_required_files():
    root = _repo_temp_dir("mc-")
    try:
        source = root / "source"
        runtime = source / "blender" / "python" / "dsh_blender_runtime"
        (runtime / "modeling" / "evaluation").mkdir(parents=True)
        (runtime / "__init__.py").write_text("", encoding="utf-8")
        (runtime / "modeling" / "__init__.py").write_text("", encoding="utf-8")
        (runtime / "modeling" / "evaluation" / "approved_policy.py").write_text("", encoding="utf-8")
        policy = source / "lib" / "modeling" / "evaluation-policy-v1.json"
        policy.parent.mkdir(parents=True)
        policy.write_text("{}", encoding="utf-8")
        (source / "skills").mkdir()
        (source / "skills" / "extra.md").write_text("extra", encoding="utf-8")
        (source / "lib" / "client.js").write_text("extra", encoding="utf-8")
        destination = _copy_minimal_package(source, root / "dest")
        assert (destination / "blender/python/dsh_blender_runtime/__init__.py").is_file()
        assert (destination / "blender/python/dsh_blender_runtime/modeling/evaluation/approved_policy.py").is_file()
        assert (destination / "lib/modeling/evaluation-policy-v1.json").is_file()
        assert not (destination / "skills").exists()
        assert not (destination / "lib/client.js").exists()
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_blender_executable_does_not_fallback_to_machine_specific_p0(monkeypatch):
    root = _repo_temp_dir("bl-")
    try:
        fake_root = root / "repo"
        fake_root.mkdir()
        binary = "blender-4.2.23-windows-x64/blender.exe" if sys.platform == "win32" else "blender"
        p0 = root / "p0" / binary
        p0.parent.mkdir(parents=True)
        p0.write_text("", encoding="utf-8")
        monkeypatch.delenv("DSH_BLENDER_EXE", raising=False)
        monkeypatch.delenv("BLENDER_BIN", raising=False)
        monkeypatch.setattr(sys.modules[__name__], "ROOT", fake_root)
        with pytest.raises(AssertionError):
            _blender_executable()
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_real_blender_check_is_not_implicit_pytest_row():
    module = sys.modules[__name__]
    assert not hasattr(module, "test_npm_pack_isolated_python_and_blender_load_from_package")
    assert not hasattr(module, "installed_package")
    assert list(inspect.signature(test_runtime_tamper_delete_and_no_source_fallback_fail_closed).parameters) == []


def test_packaged_policy_core_does_not_require_repo_build_artifact(monkeypatch):
    monkeypatch.setattr(
        sys.modules[__name__],
        "PACKAGED_FILE",
        ROOT / "lib" / "modeling" / "absent-policy.json",
    )
    test_packaged_policy_source_digests_privacy_and_calibration()


def _make_directory_link(link, target):
    if os.name == "nt":
        result = subprocess.run(
            [
                shutil.which("node") or "node",
                "-e",
                "require('node:fs').symlinkSync(process.argv[1], process.argv[2], 'junction')",
                str(target),
                str(link),
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=60,
        )
        assert result.returncode == 0, result.stdout + result.stderr
    else:
        os.symlink(target, link, target_is_directory=True)


def _caught_packaged_error_script():
    return "\n".join(
        [
            "import sys",
            "from pathlib import Path",
            "package = Path(sys.argv[1])",
            "sys.path.insert(0, str(package / 'blender/python'))",
            "from dsh_blender_runtime.modeling.evaluation import approved_policy",
            "from dsh_blender_runtime.modeling.evaluation.coverage import EvaluationValidationError",
            "try:",
            "    approved_policy.load_packaged_policy()",
            "except EvaluationValidationError as error:",
            "    print('PACKAGED_ERROR ' + error.code + ' ' + error.path + ' ' + error.detail)",
            "except Exception as error:",
            "    print('OTHER_ERROR ' + type(error).__name__ + ' ' + str(error))",
            "else:",
            "    print('UNEXPECTED_OK')",
        ]
    )


def test_packaged_policy_rejects_symlink_escape_and_hides_machine_paths():
    root = _repo_temp_dir("sy-")
    link = None
    try:
        build_root = root / "build"
        _copy_policy_sources(build_root)
        build_result = _run_policy_build(build_root)
        assert build_result.returncode == 0, build_result.stdout + build_result.stderr
        policy_file = build_root / "lib" / "modeling" / "evaluation-policy-v1.json"

        package = _copy_minimal_package(ROOT, root / "escape-package", policy_file)
        outside = root / "outside"
        outside.mkdir()
        shutil.copy2(policy_file, outside / "evaluation-policy-v1.json")
        shutil.rmtree(package / "lib" / "modeling")
        link = package / "lib" / "modeling"
        _make_directory_link(link, outside)
        project = root / "escape-project"
        project.mkdir()
        escape_result = _isolated_python(package, _caught_packaged_error_script(), cwd=project)
        assert escape_result.returncode == 0, escape_result.stdout + escape_result.stderr
        escape_output = escape_result.stdout + escape_result.stderr
        assert "UNEXPECTED_OK" not in escape_output, escape_output
        assert "PACKAGED_ERROR invalid-value" in escape_output, escape_output
        assert str(package) not in escape_output, escape_output
        assert str(root) not in escape_output, escape_output

        missing = _copy_minimal_package(ROOT, root / "missing-package", policy_file)
        (missing / "lib" / "modeling" / "evaluation-policy-v1.json").unlink()
        missing_project = root / "missing-project"
        missing_project.mkdir()
        missing_result = _isolated_python(missing, _caught_packaged_error_script(), cwd=missing_project)
        assert missing_result.returncode == 0, missing_result.stdout + missing_result.stderr
        missing_output = missing_result.stdout + missing_result.stderr
        assert "UNEXPECTED_OK" not in missing_output, missing_output
        assert "PACKAGED_ERROR missing-packaged-policy" in missing_output, missing_output
        assert str(missing) not in missing_output, missing_output
        assert str(root) not in missing_output, missing_output
    finally:
        if link is not None:
            try:
                link.rmdir()
            except OSError:
                pass
        shutil.rmtree(root, ignore_errors=True)


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Verify the packaged approved evaluation policy with isolated Python and Blender 4.2."
    )
    parser.add_argument(
        "--installed-verify",
        action="store_true",
        help="run npm pack, isolated Python, real Blender 4.2 and fail-closed verification",
    )
    parser.parse_args(argv)
    run_installed_package_verification()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
