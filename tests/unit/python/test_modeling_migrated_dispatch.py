"""Cross-check migrated action dispatch under trusted call scopes."""
from pathlib import Path
import sys

import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'blender/python'))
from dsh_blender_runtime.modeling.actions import dispatch  # noqa: E402


def context(*, write=True, authorized=True):
    result = {
        'caller': {'id': 'owner', 'role': 'main'},
        'session': {'id': 'authorized', 'active': True, 'authorized': authorized},
    }
    if write:
        result['scope'] = {'id': 'authorized', 'kind': 'exclusive'}
    return result


@pytest.mark.parametrize('op', [
    'modeling_effect_add', 'modeling_effect_list', 'modeling_prism_create',
    'modeling_array_create', 'modeling_join_world_space', 'modeling_mesh_repair',
    'modeling_sculpt_remesh',
])
def test_reject_before_loading_any_handler(op):
    write = op != 'modeling_effect_list'
    assert dispatch.execute(op, {})['failure']['code'] == 'caller_identity_required'
    for ctx in (context(write=not write), context(write=write, authorized=False)):
        with dispatch.bound_call(ctx):
            failure = dispatch.execute(op, {})['failure']
            assert failure == {'code': 'scope_forbidden', 'scene_changed': False, 'recovery': 'rejected_before_write'}
    with dispatch.bound_call(context(write=write)):
        for key in ('actor', 'owner', 'scope', 'checkpoint', 'agent_id', 'caller', 'callback', 'script', 'payload'):
            assert dispatch.execute(op, {key: 'self'})['failure']['code'] == 'invalid_params'


def test_compute_cannot_enter_the_scene_or_gain_authority():
    with dispatch.bound_call(context()):
        for op in ('modeling_surface_mesh_data', 'modeling_shape_draft', 'modeling_missing_create'):
            assert dispatch.execute(op, {})['failure']['code'] == 'unsupported'


def test_lost_result_is_not_rejected_before_write(monkeypatch):
    from dsh_blender_runtime.modeling.actions import migration
    def dropped(*args, **kwargs):
        raise RuntimeError('sensitive exception should not be echoed')
    monkeypatch.setattr(migration, 'execute', dropped)
    with dispatch.bound_call(context()):
        result = dispatch.execute('modeling_effect_enable', {})
    assert result['failure'] == {'code': 'modeling_recovery_required', 'scene_changed': 'unknown', 'recovery': 'needs_recovery'}
    assert 'sensitive' not in str(result)
