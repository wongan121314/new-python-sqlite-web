# -*- coding: utf-8 -*-
"""Unit tests for Fieldbase visual chart builder, safe transform DSL, and dashboard storage."""

import sqlite3
import unittest

from fieldbase.charts import (
    apply_transform_script,
    build_chart_series,
    delete_chart,
    load_charts,
    save_chart,
    toggle_dashboard_chart,
    validate_chart_config,
    validate_transform_script,
)
from fieldbase.config import DEFAULT_METADATA_TABLES
from fieldbase.db import NotFoundError, ReadOnlyError, ValidationError, discover_schema
from fieldbase.metadata import initialize_metadata


class ChartsEngineTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.conn.execute(
            """
            CREATE TABLE sales (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                region TEXT NOT NULL,
                category TEXT NOT NULL,
                amount REAL NOT NULL,
                units INTEGER NOT NULL
            )
            """
        )
        rows = [
            ("North", "Hardware", 120.5, 2),
            ("North", "Software", 80.0, 4),
            ("South", "Hardware", 200.0, 5),
            ("South", "Hardware", 50.0, 1),
            ("East", "Software", 300.0, 3),
            ("West", "Services", 40.0, 1),
        ]
        self.conn.executemany(
            "INSERT INTO sales (region, category, amount, units) VALUES (?, ?, ?, ?)",
            rows,
        )
        self.conn.commit()
        self.schema = discover_schema(self.conn, DEFAULT_METADATA_TABLES)

    def tearDown(self):
        self.conn.close()

    def test_validate_chart_config_visual_and_rejections(self):
        cfg = validate_chart_config(
            {
                "title": "Sales by Region",
                "mode": "visual",
                "source_table": "sales",
                "chart_type": "bar",
                "x_field": "region",
                "y_field": "amount",
                "aggregation": "sum",
                "color_palette": "ocean",
                "custom_color": "#1d4e89",
            },
            self.schema,
        )
        self.assertEqual(cfg["chart_type"], "bar")
        self.assertEqual(cfg["color_palette"], "ocean")
        self.assertEqual(cfg["custom_color"], "#1d4e89")
        self.assertEqual(cfg["y_label"], "SUM(amount)")

        # Invalid chart type
        with self.assertRaises(ValidationError):
            validate_chart_config(
                {
                    "title": "Bad",
                    "source_table": "sales",
                    "chart_type": "radar",
                    "x_field": "region",
                },
                self.schema,
            )

        # Missing column
        with self.assertRaises(ValidationError):
            validate_chart_config(
                {
                    "title": "Bad col",
                    "source_table": "sales",
                    "chart_type": "bar",
                    "x_field": "nonexistent",
                },
                self.schema,
            )

        # Mutation SQL rejected in SQL mode
        with self.assertRaises(ValidationError):
            validate_chart_config(
                {
                    "title": "Drop attempt",
                    "mode": "sql",
                    "chart_type": "bar",
                    "sql_query": "DELETE FROM sales",
                },
                self.schema,
            )

    def test_build_chart_series_aggregations_grouping_and_filters(self):
        # Sum by region
        res = build_chart_series(
            self.conn,
            self.schema,
            {
                "title": "Sum by Region",
                "source_table": "sales",
                "chart_type": "bar",
                "x_field": "region",
                "y_field": "amount",
                "aggregation": "sum",
            },
        )
        by_lbl = {p["label"]: p["value"] for p in res["points"]}
        self.assertAlmostEqual(by_lbl["North"], 200.5)
        self.assertAlmostEqual(by_lbl["South"], 250.0)
        self.assertAlmostEqual(by_lbl["East"], 300.0)

        # Count with grouping
        res_grp = build_chart_series(
            self.conn,
            self.schema,
            {
                "title": "Count by Region and Category",
                "source_table": "sales",
                "chart_type": "bar",
                "x_field": "region",
                "group_field": "category",
                "aggregation": "count",
            },
        )
        self.assertIn("Hardware", res_grp["series_names"])
        self.assertIn("Software", res_grp["series_names"])
        south_hw = [
            p for p in res_grp["points"] if p["label"] == "South" and p["group"] == "Hardware"
        ]
        self.assertEqual(len(south_hw), 1)
        self.assertEqual(south_hw[0]["value"], 2.0)

        # Filters: eq, gt, contains, is_not_empty
        res_flt = build_chart_series(
            self.conn,
            self.schema,
            {
                "title": "Filtered",
                "source_table": "sales",
                "chart_type": "pie",
                "x_field": "region",
                "y_field": "amount",
                "aggregation": "avg",
                "filters": [
                    {"field": "category", "op": "eq", "value": "Hardware"},
                    {"field": "amount", "op": "gt", "value": "100"},
                    {"field": "region", "op": "contains", "value": "th"},
                    {"field": "region", "op": "is_not_empty", "value": ""},
                ],
            },
        )
        self.assertEqual(len(res_flt["points"]), 2)
        flt_map = {p["label"]: p["value"] for p in res_flt["points"]}
        self.assertAlmostEqual(flt_map["North"], 120.5)
        self.assertAlmostEqual(flt_map["South"], 200.0)

        # Min / Max
        res_max = build_chart_series(
            self.conn,
            self.schema,
            {
                "title": "Max amount",
                "source_table": "sales",
                "chart_type": "line",
                "x_field": "region",
                "y_field": "amount",
                "aggregation": "max",
            },
        )
        max_map = {p["label"]: p["value"] for p in res_max["points"]}
        self.assertAlmostEqual(max_map["South"], 200.0)

        res_min = build_chart_series(
            self.conn,
            self.schema,
            {
                "title": "Min amount",
                "source_table": "sales",
                "chart_type": "area",
                "x_field": "region",
                "y_field": "amount",
                "aggregation": "min",
            },
        )
        min_map = {p["label"]: p["value"] for p in res_min["points"]}
        self.assertAlmostEqual(min_map["South"], 50.0)

    def test_build_chart_series_scatter_and_sql_mode(self):
        res_sc = build_chart_series(
            self.conn,
            self.schema,
            {
                "title": "Units vs Amount",
                "source_table": "sales",
                "chart_type": "scatter",
                "x_field": "units",
                "y_field": "amount",
                "group_field": "category",
            },
        )
        self.assertEqual(res_sc["total_points"], 6)
        self.assertEqual(res_sc["points"], [])
        self.assertEqual(len(res_sc["scatter_points"]), 6)

        res_sql = build_chart_series(
            self.conn,
            self.schema,
            {
                "title": "SQL Chart",
                "mode": "sql",
                "chart_type": "bar",
                "sql_query": "SELECT region, SUM(amount) AS total, category FROM sales GROUP BY region, category ORDER BY total DESC",
                "transform_script": 'round(1)\nlimit(3)',
            },
        )
        self.assertEqual(len(res_sql["points"]), 3)
        self.assertEqual(res_sql["points"][0]["label"], "East")
        self.assertAlmostEqual(res_sql["points"][0]["value"], 300.0)

    def test_transform_script_sandbox_and_operations(self):
        # Blocked patterns
        self.assertTrue(validate_transform_script("eval('1+1')"))
        self.assertTrue(validate_transform_script("import os"))
        self.assertTrue(validate_transform_script("fetch('https://example.com')"))
        too_many = "\n".join(["scale(1)" for _ in range(21)])
        self.assertTrue(validate_transform_script(too_many))

        # Valid DSL pipeline
        pts = [
            {"label": "A", "value": 10.123, "group": "s"},
            {"label": "B", "value": 50.567, "group": "s"},
            {"label": "C", "value": 25.0, "group": "s"},
            {"label": "D", "value": 5.0, "group": "s"},
        ]
        script = "\n".join(
            [
                "// keep values > 10",
                "filter_gt(10)",
                "scale(2)",
                "round(1)",
                'sort("desc")',
                "limit(2)",
                'label_prefix("Reg:")',
                'label_suffix("%")',
            ]
        )
        self.assertEqual(validate_transform_script(script), [])
        out, err = apply_transform_script(pts, script)
        self.assertIsNone(err)
        self.assertEqual(len(out), 2)
        self.assertEqual(out[0]["label"], "Reg:B%")
        self.assertAlmostEqual(out[0]["value"], 101.1)
        self.assertEqual(out[1]["label"], "Reg:C%")
        self.assertAlmostEqual(out[1]["value"], 50.0)

    def test_chart_persistence_dashboard_and_delete(self):
        # Requires metadata initialization
        with self.assertRaises(ValidationError):
            save_chart(
                self.conn,
                DEFAULT_METADATA_TABLES,
                self.schema,
                {
                    "title": "Early",
                    "source_table": "sales",
                    "chart_type": "bar",
                    "x_field": "region",
                    "aggregation": "count",
                },
            )

        initialize_metadata(self.conn, DEFAULT_METADATA_TABLES)
        self.schema = discover_schema(self.conn, DEFAULT_METADATA_TABLES)

        saved = save_chart(
            self.conn,
            DEFAULT_METADATA_TABLES,
            self.schema,
            {
                "title": "Dashboard Revenue",
                "source_table": "sales",
                "chart_type": "bar",
                "x_field": "region",
                "y_field": "amount",
                "aggregation": "sum",
                "on_dashboard": False,
            },
        )
        self.assertTrue(saved["id"].startswith("cht_"))
        self.assertFalse(saved["on_dashboard"])

        loaded = load_charts(self.conn, DEFAULT_METADATA_TABLES)
        self.assertEqual(len(loaded), 1)
        self.assertEqual(loaded[0]["title"], "Dashboard Revenue")

        toggled = toggle_dashboard_chart(self.conn, DEFAULT_METADATA_TABLES, saved["id"])
        self.assertTrue(toggled["on_dashboard"])

        # Read-only guards
        with self.assertRaises(ReadOnlyError):
            save_chart(
                self.conn,
                DEFAULT_METADATA_TABLES,
                self.schema,
                {"title": "X", "source_table": "sales", "x_field": "region"},
                read_only=True,
            )
        with self.assertRaises(ReadOnlyError):
            toggle_dashboard_chart(
                self.conn, DEFAULT_METADATA_TABLES, saved["id"], read_only=True
            )
        with self.assertRaises(ReadOnlyError):
            delete_chart(
                self.conn, DEFAULT_METADATA_TABLES, saved["id"], read_only=True
            )

        delete_chart(self.conn, DEFAULT_METADATA_TABLES, saved["id"])
        self.assertEqual(load_charts(self.conn, DEFAULT_METADATA_TABLES), [])

        with self.assertRaises(NotFoundError):
            delete_chart(self.conn, DEFAULT_METADATA_TABLES, saved["id"])


if __name__ == "__main__":
    unittest.main()
