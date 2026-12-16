export type Series = {
  series_id: string;
  name: string;
  short_name: string;
  notes?: string | null;
};

export type Edition = {
  edition_id: string;
  series_id: string;
  year: number;
  status: string;
  city: string | null;
  country: string | null;
  start_date: string | null;
  end_date: string | null;
  cfp_deadline: string | null;
  cfp_status: "confirmed" | "estimated" | "tba" | null;
  cfp_verified_at: string | null;
  acceptance_date: string | null;
  registration_deadline: string | null;
  program_publication: string | null;
  program_url: string | null;
  website_url: string | null;
  host_institution: string | null;
  /** Most recent refresh of this edition's data (scan, capture or extraction). */
  last_updated: string | null;
};

/** Lightweight record of a prior edition, used to estimate unannounced dates. */
export type PreviousEdition = {
  edition_id: string;
  year: number;
  start_date: string | null;
  end_date: string | null;
  cfp_deadline: string | null;
  cfp_status: "confirmed" | "estimated" | "tba" | null;
  acceptance_date: string | null;
  registration_deadline: string | null;
  program_publication: string | null;
};

export type ConferenceSummary = {
  edition_id: string;
  series_id: string;
  year: number;
  status: string;
  papers: number;
  institutions: number;
  policy_papers: number;
};

export type TopInstitution = {
  institution_id: string;
  canonical_name: string;
  /** ROR country name (e.g. "France"), used for the flag prefix. */
  country?: string | null;
  papers: number;
  share: number;
};

export type JelProfileRow = {
  edition_id?: string;
  institution_id?: string;
  jel_letter: string;
  jel_level2: string | null;
  papers: number;
};

/** Every live edition of a series, used for the edition pills. */
export type SeriesEdition = {
  edition_id: string;
  year: number;
  status: string;
  city: string | null;
  country: string | null;
  start_date: string | null;
  end_date: string | null;
  host_institution: string | null;
  website_url: string | null;
  program_url: string | null;
  has_program: boolean;
};

export type ConferenceOpenness = {
  papers: number;
  inst_n: number;
  institutional_openness: number | null;
  institution_top3_share: number | null;
  country_n: number;
  geographic_openness: number | null;
  country_top3_share: number | null;
  jel_n: number;
  jel_diversity: number | null;
  top_jel: string | null;
  top_jel_share: number | null;
  host_institution: string | null;
  host_share: number | null;
};

export type NextOpenCfp = {
  edition_id: string;
  year: number;
  cfp_deadline: string | null;
  cfp_status: string | null;
  days_left: number | null;
};

export type ConferencePageData = {
  edition: Edition;
  previous_edition: PreviousEdition | null;
  series_editions: SeriesEdition[];
  series: Series;
  summary: ConferenceSummary | null;
  openness: ConferenceOpenness | null;
  next_open_cfp: NextOpenCfp | null;
  top_institutions: TopInstitution[];
  jel_profile: JelProfileRow[];
  sessions: {
    session_id: string;
    name: string;
    starts_at: string | null;
    room: string | null;
    papers: number;
  }[];
};

export type InstitutionSummary = {
  institution_id: string;
  canonical_name: string;
  ror_id: string | null;
  country: string | null;
  papers: number;
  appearances: number;
  conferences: number;
  editions: number;
};

export type InstitutionPageData = {
  institution: InstitutionSummary;
  aliases: string[];
  top_conferences: {
    series_id: string;
    // Latest edition of the series the institution presented in; the chart
    // shows one bar per conference, counting only this edition.
    edition_id: string;
    year: number;
    papers: number;
    share_of_institution: number;
  }[];
  jel_profile: JelProfileRow[];
  // No longer returned by get_institution_page (the list comes from `papers`);
  // kept optional so older cached payloads still type-check.
  recent_papers?: {
    paper_id: string;
    paper_title: string;
    edition_id: string;
    series_id: string;
    year: number;
    session_name: string;
    authors: string;
  }[];
};

/** One round-trip payload for the institution page. */
export type InstitutionPageBundle = {
  page: InstitutionPageData | null;
  papers: PaperSearchRow[];
  series: InstitutionSeriesCount[];
};

