# -*- coding: utf-8 -*-
"""Read-only manifest validation for deliver_verify."""
import json
import os

from .common import _dv_dump, _dv_win

_DV_VERIFY_SCOPE = "delivery_file_consistency"
_DV_ROLE_EXT = {"obj": "obj", "mtl": "mtl", "stl": "stl"}
_DV_FMT_ROLES = {"obj": ("obj", "mtl"), "stl": ("stl",)}
_DV_REQUIRED_ROLE = {"obj": "obj", "stl": "stl"}
_DV_EXT_KEYS = ("name", "status", "exit_code", "timed_out", "complete")
_DV_EXT_FORBIDDEN = ("cmd", "argv", "command", "commands", "shell", "exec", "script", "executable", "program", "args")
_DV_QUALITY_NOTE = "本核对只验证交付文件与清单的一致性（文件身份/摘要/尺寸/格式结构），不评估建模质量、可打印性或造型复现"
_DV_AUTH_NOTE = "deliver_verify 只核对文件与清单一致性，不签发交付授权、审批或质量通过，不改变 gate/权限；通过不等于获准交付"
_DV_UNCOVERED_BASE = (
    "建模质量未评估：文件存在、摘要一致和格式结构通过不等同于模型造型、拓扑、可打印性或还原度通过",
    "不重新导入 Blender，也不核对清单之外未声明的文件、贴图或下游格式",
    "本插件只读复查，不执行任何外部进程或脚本；外部状态只是诊断输入，不能冒充可信执行或提升为通过",
)


def _dv_name_ok(name):
    if not isinstance(name, str) or not name or name in (".", ".."):
        return False
    return "/" not in name and "\\" not in name and "\x00" not in name and os.path.basename(name) == name


def _dv_within(root_real, path):
    try:
        root = os.path.normcase(os.path.abspath(root_real))
        cand = os.path.normcase(os.path.abspath(str(path)))
        return os.path.commonpath([root, cand]) == root
    except Exception:
        return False


def _dv_abs(path):
    try:
        return os.path.abspath(str(path))
    except Exception:
        return str(path)


def _dv_resolve_declared(root, entry, target_file=None):
    """Resolve one manifest file entry inside the delivery root; never read outside."""
    f = entry if isinstance(entry, dict) else {}
    rp = _dv_win(str(f.get("path") or "")).strip()
    fname = str(f.get("name") or "").strip()
    name = fname or os.path.basename(rp.replace("\\", "/").rsplit("/", 1)[-1])
    if not _dv_name_ok(name):
        return {"name": name or "", "path": "", "status": "invalid", "detail": "清单条目缺少合法文件名"}
    root_real = os.path.realpath(str(root or ""))
    if not rp:
        return {"name": name, "path": "", "status": "invalid", "detail": "清单条目缺少 path"}
    if not os.path.isabs(rp):
        cand = _dv_abs(os.path.join(root_real, rp))
        if not _dv_within(root_real, cand):
            return {"name": name, "path": "", "status": "out_of_bounds",
                    "detail": "相对路径越出交付目录: %s" % rp}
    else:
        cand = _dv_abs(rp)
        if not _dv_within(root_real, cand):
            if os.path.exists(cand):
                return {"name": name, "path": "", "status": "out_of_bounds",
                        "detail": "清单路径位于交付目录之外: %s" % rp}
            tf = _dv_abs(_dv_win(target_file)) if target_file else ""
            if (tf and _dv_within(root_real, os.path.realpath(tf))
                    and os.path.basename(tf) == name and os.path.isfile(tf)):
                return {"name": name, "path": tf, "status": "ok",
                        "detail": "路径已迁移：按单文件目标核对交付目录内同名文件"}
            return {"name": name, "path": "", "status": "out_of_bounds",
                    "detail": "清单路径位于交付目录之外且目录内没有可核对的同名文件: %s" % rp}
    if os.path.basename(cand) != name:
        return {"name": name, "path": "", "status": "invalid",
                "detail": "清单文件名与路径不一致: %s != %s" % (name, os.path.basename(cand))}
    if os.path.isfile(cand):
        real = os.path.realpath(cand)
        if not _dv_within(root_real, real):
            return {"name": name, "path": "", "status": "out_of_bounds",
                    "detail": "实际文件越出交付目录: %s" % real}
        return {"name": name, "path": cand, "status": "ok", "detail": ""}
    if os.path.exists(cand):
        return {"name": name, "path": "", "status": "invalid", "detail": "清单路径不是普通文件: %s" % cand}
    return {"name": name, "path": cand, "status": "missing", "detail": "清单里的文件不存在: %s" % cand}


