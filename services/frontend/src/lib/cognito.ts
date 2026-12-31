// The four Cognito calls of the sign-in, from the Next server only. They are public calls: no AWS signature.
// Reference: https://docs.aws.amazon.com/cognito-user-identity-pools/latest/APIReference/ (read 31.12.2026).
import { z } from "zod";

import { getConfig } from "./config";

type Operation = "InitiateAuth" | "RespondToAuthChallenge" | "AssociateSoftwareToken" | "VerifySoftwareToken";

/** Cognito's refusal, by its type. Its message is never kept: it is not ours to show or log. */
export class CognitoError extends Error {
  constructor(
    readonly type: string,
    /** "Password attempts exceeded" has the same type as a wrong password or an ended session. */
    readonly lockedOut = false,
  ) {
    super(`Cognito: ${type}`);
  }
}

/** No usable answer: no connection, a timeout, a 5xx, or something that is not Cognito's JSON. */
export const NO_ANSWER = "NoAnswer";

const answerSchema = z.object({
  ChallengeName: z.string().optional(),
  ChallengeParameters: z.record(z.string(), z.string()).nullish(),
  Session: z.string().nullish(),
  AuthenticationResult: z.object({ IdToken: z.string() }).nullish(),
  SecretCode: z.string().optional(),
  Status: z.string().optional(),
});
export type CognitoAnswer = z.infer<typeof answerSchema>;

const errorSchema = z.object({ __type: z.string(), message: z.string().optional() });

async function call(operation: Operation, body: object): Promise<CognitoAnswer> {
  const { AUTH_ISSUER, SERVICE_TIMEOUT_SECONDS } = getConfig();
  let status: number;
  let data: unknown;
  try {
    const response = await fetch(`${new URL(AUTH_ISSUER).origin}/`, {
      method: "POST",
      headers: { "Content-Type": "application/x-amz-json-1.1", "X-Amz-Target": `AWSCognitoIdentityProviderService.${operation}` },
      body: JSON.stringify(body),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(SERVICE_TIMEOUT_SECONDS * 1000),
    });
    status = response.status;
    data = await response.json();
  } catch {
    throw new CognitoError(NO_ANSWER);
  }
  if (status === 200) {
    const answer = answerSchema.safeParse(data);
    if (answer.success) return answer.data;
  }
  const error = errorSchema.safeParse(data);
  if (status >= 500 || !error.success) throw new CognitoError(NO_ANSWER);
  // The type may come with a prefix ("namespace#Type"). Only a plain name may reach a log line.
  const type = error.data.__type.split("#").pop()!;
  throw new CognitoError(/^[A-Za-z]{1,64}$/.test(type) ? type : "UnknownError", /attempts exceeded/i.test(error.data.message ?? ""));
}

const clientId = () => getConfig().AUTH_AUDIENCE;

export function initiateAuth(username: string, password: string): Promise<CognitoAnswer> {
  return call("InitiateAuth", {
    AuthFlow: "USER_PASSWORD_AUTH",
    ClientId: clientId(),
    AuthParameters: { USERNAME: username, PASSWORD: password },
  });
}

export function respond(challenge: string, session: string, responses: Record<string, string>): Promise<CognitoAnswer> {
  return call("RespondToAuthChallenge", { ClientId: clientId(), ChallengeName: challenge, Session: session, ChallengeResponses: responses });
}

export function associateSoftwareToken(session: string): Promise<CognitoAnswer> {
  return call("AssociateSoftwareToken", { Session: session });
}

export function verifySoftwareToken(session: string, code: string): Promise<CognitoAnswer> {
  return call("VerifySoftwareToken", { Session: session, UserCode: code });
}
