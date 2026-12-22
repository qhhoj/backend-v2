export interface SocialIdentity {
  uid: string;
  email: string | null;
  emailVerified: boolean;
}

export type SocialProviderSlug = 'google' | 'facebook' | 'github';

/**
 * The name stored in `socialAuth.provider` for each provider, enabled or not.
 * Rows imported from the old site use these names.
 */
export const SOCIAL_PROVIDER_NAMES = {
  google: 'google-oauth2',
  facebook: 'facebook',
  github: 'github-secure',
} as const satisfies Record<SocialProviderSlug, string>;

const NAME_BY_SLUG = new Map<string, string>(
  Object.entries(SOCIAL_PROVIDER_NAMES),
);
const SLUG_BY_NAME = new Map<string, string>(
  Object.entries(SOCIAL_PROVIDER_NAMES).map(([slug, name]) => [name, slug]),
);

/** Any value other than a known slug is taken to be a stored name already. */
export const socialProviderName = (slug: string): string =>
  NAME_BY_SLUG.get(slug) ?? slug;

/** A provider with no slug keeps its stored name. */
export const linkedProviders = (links: readonly { provider: string }[]) =>
  links.map(({ provider }) => SLUG_BY_NAME.get(provider) ?? provider);

export interface OAuthProvider {
  readonly slug: SocialProviderSlug;
  /** The provider name stored in `socialAuth.provider`. */
  readonly legacyName: string;
  authorizationUrl(
    state: string,
    codeVerifier: string,
    redirectUri: string,
  ): string;
  /** Throws on any provider failure or an identity without a uid. */
  fetchIdentity(
    code: string,
    codeVerifier: string,
    redirectUri: string,
  ): Promise<SocialIdentity>;
}