def _dv_entry_problems(entry):
    if not isinstance(entry, dict):
        return ["条目不是对象"]
    probs = []
    name = entry.get("name")
    if not _dv_name_ok(name):
        probs.append("name 缺失或非法")
    path = entry.get("path")
    if not isinstance(path, str) or not path.strip():
        probs.append("path 缺失")
    elif _dv_name_ok(name):
        recorded = os.path.basename(_dv_win(path).replace("\\", "/"))
        if recorded != name:
            probs.append("name 与 path 文件名不一致")
    md5 = entry.get("md5")
    if not isinstance(md5, str) or len(md5) != 32 or md5 != md5.lower() or any(c not in "0123456789abcdef" for c in md5):
        probs.append("md5 缺失或不是 32 位小写十六进制")
    size = entry.get("bytes")
    if not isinstance(size, int) or isinstance(size, bool) or size <= 0:
        probs.append("bytes 缺失或不是正整数")
    role = entry.get("role")
    if not isinstance(role, str) or role not in _DV_ROLE_EXT:
        probs.append("role 缺失或未知")
    return probs


def _dv_manifest_meta(man, man_path, man_src, chk, rejected):
    fmt = str(man.get("fmt") or "").strip().lower()
    fmt_ok = fmt in _DV_FMT_ROLES
    chk("manifest_fmt_valid", fmt_ok, "fmt=%r（仅支持 obj/stl）" % man.get("fmt"), fmt=fmt)
    if not fmt_ok:
        rejected.append({"kind": "manifest_invalid", "name": "fmt", "detail": "清单 fmt 缺失或非法"})
    name = str(man.get("name") or "").strip()
    name_ok = _dv_name_ok(name)
    if man_path:
        base = os.path.basename(str(man_path))
        name_ok = name_ok and base == name + "_manifest.json"
        detail = "清单文件名 %s / 记录的 name=%r" % (base, name)
    else:
        detail = "内存清单 name=%r（无磁盘清单文件名可对）" % name
    chk("manifest_name_match", name_ok, detail, manifest_name=name)
    if not name_ok:
        rejected.append({"kind": "manifest_invalid", "name": "name", "detail": detail})
    counts = man.get("counts")
    counts_ok = isinstance(counts, dict) and all(
        isinstance(counts.get(k), int) and not isinstance(counts.get(k), bool) and counts.get(k) > 0
        for k in ("objects", "triangles")
    )
    counts_ok = counts_ok and isinstance(counts.get("vertices"), int) and not isinstance(counts.get("vertices"), bool) and counts.get("vertices", -1) >= 0
    chk("manifest_counts_valid", counts_ok, "counts=%r（objects/triangles 为正整数，vertices >= 0）" % (counts,))
    if not counts_ok:
        rejected.append({"kind": "manifest_invalid", "name": "counts", "detail": "清单 counts 缺失或非法"})
    files = man.get("files")
    files_ok = isinstance(files, list) and len(files) > 0 and all(isinstance(f, dict) for f in files)
    count_text = len(files) if isinstance(files, list) else type(files).__name__
    chk("manifest_files_present", files_ok, "清单 files 条目数=%s（必须是非空对象列表）" % count_text)
    if not files_ok:
        rejected.append({"kind": "manifest_invalid", "name": "files", "detail": "清单 files 缺失或为空，不能把部分文件当整体"})
    return {"fmt": fmt, "name": name, "files": files if isinstance(files, list) else []}


