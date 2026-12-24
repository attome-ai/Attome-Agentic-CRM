/**
 * The API name something gets from what a person calls it: small letters,
 * digits and underscores, starting with a letter. Empty for a name written in
 * another script; the person then writes the API name.
 */
export function apiName(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^[_0-9]+|_+$/g, '').slice(0, 63);
}

/** Whether `name` can be an API name. */
export function isApiName(name: string): boolean {
  return /^[a-z][a-z0-9_]{0,62}$/.test(name);
}
