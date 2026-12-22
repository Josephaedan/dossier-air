/**
 * How many pages a PDF has, from its page objects. Chromium writes each as
 * a plain "/Type /Page" dictionary, so no PDF library is needed.
 */
export function countPdfPages(pdf: Uint8Array): number {
  const text = new TextDecoder("latin1").decode(pdf);
  return (text.match(/\/Type\s*\/Page(?![A-Za-z])/g) ?? []).length;
}

/**
 * A profile's Base resume print path (E24-2), squeezed `fit` steps for "Fit
 * to one page" (public issue 69); the token is signed for exactly this.
 */
export const printBasePath = (fit = 0, profileId?: string) => {
  const params = new URLSearchParams({ ...(profileId ? { profile: profileId } : {}), ...(fit > 0 ? { fit: String(fit) } : {}) }).toString();
  return params ? `/print/base?${params}` : "/print/base";
};

/** The Latest resume's print path (#15): the Public profile's Base resume with the Public fields applied, squeezed `fit` steps (#88). */
export const printPublicPath = (fit = 0) => (fit > 0 ? `/print/public?fit=${fit}` : "/print/public");

/** A Visitor's Tailored resume print path (#16): rendered from its short-lived Blob snapshot in the Base resume's theme. */
export const printPublicTailoredPath = (id: string) => `/print/public-tailored/${id}`;