def _dv_check_entry(man, fmt, entry, index, root, target_file, obs, summary, rejected, chk, seen):
    entry_dict = entry if isinstance(entry, dict) else {}
    declared = str(entry_dict.get("name") or entry_dict.get("role") or "entry_%d" % index).strip()
    base = declared if _dv_name_ok(declared) else "entry_%d" % index
    problems = _dv_entry_problems(entry)
    chk("manifest_entry_valid:" + base, not problems, "; ".join(problems) if problems else "身份/摘要/尺寸字段齐全",
        role=entry_dict.get("role"), md5=entry_dict.get("md5"), bytes=entry_dict.get("bytes"))
    if problems:
        rejected.append({"kind": "manifest_invalid", "name": base, "detail": "; ".join(problems)})
    role = entry_dict.get("role")
    expected_roles = _DV_FMT_ROLES.get(fmt, ())
    ext = base.rsplit(".", 1)[-1].lower() if "." in base else ""
    role_ok = role in expected_roles and _DV_ROLE_EXT.get(role) == ext
    chk("manifest_role_match:" + base, role_ok, "role=%r 扩展名=%r fmt=%s（允许 %s）" % (role, ext, fmt, list(expected_roles)))
    if not role_ok:
        rejected.append({"kind": "manifest_invalid", "name": base, "detail": "role 或扩展名与 fmt=%s 不符" % fmt})
    dup = [kind for kind, value in (("role", role), ("name", base)) if value in seen[kind]]
    chk("manifest_entry_unique:" + base, not dup, "重复字段: %s" % dup if dup else "role/name 唯一")
    if dup:
        rejected.append({"kind": "manifest_invalid", "name": base, "detail": "清单条目重复: %s" % dup})
    for kind, value in (("role", role), ("name", base)):
        seen[kind].add(value)
    res = _dv_resolve_declared(root, entry, target_file)
    status = res["status"]
    within = status != "out_of_bounds"
    chk("file_within_root:" + base, within, res["detail"] or "位于交付目录内",
        path=res.get("path") or entry_dict.get("path"))
    if not within:
        summary["out_of_bounds"].append({"name": base, "path": entry_dict.get("path"), "detail": res["detail"]})
        rejected.append({"kind": "out_of_bounds", "name": base, "detail": res["detail"]})
        return
    if status == "invalid":
        summary["missing"].append({"name": base, "reason": res["detail"]})
        rejected.append({"kind": "manifest_invalid", "name": base, "detail": res["detail"]})
        return
    if status == "missing":
        summary["missing"].append({"name": base, "reason": "missing_file", "path": res.get("path")})
        rejected.append({"kind": "missing", "name": base, "detail": res["detail"]})
        return
    observed = (obs.get("files") or {}).get(base) or {}
    reasons = []
    if not observed or not observed.get("md5"):
        reasons.append("not_read")
    if observed.get("md5") and entry_dict.get("md5") and observed["md5"] != entry_dict["md5"]:
        reasons.append("md5_mismatch")
    if observed.get("bytes") is not None and isinstance(entry_dict.get("bytes"), int) and observed["bytes"] != entry_dict["bytes"]:
        reasons.append("size_mismatch")
    if res.get("detail"):
        summary["notes"].append({"name": base, "detail": res["detail"]})
    if reasons:
        summary["replaced"].append({"name": base, "reason": ",".join(reasons),
                                    "expected_md5": entry_dict.get("md5"), "actual_md5": observed.get("md5")})
        rejected.append({"kind": "replaced", "name": base, "detail": ",".join(reasons)})
    else:
        summary["delivered"].append(base)


