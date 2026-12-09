"""Reconnect policy for the add-on Gateway connection (no bpy)."""

RETRY_MIN_SECONDS = 1.0
RETRY_MAX_SECONDS = 10.0


def next_backoff(current: float) -> float:
    """Return the next exponential backoff, capped at the maximum."""
    return min(float(current) * 2.0, RETRY_MAX_SECONDS)
