"""JEL classification taxonomy, loaded from the AEA hierarchical code tree."""

from __future__ import annotations

import html
import json
import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path

DATA_PATH = Path(__file__).with_name("data") / "jel_codes.json"
SOURCE_URL = "https://www.aeaweb.org/econlit/classificationTree.xml"

_GENERIC = {"general", "other"}


@dataclass(frozen=True)
class JELCode:
    code: str
    group: str
    description: str
    group_description: str

    @property
    def choice_description(self) -> str:
        """Full description, kept untruncated for model context."""
        if self.description.strip().lower() in _GENERIC and self.group_description:
            return self.group_description
        return self.description


class Taxonomy:
    """Level-1 letters, level-2 groups and level-3 3-character codes."""

    def __init__(self, letters: dict[str, dict]) -> None:
        self._letters: dict[str, dict] = {}
        for letter, section in letters.items():
            groups: dict[str, dict] = {}
            for group_code, group in section["groups"].items():
                codes = {
                    code: {"description": html.unescape(entry["description"])}
                    for code, entry in group["codes"].items()
                }
                groups[group_code] = {
                    "description": html.unescape(group["description"]),
                    "codes": codes,
                }
            self._letters[letter] = {
                "description": html.unescape(section["description"]),
                "groups": groups,
            }
        self._codes: dict[str, JELCode] = {}
        for section in self._letters.values():
            for group_code, group in section["groups"].items():
                for code, entry in group["codes"].items():
                    self._codes[code] = JELCode(
                        code=code,
                        group=group_code,
                        description=entry["description"],
                        group_description=group["description"],
                    )

    @property
    def letters(self) -> list[str]:
        return sorted(self._letters)

    def letter_description(self, letter: str) -> str:
        return self._letters[letter]["description"]

    def letter_choices(self) -> list[dict[str, str]]:
        return [
            {
                "value": letter,
                "description": f"{letter}. {self.letter_description(letter)}",
            }
            for letter in self.letters
        ]

    def groups_under(self, letter: str) -> list[str]:
        if letter not in self._letters:
            raise KeyError(f"unknown JEL section: {letter!r}")
        return sorted(self._letters[letter]["groups"])

    def group_description(self, group_code: str) -> str:
        letter = group_code[0]
        return self._letters[letter]["groups"][group_code]["description"]

    def group_choices(self, letter: str) -> list[dict[str, str]]:
        """Level-2 groups inside a section, with the full level-1 context."""
        if letter not in self._letters:
            raise KeyError(f"unknown JEL section: {letter!r}")
        section = self.letter_description(letter)
        groups = self._letters[letter]["groups"]
        return [
            {
                "value": group_code,
                "description": (
                    f"{letter}. {section}, "
                    f"{group_code}. {groups[group_code]['description']}"
                ),
            }
            for group_code in sorted(groups)
        ]

    def code_choices_in_group(self, letter: str, group_code: str) -> list[dict[str, str]]:
        """Level-3 codes inside a group, keeping the full hierarchy in each label."""
        if letter not in self._letters:
            raise KeyError(f"unknown JEL section: {letter!r}")
        section = self.letter_description(letter)
        group = self._letters[letter]["groups"][group_code]
        return [
            {
                "value": code,
                "description": self._meaning(letter, section, group_code, group, code),
            }
            for code in sorted(group["codes"])
        ]

    def code_choices(self, letter: str) -> list[dict[str, str]]:
        if letter not in self._letters:
            raise KeyError(f"unknown JEL section: {letter!r}")
        return [
            choice
            for group_code in self.groups_under(letter)
            for choice in self.code_choices_in_group(letter, group_code)
        ]

    def _meaning(
        self,
        letter: str,
        section: str,
        group_code: str,
        group: dict,
        code: str,
    ) -> str:
        parts = [f"{letter}. {section}"]
        if group["description"]:
            parts.append(f"{group_code}. {group['description']}")
        parts.append(f"{code}. {group['codes'][code]['description']}")
        return ", ".join(parts)

    def code_meaning(self, code: str) -> str:
        entry = self._codes[code]
        section = self._letters[code[0]]
        group = section["groups"][entry.group]
        return self._meaning(code[0], section["description"], entry.group, group, code)

    def has_group(self, letter: str, group_code: str) -> bool:
        return group_code in self._letters.get(letter, {}).get("groups", {})

    def codes_under(self, letter: str) -> list[str]:
        return [choice["value"] for choice in self.code_choices(letter)]

    def codes_in_group(self, letter: str, group_code: str) -> list[str]:
        return [
            choice["value"]
            for choice in self.code_choices_in_group(letter, group_code)
        ]

    def code(self, code: str) -> JELCode:
        return self._codes[code]

    def has_code(self, code: str) -> bool:
        return code in self._codes

    @classmethod
    def load(cls, path: Path | str = DATA_PATH) -> Taxonomy:
        with open(path, encoding="utf-8") as handle:
            payload = json.load(handle)
        return cls(payload["letters"])

    @classmethod
    def from_xml(cls, path: Path | str) -> Taxonomy:
        """Build the taxonomy from an AEA ``classificationTree.xml`` file."""
        root = ET.parse(path).getroot()
        letters: dict[str, dict] = {}

        def text(node: ET.Element) -> str:
            description = node.find("description")
            value = description.text if description is not None else ""
            return html.unescape(re.sub(r"\s+", " ", value or "").strip())

        def walk(node: ET.Element, level1: str | None, level2: str | None) -> None:
            for child in node.findall("classification"):
                level = child.get("level")
                code = (child.findtext("code") or "").strip()
                if level == "1":
                    letters[code] = {"description": text(child), "groups": {}}
                    walk(child, code, None)
                elif level == "2":
                    letters[level1]["groups"][code] = {
                        "description": text(child),
                        "codes": {},
                    }
                    walk(child, level1, code)
                elif level == "3":
                    group = level2 or code[:2]
                    groups = letters[level1]["groups"]
                    groups.setdefault(group, {"description": "", "codes": {}})
                    groups[group]["codes"][code] = {"description": text(child)}
                    walk(child, level1, level2)

        walk(root, None, None)
        return cls(letters)
