"""Two-stage JEL classification of conference papers with a decision model.

Stage 1 asks for the level-1 JEL section (the letter). Stage 2 asks for the
single best 3-character code (letter plus two digits) inside that section.
Exactly one code is returned per paper.
"""

from classify.models import Paper
from classify.pipeline import classify_papers, load_papers
from classify.taxonomy import Taxonomy

__all__ = ["Paper", "Taxonomy", "classify_papers", "load_papers"]
