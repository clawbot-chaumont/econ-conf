"""Stage 0 — data model, SQL migrations and access helpers for the local SQLite DB.

Nothing else in the project may define or alter the schema. See docs/spec.md §6 and
ADR-019. Public modules: ``db``, ``migrate``, ``rebuild`` and ``audit``.
"""
