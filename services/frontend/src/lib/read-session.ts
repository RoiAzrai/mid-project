// The session in the cookie's token, by AUTH_MODE. Every screen and route reads it through here.
import { verifyCognitoToken } from "./cognito-token";
import type { Config } from "./config";
import { SESSION_COOKIE, settingsFrom, verifyToken, type Session } from "./tokens";

/** The cookie that holds the token. In cognito mode the prefix lets only this host, over https, write it; a cookie
 * without the prefix is never read there. */
export function sessionCookie({ AUTH_MODE }: Config): string {
  return AUTH_MODE === "cognito" ? `__Host-${SESSION_COOKIE}` : SESSION_COOKIE;
}

/** Null: no valid session. In cognito mode it throws KeysUnavailableError when no token can be checked. */
export async function readSession(token: string | undefined, config: Config): Promise<Session | null> {
  return config.AUTH_MODE === "cognito" ? verifyCognitoToken(token, config) : verifyToken(token, settingsFrom(config));
}
