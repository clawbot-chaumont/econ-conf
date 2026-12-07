"""Offline checks for the Oxford Abstracts GraphQL extractor."""
from __future__ import annotations

import json
from pathlib import Path

from extract.oxford_abstracts import CONFERENCES, build, parse_edition


def _archive(raw_dir: Path, source_url: str, payload: dict) -> None:
    raw_dir.mkdir(parents=True, exist_ok=True)
    path = raw_dir / f"{abs(hash(source_url))}.json"
    path.write_text(json.dumps(payload), encoding="utf-8")
    meta = {
        "source_url": source_url,
        "storage_path": str(path),
    }
    (raw_dir / f"{path.stem}.meta.json").write_text(json.dumps(meta), encoding="utf-8")


def test_res_parser_maps_titles_authors_and_sessions(tmp_path):
    conf = CONFERENCES["res-2026"]
    raw_dir = tmp_path / "res-2026"
    _archive(
        raw_dir,
        conf["sessions_url"],
        {
            "data": {
                "program_sessions": [
                    {
                        "id": 1,
                        "name": "G01: Labour Economics",
                        "start_time": "09:00:00",
                        "end_time": "10:30:00",
                        "program_date": {"program_date": "2026-07-06"},
                        "program_location": {"name": "Room A"},
                        "program_sessions_chairs": [
                            {"session_chair": {"first_name": "Ada", "last_name": "Chair"}}
                        ],
                    },
                    {
                        "id": 2,
                        "name": "Registration",
                        "start_time": "08:30:00",
                        "end_time": "09:00:00",
                        "program_date": {"program_date": "2026-07-06"},
                        "program_location": None,
                        "program_sessions_chairs": [],
                    },
                ]
            }
        },
    )
    _archive(
        raw_dir,
        conf["source_url"],
        {
            "data": {
                "ordered_titles_with_speakers": [
                    {
                        "title_no_tags": "Wages and Search",
                        "submission": {
                            "authors": [
                                {
                                    "first_name": "Grace",
                                    "middle_initial": None,
                                    "last_name": "Hopper",
                                    "presenting": True,
                                    "affiliations": [
                                        {"institution": "University of Example"}
                                    ],
                                },
                                {
                                    "first_name": "Alan",
                                    "middle_initial": "M",
                                    "last_name": "Turing",
                                    "presenting": False,
                                    "affiliations": [
                                        {"institution": "Institute for Computing"}
                                    ],
                                },
                            ],
                            "program_sessions_submissions": [
                                {"program_session": {"id": 1}}
                            ],
                        },
                    },
                    {
                        "title_no_tags": "Cross-listed Paper",
                        "submission": {
                            "authors": [
                                {
                                    "first_name": "Grace",
                                    "middle_initial": None,
                                    "last_name": "Hopper",
                                    "presenting": True,
                                    "affiliations": [
                                        {"institution": "University of Example"}
                                    ],
                                }
                            ],
                            "program_sessions_submissions": [
                                {"program_session": {"id": 1}},
                                {"program_session": {"id": 2}},
                            ],
                        },
                    },
                ]
            }
        },
    )

    parsed_conf, sessions = parse_edition("res-2026", raw_dir)
    assert parsed_conf["short_name"] == "RES"
    assert [session.title for session in sessions] == [
        "G01: Labour Economics",
        "Registration",
    ]
    assert sessions[0].chair.name == "Ada Chair"
    assert [paper.title for paper in sessions[0].papers] == [
        "Wages and Search",
        "Cross-listed Paper",
    ]
    assert [author.name for author in sessions[0].papers[0].authors] == [
        "Grace Hopper",
        "Alan M Turing",
    ]
    assert sessions[0].papers[0].authors[0].institutions == ["University of Example"]
    assert sessions[0].papers[0].authors[0].is_presenter is True
    assert sessions[0].papers[0].authors[1].is_presenter is False
    assert sessions[1].papers[0].title == "Cross-listed Paper"
    assert sessions[0].papers[0].start == "09:00"
    assert sessions[0].papers[0].end == "10:30"

    data = build(parsed_conf, sessions)
    assert data["scrape_metadata"]["pipeline"]["papers"] == 3
    assert data["scrape_metadata"]["validation_errors"] == []
    assert data["conference"]["location"] == "Newcastle, United Kingdom"
