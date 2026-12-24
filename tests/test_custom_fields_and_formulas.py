# -*- coding: utf-8 -*-
"""Tests for custom field types, range slider settings, and safe formula evaluator."""

import json
import unittest

from fieldbase.db import ColumnInfo, TableSchema, ValidationError
from fieldbase.forms_service import validate_form_config
from fieldbase.formulas import FormulaError, evaluate_formula, validate_formula_syntax
from fieldbase.records import coerce_field_input, infer_default_editor
from fieldbase.schema_ops import _validate_declared_type


def _make_col(name: str, declared_type: str = "TEXT", affinity: str = "TEXT", notnull: bool = False) -> ColumnInfo:
    return ColumnInfo(
        cid=0,
        name=name,
        declared_type=declared_type,
        affinity=affinity,
        notnull=notnull,
        default_value=None,
        pk_position=0,
        hidden=0,
    )


def _make_table() -> TableSchema:
    return TableSchema(
        name="custom_items",
        kind="table",
        sql="CREATE TABLE custom_items (id INTEGER PRIMARY KEY, score INTEGER, duration INTEGER, tags TEXT, meta TEXT, loc TEXT, color TEXT)",
        columns=[
            ColumnInfo(0, "id", "INTEGER", "INTEGER", False, None, 1, 0),
            _make_col("score", "RANGE", "REAL"),
            _make_col("duration", "DURATION", "INTEGER"),
            _make_col("tags", "MULTISELECT", "TEXT"),
            _make_col("meta", "JSON", "TEXT"),
            _make_col("loc", "LOCATION", "TEXT"),
            _make_col("color", "COLOR", "TEXT"),
            _make_col("rating", "RATING", "INTEGER"),
            _make_col("calc_total", "FORMULA", "REAL"),
            _make_col("flag", "BOOLEAN", "INTEGER"),
            _make_col("status", "SINGLE_CHOICE", "TEXT"),
            _make_col("note", "TEXT", "TEXT"),
        ],
        foreign_keys=[],
        indexes=[],
        without_rowid=False,
        has_rowid=True,
        is_internal=False,
        is_metadata=False,
    )


class TestSafeFormulas(unittest.TestCase):
    def test_valid_arithmetic_and_functions(self) -> None:
        val, err = evaluate_formula("ROUND({qty} * {price} * 1.1, 2)", {"qty": 3, "price": 10})
        self.assertIsNone(err)
        self.assertEqual(val, 33)

        val, err = evaluate_formula("IF({score} >= 80, 'Pass', 'Retry')", {"score": 85})
        self.assertIsNone(err)
        self.assertEqual(val, "Pass")

        val, err = evaluate_formula("CONCAT(UPPER({first}), ' ', LOWER({last}))", {"first": "ada", "last": "LOVELACE"})
        self.assertIsNone(err)
        self.assertEqual(val, "ADA lovelace")

    def test_blocks_unsafe_python_and_sql(self) -> None:
        unsafe = [
            "__import__('os').system('id')",
            "open('/etc/passwd').read()",
            "(lambda x: x)(1)",
            "{a}.__class__",
            "[x for x in range(10)]",
            "SELECT * FROM sqlite_master",
        ]
        for expr in unsafe:
            with self.assertRaises(FormulaError, msg="Should reject: %s" % expr):
                validate_formula_syntax(expr)

    def test_division_by_zero_returns_friendly_error(self) -> None:
        val, err = evaluate_formula("{a} / {b}", {"a": 10, "b": 0})
        self.assertIsNone(val)
        self.assertEqual(err, "Division by zero.")