def _deliver_verify_consistency(_state):
    man = _state.get("man")
    chk = _state.get("chk")
    root = _state.get("d")
    man_path, man_src = _state.get("man_path"), _state.get("man_src")
    target_file = _state.get("target_file")
    obs = _state.get("obs") or {}
    rejected = []
    summary = {"due": [], "delivered": [], "missing": [], "replaced": [], "out_of_bounds": [], "undeclared": [], "notes": []}
    chk("manifest_is_object", isinstance(man, dict), "清单必须是 JSON 对象")
    if not isinstance(man, dict):
        rejected.append({"kind": "manifest_invalid", "name": "manifest", "detail": "清单不是 JSON 对象"})
        _state["consistency_summary"], _state["consistency_rejected"] = summary, rejected
        _state["consistency_done"] = True
        return
    meta = _dv_manifest_meta(man, man_path, man_src, chk, rejected)
    fmt, files = meta["fmt"], meta["files"]
    seen = {"role": set(), "name": set()}
    for index, entry in enumerate(files):
        _dv_check_entry(man, fmt, entry, index, root, target_file, obs, summary, rejected, chk, seen)
    declared_names = [e.get("name") for e in files if isinstance(e, dict) and isinstance(e.get("name"), str)]
    declared_roles = [e.get("role") for e in files if isinstance(e, dict)]
    if target_file and not target_file.endswith("_manifest.json"):
        target_key = os.path.normcase(os.path.realpath(target_file))
        resolved = (_dv_resolve_declared(root, item, target_file) for item in files)
        matches = any(row["status"] == "ok" and os.path.normcase(os.path.realpath(row["path"])) == target_key
                      for row in resolved)
        chk("requested_file_declared", matches, "核实本次指定的文件与清单记录指向同一文件")
        if not matches:
            summary["undeclared"].append(os.path.basename(target_file))
            rejected.append({"kind": "undeclared", "name": os.path.basename(target_file), "detail": "请求文件不在清单内"})
    if fmt == "obj":
        declared_mtl = {e.get("name") for e in files if isinstance(e, dict) and e.get("role") == "mtl"}
        for library in (obs.get("obj") or {}).get("mtllib", []):
            present = _dv_name_ok(library) and library in declared_mtl and library in summary["delivered"]
            chk("mtllib_declared:" + library, present, "OBJ 引用的材质库必须随清单交付")
            if not present and library not in declared_mtl:
                summary["missing"].append({"name": library, "reason": "mtllib_unverified"})
                rejected.append({"kind": "missing", "name": library, "detail": "未核实 OBJ 引用的材质库"})
    required = _DV_REQUIRED_ROLE.get(fmt)
    due_ok = bool(required) and required in declared_roles
    chk("manifest_due_complete", due_ok, "必需 role=%r / 清单声明 roles=%r" % (required, declared_roles))
    if not due_ok:
        summary["missing"].append({"name": None, "role": required, "reason": "due_role_not_declared"})
        rejected.append({"kind": "missing", "name": str(required), "detail": "清单未声明必需交付角色 %r" % required})
    due = sorted(set(declared_names))
    man_base = os.path.basename(str(man_path)) if man_path else None
    if man_path and root and _dv_within(os.path.realpath(str(root)), man_path) and os.path.isfile(str(man_path)):
        due = sorted(set(due) | {man_base})
        summary["delivered"].append(man_base)
    summary["due"] = due
    name = meta["name"] if _dv_name_ok(meta["name"]) else ""
    if name and root:
        for suffix in (".obj", ".mtl", ".stl"):
            sibling = name + suffix
            if sibling in declared_names or sibling == man_base:
                continue
            if os.path.isfile(os.path.join(str(root), sibling)):
                summary["undeclared"].append(sibling)
                chk("delivered_not_declared:" + sibling, False, "目录里存在未申报的交付物: %s（应交与已交不一致）" % sibling)
                rejected.append({"kind": "undeclared", "name": sibling, "detail": "文件已交付但未写入清单"})
    summary["delivered"] = sorted(set(summary["delivered"]))
    if man_src and "memory" in str(man_src):
        summary["notes"].append({"name": "manifest", "detail": "清单来源为内存记录（较弱），未核对磁盘清单"})
    elif man_path and root and not _dv_within(os.path.realpath(str(root)), man_path):
        summary["notes"].append({"name": "manifest", "detail": "显式清单文件位于交付目录之外"})
    _state["consistency_summary"], _state["consistency_rejected"] = summary, rejected
    _state["consistency_done"] = True


