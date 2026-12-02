# ADR-0014: Language boundary passes messages

## Status

Accepted.

## Context

The Gateway-to-Python and Gateway-to-addon boundaries were reconstructed by grepping stdout lines. Bootstrap Python lived as a TypeScript string, and wire commands were added just to carry invocation payloads.

## Decision

There is one PythonInvoker: fixed prefix (install package root, import kernel, call kernel.invoke) plus a JSON payload, returning one line of JSON Result. All stdout marker parsing lives there. Bootstrap Python lives in blender/python/dsh_blender_runtime/kernel/boot.py, and TypeScript references its path and hash. Gateway-to-addon uses protocol messages, not stdout line prefixes.

## Consequences

Cross-language calls have one encoding and one failure shape, and Python source is reviewable as Python. The cost is a strict invoker and a boot file that must be packaged.

## Alternatives

Adding an addon kernel_invoke wire command was rejected: it changes the 26 wire command count and the tool-surface contract. The fixed prefix plus JSON already avoids sending module source.

## Implementation

Implementation owner: alpha-2d-blender.
