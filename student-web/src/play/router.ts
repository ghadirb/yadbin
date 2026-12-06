/** /play/{token} → token (case preserved; tokens are uppercase base-32 without ambiguous chars). */
export function tokenFromPath(pathname: string): string | null {
  const m = /^\/play\/([A-Za-z0-9]{8,64})\/?$/.exec(pathname);
  return m ? m[1].toUpperCase() : null;
}

/** /join/{token} → token. The class-wide link: the student picks their own name from the class list. */
export function joinTokenFromPath(pathname: string): string | null {
  const m = /^\/join\/([A-Za-z0-9]{8,64})\/?$/.exec(pathname);
  return m ? m[1].toUpperCase() : null;
}
