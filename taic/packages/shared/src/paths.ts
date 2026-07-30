/**
 * Company home and default root paths under ~/taic/companies/<slug>.
 */

export function companyHome(
  slug: string,
  base: string = `${process.env.HOME ?? ""}/taic/companies`,
): string {
  return `${base}/${slug}`;
}

/** Default company root: ~/taic/companies/<slug> */
export function defaultCompanyRoot(slug: string): string {
  return companyHome(slug);
}