def _dv_external_problem(item):
    if not isinstance(item, dict):
        return "invalid", "外部状态必须是对象（不含命令）"
    forbidden = sorted(set(item) & set(_DV_EXT_FORBIDDEN))
    if forbidden:
        return "invalid", "不接受命令/脚本字段 %s：本插件只读复查，不执行任何外部进程或脚本" % forbidden
    extra = sorted(set(item) - set(_DV_EXT_KEYS))
    if extra:
        return "invalid", "不支持的字段 %s（允许字段仅 name/status/exit_code/timed_out/complete；不接受 trusted/ok/authorize 等）" % extra
    name = item.get("name")
    if name is not None and (not isinstance(name, str) or not name.strip()):
        return "invalid", "name 必须是非空字符串"
    status = item.get("status")
    if status is not None and not isinstance(status, str):
        return "invalid", "status 必须是字符串"
    code = item.get("exit_code")
    if code is not None and (isinstance(code, bool) or not isinstance(code, int)):
        return "invalid", "exit_code 必须是整数或 null"
    for key in ("timed_out", "complete"):
        val = item.get(key)
        if val is not None and not isinstance(val, bool):
            return "invalid", "%s 必须是布尔值或 null" % key
    return "", ""


def _dv_external_outcome(item):
    category, detail = _dv_external_problem(item)
    if category:
        return category, "invalid", detail
    status = item.get("status")
    text = status.strip().lower() if isinstance(status, str) else ""
    code = item.get("exit_code")
    if item.get("timed_out") is True or text in ("timeout", "timed_out", "timed-out"):
        return "blocked", "timeout", "外部状态报告超时：阻断（外部状态仅作诊断，不能提升为通过）"
    if item.get("complete") is False or text in ("incomplete", "partial"):
        return "blocked", "incomplete", "外部状态不完整：阻断（外部状态仅作诊断，不能提升为通过）"
    if isinstance(code, int) and code != 0:
        return "blocked", "nonzero_exit", "外部状态报告非零退出码 %d：阻断" % code
    if not text:
        return "blocked", "missing_status", "缺少外部状态 status：缺失状态阻断"
    if text in ("fail", "failed", "error", "nonzero", "non_zero"):
        return "blocked", "failed", "外部状态报告失败：阻断"
    if text in ("missing", "unavailable", "not_run", "notrun", "unknown"):
        return "blocked", "missing_status", "外部状态缺失/未运行：阻断"
    if text in ("pass", "passed", "ok", "success", "succeeded", "exit_zero", "zero"):
        return "untrusted", "hand_filled_success", "手填成功不可冒充可信执行：本插件不执行外部命令，外部状态仅作诊断，不能作为通过依据"
    return "blocked", "unknown_status", "未知外部状态 %r：按不完整阻断" % status


def _dv_external_one(item, index):
    raw_name = item.get("name") if isinstance(item, dict) else None
    name = raw_name if isinstance(raw_name, str) and raw_name.strip() else "check_%d" % (index + 1)
    category, reason, detail = _dv_external_outcome(item)
    entry = item if isinstance(item, dict) else {}
    record = {
        "name": name, "ok": False, "executed": False, "trusted": False,
        "status": entry.get("status"), "exit_code": entry.get("exit_code"),
        "timed_out": entry.get("timed_out"), "complete": entry.get("complete"),
        "category": category, "reason": reason, "detail": detail,
    }
    verdict = {"name": "external_check:" + name, "ok": False, "detail": detail, "kind": "external_check",
               "executed": False, "trusted": False, "reason": reason}
    kinds = {"invalid": "external_check_invalid", "blocked": "external_check_blocked", "untrusted": "external_check_untrusted"}
    reject = {"kind": kinds.get(category, "external_check_blocked"), "name": name, "detail": detail, "reason": reason}
    return record, verdict, reject


