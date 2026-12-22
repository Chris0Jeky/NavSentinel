/** Names of parameters that carry a sign-in secret: OAuth/OIDC, OAuth 1, SAML and CAS. */
const NAME =
  "(?:(?:device_|user_)?code|(?:(?:access|id|refresh|oauth|auth|session|logout)_?)?token(?:_hint)?|" +
  "oauth_verifier|client_secret|(?:client_)?assertion|samlresponse|samlart|ticket)";

/** `?code=...`: the value runs to the next `&` or `#`, whatever is encoded inside it. */
const PLAIN = new RegExp(`([?&#;]${NAME}=)[^&#\\s]+`, "gi");

/**
 * The same inside an address carried by another parameter, as in
 * `?next=https%3A%2F%2Fapp.test%2Fcb%3Fcode%3D...`, at any depth of encoding. The value
 * ends at a separator of its own depth or a shallower one; a deeper one belongs to it.
 */
const NESTED = new RegExp(
  `(%((?:25)*)(?:3F|26|23)${NAME}(?:=|%\\2(?:3D)))(?:%\\2(?:25)+(?:26|23)|(?!%(?:25)*(?:26|23))[^&#\\s])+`,
  "gi"
);

/** The address with every known sign-in secret emptied; the rest is unchanged. */
export function withoutSecrets(url: string): string {
  return url.replace(PLAIN, "$1").replace(NESTED, "$1");
}
