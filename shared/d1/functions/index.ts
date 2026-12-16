import type { AnyRow, DB } from "./shared";
import { emptyStats, instrumentDB, type D1Stats } from "./instrument";
import {
  getAuthorAppearances,
  getEditionPapers,
  getEditionPapersCompact,
  getPaperAuthorsDetail,
  searchEntities,
  searchInstitutions,
  searchPapers,
} from "./search";
import {
  getEditionCommonPresenters,
  getInstitutionRelations,
} from "./relations";
import {
  authorSlugsFor,
  getAlertSignals,
  getConferenceEdition,
  getConferencePage,
  getConferenceWrapped,
  getConferencesByJel,
  getDeadlines,
  getEditionLastUpdated,
  getEditionPaperFacets,
  getHomeCorpusCards,
  getHomeDeadlines,
  getInstitutionCountries,
  getInstitutionPage,
  getInstitutionPageParallel,
  getInstitutionPaperFacets,
  getInstitutionSeriesCounts,
  getJelConferences,
  getJelDescriptions,
  getJelInstitutions,
  getJelPage,
  getJelPaperFacets,
  getJelSubcodes,
  getSeriesDistinctCounts,
  getSeriesHub,
  institutionSlugsFor,
  listAuthors,
  resolveAuthorSlug,
  resolveInstitutionSlug,
  seriesLatestEdition,
  similarConferences,
} from "./views";

/** Dispatch table: Postgres RPC name → D1 implementation (same JSON output). */
export const RPC: Record<string, (db: DB, args: Record<string, any>) => Promise<unknown>> = {
  get_conference_page: getConferencePage,
  get_conference_edition: getConferenceEdition,
  get_conference_wrapped: getConferenceWrapped,
  get_institution_page: getInstitutionPage,
  get_institution_page_parallel: getInstitutionPageParallel,
  get_institution_series_counts: getInstitutionSeriesCounts,
  get_institution_countries: getInstitutionCountries,
  get_institution_relations: getInstitutionRelations,
  get_edition_common_presenters: getEditionCommonPresenters,
  get_institution_paper_facets: getInstitutionPaperFacets,
  get_edition_paper_facets: getEditionPaperFacets,
  get_jel_paper_facets: getJelPaperFacets,
  get_edition_papers: getEditionPapers,
  get_edition_papers_compact: getEditionPapersCompact,
  get_paper_authors_detail: getPaperAuthorsDetail,
  get_author_appearances: getAuthorAppearances,
  search_papers: searchPapers,
  search_entities: searchEntities,
  search_institutions: searchInstitutions,
  similar_conferences: similarConferences,
  get_series_hub: getSeriesHub,
  get_series_distinct_counts: getSeriesDistinctCounts,
  get_home_deadlines: getHomeDeadlines,
  get_home_corpus_cards: getHomeCorpusCards,
  get_deadlines: getDeadlines,
  get_conferences_by_jel: getConferencesByJel,
  get_jel_subcodes: getJelSubcodes,
  get_jel_conferences: getJelConferences,
  get_jel_institutions: getJelInstitutions,
  get_jel_descriptions: getJelDescriptions,
  get_jel_page: getJelPage,
  get_edition_last_updated: getEditionLastUpdated,
  list_authors: listAuthors,
  series_latest_edition: seriesLatestEdition,
  resolve_institution_slug: resolveInstitutionSlug,
  institution_slugs_for: institutionSlugsFor,
  resolve_author_slug: resolveAuthorSlug,
  author_slugs_for: authorSlugsFor,
  get_alert_signals: getAlertSignals,
  bump_rate_limit: async (_db, _args) => null,
};

export async function callRpc(db: DB, name: string, args: Record<string, any> = {}): Promise<unknown> {
  const fn = RPC[name];
  if (!fn) throw new Error(`unknown RPC: ${name}`);
  return fn(db, args);
}

/** Same dispatch with Phase 1 query/row/byte instrumentation attached. */
export async function callRpcMeasured(
  db: DB,
  name: string,
  args: Record<string, any> = {},
): Promise<{ data: unknown; stats: D1Stats }> {
  const stats = emptyStats();
  const { db: measured } = instrumentDB(db, stats);
  const data = await callRpc(measured, name, args);
  return { data, stats };
}

export type { AnyRow, DB };
