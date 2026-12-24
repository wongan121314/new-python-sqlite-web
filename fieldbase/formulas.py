# -*- coding: utf-8 -*-
"""Safe, sandboxed formula evaluator for calculated custom fields.

Never executes arbitrary Python, JavaScript, or SQL. Parses expressions with
Python's ast module and walks only an explicit allowlist of literals, numeric/
boolean operators, column variable lookups, and pure helper functions.
"""

import ast
import operator
import re
from typing import Any, Dict, List, Optional, Tuple


_MAX_EXPR_LENGTH = 500
_MAX_NODES = 100
_COL_BRACE_RE = re.compile(r"\{([^{}]+)\}")

_BINARY_OPS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.FloorDiv: operator.floordiv,
    ast.Mod: operator.mod,
}

_UNARY_OPS = {
    ast.UAdd: operator.pos,
    ast.USub: operator.neg,
    ast.Not: operator.not_,
}

_COMPARE_OPS = {
    ast.Eq: operator.eq,
    ast.NotEq: operator.ne,
    ast.Lt: operator.lt,
    ast.LtE: operator.le,
    ast.Gt: operator.gt,
    ast.GtE: operator.ge,
}


def _to_number(val: Any) -> float:
    if isinstance(val, bool):
        return 1.0 if val else 0.0
    if isinstance(val, (int, float)):
        return float(val)
    if val is None or val == "":
        return 0.0
    return float(str(val).strip())


def _safe_round(val: Any, ndigits: Any = 0) -> float:
    return round(_to_number(val), int(_to_number(ndigits)))


def _safe_abs(val: Any) -> float:
    return abs(_to_number(val))


def _safe_min(*args: Any) -> Any:
    if not args:
        return None
    nums = [_to_number(a) for a in args]
    return min(nums)


def _safe_max(*args: Any) -> Any:
    if not args:
        return None
    nums = [_to_number(a) for a in args]
    return max(nums)


def _safe_sum(*args: Any) -> float:
    return sum(_to_number(a) for a in args)


def _safe_avg(*args: Any) -> float:
    if not args:
        return 0.0
    return sum(_to_number(a) for a in args) / float(len(args))


def _safe_upper(val: Any) -> str:
    return "" if val is None else str(val).upper()


def _safe_lower(val: Any) -> str:
    return "" if val is None else str(val).lower()


def _safe_len(val: Any) -> int:
    return 0 if val is None else len(str(val))


def _safe_concat(*args: Any) -> str:
    return "".join("" if a is None else str(a) for a in args)


def _safe_if(cond: Any, when_true: Any, when_false: Any) -> Any:
    return when_true if bool(cond) else when_false


_SAFE_FUNCTIONS = {
    "ROUND": _safe_round,
    "ABS": _safe_abs,
    "MIN": _safe_min,
    "MAX": _safe_max,
    "SUM": _safe_sum,
    "AVG": _safe_avg,
    "UPPER": _safe_upper,
    "LOWER": _safe_lower,
    "LEN": _safe_len,
    "CONCAT": _safe_concat,
    "IF": _safe_if,
}


class FormulaError(ValueError):
    """Raised when a formula expression is invalid or unsafe."""


def _preprocess_braces(expression: str) -> Tuple[str, Dict[str, str]]:
    """Map {Column Name} placeholders to temporary safe variable tokens."""
    token_map = {}  # type: Dict[str, str]
    counter = [0]

    def _replace(match: Any) -> str:
        col_name = match.group(1).strip()
        if not col_name:
            raise FormulaError("Empty column reference '{}' is not allowed.")
        token = "__fb_col_%d" % counter[0]
        counter[0] += 1
        token_map[token] = col_name
        return token

    transformed = _COL_BRACE_RE.sub(_replace, expression)
    return transformed, token_map


