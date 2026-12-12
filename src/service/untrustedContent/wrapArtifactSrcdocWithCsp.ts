/**
 * UCS-20: HTML artifacts render inside `<iframe sandbox="">`; without a
 * frame-local CSP the sandboxed frame inherits the renderer's permissive
 * `img-src https:` and could exfiltrate data via remote images/links/CSS.
 * Prepending this strict CSP meta into the srcdoc blocks all outbound
 * requests from the artifact frame.
 */
const ARTIFACT_CSP_META =
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:; connect-src \'none\'; form-action \'none\'; base-uri \'none\';">';

export function wrapArtifactSrcdocWithCsp(html: string): string {
  return `${ARTIFACT_CSP_META}${html}`;
}

export const ARTIFACT_CSP_META_TAG = ARTIFACT_CSP_META;
