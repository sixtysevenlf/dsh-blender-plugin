"""The modeling reply is data. A diagnostic tail must never become that reply."""

import json

import pytest


@pytest.fixture
def run_act(booted_runtime, monkeypatch, capsys):
    from dsh_blender_runtime.kernel import act, boot

    monkeypatch.setattr(boot, "invoke", lambda _payload, _ns: None)
    monkeypatch.setattr(act, "_epoch", lambda: {})

    def run(code, **options):
        act.main({"code": code, **options})
        line = capsys.readouterr().out
        assert line.count("\n") == 1
        kind, value = line.split(" ", 1)
        return kind, json.loads(value)

    return run


def test_large_supervised_reply_is_whole_including_earlier_markers(run_act):
    first = 'MODELING_RESULT {"op":"prior"}\n'
    last = 'MODELING_RESULT {"op":"modeling_evaluate","result":{"detail":"' + "车" * 17000 + '"}}\n'
    text = first + last
    kind, reply = run_act(f"print({text!r}, end='')", resultMode="modeling")
    assert kind == "DSH_ACT_OK"
    assert reply["stdout"] == text


def test_supervised_limit_counts_utf8_bytes_and_rejects_even_a_valid_looking_tail(run_act):
    kind, exact = run_act("print('车' * 349525)", resultMode="modeling")
    assert kind == "DSH_ACT_OK"
    assert len(exact["stdout"].encode("utf-8")) == 1024 * 1024
    kind, over = run_act("print('车' * 349525 + 'x')", resultMode="modeling")
    assert kind == "DSH_ACT_ERR"
    assert over["stdout"] == ""
    assert "limit" in over["error"]
    kind, truncated = run_act(
        "print('x' * 1048576); print('MODELING_RESULT {}')", resultMode="modeling"
    )
    assert kind == "DSH_ACT_ERR"
    assert truncated["stdout"] == ""


@pytest.mark.parametrize("options", [{}, {"resultMode": True}, {"resultMode": "other"}])
def test_raw_output_stays_bounded_even_with_a_marker(run_act, options):
    code = "import sys; print('MODELING_RESULT ' + 'x' * 20000); print('y' * 9000, file=sys.stderr)"
    for suffix, expected in [("", "DSH_ACT_OK"), ("; raise ValueError('bad')", "DSH_ACT_ERR")]:
        kind, reply = run_act(code + suffix, **options)
        assert kind == expected
        assert reply["stdout"] == "x" * 15999 + "\n"
        assert reply["stderr"] == "y" * 7999 + "\n"
