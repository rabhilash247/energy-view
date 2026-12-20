"""Run the wallet tests and report line coverage, using only the standard library."""

import dis
import sys
import threading
import types
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PACKAGE = ROOT / "server" / "wallet"
MINIMUM = float(sys.argv[1]) if len(sys.argv) > 1 else 60.0

sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT))

sources = sorted(p for p in PACKAGE.glob("*.py") if not p.name.startswith(("test_", "__")))
hits = {str(p): set() for p in sources}


def trace_lines(frame, event, arg):
    if event == "line":
        hits[frame.f_code.co_filename].add(frame.f_lineno)
    return trace_lines


def trace_calls(frame, event, arg):
    return trace_lines if frame.f_code.co_filename in hits else None


def executable_lines(path):
    stack = [compile(path.read_text(encoding="utf-8"), str(path), "exec")]
    lines = set()
    while stack:
        code = stack.pop()
        lines.update(line for _, line in dis.findlinestarts(code) if line)
        stack.extend(c for c in code.co_consts if isinstance(c, types.CodeType))
    return lines


# Tracing must be on before the tests import the package.
sys.settrace(trace_calls)
threading.settrace(trace_calls)
names = [f"server.wallet.{p.stem}" for p in sorted(PACKAGE.glob("test_*.py"))]
result = unittest.TextTestRunner(verbosity=1).run(unittest.defaultTestLoader.loadTestsFromNames(names))
sys.settrace(None)
threading.settrace(None)

print(f"\n{'file':<32}{'lines':>7}{'covered':>9}")
total = covered = 0
for path in sources:
    wanted = executable_lines(path)
    done = len(wanted & hits[str(path)])
    total += len(wanted)
    covered += done
    print(f"{str(path.relative_to(ROOT)):<32}{len(wanted):>7}{100 * done / len(wanted):>8.1f}%")
percent = 100 * covered / total
print(f"{'all files':<32}{total:>7}{percent:>8.1f}%")

if percent < MINIMUM:
    print(f"Coverage is below {MINIMUM:.0f}%.")
sys.exit(0 if result.wasSuccessful() and percent >= MINIMUM else 1)
