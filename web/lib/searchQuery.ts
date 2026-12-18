/**
 * `/search` shows papers only for a filtered query. Running the query without a
 * filter read the whole corpus (~58k D1 rows) for a result the page never showed.
 */
export function shouldQueryPapers(f: {
  q: string | null;
  year: number | null;
  edition: string | null;
  jelCodes: string[] | null;
  institutionId: string | null;
  requestedInstitution: string | null;
}): boolean {
  // An institution that matches nothing means no results, not "no filter".
  if (f.requestedInstitution && !f.institutionId) return false;
  return Boolean(f.q || f.edition || f.jelCodes?.length || f.institutionId || (f.year && Number.isFinite(f.year)));
}
