"""Minimal Streamlit page over the read-only query layer."""
from __future__ import annotations

import os

import streamlit as st

from app.query import (
    DEFAULT_YEAR,
    autocomplete,
    available_years,
    connect_readonly,
    resolve_institution,
    search,
    to_csv,
)

st.set_page_config(page_title="Econ conferences", layout="wide")

expected_password = os.environ.get("APP_PASSWORD")
if expected_password:
    password = st.text_input("Password", type="password")
    if password != expected_password:
        st.stop()


@st.cache_resource
def get_connection():
    return connect_readonly()


@st.cache_data(ttl=300)
def years() -> list[int]:
    connection = get_connection()
    return available_years(connection)


@st.cache_data(ttl=300)
def suggestions(text: str) -> list[dict]:
    connection = get_connection()
    return autocomplete(connection, text)


@st.cache_data(ttl=300)
def results(institution_id: str, year: int | None) -> list[dict]:
    connection = get_connection()
    return search(connection, institution_id, year=year)


st.title("Economics conference presentations")
text = st.text_input("Institution", placeholder="Try MIT, NBER, ASSA…")
year_options = years()
default_year = DEFAULT_YEAR if DEFAULT_YEAR in year_options else None
year = st.selectbox("Year", year_options, index=year_options.index(default_year) if default_year else 0)

if text:
    connection = get_connection()
    institution = resolve_institution(connection, text)
    if institution is None:
        options = suggestions(text)
        labels = {f"{item['canonical_name']} ({item['ror_status']})": item for item in options}
        choice = st.selectbox("Matches", list(labels))
        institution = labels[choice] if labels else None
    if institution is None:
        st.info("No institution found. Try a different name or alias.")
    else:
        st.caption(f"{institution['canonical_name']} · {institution['ror_status']}")
        rows = results(institution["institution_id"], year)
        st.write(f"{len(rows)} papers")
        if rows:
            st.dataframe(rows, use_container_width=True, hide_index=True)
            st.download_button(
                "Download CSV",
                to_csv(rows),
                file_name=f"{institution['institution_id']}-{year or 'all'}.csv",
                mime="text/csv",
            )
