"""Dispatch migrated actions only after the private entry has verified the caller."""

from .. import resources


_FORBIDDEN = frozenset({
    'actor', 'caller', 'owner', 'agent_id', 'role', 'session', 'session_id', 'authorized',
    'checkpoint', 'scope', 'write_scope', 'provider', 'callback', 'algorithm', 'script',
    'user_accepted', 'payload', 'decision_grant', 'public_key', 'trusted', 'apply', 'code',
})


def _safe_arguments(value, depth=0):
    if depth > 12:
        return False
    if isinstance(value, dict):
        return all(isinstance(key, str) and key not in _FORBIDDEN
                   and _safe_arguments(item, depth + 1) for key, item in value.items())
    if isinstance(value, list):
        return all(_safe_arguments(item, depth + 1) for item in value)
    return value is None or isinstance(value, (str, int, float, bool))


def _handler(op):
    if op.startswith('modeling_effect_'):
        from . import protected_effects
        return protected_effects.execute
    if op == 'modeling_join_world_space':
        from . import protected_join
        return protected_join.execute
    if op.startswith(('modeling_mesh_', 'modeling_sculpt_')):
        from . import protected_adapters
        return protected_adapters.execute
    from . import protected_immediate
    return protected_immediate.execute


class RejectedBeforeExecution(Exception):
    """Only raised during argument validation and handler resolution, before a write."""

    def __init__(self, code):
        self.code = code
        super().__init__(code)


def execute(op, value, trusted):
    if not isinstance(value, dict) or not _safe_arguments(value) or 'consume_cutter' in value:
        raise RejectedBeforeExecution('invalid_params')
    try:
        handler = _handler(op)
    except (ImportError, AttributeError, resources.ModelingError) as error:
        raise RejectedBeforeExecution('unsupported') from error
    return handler(op, value, trusted)