export type JelBaselineRow = {
  level: "level1" | "level2";
  code: string;
  level2: string | null;
  papers: number;
  share: number;
};

export type JelPageData = {
  code: string;
  level: "level1" | "level2";
  baseline: JelBaselineRow[];
  by_conference: {
    jel_level2: string;
    edition_id: string;
    papers: number;
    share_of_conference: number;
  }[];
};

export type DeadlineRow = {
  edition_id: string;
  series_id: string;
  name: string;
  short_name: string;
  year: number;
  city: string | null;
  country: string | null;
  start_date: string | null;
  end_date: string | null;
  cfp_deadline: string | null;
  cfp_status: "confirmed" | "estimated" | "tba" | null;
  cfp_verified_at: string | null;
  days_until_cfp: number | null;
  /** Programme size & top fields of the last edition that actually ran. */
  papers: number;
  institutions: number;
  top_jels: string[];
  last_edition_id: string | null;
  last_year: number | null;
  /** Total rows matching the deadline query (for "View all N" links). */
  total_count?: number;
  /** Human-readable label for the edition this row sends to the alerts form. */
  alert_label?: string;
};

export type PaperAuthorInstitutions = {
  name: string;
  position: number;
  /** Canonical author slug (from entity_slug_author via the RPC). */
  slug?: string | null;
  institutions: { id: string; name: string; slug?: string | null }[] | null;
};

export type PaperSearchRow = {
  paper_id: string;
  title: string;
  edition_id: string;
  series_id: string;
  /** Conference (series) name; used to label papers outside a conference page. */
  series_name?: string | null;
  year: number;
  session_name: string;
  authors: string | null;
  institutions: string | null;
  /** Optional: dropped from the programme payload to save bytes; the programme
   * UI never reads it (institution links come from authors_detail). */
  institution_ids?: string[] | null;
  /** Canonical slugs for this row's institutions (from the paper RPCs). */
  institution_slugs?: Record<string, string> | null;
  jel_codes: string[] | null;
  total: number;
  authors_detail?: PaperAuthorInstitutions[] | null;
};

export type AuthorAppearance = {
  paper_id: string;
  title: string;
  edition_id: string;
  series_id: string;
  series_name: string | null;
  year: number;
  session_name: string;
  author_name_raw: string;
  affiliation_raw: string | null;
  institutions: string | null;
};

export type SearchEntity = {
  entity_type: "conference" | "institution" | "jel" | "author";
  entity_id: string;
  label: string;
  sublabel: string;
  score: number;
};

export type JelSubcodeRow = {
  code: string;
  description: string | null;
  papers: number;
  conferences: number;
};

export type JelConferenceRow = {
  edition_id: string;
  series_id: string;
  name: string;
  short_name: string;
  year: number;
  city: string | null;
  country: string | null;
  cfp_deadline: string | null;
  cfp_status: "confirmed" | "estimated" | "tba" | null;
  cfp_verified_at: string | null;
  papers: number;
  program_papers: number;
  share: number | null;
};

export type JelInstitutionRow = {
  institution_id: string;
  canonical_name: string;
  country: string | null;
  papers: number;
};

export type PeerInstitutionRow = {
  institution_id: string;
  canonical_name: string;
  slug: string | null;
  country: string | null;
  papers: number;
  similarity: number;
  topic_similarity: number;
  volume_similarity: number;
};

export type CoauthoringInstitutionRow = {
  institution_id: string;
  canonical_name: string;
  slug: string | null;
  country: string | null;
  papers: number;
  shared_papers: number;
};

/** Institutions sharing an author with the target (same researcher affiliated to both). */
export type CoaffiliationInstitutionRow = CoauthoringInstitutionRow;

export type InstitutionRelations = {
  peers: PeerInstitutionRow[];
  coaffiliation: CoaffiliationInstitutionRow[];
  coauthoring: CoauthoringInstitutionRow[];
};

export type CommonPresenterConferenceRow = {
  edition_id: string;
  series_id: string;
  name: string;
  short_name: string;
  year: number;
  city: string | null;
  country: string | null;
  start_date: string | null;
  common_presenters: number;
};

