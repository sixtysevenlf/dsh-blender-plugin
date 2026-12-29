# ruff: noqa: F821
# -*- coding: utf-8 -*-
"""Delivery manifest / file consistency review (task 1.55; extends deliver_verify)."""
from . import common as _common_mod
globals().update({_k: _v for _k, _v in vars(_common_mod).items() if not _k.startswith('__')})

_DV_VERIFY_SCOPE = "delivery_file_consistency"
_DV_ROLE_EXT = {"obj": "obj", "mtl": "mtl", "stl": "stl"}
_DV_FMT_ROLES = {"obj": ("obj", "mtl"), "stl": ("stl",)}
_DV_REQUIRED_ROLE = {"obj": "obj", "stl": "stl"}
_DV_EXT_KEYS = ("name", "cmd", "timeout_s")
_DV_QUALITY_NOTE = "本核对只验证交付文件与清单的一致性（文件身份/摘要/尺寸/格式结构），不评估建模质量、可打印性或造型复现"
_DV_AUTH_NOTE = "deliver_verify 只核对文件与清单一致性，不签发交付授权、审批或质量通过，不改变 gate/权限；通过不等于获准交付"
_DV_UNCOVERED_BASE = (
    "建模质量未评估：文件存在、摘要一致和格式结构通过不等同于模型造型、拓扑、可打印性或还原度通过",
    "不重新导入 Blender，也不核对清单之外未声明的文件、贴图或下游格式",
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
            if tf and _dv_within(root_real, tf) and os.path.basename(tf) == name and os.path.isfile(tf):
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
        return "检查声明必须是对象"
    extra = sorted(set(item) - set(_DV_EXT_KEYS))
    if extra:
        return "不支持的字段 %s（可选字段仅 name/cmd/timeout_s；不允许 optional/skip/authorize 等）" % extra
    cmd = item.get("cmd")
    if not isinstance(cmd, (list, tuple)) or not cmd or not all(isinstance(x, str) and x.strip() for x in cmd):
        return "cmd 必须是非空 argv 字符串列表（不接受 shell 字符串）"
    timeout = item.get("timeout_s", 60)
    if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or not (0 < timeout <= 300):
        return "timeout_s 必须在 (0, 300] 秒内"
    name = item.get("name")
    if name is not None and (not isinstance(name, str) or not name.strip()):
        return "name 必须是非空字符串"
    return ""


def _dv_external_one(item, index, root):
    raw_name = item.get("name") if isinstance(item, dict) else None
    name = raw_name if isinstance(raw_name, str) and raw_name.strip() else "check_%d" % (index + 1)
    problem = _dv_external_problem(item)
    if problem:
        record = {"name": name, "cmd": None, "ok": False, "exit_code": None, "stdout": "", "stderr": "", "error": problem}
        verdict = {"name": "external_check:" + name, "ok": False, "detail": "声明的外部检查被拒绝: " + problem,
                   "exit_code": None, "kind": "external_check"}
        return record, verdict, {"kind": "external_check_invalid", "name": name, "detail": problem}
    cmd = [str(x) for x in item["cmd"]]
    timeout = float(item.get("timeout_s", 60))
    code, stdout, stderr, error = None, "", "", ""
    try:
        import subprocess
        cp = subprocess.run(cmd, cwd=str(root) if root else None, capture_output=True, text=True,
                            encoding="utf-8", errors="replace", timeout=timeout, shell=False)
        code = int(cp.returncode)
        stdout = (cp.stdout or "")[-400:]
        stderr = (cp.stderr or "")[-400:]
        if code != 0:
            error = "退出码非零: %d" % code
    except FileNotFoundError as exc:
        error = "命令不存在或无法启动: %s" % str(exc)[:160]
    except Exception as exc:
        error = "外部检查异常（%s）: %s" % (type(exc).__name__, str(exc)[:160])
    ok = code == 0 and not error
    detail = "退出码 0（仅代表该声明命令通过，不代表建模质量或授权）" if ok else (error or "外部检查失败")
    record = {"name": name, "cmd": cmd, "ok": ok, "exit_code": code, "stdout": stdout, "stderr": stderr, "error": error}
    verdict = {"name": "external_check:" + name, "ok": ok, "detail": detail, "exit_code": code, "kind": "external_check"}
    return record, verdict, None


def _dv_run_external(declared, root):
    records, verdicts, rejected, notes = [], [], [], []
    if declared is None or declared == [] or declared == ():
        notes.append("未声明外部检查命令（external_checks 为空）：未运行任何外部校验器或下游格式检查")
        return records, verdicts, rejected, notes
    if not isinstance(declared, (list, tuple)):
        detail = "external_checks 必须是检查声明列表（每项 {name, cmd, timeout_s?}）"
        rejected.append({"kind": "external_check_invalid", "name": "external_checks", "detail": detail})
        verdicts.append({"name": "external_check:declaration", "ok": False, "detail": detail,
                         "exit_code": None, "kind": "external_check"})
        notes.append("声明的外部检查无法解析，未执行任何外部命令")
        return records, verdicts, rejected, notes
    for index, item in enumerate(declared):
        record, verdict, reject = _dv_external_one(item, index, root)
        records.append(record)
        verdicts.append(verdict)
        if reject:
            rejected.append(reject)
    notes.append("外部检查仅运行了 %d 条声明命令；未声明的下游/质量检查未覆盖" % len(declared))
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
        elif "交付目录之外" in detail:
            uncovered.append("显式清单文件在交付目录之外：未把清单本身计入应交交付物")
    if not state.get("consistency_done"):
        rejected.append({"kind": "not_verified", "detail": "清单或路径不可用，未完成逐文件一致性核对"})
    ext_records, ext_verdicts, ext_rejected, ext_notes = _dv_run_external(state.get("external_checks"), state.get("d") or "")
    checks.extend(ext_verdicts)
    rejected.extend(ext_rejected)
    uncovered.extend(ext_notes)
    result["checks"] = checks
    failed = [c["name"] for c in checks if isinstance(c, dict) and not c.get("ok")]
    passed = len([c for c in checks if isinstance(c, dict) and c.get("ok")])
    result["passed"], result["failed"], result["failed_checks"] = passed, len(failed), failed
    declared_ok = result.get("ok") is not False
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
    return _dv_dump(result)
