"""Structural guarantees: five-folder skeleton, packaging, boundaries, no cloud SDK."""
from __future__ import annotations

import re
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PACKAGES = ("schema", "collect", "extract", "normalize", "app", "classify", "serve")
REQUIRED_DIRS = (*PACKAGES, "registry", "data", "docs", "legacy", "tests")
FORBIDDEN_DEPENDENCIES = ("supabase", "google-api", "googleapiclient", "google-auth")
NETWORK_IMPORTS = ("httpx", "requests", "urllib.request", "socket")
PARSING_IMPORTS = ("bs4", "BeautifulSoup", "fitz", "pymupdf", "lxml", "pypdf")


def python_files(package: str) -> list[Path]:
    return sorted((ROOT / package).rglob("*.py"))


def test_required_directories_exist():
    for name in REQUIRED_DIRS:
        assert (ROOT / name).is_dir(), name


def test_packages_have_init_and_readme():
    for package in PACKAGES:
        assert (ROOT / package / "__init__.py").is_file(), package
        readme = ROOT / package / "README.md"
        assert readme.is_file(), package
        content = readme.read_text(encoding="utf-8")
        assert "## Acceptance" in content, package
        assert "Status:" in content, package


def test_root_documents_exist():
    for name in (
        "README.md",
        "PROJECT_GOAL.md",
        "TODO.md",
        "CLAUDE.md",
        "Makefile",
        "pyproject.toml",
        ".gitignore",
    ):
        path = ROOT / name
        assert path.is_file(), name
        assert path.stat().st_size > 0, name


def test_pyproject_is_valid_and_local_only():
    with (ROOT / "pyproject.toml").open("rb") as stream:
        project = tomllib.load(stream)
    assert project["build-system"]["build-backend"] == "setuptools.build_meta"
    assert project["project"]["requires-python"] == ">=3.11"
    assert project["project"]["dependencies"] == ["PyYAML>=6.0"]
    assert set(project["tool"]["setuptools"]["packages"]) == set(PACKAGES)
    extras = project["project"]["optional-dependencies"]
    assert {"collect", "extract", "normalize", "app", "dev"} <= set(extras)
    declared = " ".join(
        dependency
        for group in [project["project"]["dependencies"], *extras.values()]
        for dependency in group
    ).lower()
    for forbidden in FORBIDDEN_DEPENDENCIES:
        assert forbidden not in declared, forbidden


def test_makefile_targets():
    content = (ROOT / "Makefile").read_text(encoding="utf-8")
    for target in (
        "install:",
        "test:",
        "lint:",
        "build:",
        "coverage:",
        "check:",
        "verify:",
        "registry-check:",
        "data-audit:",
    ):
        assert target in content, target


def test_gitignore_covers_local_artifacts():
    lines = {
        line.strip()
        for line in (ROOT / ".gitignore").read_text(encoding="utf-8").splitlines()
    }
    for expected in ("*.sqlite", "data/raw/*", ".pytest_cache/", ".venv/"):
        assert expected in lines, expected


def test_pytest_ignores_legacy():
    with (ROOT / "pyproject.toml").open("rb") as stream:
        pytest_config = tomllib.load(stream)["tool"]["pytest"]["ini_options"]
    assert "legacy" in pytest_config["norecursedirs"]
    assert pytest_config["testpaths"] == ["tests"]


def test_new_packages_do_not_import_legacy():
    pattern = re.compile(r"^(from|import)\s+(econ_conf|scripts)\b", re.MULTILINE)
    for package in PACKAGES:
        for path in python_files(package):
            content = path.read_text(encoding="utf-8")
            assert not pattern.search(content), path


def test_network_access_is_confined_to_collect():
    for package in ("extract", "normalize", "app"):
        for path in python_files(package):
            content = path.read_text(encoding="utf-8")
            for forbidden in NETWORK_IMPORTS:
                assert f"import {forbidden}" not in content, (path, forbidden)


def test_collect_does_not_parse_programs():
    for path in python_files("collect"):
        content = path.read_text(encoding="utf-8")
        for forbidden in PARSING_IMPORTS:
            assert forbidden not in content, (path, forbidden)


def test_runtime_packages_do_not_read_the_retired_workbook():
    """The YAML registry is the sole source; the legacy xlsx was retired (ADR-017)."""
    for package in PACKAGES:
        for path in python_files(package):
            content = path.read_text(encoding="utf-8")
            assert "Conferences_list.xlsx" not in content, path
            assert "openpyxl" not in content, path


def test_no_cloud_sdk_in_new_code():
    files = [ROOT / "Makefile", ROOT / "pyproject.toml"]
    for package in PACKAGES:
        files.extend(python_files(package))
    allowed = {ROOT / "serve" / "postgres.py"}  # optional hosted-Postgres target
    for path in files:
        content = path.read_text(encoding="utf-8").lower()
        for forbidden in ("supabase", "googleapiclient", "google_api", "drive.google"):
            assert forbidden not in content or path in allowed, (path, forbidden)


def test_legacy_is_read_only_reference():
    legacy = ROOT / "legacy"
    assert (legacy / "README.md").is_file()
    assert "Never modify" in (legacy / "README.md").read_text(encoding="utf-8")
    for name in ("econ_conf", "scripts", "tests", "run.py", "pyproject.toml"):
        assert (legacy / name).exists(), name


def test_data_and_registry_layout(repo_root):
    assert (repo_root / "data" / "raw").is_dir()
    assert (repo_root / "registry" / "conferences.yaml").is_file()
    assert not (repo_root / "data" / "Conferences_list.xlsx").exists()
    assert (repo_root / "schema" / "migrations").is_dir()
    folders = [
        path
        for path in (repo_root / "data" / "conferences").iterdir()
        if path.is_dir()
    ]
    assert len(folders) == 62