class TestCustomFieldCoercion(unittest.TestCase):
    def test_range_and_rating_bounds(self) -> None:
        col = _make_col("score", "RANGE", "INTEGER")
        self.assertEqual(
            coerce_field_input("25", col, "range", editor_options={"min": 0, "max": 100}),
            25,
        )
        with self.assertRaises(ValidationError):
            coerce_field_input("150", col, "range", editor_options={"min": 0, "max": 100})

        rcol = _make_col("rating", "RATING", "INTEGER")
        self.assertEqual(coerce_field_input("4", rcol, "rating", editor_options={"min": 1, "max": 5}), 4)
        with self.assertRaises(ValidationError):
            coerce_field_input("6", rcol, "rating", editor_options={"min": 1, "max": 5})

    def test_duration_parsing(self) -> None:
        col = _make_col("duration", "DURATION", "INTEGER")
        self.assertEqual(coerce_field_input("01:02:03", col, "duration"), 3723)
        self.assertEqual(coerce_field_input("05:30", col, "duration"), 330)
        self.assertEqual(coerce_field_input("90", col, "duration"), 90)
        with self.assertRaises(ValidationError):
            coerce_field_input("-10", col, "duration")

    def test_multiselect_json_location_color_checkbox(self) -> None:
        tags_col = _make_col("tags", "MULTISELECT", "TEXT")
        self.assertEqual(json.loads(coerce_field_input("alpha, beta", tags_col, "multiselect")), ["alpha", "beta"])

        json_col = _make_col("meta", "JSON", "TEXT")
        self.assertEqual(coerce_field_input('{"b":2,"a":1}', json_col, "json"), '{"a": 1, "b": 2}')
        with self.assertRaises(ValidationError):
            coerce_field_input("{not json}", json_col, "json")

        loc_col = _make_col("loc", "LOCATION", "TEXT")
        loc_out = json.loads(coerce_field_input('{"latitude":51.5,"longitude":-0.12}', loc_col, "location"))
        self.assertAlmostEqual(loc_out["latitude"], 51.5)
        with self.assertRaises(ValidationError):
            coerce_field_input('{"latitude":999,"longitude":0}', loc_col, "location")

        color_col = _make_col("color", "COLOR", "TEXT")
        self.assertEqual(
            coerce_field_input("#2C4C86AA", color_col, "color", editor_options={"allow_alpha": True}),
            "#2c4c86aa",
        )
        with self.assertRaises(ValidationError):
            coerce_field_input("#2C4C86AA", color_col, "color", editor_options={"allow_alpha": False})

        flag_col = _make_col("flag", "BOOLEAN", "INTEGER")
        self.assertIsNone(coerce_field_input("", flag_col, "checkbox", editor_options={"allow_null": True}))

    def test_form_config_validates_range_formula_and_media_settings(self) -> None:
        table = _make_table()
        cfg = validate_form_config(
            {
                "fields": [
                    {
                        "column": "score",
                        "label": "Confidence",
                        "editor": "range",
                        "options": {"min": 0, "max": 10, "step": 0.5, "unit": "%", "show_value": True, "show_number_input": True},
                    },
                    {
                        "column": "status",
                        "label": "Status",
                        "editor": "select",
                        "options": {"choices": "Open, In Progress, Done", "display_mode": "radio"},
                    },
                    {
                        "column": "calc_total",
                        "label": "Double Score",
                        "editor": "formula",
                        "options": {"expression": "{score} * 2"},
                    },
                    {
                        "column": "note",
                        "label": "Short Code",
                        "editor": "text",
                        "options": {"min_length": 2, "max_length": 10, "pattern": "^[A-Z]+$"},
                    },
                ]
            },
            table,
        )
        by_col = {f["column"]: f for f in cfg["fields"]}
        self.assertEqual(by_col["score"]["options"]["step"], 0.5)
        self.assertEqual(by_col["score"]["options"]["unit"], "%")
        self.assertTrue(by_col["score"]["options"]["show_number_input"])
        self.assertEqual(by_col["status"]["options"]["choices"], ["Open", "In Progress", "Done"])
        self.assertEqual(by_col["status"]["options"]["display_mode"], "radio")
        self.assertTrue(by_col["calc_total"]["readonly"])
        self.assertEqual(by_col["note"]["options"]["max_length"], 10)

        with self.assertRaises(ValidationError):
            validate_form_config(
                {"fields": [{"column": "score", "editor": "range", "options": {"min": 10, "max": 5}}]},
                table,
            )

    def test_single_choice_type_and_editor_inference(self) -> None:
        self.assertEqual(_validate_declared_type("SELECT"), "SINGLE_CHOICE")
        self.assertEqual(_validate_declared_type("SINGLE_CHOICE"), "SINGLE_CHOICE")
        for dt in ("SELECT", "SINGLE_CHOICE", "CHOICE", "ENUM"):
            self.assertEqual(infer_default_editor(_make_col("priority", dt, "TEXT")), "select")
        self.assertEqual(infer_default_editor(_make_col("tags", "MULTISELECT", "TEXT")), "multiselect")


if __name__ == "__main__":
    unittest.main()
