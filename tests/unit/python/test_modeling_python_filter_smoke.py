"""Small, isolated collection target for the project's Python path filter."""

from pathlib import Path


def test_single_file_collection(request):
    # This also runs in the full suite. Only enforce exclusivity when explicitly
    # selecting this file alone (including through npm's forwarded positional args).
    requested = [arg for arg in request.config.invocation_params.args if arg.endswith('.py')]
    if len(requested) == 1 and Path(requested[0]).name == Path(__file__).name:
        assert {Path(item.path).resolve() for item in request.session.items} == {Path(__file__).resolve()}
    assert request.node.name == 'test_single_file_collection'
