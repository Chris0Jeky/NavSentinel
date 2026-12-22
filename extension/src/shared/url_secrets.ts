/**
 * Sign-in secrets carried in addresses: OAuth/OIDC codes and tokens, SAML and CAS answers.
 * Also matched percent-encoded, as in `?next=https%3A%2F%2Fapp.test%2Fcb%3Fcode%3D...`.
 */
const SECRET =
  /((?:[?&#;]|%3F|%26|%23)(?:code|(?:access_|id_|refresh_|oauth_)?token|oauth_verifier|client_secret|assertion|samlresponse|ticket)(?:=|%3D))(?:(?!%26|%23)[^&#;\s])+/gi;

/** The address with every sign-in secret emptied; host, path and other parameters stay. */
export function withoutSecrets(url: string): string {
  return url.replace(SECRET, "$1");
}

/**
 * Whether a remembered address is this one. The worker keeps exact addresses while it runs
 * and stores them without secrets, so one read back after a restart matches on the rest.
 */
export function isRememberedUrl(remembered: string | undefined, url: string): boolean {
  return remembered === url || (remembered !== undefined && remembered === withoutSecrets(url));
}