def _dv_run_external(declared):
    records, verdicts, rejected, notes = [], [], [], []
    if declared is None or declared == [] or declared == ():
        notes.append("未提供外部诊断状态（external_checks 为空）：本插件不执行外部命令，外部/下游状态未覆盖")
        return records, verdicts, rejected, notes
    if not isinstance(declared, (list, tuple)):
        detail = "external_checks 只能是外部诊断状态列表（{name?, status, exit_code?, timed_out?, complete?}）；本插件不执行任何外部进程或脚本"
        rejected.append({"kind": "external_check_invalid", "name": "external_checks", "detail": detail})
        verdicts.append({"name": "external_check:declaration", "ok": False, "detail": detail,
                         "executed": False, "trusted": False, "kind": "external_check"})
        notes.append("外部诊断状态无法解析，未采用任何外部状态")
        return records, verdicts, rejected, notes
    for index, item in enumerate(declared):
        record, verdict, reject = _dv_external_one(item, index)
        records.append(record)
        verdicts.append(verdict)
        rejected.append(reject)
    notes.append("外部状态仅作诊断输入（共 %d 条）：本插件不执行任何外部进程或脚本，外部状态永远不会使交付提升为通过" % len(declared))
    return records, verdicts, rejected, notes


def _dv_finalize_verify(raw, state):
    try:
        result = json.loads(raw) if isinstance(raw, str) else raw
    except Exception as exc:
        return _dv_dump({"ok": False, "error": "verify 回执无法解析: %s" % str(exc)[:120], "checks": []})
    if not isinstance(result, dict):
        return _dv_dump({"ok": False, "error": "verify 回执不是对象", "checks": []})
    checks = result.get("checks") if isinstance(result.get("checks"), list) else []
    rejected = list(state.get("consistency_rejected") or [])
    uncovered = list(_DV_UNCOVERED_BASE)
    empty_summary = {"due": [], "delivered": [], "missing": [], "replaced": [], "out_of_bounds": [], "undeclared": [], "notes": []}
    summary = state.get("consistency_summary") or empty_summary
    for note in summary.get("notes") or []:
        detail = str(note.get("detail") or "")
        if "内存" in detail or "memory" in detail.lower():
            uncovered.append("清单来源为内存记录（较弱）：未核对磁盘清单文件")
    if not state.get("consistency_done"):
        rejected.append({"kind": "not_verified", "detail": "清单或路径不可用，未完成逐文件一致性核对"})
    failed_before = [c.get("name") for c in checks if isinstance(c, dict) and not c.get("ok")]
    if "manifest_within_root" in failed_before and not any(item.get("kind") == "out_of_bounds" for item in rejected):
        rejected.append({"kind": "out_of_bounds", "name": "manifest", "detail": "清单文件不在交付目录内（含链接逃逸），未读取"})
    ext_records, ext_verdicts, ext_rejected, ext_notes = _dv_run_external(state.get("external_checks"))
    checks.extend(ext_verdicts)
    rejected.extend(ext_rejected)
    uncovered.extend(ext_notes)
    result["checks"] = checks
    failed = [c["name"] for c in checks if isinstance(c, dict) and not c.get("ok")]
    passed = len([c for c in checks if isinstance(c, dict) and c.get("ok")])
    result["passed"], result["failed"], result["failed_checks"] = passed, len(failed), failed
    declared_ok = result.get("ok") is True
    final_ok = bool(declared_ok and not failed and not rejected)
    if not final_ok and not rejected:
        rejected.append({"kind": "check_failed", "detail": "未通过检查: %s" % ", ".join(failed)})
    result["ok"] = final_ok
    result["scope"] = _DV_VERIFY_SCOPE
    result["quality"] = {"assessed": False, "verdict": "not_assessed", "note": _DV_QUALITY_NOTE}
    result["authorization"] = {"granted": False, "issuer": "none", "note": _DV_AUTH_NOTE}
    dedup = []
    for item in uncovered:
        if item not in dedup:
            dedup.append(item)
    result["uncovered"] = dedup
    result["rejected"] = rejected
    result["consistency"] = summary
    result["external_checks"] = ext_records
    result["note"] = ("逐项核对；任何一项 FAIL 都意味着这个交付物不能按清单归档；"
                      "通过仅代表文件与清单一致（格式层），不代表建模质量，也不构成交付授权")
    if state.get("hash_only"):
        result["note"] = "仅核对清单所列文件的字节数和 SHA-256，不验证文件格式、模型质量或交付授权"
        result["quality"]["note"] = result["note"]
    return _dv_dump(result)
