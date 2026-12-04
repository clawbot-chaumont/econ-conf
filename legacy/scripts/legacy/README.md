# Legacy scripts

These scripts are historical one-off importers, CSV builders, migration tools,
and publishing helpers. They are kept for reference and rollback, but are not
part of the production pipeline and should not be invoked for new runs.

Use these commands instead:

```bash
python3 run.py --scrape KEY
python3 run.py --normalize
python3 run.py --build
python3 scripts/run_all_scrapers.py --audit
```

Conference-specific parsers and scrapers remain in
`data/conferences/<folder>/` and shared scraper implementations remain in
`econ_conf/scrapers/`.
