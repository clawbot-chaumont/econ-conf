"""Route an edition to its source-family extractor and Document contract (Stage 2).

Family extractors already parse archived raw files offline. This module selects the
right adapter, supplies the raw-file provenance and returns one :class:`Document`.
Explicit per-edition adapters can be registered in ``EDITION_ADAPTERS``.
"""
from __future__ import annotations

import sqlite3
from collections.abc import Callable
from pathlib import Path

from extract.adapters import (
    document_from_conftool,
    document_from_published,
    load_conftool_outputs,
    load_published,
    raw_file_lookup,
)
from extract.aea import build_document_from_connection as build_aea_document
from extract.afa_html import build_document as build_afa_document
from extract.afse_pdf import build_document as build_afse_document
from extract.document import Document
from extract.ec2_html import build_document as build_ec2_document
from extract.eea_html import build_document as build_eea_document
from extract.essim_pdf import build_document as build_essim_document
from extract.nber import build_document as build_nber_document
from extract.rcfs_pdf import build_document as build_rcfs_document

SOURCE_FAMILIES = (
    "pdf",
    "static_html",
    "conftool",
    "sciencesconf",
    "editorial_express",
    "wfa_portal",
    "custom",
)

EDITION_ADAPTERS: dict[str, Callable[..., Document]] = {
    "aea-2023": build_aea_document,
    "aea-2024": build_aea_document,
    "aea-2025": build_aea_document,
    "aea-2026": build_aea_document,
    "aea-2027": build_aea_document,
    "afa-2027": build_afa_document,
    "afse-2026": build_afse_document,
    "eea-2026": build_eea_document,
    "ec2-2026": build_ec2_document,
    "sic-2026": build_nber_document,
    "rcfs-2026": build_rcfs_document,
    "essim-2025": build_essim_document,
    "essim-2026": build_essim_document,
}


def family_for(edition: dict) -> str:
    """Return the registered source family, defaulting to ``custom``."""
    family = edition.get("source_family") or "custom"
    return family if family in SOURCE_FAMILIES else "custom"


def build_document(
    connection: sqlite3.Connection,
    *,
    edition_id: str,
    family: str,
    published_path: str | Path | None = None,
    conftool_dir: str | Path | None = None,
    extractor_name: str | None = None,
    extractor_version: str = "0.1.0",
) -> Document:
    """Build one validated-ready Document for ``edition_id`` from offline output."""
    lookup = raw_file_lookup(connection, edition_id)
    if not lookup["seed"]:
        raise ValueError(f"{edition_id}: no raw_file rows; collect the edition first")

    if edition_id in EDITION_ADAPTERS:
        return EDITION_ADAPTERS[edition_id](
            connection=connection,
            edition_id=edition_id,
            family=family,
            published_path=published_path,
            conftool_dir=conftool_dir,
        )

    if family == "conftool" and conftool_dir is not None:
        records = load_conftool_outputs(conftool_dir)
        if records:
            return document_from_conftool(
                records,
                edition_id=edition_id,
                raw_lookup=lookup,
                extractor_name=extractor_name or "extract.conftool",
                extractor_version=extractor_version,
                source_family=family,
            )
        if published_path is None:
            raise ValueError(
                f"{edition_id}: no per-session Conftool JSON and no published output"
            )

    if published_path is None:
        raise ValueError(f"{edition_id}: no published output path supplied")
    data = load_published(published_path)
    pipeline = (data.get("scrape_metadata") or {}).get("pipeline") or {}
    if not isinstance(pipeline, dict):
        pipeline = {}
    return document_from_published(
        data,
        edition_id=edition_id,
        extractor_name=extractor_name
        or pipeline.get("extractor")
        or f"extract.{family}",
        extractor_version=str(
            pipeline.get("extractor_version") or extractor_version
        ),
        raw_lookup=lookup,
        source_family=family,
    )