def validate_formula_syntax(expression: str) -> None:
    """Validate that a formula expression uses only safe syntax and functions."""
    expr = (expression or "").strip()
    if not expr:
        return
    if len(expr) > _MAX_EXPR_LENGTH:
        raise FormulaError("Formula expression must be %d characters or fewer." % _MAX_EXPR_LENGTH)

    transformed, _ = _preprocess_braces(expr)
    try:
        tree = ast.parse(transformed, mode="eval")
    except SyntaxError:
        raise FormulaError("Formula syntax could not be parsed.")

    nodes = list(ast.walk(tree))
    if len(nodes) > _MAX_NODES:
        raise FormulaError("Formula expression is too complex.")

    for node in nodes:
        if isinstance(node, (ast.Expression, ast.Load, ast.Name, ast.Constant)):
            continue
        if isinstance(node, (ast.BinOp, ast.UnaryOp, ast.BoolOp, ast.Compare, ast.IfExp)):
            continue
        if isinstance(node, ast.operator) and type(node) in _BINARY_OPS:
            continue
        if isinstance(node, ast.unaryop) and type(node) in _UNARY_OPS:
            continue
        if isinstance(node, (ast.And, ast.Or)):
            continue
        if isinstance(node, ast.cmpop) and type(node) in _COMPARE_OPS:
            continue
        if isinstance(node, ast.Call):
            if not isinstance(node.func, ast.Name):
                raise FormulaError("Only named safe functions are allowed in formulas.")
            if node.func.id.upper() not in _SAFE_FUNCTIONS:
                raise FormulaError("Unsupported formula function: '%s'." % node.func.id)
            if node.keywords:
                raise FormulaError("Keyword arguments are not supported in formulas.")
            continue
        raise FormulaError("Unsupported syntax element in formula: %s." % type(node).__name__)


def evaluate_formula(
    expression: str,
    record: Dict[str, Any],
) -> Tuple[Any, Optional[str]]:
    """Evaluate a safe formula against a record dictionary.

    Returns (result_value, error_message_or_none).
    """
    expr = (expression or "").strip()
    if not expr:
        return None, None

    try:
        validate_formula_syntax(expr)
        transformed, token_map = _preprocess_braces(expr)
        tree = ast.parse(transformed, mode="eval")
        result = _eval_node(tree.body, record, token_map)
        if isinstance(result, float):
            if result != result or result in (float("inf"), float("-inf")):
                return None, "Result is not a finite number."
            if result.is_integer():
                return int(result), None
        return result, None
    except ZeroDivisionError:
        return None, "Division by zero."
    except (FormulaError, ValueError, TypeError) as exc:
        return None, str(exc)


def _eval_node(node: ast.AST, record: Dict[str, Any], token_map: Dict[str, str]) -> Any:
    if isinstance(node, ast.Constant):
        if isinstance(node.value, (int, float, str, bool)) or node.value is None:
            return node.value
        raise FormulaError("Unsupported constant type in formula.")

    if isinstance(node, ast.Name):
        col_name = token_map.get(node.id, node.id)
        if col_name.lower() == "true":
            return True
        if col_name.lower() == "false":
            return False
        if col_name.lower() == "null" or col_name.lower() == "none":
            return None
        val = record.get(col_name)
        if isinstance(val, (bytes, bytearray, memoryview)):
            return None
        return val

    if isinstance(node, ast.UnaryOp):
        op_fn = _UNARY_OPS.get(type(node.op))
        if op_fn is None:
            raise FormulaError("Unsupported unary operator.")
        operand = _eval_node(node.operand, record, token_map)
        if isinstance(node.op, ast.Not):
            return not bool(operand)
        return op_fn(_to_number(operand))

    if isinstance(node, ast.BinOp):
        op_fn = _BINARY_OPS.get(type(node.op))
        if op_fn is None:
            raise FormulaError("Unsupported binary operator.")
        left = _eval_node(node.left, record, token_map)
        right = _eval_node(node.right, record, token_map)
        if isinstance(node.op, ast.Add) and (isinstance(left, str) or isinstance(right, str)):
            return ("" if left is None else str(left)) + ("" if right is None else str(right))
        return op_fn(_to_number(left), _to_number(right))

    if isinstance(node, ast.BoolOp):
        values = [_eval_node(v, record, token_map) for v in node.values]
        if isinstance(node.op, ast.And):
            return all(bool(v) for v in values)
        return any(bool(v) for v in values)

    if isinstance(node, ast.Compare):
        left = _eval_node(node.left, record, token_map)
        for op, comparator in zip(node.ops, node.comparators):
            op_fn = _COMPARE_OPS.get(type(op))
            if op_fn is None:
                raise FormulaError("Unsupported comparison operator.")
            right = _eval_node(comparator, record, token_map)
            if not op_fn(left, right):
                return False
            left = right
        return True

    if isinstance(node, ast.IfExp):
        test_val = _eval_node(node.test, record, token_map)
        branch = node.body if bool(test_val) else node.orelse
        return _eval_node(branch, record, token_map)

    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
        fn = _SAFE_FUNCTIONS.get(node.func.id.upper())
        if fn is None:
            raise FormulaError("Unsupported formula function.")
        args = [_eval_node(arg, record, token_map) for arg in node.args]
        return fn(*args)

    raise FormulaError("Unsupported expression node.")


SAFE_FUNCTION_NAMES = tuple(sorted(_SAFE_FUNCTIONS.keys()))  # type: Tuple[str, ...]
