# -*- coding: utf-8 -*-
"""Tests for identifier validation, parameterized filters, LIKE escaping, sorting, and grouping."""

import os
import tempfile
import unittest

from fieldbase.db import ValidationError, discover_schema, open_connection, require_table
from fieldbase.queries import (
    FilterClause,
    FilterGroup,
    QuerySpec,
    SortRule,
    build_order_by_clause,
    build_where_clause,
    execute_grouped_query,
    execute_query,
    fetch_foreign_key_options,
)
from scripts.create_sample_db import create_sample_database


class TestQueriesAndFilters(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmpdir.name, "sample.sqlite")
        create_sample_database(self.db_path)
        self.conn = open_connection(self.db_path, read_only=False)
        self.schema = discover_schema(self.conn)
        self.tasks = require_table(self.schema, "tasks")

    def tearDown(self):
        self.conn.close()
        self.tmpdir.cleanup()

    def test_rejects_sql_injection_in_filter_and_sort_identifiers(self):
        with self.assertRaises(ValidationError):
            build_where_clause(self.tasks, [FilterClause(field="title; DROP TABLE tasks; --", op="eq", value="x")])
        with self.assertRaises(ValidationError):
            build_order_by_clause(self.tasks, [SortRule(field="1; DELETE FROM tasks", direction="ASC")])

    def test_sql_injection_in_filter_value_is_harmless_parameter(self):
        payload = "' OR '1'='1"
        spec = QuerySpec(filters=[FilterClause(field="title", op="eq", value=payload)])
        result = execute_query(self.conn, self.tasks, spec)
        self.assertEqual(result.filtered_count, 0)
        self.assertEqual(result.total_count, 8)

    def test_like_wildcards_are_escaped_for_literal_search(self):
        # Insert a title containing a literal '%' and verify contains '%' matches only it.
        self.conn.execute(
            "INSERT INTO tasks (title, status, priority) VALUES (?, ?, ?)",
            ("Achieve 100% backup coverage", "Open", 1),
        )
        spec = QuerySpec(filters=[FilterClause(field="title", op="contains", value="100%")])
        res = execute_query(self.conn, self.tasks, spec)
        self.assertEqual(res.filtered_count, 1)
        self.assertIn("100%", res.rows[0]["title"])

    def test_between_and_or_filter_groups_and_multi_sort(self):
        spec = QuerySpec(
            filters=[FilterClause(field="priority", op="between", value="1", value2="2")],
            filter_groups=[
                FilterGroup(
                    logic="OR",
                    clauses=[
                        FilterClause(field="status", op="eq", value="Blocked"),
                        FilterClause(field="status", op="eq", value="Completed"),
                    ],
                )
            ],
            sorts=[
                SortRule(field="priority", direction="ASC"),
                SortRule(field="title", direction="DESC"),
            ],
        )
        res = execute_query(self.conn, self.tasks, spec)
        self.assertEqual(res.filtered_count, 2)
        statuses = {r["status"] for r in res.rows}
        self.assertEqual(statuses, {"Blocked", "Completed"})

    def test_grouped_query_returns_counts_and_buckets(self):
        spec = QuerySpec(group_by="status")
        buckets, filtered_total, total_groups = execute_grouped_query(self.conn, self.tasks, spec)
        self.assertEqual(filtered_total, 8)
        self.assertEqual(total_groups, 4)
        counts_by_label = {b.display_label: b.count for b in buckets}
        self.assertEqual(counts_by_label["Open"], 3)
        self.assertEqual(counts_by_label["In Progress"], 3)

    def test_foreign_key_options_fetch(self):
        options = fetch_foreign_key_options(self.conn, self.schema, "organizations", "id", search="Northwind")
        self.assertEqual(len(options), 1)
        self.assertIn("Northwind Field Lab", options[0]["label"])

    def test_unusual_identifier_querying(self):
        weird = require_table(self.schema, 'Project "Alpha" Metrics')
        spec = QuerySpec(
            filters=[FilterClause(field="metric label", op="starts_with", value="Baseline")],
            sorts=[SortRule(field="order", direction="DESC")],
        )
        res = execute_query(self.conn, weird, spec)
        self.assertEqual(res.filtered_count, 1)
        self.assertEqual(res.rows[0]["metric-id"], 1)


if __name__ == "__main__":
    unittest.main()