export type SimilarConferenceRow = {
  edition_id: string;
  series_id: string;
  name: string;
  short_name: string;
  year: number;
  city: string | null;
  country: string | null;
  cfp_deadline: string | null;
  cfp_status: string | null;
  cfp_verified_at: string | null;
  similarity: number;
};

export type JelOption = {
  code: string;
  name: string;
  level1Code: string;
  level1Name: string | null;
  level2Name: string | null;
};

export type InstitutionOption = {
  id: string;
  name: string;
};

export type InstitutionSeriesCount = {
  institution_id: string;
  series_id: string;
  papers: number;
};

export type Suggestion = {
  type: "conference" | "institution" | "jel" | "author";
  id: string;
  label: string;
  sublabel: string;
  href: string;
  /** Conference editions only: the edition year, kept apart from the series name. */
  year?: number;
};

/** One edition inside a series hub payload. */
export type SeriesHubEdition = {
  edition_id: string;
  year: number;
  status: string;
  city: string | null;
  country: string | null;
  start_date: string | null;
  end_date: string | null;
  cfp_deadline: string | null;
  cfp_status: string | null;
  cfp_verified_at: string | null;
  days_until_cfp: number | null;
  host_institution: string | null;
  website_url: string | null;
  program_url: string | null;
  papers: number;
  institutions: number;
  top_jels: string[];
};

export type SeriesHubData = {
  series: { series_id: string; name: string; short_name: string };
  editions: SeriesHubEdition[];
  top_institutions: { institution_id: string; canonical_name: string; papers: number }[];
};

/**
 * Series-wide analytics for the hub page, mirroring what an edition page shows
 * but aggregated over every published edition of the series.
 */
export type SeriesAggregates = {
  /** Editions that carry a published programme. */
  editionCount: number;
  /** Average papers per published edition (rounded). */
  papersAvg: number;
  papersTotal: number;
  /** Distinct ROR-matched institutions across all published editions. */
  institutionTotal: number;
  /** Distinct countries (of ROR-matched institutions) across all published editions. */
  countryTotal: number;
  /** Distinct JEL level-2 sub-fields across all published editions. */
  jelTotal: number;
  topInstitutions: TopInstitution[];
  /** Papers per country across the series' published editions (ROR-matched). */
  countryBreakdown: { country: string; papers: number }[];
  jelProfile: JelProfileRow[];
  /** Papers carrying a JEL classification across the series. */
  classified: number;
  /** Pooled openness across editions (HHI over summed shares). */
  openness: SeriesOpenness | null;
};

/** Pooled edition-analytics for a whole series, sibling of ConferenceOpenness. */
export type SeriesOpenness = {
  /** Distinct host institutions across editions (distinct host names). */
  host_n: number;
  /** Distinct host share of all papers (summed host shares / edition count). */
  institutional_openness: number | null;
  host_share: number | null;
  institution_top3_share: number | null;
  geographic_openness: number | null;
  country_top3_share: number | null;
  jel_diversity: number | null;
  top_jel: string | null;
  top_jel_share: number | null;
};

/** Row from get_conferences_by_jel — best edition per series for a JEL code. */
export type ConferenceByJelRow = {
  series_id: string;
  name: string;
  short_name: string;
  edition_id: string;
  year: number;
  city: string | null;
  country: string | null;
  cfp_deadline: string | null;
  cfp_status: string | null;
  cfp_verified_at: string | null;
  papers: number;
  program_papers: number;
  share: number | null;
};

/** Payload of the `get_conference_wrapped` RPC: powers the Share Card + Share Kit. */
export type WrappedInstitution = {
  institution_id: string;
  name: string;
  iso2: string | null;
  papers: number;
  share_pct: number;
};

export type WrappedTopic = {
  jel_code: string;
  name: string;
  papers: number;
  /** Relative to the top topic (#1 = 100); drives the fill-bar width. */
  share_pct: number;
  max_papers: number;
};

export type ConferenceWrapped = {
  meta: {
    series: string;
    year: number;
    title: string;
    host: string | null;
    city_country: string | null;
    date_label: string | null;
    short_url: string;
  };
  summary: {
    paper_count: number;
    size_tier: string | null;
    country_count: number;
    top3_country_share_pct: number | null;
    institution_count: number;
  };
  top_institutions: WrappedInstitution[];
  top_topics: WrappedTopic[];
};
